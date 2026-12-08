// Multi-comptes : un coffre de sessions Vinted, une par compte.
//
// Principe :
// - quand un compte est connecté dans le navigateur, on copie ses cookies Vinted dans le coffre ;
// - pour ajouter un autre compte, on vide les cookies Vinted du navigateur (sans se déconnecter,
//   ce qui invaliderait la session copiée) et on laisse l'utilisateur se connecter au suivant ;
// - les requêtes API partent du service worker avec `credentials: "omit"` et un marqueur `__vx=<uid>_`
//   dans l'URL ; une règle declarativeNetRequest propre à chaque compte y injecte ses cookies.
//   Le navigateur et ses onglets ne sont jamais touchés, et plusieurs comptes peuvent travailler en même temps.
// - les cookies renouvelés par Vinted (Set-Cookie) sont relus via webRequest et remis dans le coffre.
import { get, set, update, getAcc, setAcc, deleteAccountData, getSettings, log } from "./storage.js";
import { createClient, VintedError } from "../vinted/api.js";
import { tabFetch } from "./tab-bridge.js";
import { captchaUrlOf, solveDataDome } from "./capsolver.js";

const MARK = "__vx";
const RESOURCE_TYPES = ["xmlhttprequest", "other"];

export const baseDomain = (host) => host.replace(/^www\./, "");

export async function listAccounts() {
  return get("accounts", {});
}

export async function getAccount(uid) {
  const acc = (await listAccounts())[uid];
  if (!acc) throw new Error(`Compte ${uid} introuvable`);
  return acc;
}

// Les écritures du coffre sont sérialisées : un renouvellement de cookies et une mise à jour
// du profil peuvent arriver en même temps, et aucune ne doit écraser l'autre.
let accountsLock = Promise.resolve();
function updateAccounts(fn) {
  const run = accountsLock.then(() => update("accounts", {}, fn));
  accountsLock = run.catch(() => {});
  return run;
}

export async function patchAccount(uid, patch) {
  let merged;
  await updateAccounts((all) => {
    merged = { ...(all[uid] || {}), ...(typeof patch === "function" ? patch(all[uid] || {}) : patch) };
    return { ...all, [uid]: merged };
  });
  await installRule(merged);
  return merged;
}

export async function removeAccount(uid) {
  const acc = (await listAccounts())[uid];
  if (acc) await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: [ruleIdFor(uid)] });
  await updateAccounts((all) => {
    delete all[uid];
    return all;
  });
  if ((await get("activeAccount", null)) === String(uid)) {
    await set("activeAccount", Object.keys(await listAccounts())[0] || null);
  }
}

// ---------- Règles d'injection des cookies ----------

const cookieHeader = (cookies) => cookies.map((c) => `${c.name}=${c.value}`).join("; ");

// Un identifiant de règle stable par compte, dérivé de l'id Vinted (entier positif sur 31 bits).
const ruleIdFor = (uid) => (Number(uid) % 2_000_000_000) + 1;

async function installRule(acc) {
  acc.ruleId = ruleIdFor(acc.id);
  const origin = `https://${acc.domain}`;
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [acc.ruleId],
    addRules: [
      {
        id: acc.ruleId,
        priority: 1,
        action: {
          type: "modifyHeaders",
          requestHeaders: [
            { header: "cookie", operation: "set", value: cookieHeader(acc.cookies) },
            { header: "origin", operation: "set", value: origin },
            { header: "referer", operation: "set", value: `${origin}/` },
          ],
        },
        condition: {
          urlFilter: `${MARK}=${acc.id}_`,
          requestDomains: [baseDomain(acc.domain)],
          tabIds: [chrome.tabs.TAB_ID_NONE],
          resourceTypes: RESOURCE_TYPES,
        },
      },
    ],
  });
}

// Les règles de session disparaissent au redémarrage du navigateur : on les réinstalle.
export async function restoreRules() {
  const existing = new Set((await chrome.declarativeNetRequest.getSessionRules()).map((r) => r.id));
  for (const acc of Object.values(await listAccounts())) {
    if (!existing.has(ruleIdFor(acc.id))) await installRule(acc);
  }
}

// ---------- Renouvellement des cookies ----------

function parseSetCookie(line) {
  const [pair, ...attrs] = line.split(";");
  const i = pair.indexOf("=");
  const c = { name: pair.slice(0, i).trim(), value: pair.slice(i + 1).trim() };
  for (const a of attrs) {
    const [k, v] = a.split("=").map((s) => s?.trim());
    if (/^max-age$/i.test(k) && Number(v) <= 0) c.deleted = true;
    if (/^expires$/i.test(k) && new Date(v).getTime() < Date.now()) c.deleted = true;
  }
  return c;
}

const pendingCookies = new Map();

export function watchSetCookies(hostPatterns) {
  chrome.webRequest.onHeadersReceived.addListener(
    (details) => {
      const m = details.url.match(new RegExp(`[?&]${MARK}=(\\d+)_`));
      if (!m) return;
      const lines = (details.responseHeaders || []).filter((h) => h.name.toLowerCase() === "set-cookie").map((h) => h.value);
      if (!lines.length) return;
      const uid = m[1];
      pendingCookies.set(uid, [...(pendingCookies.get(uid) || []), ...lines.flatMap((v) => v.split("\n")).map(parseSetCookie)]);
      flushCookies(uid);
    },
    { urls: hostPatterns, tabId: chrome.tabs.TAB_ID_NONE },
    ["responseHeaders", "extraHeaders"],
  );
}

async function flushCookies(uid) {
  const updates = pendingCookies.get(uid);
  pendingCookies.delete(uid);
  if (!updates?.length) return;
  if (!(await listAccounts())[uid]) return;
  await patchAccount(uid, (acc) => {
    const jar = new Map((acc.cookies || []).map((c) => [c.name, c]));
    for (const c of updates) {
      if (c.deleted) jar.delete(c.name);
      else jar.set(c.name, { name: c.name, value: c.value });
    }
    return { cookies: [...jar.values()], cookiesUpdatedAt: Date.now() };
  });
}

// ---------- Requêtes ----------

function markUrl(acc, path) {
  const url = new URL(path.startsWith("http") ? path : `https://${acc.domain}${path}`);
  url.searchParams.set(MARK, `${acc.id}_`);
  return url.toString();
}

// ---------- Quel compte est connecté dans le navigateur ? ----------

const isToken = (c) => /access_token/i.test(c.name);

// Onglet injoignable : on ne repose pas la question à chaque requête (chaque essai attend l'onglet ~12 s).
const RETRY_AFTER = 2 * 60 * 1000;
const failedChecks = new Map();

/**
 * Identifiant du compte connecté dans le navigateur, ou null. Seul Vinted fait foi (/users/current, depuis
 * l'onglet), une fois par jeton d'accès. Le cookie v_uid n'est pas fiable : il peut désigner un autre membre,
 * et un compte a déjà été enregistré ainsi sous l'identifiant d'un inconnu.
 */
export async function browserUid(domain) {
  const token = (await browserCookies(domain)).find(isToken);
  if (!token) return null;
  const cacheKey = `uidFor:${token.value.slice(-40)}`;
  const cached = (await chrome.storage.session.get(cacheKey))[cacheKey];
  if (cached) return cached;
  if (Date.now() - (failedChecks.get(cacheKey) || 0) < RETRY_AFTER) return null;
  try {
    const res = await tabFetch(domain, "/api/v2/users/current", { headers: { Accept: "application/json" } });
    const id = res.ok ? JSON.parse(await res.text())?.user?.id : null;
    if (!id) throw new Error("pas d'identifiant");
    await chrome.storage.session.set({ [cacheKey]: String(id) });
    return String(id);
  } catch {
    failedChecks.set(cacheKey, Date.now());
    return null;
  }
}

export async function isBrowserAccount(acc) {
  return (await browserUid(acc.domain)) === String(acc.id);
}

// Cookie de validation anti-robot (DataDome) : quand le vendeur fait une vérification Vinted dans ce navigateur,
// le nouveau cookie est posé dans Chrome, pas dans la copie de session du coffre. On le reprend du navigateur pour
// que la vérification faite par le vendeur vaille aussi pour les envois de Navette (même appareil, même connexion).
const DD = "datadome";
const solving = new Set();
const failedAt = new Map();

async function setBrowserCookie(domain, name, value) {
  const host = baseDomain(domain);
  await chrome.cookies
    .set({
      url: `https://${host}/`,
      name,
      value,
      domain: `.${host}`,
      path: "/",
      secure: true,
      sameSite: "lax",
      expirationDate: Math.floor(Date.now() / 1000) + 86400,
    })
    .catch(() => {});
}

// Tente de résoudre un 403 DataDome. true si un cookie neuf a été posé et que l'appel peut être rejoué.
async function solveCaptcha(uid, acc, body) {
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
  const proxy = acc.proxy || null;
  if (!proxy) return skip("aucun proxy sur ce compte (CapSolver l'exige pour DataDome)");

  solving.add(uid);
  const browser = await isBrowserAccount(acc).catch(() => false);
  await log(uid, "Vérification", `Résolution CapSolver lancée via ${acc.proxyHost || "proxy du compte"} sur ${url.slice(0, 90)}…`);
  try {
    const value = await solveDataDome({
      captchaUrl: url,
      websiteUrl: `https://${acc.domain}/`,
      userAgent: browser ? navigator.userAgent : acc.userAgent || navigator.userAgent,
      proxy,
    });
    await patchAccount(uid, (a) => ({
      cookies: [...(a.cookies || []).filter((c) => c.name !== DD), { name: DD, value }],
    }));
    // Compte du navigateur : le cookie doit aussi exister dans Chrome, sinon l'onglet reste défié.
    if (browser) await setBrowserCookie(acc.domain, DD, value);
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

let ddCheckedAt = 0;
export async function adoptVerification(uid, force = false) {
  if (!force && Date.now() - ddCheckedAt < 60000) return false;
  ddCheckedAt = Date.now();
  const acc = await getAccount(uid).catch(() => null);
  if (!acc) return false;
  const fresh = (await browserCookies(acc.domain)).find((c) => c.name === DD);
  const current = (acc.cookies || []).find((c) => c.name === DD);
  if (!fresh || fresh.value === current?.value) return false;
  await patchAccount(uid, (a) => ({ cookies: [...(a.cookies || []).filter((c) => c.name !== DD), { name: DD, value: fresh.value }] }));
  return true;
}

export async function sessionFetch(uid, path, init = {}) {
  await adoptVerification(uid).catch(() => {});
  const acc = await getAccount(uid);
  // Compte connecté dans le navigateur : ses requêtes passent par un onglet Vinted, avec la session du navigateur.
  // Utiliser la copie du coffre en parallèle créerait deux sessions concurrentes qui se déconnectent l'une l'autre.
  if (await isBrowserAccount(acc)) return tabFetch(acc.domain, path, init);
  return fetch(markUrl(acc, path), { ...init, credentials: "omit", cache: "no-store" });
}

// Le jeton CSRF est servi dans le HTML de la page d'accueil, propre à chaque session.
// Charger cette page permet aussi à Vinted de renouveler les jetons d'accès (Set-Cookie).
async function refreshCsrf(uid) {
  const html = await (await sessionFetch(uid, "/", { headers: { Accept: "text/html" } })).text();
  const m = html.match(/CSRF_TOKEN\\?":\\?"([^"\\]+)/) || html.match(/csrf[-_]token"\s+content="([^"]+)"/i);
  await updateAccounts((all) => {
    if (all[uid]) all[uid].csrf = m?.[1] || null;
    return all;
  });
  return m?.[1] || null;
}

async function request(uid, method, path, body, retry = true) {
  const acc = await getAccount(uid);
  const headers = { Accept: "application/json, text/plain, */*" };
  const csrf = acc.csrf ?? (method !== "GET" ? await refreshCsrf(uid) : null);
  if (csrf) headers["X-CSRF-Token"] = csrf;
  const anon = acc.cookies.find((c) => c.name === "anon_id")?.value;
  if (anon) headers["X-Anon-Id"] = decodeURIComponent(anon);

  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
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
      if (res.status === 403 && (await solveCaptcha(uid, acc, data))) {
        return request(uid, method, path, body, false);
      }
      await refreshCsrf(uid);
      return request(uid, method, path, body, false);
    }
    if (res.status === 401) {
      await setStatus(uid, "expired");
      throw new VintedError(401, `La session de ${acc.login || uid} a expiré : reconnectez ce compte.`, path);
    }
  } else if (res.ok && acc.status !== "ok") {
    await setStatus(uid, "ok");
  }
  if (!res.ok) throw new VintedError(res.status, data, path);
  return data;
}

async function setStatus(uid, status) {
  await updateAccounts((all) => {
    if (all[uid]) all[uid].status = status;
    return all;
  });
}

// Fichier (bordereau PDF). Compte connecté dans le navigateur : null, le navigateur le télécharge lui-même.
// Sinon, la session du coffre n'est ajoutée qu'aux adresses Vinted.
async function download(uid, url) {
  const acc = await getAccount(uid);
  if (await isBrowserAccount(acc)) return null;
  const host = new URL(url, `https://${acc.domain}`).hostname;
  const res = /(^|\.)vinted\.[a-z.]+$/.test(host)
    ? await fetch(markUrl(acc, url), { credentials: "omit", cache: "no-store" })
    : await fetch(url, { credentials: "omit" });
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (!res.ok) throw new VintedError(res.status, "", url);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { status: res.status, contentType: res.headers.get("content-type") || "", base64: btoa(bin) };
}

// Langue des réponses de la passerelle (statuts des commandes…), d'après le site du compte.
const LANGS = { fr: "fr-FR,fr", be: "fr-BE,fr", lu: "fr-LU,fr", es: "es-ES,es", it: "it-IT,it", de: "de-DE,de", at: "de-AT,de", nl: "nl-NL,nl", pt: "pt-PT,pt", pl: "pl-PL,pl", cz: "cs-CZ,cs", lt: "lt-LT,lt" };
const langOf = (domain = "") => LANGS[String(domain).split(".").pop()] || "en";

// Service de suggestions du formulaire de mise en ligne (prix, articles vendus), hébergé sur api.<domaine>.
// Passerelle api.<domaine> du site (messagerie, suggestions du formulaire…), avec les cookies du compte.
async function gateway(uid, method, path, body, retry = true) {
  const acc = await getAccount(uid);
  const url = `https://api.${baseDomain(acc.domain)}${path}`;
  const init = { method, headers: { "content-type": "application/json", accept: "application/json", "accept-language": langOf(acc.domain), platform: "web", "x-next-app": "marketplace-web" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) };
  const res = (await isBrowserAccount(acc)) ? await fetch(url, { ...init, credentials: "include" }) : await fetch(markUrl(acc, url), { ...init, credentials: "omit" });
  const text = await res.text();
  if (!res.ok) {
    if (res.status === 403 && retry) {
      await log(uid, "Vérification", `Vinted a répondu 403 sur ${path}.`, "warn");
      if (await solveCaptcha(uid, acc, text)) return gateway(uid, method, path, body, false);
    }
    throw new VintedError(res.status, text.slice(0, 200), path);
  }
  return text ? JSON.parse(text) : {};
}

const suggestions = (uid, path, body) => gateway(uid, "POST", `/upload-form-suggestions${path}`, body);

// Page HTML du site (la recherche n'existe plus qu'en page web). Compte du navigateur : cookies du navigateur.
async function page(uid, path) {
  const acc = await getAccount(uid);
  const res = (await isBrowserAccount(acc))
    ? await fetch(`https://${acc.domain}${path}`, { credentials: "include", headers: { accept: "text/html" } })
    : await fetch(markUrl(acc, path), { credentials: "omit", cache: "no-store", headers: { accept: "text/html" } });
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

// ---------- Ajout de comptes ----------

async function browserCookies(domain) {
  return chrome.cookies.getAll({ domain: baseDomain(domain) });
}

/**
 * Copie la session actuellement connectée dans le navigateur. Le profil (pseudo, photo, note) n'est
 * demandé à Vinted que pour un nouveau compte : pas d'appel réseau à chaque changement de cookie.
 */
export async function captureBrowserSession(domain, { refreshProfile = false } = {}) {
  // Un même cookie peut exister sur .vinted.fr et sur www.vinted.fr : on garde le plus spécifique
  // (celui que le site pose lors des renouvellements), sinon la copie enverrait deux valeurs.
  const byName = new Map();
  for (const c of await browserCookies(domain)) {
    if (!byName.has(c.name) || c.hostOnly) byName.set(c.name, { name: c.name, value: c.value });
  }
  const cookies = [...byName.values()];
  const uid = await browserUid(domain);
  if (!uid) {
    const names = cookies.map((c) => c.name).join(", ") || "aucun";
    throw new Error(`Aucun compte connecté détecté sur ${domain}. Cookies Vinted présents : ${names}.`);
  }
  // L'ancienne détection enregistrait ce compte sous la valeur du cookie v_uid : on reprend cette entrée.
  const vuid = cookies.find((c) => c.name === "v_uid")?.value;
  const accounts = await listAccounts();
  if (vuid && vuid !== uid && accounts[vuid] && !accounts[vuid].verifiedAt && accounts[vuid].mode !== "cloud") {
    await rekeyAccount(vuid, uid);
  }
  const known = !!(await listAccounts())[uid]?.login;
  const acc = await patchAccount(uid, (prev) => ({
    id: uid,
    domain,
    cookies,
    status: "ok",
    csrf: null,
    addedAt: prev.addedAt || Date.now(),
    verifiedAt: Date.now(),
  }));
  if (known && !refreshProfile) return acc;
  return fetchProfile(uid);
}

async function fetchProfile(uid) {
  let acc;
  try {
    const user = await client(uid).getUser(uid);
    acc = await patchAccount(uid, {
      login: user.login,
      photo: user.photo?.thumbnails?.find((t) => t.type === "thumb100")?.url || user.photo?.url || null,
      itemCount: user.item_count,
      rating: user.feedback_reputation,
    });
  } catch {
    acc = await patchAccount(uid, (prev) => ({ login: prev.login || `Compte ${uid}` }));
  }
  if (!(await get("activeAccount", null))) await set("activeAccount", uid);
  return acc;
}

// ---------- Comptes enregistrés sous un mauvais identifiant ----------

/**
 * Déplace un compte de oldId (identifiant d'un autre membre) vers newId (le vrai). Seuls les réglages
 * suivent : annonces, sauvegardes, publications programmées, etc. venaient de la garde-robe de l'autre membre.
 */
async function rekeyAccount(oldId, newId) {
  const all = await listAccounts();
  const old = all[oldId];
  const wasActive = (await get("activeAccount", null)) === String(oldId);
  if (!all[newId]) {
    await patchAccount(newId, { ...old, id: newId, login: null, photo: null, itemCount: null, rating: null, csrf: null });
    const config = await getAcc(oldId, "config", null);
    if (config) await setAcc(newId, "config", config);
  }
  await removeAccount(oldId);
  await deleteAccountData(oldId);
  if (wasActive) await set("activeAccount", String(newId));
  await fetchProfile(newId);
  await log(
    newId,
    "Comptes",
    `Identifiant corrigé : ce compte était enregistré sous ${oldId}, qui appartient à un autre membre Vinted. ` +
      "Les annonces et données affichées sous cet identifiant ont été effacées ; vos réglages sont conservés.",
  );
}

/**
 * Vérifie auprès de Vinted (/users/current, avec la session du compte) l'identifiant des comptes
 * "sur cet ordinateur" qui ne l'ont jamais été, et corrige ceux qui sont faux.
 * Renvoie les identifiants vérifiés.
 */
export async function verifyAccountIds() {
  const verified = [];
  for (const acc of Object.values(await listAccounts())) {
    if (acc.verifiedAt) {
      verified.push(String(acc.id));
      continue;
    }
    if (acc.mode === "cloud" || acc.status === "expired") continue;
    let realId;
    try {
      realId = String((await request(acc.id, "GET", "/users/current", undefined, false))?.user?.id || "");
    } catch {
      continue; // session expirée ou Vinted injoignable : on réessaiera, le compte reste à l'arrêt
    }
    if (!realId) continue;
    if (realId !== String(acc.id)) await rekeyAccount(acc.id, realId);
    await patchAccount(realId, { verifiedAt: Date.now() });
    verified.push(realId);
  }
  return verified;
}

/**
 * Prépare l'ajout d'un compte : retire les cookies Vinted du navigateur pour pouvoir se connecter
 * à un autre compte, sans passer par "Se déconnecter" (qui invaliderait la session copiée).
 */
// On garde les cookies d'appareil (anti-robot, visiteur) : les effacer déclenche des vérifications à la connexion.
const DEVICE_COOKIES = new Set(["datadome", "anon_id"]);

export async function clearBrowserSession(domain) {
  for (const c of await browserCookies(domain)) {
    if (DEVICE_COOKIES.has(c.name)) continue;
    const host = c.domain.replace(/^\./, "");
    await chrome.cookies.remove({ url: `https://${host}${c.path}`, name: c.name, storeId: c.storeId });
  }
}
