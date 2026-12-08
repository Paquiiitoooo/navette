// Sessions Vinted côté serveur : remplace src/lib/session.js (qui dépend des API Chrome) dans le build serveur.
// Chaque compte garde ses cookies, son user-agent (celui du navigateur de l'utilisateur) et, s'il en a un,
// son proxy : toutes ses requêtes vers Vinted sortent par ce proxy, avec une IP qui lui est propre.
import { fetch, ProxyAgent, FormData as UndiciFormData } from "undici";
import { createClient, VintedError } from "../../src/vinted/api.js";
import { get, update, getSettings, log } from "../../src/lib/storage.js";
import { captchaUrlOf, solveDataDome } from "../../src/lib/capsolver.js";

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";

export const listAccounts = () => get("accounts", {});

export async function getAccount(uid) {
  const acc = (await listAccounts())[uid];
  if (!acc) throw new Error(`Compte ${uid} introuvable sur le serveur`);
  return acc;
}

let lock = Promise.resolve();
function updateAccounts(fn) {
  const run = lock.then(() => update("accounts", {}, fn));
  lock = run.catch(() => {});
  return run;
}

export async function patchAccount(uid, patch) {
  let merged;
  let previousProxy;
  await updateAccounts((all) => {
    previousProxy = all[uid]?.proxy;
    merged = { ...(all[uid] || {}), ...(typeof patch === "function" ? patch(all[uid] || {}) : patch) };
    return { ...all, [uid]: merged };
  });
  if (merged.proxy !== previousProxy) agents.delete(String(uid)); // nouveau proxy : nouvelle connexion
  return merged;
}

export async function removeAccount(uid) {
  agents.delete(String(uid));
  clients.delete(String(uid));
  await updateAccounts((all) => {
    delete all[uid];
    return all;
  });
}

// ---------- Proxy ----------

const agents = new Map();

function dispatcherFor(acc) {
  if (!acc.proxy) return undefined;
  if (!agents.has(acc.id)) agents.set(acc.id, new ProxyAgent(acc.proxy));
  return agents.get(acc.id);
}

/** Adresse IP vue de l'extérieur pour ce compte (via son proxy s'il en a un). */
export async function publicIp(uid) {
  const acc = await getAccount(uid);
  const res = await fetch("https://api.ipify.org?format=json", { dispatcher: dispatcherFor(acc) });
  return (await res.json()).ip;
}

// ---------- Requêtes ----------

const cookieHeader = (cookies) => cookies.map((c) => `${c.name}=${c.value}`).join("; ");

async function sessionFetch(uid, path, init = {}) {
  const acc = await getAccount(uid);
  const origin = `https://${acc.domain}`;
  const res = await fetch(path.startsWith("http") ? path : `${origin}${path}`, {
    ...init,
    headers: {
      ...init.headers,
      cookie: cookieHeader(acc.cookies || []),
      origin,
      referer: `${origin}/`,
      "user-agent": acc.userAgent || DEFAULT_UA,
      "accept-language": "fr-FR,fr;q=0.9",
    },
    dispatcher: dispatcherFor(acc),
  });
  // Vinted renouvelle les jetons via Set-Cookie : on garde la session à jour.
  const setCookies = res.headers.getSetCookie?.() || [];
  if (setCookies.length) await mergeCookies(uid, setCookies);
  return res;
}

async function mergeCookies(uid, lines) {
  await patchAccount(uid, (acc) => {
    const jar = new Map((acc.cookies || []).map((c) => [c.name, c]));
    for (const line of lines) {
      const [pair, ...attrs] = line.split(";");
      const i = pair.indexOf("=");
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      const expired = attrs.some((a) => {
        const [k, v] = a.split("=").map((s) => s?.trim());
        return (/^max-age$/i.test(k) && Number(v) <= 0) || (/^expires$/i.test(k) && new Date(v).getTime() < Date.now());
      });
      if (expired) jar.delete(name);
      else jar.set(name, { name, value });
    }
    return { cookies: [...jar.values()], cookiesUpdatedAt: Date.now() };
  });
}

const solving = new Set();
const failedAt = new Map();

async function solveCaptcha(uid, body) {
  const { capsolverKey, capsolverEnabled } = await getSettings();
  const skip = async (why) => {
    await log(uid, "Vérification", `403 sans résolution : ${why}`, "warn");
    return false;
  };
  if (!capsolverEnabled) return skip("résolution désactivée dans les Réglages");
  if (!capsolverKey) return skip("aucune clé CapSolver enregistrée");
  if (solving.has(uid)) return skip("une résolution est déjà en cours pour ce compte");
  const wait = 60000 - (Date.now() - (failedAt.get(uid) || 0));
  if (wait > 0) return skip(`nouvelle tentative possible dans ${Math.ceil(wait / 1000)} s`);
  const url = captchaUrlOf(body);
  if (!url) return skip("aucune URL de vérification dans la réponse");

  solving.add(uid);
  try {
    const acc = await getAccount(uid);
    await log(uid, "Vérification", `proxy=${acc.proxy ? acc.proxy.replace(/:[^:@]+@/, ":***@") : "ABSENT"} / hôte=${acc.proxyHost || "absent"}`, "warn");
    await log(uid, "Vérification", `Résolution CapSolver lancée via ${acc.proxyHost || "sans proxy"} sur ${url.slice(0, 90)}…`);
    const value = await solveDataDome({
      captchaUrl: url,
      websiteUrl: `https://${acc.domain}/`,
      userAgent: acc.userAgent || DEFAULT_UA,
      // Le cookie est lié à l'IP du proxy : il doit être collant.
      proxy: acc.proxy || null,
    });
    await patchAccount(uid, (a) => ({
      cookies: [...(a.cookies || []).filter((c) => c.name !== "datadome"), { name: "datadome", value }],
    }));
    failedAt.delete(uid);
    await log(uid, "Vérification", "Captcha DataDome résolu par CapSolver.");
    return true;
  } catch (e) {
    failedAt.set(uid, Date.now());
    await log(uid, "Vérification", `CapSolver : ${e.message}`, "warn");
    return false;
  } finally {
    solving.delete(uid);
  }
}

async function refreshCsrf(uid) {
  const html = await (await sessionFetch(uid, "/", { headers: { accept: "text/html" } })).text();
  const m = html.match(/CSRF_TOKEN\\?":\\?"([^"\\]+)/) || html.match(/csrf[-_]token"\s+content="([^"]+)"/i);
  await patchAccount(uid, { csrf: m?.[1] || null });
  return m?.[1] || null;
}

// ---------- Renouvellement de la session ----------
// Vinted donne un jeton d'accès (access_token_web) valable quelques heures et un jeton de renouvellement
// (refresh_token_web) valable bien plus longtemps. Le navigateur renouvelle le premier tout seul ; sur le serveur,
// c'est à nous de le faire, sinon la session « expire » au bout de quelques heures alors qu'elle est encore bonne.

const cookieValue = (acc, name) => (acc.cookies || []).find((c) => c.name === name)?.value || null;

/** Date d'expiration (ms) du jeton d'accès, lue dans le JWT ; null si illisible. */
export function accessTokenExpiry(acc) {
  const token = cookieValue(acc, "access_token_web");
  if (!token) return null;
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return payload.exp ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

const refreshing = new Map(); // un seul renouvellement à la fois par compte

/** Renouvelle le jeton d'accès. Renvoie true si Vinted a fourni un nouveau jeton. */
export function refreshSession(uid) {
  uid = String(uid);
  if (!refreshing.has(uid)) {
    refreshing.set(
      uid,
      doRefresh(uid).finally(() => refreshing.delete(uid)),
    );
  }
  return refreshing.get(uid);
}

async function doRefresh(uid) {
  const before = cookieValue(await getAccount(uid), "access_token_web");
  const changed = async () => {
    const acc = await getAccount(uid);
    const now = cookieValue(acc, "access_token_web");
    return !!now && now !== before && (accessTokenExpiry(acc) ?? Infinity) > Date.now();
  };
  // 1. Route utilisée par le site lui-même pour renouveler les jetons.
  try {
    const acc = await getAccount(uid);
    const headers = { accept: "application/json, text/plain, */*", "content-type": "application/json" };
    if (acc.csrf) headers["x-csrf-token"] = acc.csrf;
    await sessionFetch(uid, "/web/api/auth/refresh", { method: "POST", headers, body: "{}" });
    if (await changed()) return true;
  } catch {
    // on tente la page d'accueil
  }
  // 2. Chargement d'une page du site : Vinted y renouvelle aussi les jetons (Set-Cookie).
  try {
    await refreshCsrf(uid);
    if (await changed()) return true;
  } catch {
    // échec réseau
  }
  return false;
}

// Renouvelle par avance un jeton qui expire dans moins de 10 minutes.
export async function ensureFresh(uid) {
  const exp = accessTokenExpiry(await getAccount(uid));
  if (exp && exp - Date.now() < 10 * 60000) await refreshSession(uid);
}

async function request(uid, method, path, body, retry = true) {
  if (retry) await ensureFresh(uid).catch(() => {});
  const acc = await getAccount(uid);
  const headers = { accept: "application/json, text/plain, */*" };
  const csrf = acc.csrf ?? (method !== "GET" ? await refreshCsrf(uid) : null);
  if (csrf) headers["x-csrf-token"] = csrf;
  const anon = acc.cookies?.find((c) => c.name === "anon_id")?.value;
  if (anon) headers["x-anon-id"] = decodeURIComponent(anon);

  let payload;
  if (body instanceof FormData) {
    // FormData de Node et d'undici sont compatibles, mais on passe par celle d'undici pour son fetch.
    payload = new UndiciFormData();
    for (const [k, v] of body.entries()) payload.append(k, v);
  } else if (body !== undefined) {
    headers["content-type"] = "application/json";
    payload = JSON.stringify(body);
  }

  // Les routes « /web/… » sont celles du site lui-même (hors /api/v2), utilisées par certaines pages récentes.
  const res = await sessionFetch(uid, path.startsWith("/web/") ? path : `/api/v2${path}`, { method, headers, body: payload });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = text;
  }
  if (res.status === 401 || res.status === 403) {
    if (retry) {
      if (res.status === 403) await log(uid, "Vérification", `Vinted a répondu 403 sur ${path}.`, "warn");
      if (res.status === 403 && (await solveCaptcha(uid, data))) {
        return request(uid, method, path, body, false);
      }
      if (res.status === 401) await refreshSession(uid);
      await refreshCsrf(uid).catch(() => {});
      return request(uid, method, path, body, false);
    }
    if (res.status === 401) {
      await patchAccount(uid, { status: "expired" });
      throw new VintedError(401, `La session de ${acc.login || uid} a expiré : reconnectez ce compte.`, path);
    }
  } else if (res.ok && acc.status !== "ok") {
    await patchAccount(uid, { status: "ok" });
  }
  if (!res.ok) throw new VintedError(res.status, data, path);
  return data;
}

// Fichier (bordereau PDF). Les cookies Vinted ne partent que vers Vinted, jamais vers le site d'un transporteur.
async function download(uid, url) {
  const acc = await getAccount(uid);
  const host = new URL(url, `https://${acc.domain}`).hostname;
  const res = /(^|\.)vinted\.[a-z.]+$/.test(host)
    ? await sessionFetch(uid, url, { headers: { accept: "application/pdf,*/*" } })
    : await fetch(url, { dispatcher: dispatcherFor(acc), headers: { "user-agent": acc.userAgent || DEFAULT_UA } });
  const buf = Buffer.from(await res.arrayBuffer());
  if (!res.ok) throw new VintedError(res.status, buf.toString("utf8", 0, 300), url);
  return { status: res.status, contentType: res.headers.get("content-type") || "", base64: buf.toString("base64") };
}

// Langue des réponses de la passerelle (statuts des commandes…), d'après le site du compte.
const LANGS = { fr: "fr-FR,fr", be: "fr-BE,fr", lu: "fr-LU,fr", es: "es-ES,es", it: "it-IT,it", de: "de-DE,de", at: "de-AT,de", nl: "nl-NL,nl", pt: "pt-PT,pt", pl: "pl-PL,pl", cz: "cs-CZ,cs", lt: "lt-LT,lt" };
const langOf = (domain = "") => LANGS[String(domain).split(".").pop()] || "en";

// Service de suggestions du formulaire de mise en ligne (prix, articles vendus), hébergé sur api.<domaine>.
// Passerelle api.<domaine> du site (messagerie, suggestions du formulaire…), avec la session et le proxy du compte.
async function gateway(uid, method, path, body) {
  const acc = await getAccount(uid);
  const base = acc.domain.replace(/^www\./, "");
  const res = await sessionFetch(uid, `https://api.${base}${path}`, {
    method,
    headers: { "content-type": "application/json", accept: "application/json", "accept-language": langOf(acc.domain), platform: "web", "x-next-app": "marketplace-web" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  if (!res.ok) throw new VintedError(res.status, text.slice(0, 200), path);
  return text ? JSON.parse(text) : {};
}

const suggestions = (uid, path, body) => gateway(uid, "POST", `/upload-form-suggestions${path}`, body);

// Page HTML du site (la recherche n'existe plus qu'en page web), avec la session et le proxy du compte.
async function page(uid, path) {
  const res = await sessionFetch(uid, path, { headers: { accept: "text/html,application/xhtml+xml" } });
  const text = await res.text();
  if (!res.ok) throw new VintedError(res.status, text.slice(0, 200), path);
  return text;
}

const clients = new Map();

export function client(uid) {
  uid = String(uid);
  if (!clients.has(uid)) clients.set(uid, createClient({ uid, request: (m, p, b) => request(uid, m, p, b), download: (url) => download(uid, url), page: (p) => page(uid, p), suggestions: (p, b) => suggestions(uid, p, b), gateway: (m, p, b) => gateway(uid, m, p, b) }));
  return clients.get(uid);
}
