// Service worker : coffre de comptes, planification des automatisations, opérations du tableau de bord.
// Un compte tourne soit ici ("sur cet ordinateur"), soit sur le serveur cloud ; dans ce cas,
// chaque opération du tableau de bord est transmise au serveur, qui exécute le même code.
import { get, set, getSettings, log, reportError, exportAccount, importAccount, deleteAccountData } from "./lib/storage.js";
import * as session from "./lib/session.js";
// Vérification Vinted faite par le vendeur dans ce navigateur : reprise par les ops partagées (core/ops.js).
globalThis.navetteAdoptVerification = (uid, force) => session.adoptVerification(uid, force);
import { cloudFetch, cloudOp, cloudConfigured } from "./lib/cloud.js";
import { testKey, draftListing as writeListing, groupPhotos, draftFullListing, orientPhotos, priceListing } from "./lib/ai.js";
import { ironTest } from "./lib/iron.js";
import { tickAccount } from "./core/scheduler.js";
import { accountOps, ACCOUNT_OPS } from "./core/ops.js";

const VINTED_HOSTS = chrome.runtime.getManifest().host_permissions.filter((h) => h.includes("vinted"));

session.watchSetCookies(VINTED_HOSTS);

async function boot() {
  chrome.alarms.create("tick", { periodInMinutes: 1 });
  await session.restoreRules();
  // Premier lancement (ou mise à jour depuis la version mono-compte) : on reprend le compte déjà connecté.
  if (!Object.keys(await session.listAccounts()).length) {
    await session.captureBrowserSession((await getSettings()).domain).catch(() => {});
  }
}
chrome.runtime.onInstalled.addListener(boot);
chrome.runtime.onStartup.addListener(boot);
session.restoreRules();

const isCloud = (acc) => acc?.mode === "cloud";

// Toute erreur non rattrapée est conservée pour la page Diagnostic.
self.addEventListener("unhandledrejection", (e) => reportError("Service worker", e.reason));
self.addEventListener("error", (e) => reportError("Service worker", e.error || e.message));

// Un ajout de compte jamais terminé ne doit pas rester en attente indéfiniment.
const PENDING_TTL = 15 * 60 * 1000;
async function currentPendingAdd() {
  const pending = await get("pendingAdd", null);
  if (pending && Date.now() - pending.at > PENDING_TTL) {
    await set("pendingAdd", null);
    return null;
  }
  return pending;
}

// ---------- Planification des comptes "sur cet ordinateur" ----------

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name !== "tick" || (await get("paused", false))) return;
  // Aucune automatisation sur un compte dont Vinted n'a pas confirmé l'identifiant : un identifiant faux
  // ferait agir Navette sur les annonces d'un autre membre.
  const verified = new Set(await session.verifyAccountIds());
  const accounts = Object.values(await session.listAccounts());
  await Promise.all(
    accounts.filter((a) => !isCloud(a) && a.status !== "expired" && !a.paused && verified.has(String(a.id))).map((a) => tickAccount(a.id)),
  );
});

// ---------- Synchronisation avec le compte connecté dans le navigateur ----------

let cookieTimer = null;

chrome.cookies.onChanged.addListener(({ cookie }) => {
  if (!cookie.domain.includes("vinted")) return;
  clearTimeout(cookieTimer);
  cookieTimer = setTimeout(() => onBrowserSessionChanged(cookie.domain.replace(/^\./, "")), 1500);
});

async function onBrowserSessionChanged(host) {
  const domain = host.startsWith("www.") ? host : `www.${host}`;
  const accounts = await session.listAccounts();
  const pending = await currentPendingAdd();
  // Vinted n'est questionné qu'une fois par jeton d'accès : la réponse est mémorisée.
  const uid = await session.browserUid(domain);
  if (!uid) return;
  // Nouveau compte attendu, ou compte déjà connu dont le navigateur vient de renouveler la session.
  if (pending || accounts[uid] || !Object.keys(accounts).length) {
    // Compte dans le cloud : une connexion faite à la main dans le navigateur est une session distincte de celle du
    // serveur, les deux coexistent sans se gêner. On n'y touche pas, sauf après « Reconnecter » (pendingAdd) :
    // là le serveur reçoit la nouvelle session et on la retire du navigateur, car ce serait alors la même copie.
    if (isCloud(accounts[uid]) && !pending) return;
    const acc = await session.captureBrowserSession(domain);
    if (isCloud(acc)) {
      try {
        await cloudFetch("PATCH", `/accounts/${uid}`, { cookies: acc.cookies, userAgent: navigator.userAgent });
        await session.clearBrowserSession(domain);
        await log(uid, "Cloud", "Session transmise au serveur. Ce compte a été retiré du navigateur pour éviter deux sessions en parallèle.");
      } catch (e) {
        await log(uid, "Cloud", `Session non transmise au serveur : ${e.message}`, "error");
      }
    }
    if (pending) {
      await set("pendingAdd", null);
      await set("activeAccount", acc.id);
      if (!isCloud(acc)) await log(acc.id, "Comptes", `${acc.login} ajouté`);
    }
  }
}

// ---------- Exécution d'une opération sur un compte, ici ou dans le cloud ----------

async function runAccountOp(uid, op, args = []) {
  const acc = await session.getAccount(uid);
  if (isCloud(acc)) return cloudOp(uid, op, args);
  return accountOps(uid)[op](...args);
}

async function activeUid() {
  const uid = await get("activeAccount", null);
  const accounts = await session.listAccounts();
  if (uid && accounts[uid]) return uid;
  const first = Object.keys(accounts)[0];
  if (!first) throw new Error("Aucun compte : ajoutez votre premier compte Vinted.");
  await set("activeAccount", first);
  return first;
}

async function accountSummaries() {
  const accounts = Object.values(await session.listAccounts());
  return Promise.all(
    accounts.map(async (a) => {
      const base = {
        id: a.id,
        login: a.login,
        photo: a.photo,
        domain: a.domain,
        status: a.status,
        paused: !!a.paused,
        rating: a.rating,
        mode: a.mode || "local",
        proxyHost: a.proxyHost || null,
      };
      try {
        return { ...base, ...(await runAccountOp(a.id, "summary")) };
      } catch (e) {
        return { ...base, items: 0, automations: [], monthRevenue: 0, monthSales: 0, unreachable: e.message };
      }
    }),
  );
}

const OPS = {
  async status() {
    const accounts = await accountSummaries();
    const paused = await get("paused", false);
    const pendingAdd = await currentPendingAdd();
    const cloud = await cloudConfigured();
    if (!accounts.length) return { accounts, paused, pendingAdd, cloud, account: null };
    const uid = await activeUid();
    const account = accounts.find((a) => a.id === uid);
    // Serveur injoignable : on affiche quand même la page, avec les réglages par défaut.
    const state = account.unreachable ? await accountOps(uid).state() : await runAccountOp(uid, "state");
    return { accounts, paused, pendingAdd, cloud, account, ...state };
  },
  async setActive(uid) {
    return set("activeAccount", String(uid));
  },
  async setPaused(v) {
    await set("paused", !!v);
    if (await cloudConfigured()) await cloudFetch("PUT", "/paused", { paused: !!v }).catch(() => {});
    return !!v;
  },
  async setAccountPaused(uid, v) {
    const acc = await session.getAccount(uid);
    if (isCloud(acc)) await cloudFetch("PATCH", `/accounts/${uid}`, { paused: !!v });
    return session.patchAccount(uid, { paused: !!v });
  },

  // Ajout : on copie la session éventuellement ouverte, on vide les cookies du navigateur,
  // puis on ouvre la page de connexion. Le nouveau compte est capté dès la connexion.
  async addAccount(domain) {
    domain ||= (await getSettings()).domain;
    try {
      await session.captureBrowserSession(domain);
    } catch {
      /* aucun compte connecté : rien à copier */
    }
    await session.clearBrowserSession(domain);
    await set("pendingAdd", { domain, at: Date.now() });
    await chrome.tabs.create({ url: `https://${domain}/member/signup/select_type?ref_url=%2F`, active: true });
    return true;
  },
  async cancelAdd() {
    return set("pendingAdd", null);
  },
  // Bouton « Je suis connecté » : détection manuelle, avec un message clair en cas d'échec.
  async captureNow(domain) {
    domain ||= (await get("pendingAdd", null))?.domain || (await getSettings()).domain;
    const acc = await session.captureBrowserSession(domain);
    await set("pendingAdd", null);
    await set("activeAccount", acc.id);
    await log(acc.id, "Comptes", `${acc.login} ajouté`);
    return acc;
  },
  async reconnectAccount(uid) {
    const acc = await session.getAccount(uid);
    return OPS.addAccount(acc.domain);
  },
  async removeAccount(uid) {
    const acc = await session.getAccount(uid);
    if (isCloud(acc)) await cloudFetch("DELETE", `/accounts/${uid}`).catch(() => {});
    return session.removeAccount(uid);
  },

  // ---------- Cloud ----------

  // Dépôt de photos depuis le téléphone (page /depot du serveur).
  async depotLink() {
    const { cloudUrl, cloudToken } = await getSettings();
    if (!cloudUrl || !cloudToken) return null;
    // Même dérivation que le serveur : HMAC-SHA256(« navette-depot ») avec le jeton, 40 premiers caractères.
    const enc = new TextEncoder();
    const k = await crypto.subtle.importKey("raw", enc.encode(cloudToken), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode("navette-depot")));
    const key = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
    return `${cloudUrl.replace(/\/$/, "")}/depot#k=${key}`;
  },
  depotBatches: () => cloudFetch("GET", "/depot/batches"),
  depotBatch: (id) => cloudFetch("GET", `/depot/batches/${id}`),
  depotPhoto: (id, n) => cloudFetch("GET", `/depot/batches/${id}/photos/${n}`),
  depotDelete: (id) => cloudFetch("DELETE", `/depot/batches/${id}`),
  async testCloud() {
    return cloudFetch("GET", "/accounts");
  },
  // Envoi d'un compte sur le serveur : session, user-agent du navigateur, proxy, données et réglages.
  async moveToCloud(uid, proxy) {
    const acc = await session.getAccount(uid);
    const data = await exportAccount(uid);
    const res = await cloudFetch("PUT", `/accounts/${uid}`, {
      account: { ...acc, userAgent: navigator.userAgent, proxy: proxy || null },
      data,
      settings: await getSettings(),
    });
    await session.patchAccount(uid, { mode: "cloud", proxyHost: res.proxyHost });
    await deleteAccountData(uid); // le serveur fait foi désormais
    // Le serveur utilise désormais cette session : le navigateur ne doit plus s'en servir en parallèle.
    if (await session.isBrowserAccount(acc)) await session.clearBrowserSession(acc.domain);
    return res;
  },
  // Retour sur cet ordinateur : on récupère les données à jour (et la session renouvelée par le serveur).
  async moveToLocal(uid) {
    const { account, data } = await cloudFetch("POST", `/accounts/${uid}/release`);
    await importAccount(uid, data);
    await session.patchAccount(uid, { mode: "local", proxyHost: null, cookies: account.cookies, status: account.status, csrf: null });
    await log(uid, "Cloud", `${account.login} tourne de nouveau sur cet ordinateur`);
    return true;
  },
  async setProxy(uid, proxy) {
    const res = await cloudFetch("PATCH", `/accounts/${uid}`, { proxy: proxy || null });
    await session.patchAccount(uid, { proxyHost: res.proxyHost });
    return res;
  },
  async checkIp(uid) {
    return cloudFetch("POST", `/accounts/${uid}/ip`);
  },

  // Avec un serveur, ses réglages font foi (ils peuvent avoir été changés depuis la version web) ; l'adresse
  // et le jeton du serveur restent ceux de l'extension.
  async getSettings() {
    const local = await getSettings();
    if (!(await cloudConfigured())) return local;
    const remote = await cloudFetch("GET", "/settings").catch(() => null);
    if (!remote || typeof remote !== "object") return local;
    const merged = { ...local, ...remote, cloudUrl: local.cloudUrl, cloudToken: local.cloudToken };
    await set("settings", merged);
    return merged;
  },
  async saveSettings(s) {
    await set("settings", s);
    // Le serveur a besoin de la clé IA, des délais et des infos de facturation.
    if (s.cloudUrl && s.cloudToken) await cloudFetch("PUT", "/settings", s).catch(() => {});
    return s;
  },
  async draftListing(req) {
    const { listingFooter } = await getSettings();
    const draft = await writeListing(req);
    if (listingFooter?.trim()) draft.description = `${draft.description.trim()}

${listingFooter.trim()}`;
    return draft;
  },
  groupPhotos: (req) => groupPhotos(req),
  orientPhotos: (req) => orientPhotos(req),
  draftFullListing: (req) => draftFullListing(req),
  priceListing: (req) => priceListing(req),
  async testAiKey() {
    return testKey();
  },
  ironTest: (dataUrl) => ironTest(dataUrl),
  async reportError(source, message, stack) {
    return reportError(source, { message, stack });
  },
  async getErrors() {
    return get("errors", []);
  },
  async clearErrors() {
    return set("errors", []);
  },
  async listTemplates() {
    const uid = await get("activeAccount", null);
    return { templates: uid ? await runAccountOp(uid, "getData", ["templates", []]).catch(() => []) : [] };
  },
};

// Toutes les opérations propres à un compte s'appliquent au compte actif, ici ou dans le cloud.
for (const op of ACCOUNT_OPS) {
  OPS[op] ??= async (...args) => runAccountOp(await activeUid(), op, args);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.channel !== "bg") return false;
  const fn = OPS[msg.op];
  if (!fn) {
    sendResponse({ ok: false, error: `Opération inconnue: ${msg.op}` });
    return false;
  }
  Promise.resolve(fn(...(msg.args || [])))
    .then((data) => sendResponse(msg.op === "listTemplates" ? data : { ok: true, data }))
    .catch((e) => sendResponse({ ok: false, error: e.message }));
  return true;
});

// Raccourci clavier : ouvre ou ferme le panneau Navette dans l'onglet Vinted actif, sinon ouvre la pleine page.
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "toggle-panel") return;
  const target = tab ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  const res = target?.id ? await chrome.tabs.sendMessage(target.id, { channel: "overlay", action: "toggle" }).catch(() => null) : null;
  if (!res?.ok) chrome.runtime.openOptionsPage();
});
