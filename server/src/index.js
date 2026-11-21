/* global __NAVETTE_BUILD__ */
// Navette Cloud : fait tourner les comptes 24 h/24, chacun derrière son propre proxy.
// L'extension y envoie un compte (session + réglages + données), puis lui transmet les actions du tableau de bord.
import { flush } from "./chrome-shim.js";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { timingSafeEqual } from "node:crypto";
import { get, set, exportAccount, importAccount, deleteAccountData, log } from "../../src/lib/storage.js";
import { accountOps, ACCOUNT_OPS } from "../../src/core/ops.js";
import { tickAccount } from "../../src/core/scheduler.js";
import * as session from "./session-node.js";
import * as depot from "./depot.js";
import { DEPOT_PAGE } from "./depot-page.js";
import { WEB_ASSETS } from "../.gen/web-assets.js";
import { draftListing, draftFullListing, groupPhotos, orientPhotos, priceListing, testKey } from "../../src/lib/ai.js";
import { ironPhoto } from "../../src/lib/iron.js";
import { getSettings } from "../../src/lib/storage.js";

const PORT = Number(process.env.PORT || 8787);
const TOKEN = process.env.CLOUD_TOKEN;
if (!TOKEN || TOKEN.length < 24) {
  console.error("CLOUD_TOKEN manquant ou trop court (24 caractères minimum). Exemple : openssl rand -hex 32");
  process.exit(1);
}

// ---------- Planification ----------

// Plesk (Passenger) peut lancer deux copies du serveur, par exemple pendant un redémarrage. Une seule doit exécuter
// les automatisations, sinon chaque message ou publication partirait deux fois : verrou dans le dossier de données.
const LOCK = path.join(process.env.DATA_DIR || "./data", "scheduler.lock");
const LOCK_TTL = 150_000;
function ownsScheduler() {
  try {
    const cur = JSON.parse(fs.readFileSync(LOCK, "utf8"));
    if (cur.pid !== process.pid && Date.now() - cur.at < LOCK_TTL) return false;
  } catch {
    // pas de verrou, ou illisible : on le prend
  }
  fs.writeFileSync(LOCK, JSON.stringify({ pid: process.pid, at: Date.now() }));
  return true;
}

async function tick() {
  if (!ownsScheduler()) return;
  if (await get("paused", false)) return;
  const accounts = Object.values(await session.listAccounts());
  await Promise.all(
    accounts.filter((a) => a.status !== "expired" && !a.paused).map((a) => tickAccount(a.id).catch((e) => log(a.id, "Cloud", e.message, "error"))),
  );
}
setInterval(tick, 60_000);

// Garde les sessions en vie, même sans activité : jeton renouvelé avant expiration. Une session marquée expirée
// est retentée toutes les 30 minutes : si le jeton de renouvellement est encore bon, le compte repart tout seul.
const lastRevive = new Map();
async function keepAlive() {
  if (!ownsScheduler()) return;
  for (const a of Object.values(await session.listAccounts())) {
    try {
      if (a.status === "expired") {
        if (Date.now() - (lastRevive.get(a.id) || 0) < 30 * 60000) continue;
        lastRevive.set(a.id, Date.now());
        if (await session.refreshSession(a.id)) {
          await session.patchAccount(a.id, { status: "ok" });
          await log(a.id, "Cloud", "Session renouvelée automatiquement, le compte reprend.");
        }
      } else await session.ensureFresh(a.id);
    } catch (e) {
      await log(a.id, "Cloud", `Renouvellement de session impossible : ${e.message}`, "error");
    }
  }
}
setInterval(keepAlive, 5 * 60_000);
setTimeout(keepAlive, 15_000);
setTimeout(tick, 5_000);

// ---------- API ----------

const publicAccount = ({ cookies, csrf, proxy, ...rest }) => ({ ...rest, hasProxy: !!proxy, proxyHost: proxy ? new URL(proxy).host : null });

const routes = [
  ["GET", /^\/health$/, async () => ({ ok: true, build: typeof __NAVETTE_BUILD__ === "undefined" ? "dev" : __NAVETTE_BUILD__ }), { public: true }],

  ["GET", /^\/accounts$/, async () => Object.values(await session.listAccounts()).map(publicAccount)],

  // Arrivée d'un compte : session, proxy, données et réglages globaux (clé IA, délais…).
  ["PUT", /^\/accounts\/(\d+)$/, async ([uid], body) => {
    const { account, data, settings } = body;
    if (settings) await set("settings", settings);
    await session.patchAccount(uid, {
      id: uid,
      login: account.login,
      photo: account.photo,
      domain: account.domain,
      rating: account.rating,
      cookies: account.cookies,
      userAgent: account.userAgent,
      proxy: account.proxy || null,
      status: "ok",
      csrf: null,
      paused: !!account.paused,
    });
    if (data) await importAccount(uid, data);
    await log(uid, "Cloud", `${account.login} pris en charge par le serveur${account.proxy ? " (avec proxy)" : ""}`);
    return publicAccount(await session.getAccount(uid));
  }],

  // Mise à jour partielle : proxy, pause, nouvelle session après reconnexion.
  ["PATCH", /^\/accounts\/(\d+)$/, async ([uid], body) => {
    const allowed = ["proxy", "paused", "cookies", "userAgent", "login", "photo"];
    const patch = Object.fromEntries(Object.entries(body).filter(([k]) => allowed.includes(k)));
    if (patch.cookies) Object.assign(patch, { status: "ok", csrf: null });
    return publicAccount(await session.patchAccount(uid, patch));
  }],

  // Retour du compte sur l'ordinateur : on renvoie tout, puis on l'efface du serveur.
  ["POST", /^\/accounts\/(\d+)\/release$/, async ([uid]) => {
    const account = await session.getAccount(uid);
    const data = await exportAccount(uid);
    await session.removeAccount(uid);
    await deleteAccountData(uid);
    return { account: { ...account, proxy: undefined }, data };
  }],

  ["DELETE", /^\/accounts\/(\d+)$/, async ([uid]) => {
    await session.removeAccount(uid);
    await deleteAccountData(uid);
    return true;
  }],

  ["POST", /^\/accounts\/(\d+)\/ip$/, async ([uid]) => ({ ip: await session.publicIp(uid) })],

  ["POST", /^\/accounts\/(\d+)\/ops\/(\w+)$/, async ([uid, op], body) => {
    if (!ACCOUNT_OPS.includes(op)) throw Object.assign(new Error(`Opération inconnue : ${op}`), { httpStatus: 404 });
    await session.getAccount(uid);
    return accountOps(uid)[op](...(body.args || []));
  }],

  // Dépôt de photos depuis le téléphone : envoi avec la clé de dépôt, lecture et suppression avec le jeton.
  ["POST", /^\/depot\/batches$/, async (_, body) => depot.createBatch(body), { depot: true }],
  ["POST", /^\/depot\/batches\/([\w-]+)\/photos$/, async ([id], body) => depot.addPhoto(id, body), { depot: true }],
  ["POST", /^\/depot\/batches\/([\w-]+)\/done$/, async ([id], body) => depot.finishBatch(id, body), { depot: true }],
  ["POST", /^\/depot\/batches\/([\w-]+)\/raw$/, async ([id], body, url) => depot.addPhotoRaw(id, body, url.searchParams), { depot: true, raw: true }],
  ["GET", /^\/depot\/batches$/, async () => depot.listBatches()],
  ["GET", /^\/depot\/batches\/([\w-]+)$/, async ([id]) => depot.getBatch(id)],
  ["GET", /^\/depot\/batches\/([\w-]+)\/photos\/(\d+)$/, async ([id, n]) => depot.getPhoto(id, n)],
  ["DELETE", /^\/depot\/batches\/([\w-]+)$/, async ([id]) => depot.deleteBatch(id)],

  ["GET", /^\/settings$/, async () => getSettings()],
  ["PUT", /^\/settings$/, async (_, body) => set("settings", body)],
  ["GET", /^\/paused$/, async () => get("paused", false)],
  ["PUT", /^\/paused$/, async (_, body) => set("paused", !!body.paused)],

  // IA pour la version web : mêmes fonctions que l'extension, avec la clé des réglages du serveur.
  ["POST", /^\/ai\/(\w+)$/, async ([op], body) => {
    const AI = { draftListing: withFooter, draftFullListing, groupPhotos, orientPhotos, priceListing, testKey, ironTest: ironPhoto };
    if (!AI[op]) throw Object.assign(new Error(`Opération inconnue : ${op}`), { httpStatus: 404 });
    return AI[op](...(body.args || []));
  }],
];

async function withFooter(req) {
  const draft = await draftListing(req);
  const { listingFooter } = await getSettings();
  if (listingFooter?.trim()) draft.description = `${draft.description.trim()}

${listingFooter.trim()}`;
  return draft;
}

// ---------- Version web du tableau de bord (/app) ----------
// Pages et fichiers publics (ils ne contiennent aucune donnée) ; les données passent par l'API, avec le jeton.
const WEB_CSP =
  "default-src 'self'; img-src 'self' https: data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
function serveWeb(res, pathname) {
  const file = pathname.replace(/^\/app\/?/, "") || "dashboard.html";
  const asset = WEB_ASSETS[file];
  if (!asset) return false;
  res.writeHead(200, {
    "content-type": asset[0],
    "cache-control": file === "dashboard.html" ? "no-store" : "no-cache",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    ...(file === "dashboard.html" ? { "content-security-policy": WEB_CSP, "x-frame-options": "DENY" } : {}),
  });
  res.end(Buffer.from(asset[1], "base64"));
  return true;
}

function send(res, status, payload) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "authorization, content-type",
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  });
  res.end(JSON.stringify(payload));
}

function authorized(req) {
  const given = Buffer.from(req.headers.authorization?.replace(/^Bearer /, "") || "");
  const expected = Buffer.from(TOKEN);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const server = http.createServer(async (req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization, content-type",
      "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    });
    return res.end();
  }
  const url = new URL(req.url, "http://localhost");
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/app")) {
    res.writeHead(302, { location: "/app/" });
    return res.end();
  }
  if (req.method === "GET" && url.pathname.startsWith("/app/") && serveWeb(res, url.pathname)) return;
  if (req.method === "GET" && /^\/depot\/?$/.test(url.pathname)) {
    res.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'self'; img-src 'self' blob: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'",
    });
    return res.end(DEPOT_PAGE);
  }
  const route = routes.find(([m, re]) => m === req.method && re.test(url.pathname));
  if (!route) return send(res, 404, { error: "Route inconnue" });
  const [, re, handler, opts = {}] = route;
  if (!opts.public && !authorized(req) && !(opts.depot && depot.depotAuthorized(req, TOKEN))) return send(res, 401, { error: "Jeton invalide" });

  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      chunks.push(chunk);
      size += chunk.length;
      if (size > 50 * 1024 * 1024) throw Object.assign(new Error("Requête trop volumineuse"), { httpStatus: 413 });
    }
    const buf = Buffer.concat(chunks);
    // Corps binaire (photo du dépôt) ou JSON.
    const body = opts.raw ? buf : buf.length ? JSON.parse(buf.toString("utf8")) : {};
    const params = url.pathname.match(re).slice(1);
    send(res, 200, { ok: true, data: (await handler(params, body, url)) ?? null });
  } catch (e) {
    // Les erreurs Vinted (session expirée, 429…) sont renvoyées telles quelles à l'extension, qui les affiche.
    send(res, e.httpStatus || 200, { ok: false, error: e.message, status: e.status });
  }
});

server.listen(PORT, () => console.log(`Navette Cloud à l'écoute sur le port ${PORT}`));

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    flush();
    process.exit(0);
  });
}
