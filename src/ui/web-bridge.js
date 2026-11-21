// Version web du tableau de bord (servie par le serveur Navette sur /app) : les opérations que l'extension confie à
// son service worker sont envoyées ici directement à l'API du serveur. Seuls les comptes qui tournent sur le
// serveur sont visibles. Connecter un compte Vinted reste le rôle de l'extension (elle seule lit la session).
export const IS_WEB = typeof chrome === "undefined" || !globalThis.chrome?.runtime?.id;

const TOKEN_KEY = "navette.token";
const ACTIVE_KEY = "navette.activeAccount";

const store = {
  get: (k) => {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {
      // stockage indisponible : la session ne sera pas mémorisée
    }
  },
};

// ---------- Connexion ----------

let loginPromise = null;

function askToken(message) {
  loginPromise ??= new Promise((resolve) => {
    const wrap = document.createElement("div");
    wrap.className = "web-login";
    wrap.innerHTML = `<form class="panel pad">
        <div class="brand-line"><img src="icons/48.png" alt="" width="32" height="32"/><b>Navette</b></div>
        <h1>Connexion</h1>
        <p class="muted">Entrez le jeton d'accès de votre serveur (la valeur de CLOUD_TOKEN). Il reste dans ce navigateur.</p>
        ${message ? `<p class="bad-text">${message}</p>` : ""}
        <input type="password" name="token" autocomplete="current-password" placeholder="Jeton d'accès" required/>
        <button class="btn primary" type="submit">Se connecter</button>
      </form>`;
    document.body.append(wrap);
    const input = wrap.querySelector("input");
    input.focus();
    wrap.querySelector("form").onsubmit = (e) => {
      e.preventDefault();
      store.set(TOKEN_KEY, input.value.trim());
      wrap.remove();
      loginPromise = null;
      resolve();
    };
  });
  return loginPromise;
}

export function logout() {
  store.set(TOKEN_KEY, null);
  location.reload();
}

async function api(method, path, body) {
  for (;;) {
    const token = store.get(TOKEN_KEY);
    if (!token) {
      await askToken("");
      continue;
    }
    const res = await fetch(path, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) {
      store.set(TOKEN_KEY, null);
      await askToken("Jeton refusé par le serveur.");
      continue;
    }
    const data = await res.json().catch(() => null);
    if (!data) throw new Error(`Réponse illisible du serveur (${res.status}).`);
    if (!data.ok) throw Object.assign(new Error(data.error || `Erreur ${res.status}`), { status: data.status });
    return data.data;
  }
}

// ---------- Comptes ----------

async function accounts() {
  return (await api("GET", "/accounts")).map((a) => ({ ...a, mode: "cloud" }));
}

async function activeUid(list) {
  list ??= await accounts();
  const saved = store.get(ACTIVE_KEY);
  if (saved && list.some((a) => String(a.id) === saved)) return saved;
  if (!list.length) throw new Error("Aucun compte sur le serveur : connectez un compte depuis l'extension, puis envoyez-le dans le cloud.");
  store.set(ACTIVE_KEY, String(list[0].id));
  return String(list[0].id);
}

const accountOp = async (uid, op, args) => api("POST", `/accounts/${uid}/ops/${op}`, { args });

const extensionOnly = (what) => async () => {
  throw new Error(`${what} se fait depuis l'extension Chrome Navette, qui seule peut lire votre session Vinted.`);
};

// Clé du dépôt photo : même dérivation que le serveur (HMAC-SHA256 « navette-depot », 40 premiers caractères).
async function depotLink() {
  const token = store.get(TOKEN_KEY);
  if (!token) return null;
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey("raw", enc.encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode("navette-depot")));
  const key = [...sig].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
  return `${location.origin}/depot#k=${key}`;
}

const OPS = {
  async status() {
    const list = await accounts();
    const paused = await api("GET", "/paused").catch(() => false);
    if (!list.length) return { accounts: [], paused, pendingAdd: null, cloud: true, account: null, web: true };
    const summaries = await Promise.all(
      list.map(async (a) => {
        const base = { id: String(a.id), login: a.login, photo: a.photo, domain: a.domain, status: a.status, paused: !!a.paused, rating: a.rating, mode: "cloud", proxyHost: a.proxyHost || null };
        try {
          return { ...base, ...(await accountOp(a.id, "summary", [])) };
        } catch (e) {
          return { ...base, items: 0, automations: [], monthRevenue: 0, monthSales: 0, unreachable: e.message };
        }
      }),
    );
    const uid = await activeUid(list);
    const account = summaries.find((a) => a.id === uid);
    const state = await accountOp(uid, "state", []);
    return { accounts: summaries, paused, pendingAdd: null, cloud: true, account, web: true, ...state };
  },
  setActive: async (uid) => store.set(ACTIVE_KEY, String(uid)),
  setPaused: async (v) => api("PUT", "/paused", { paused: !!v }),
  setAccountPaused: async (uid, v) => api("PATCH", `/accounts/${uid}`, { paused: !!v }),
  getSettings: async () => (await api("GET", "/settings")) || {},
  saveSettings: async (s) => api("PUT", "/settings", s),
  testCloud: async () => api("GET", "/accounts"),
  checkIp: async (uid) => api("POST", `/accounts/${uid}/ip`),
  setProxy: async (uid, proxy) => api("PATCH", `/accounts/${uid}`, { proxy: proxy || null }),
  removeAccount: async (uid) => api("DELETE", `/accounts/${uid}`),

  // IA : exécutée par le serveur, avec la clé enregistrée dans les réglages.
  draftListing: async (req) => api("POST", "/ai/draftListing", { args: [req] }),
  draftFullListing: async (req) => api("POST", "/ai/draftFullListing", { args: [req] }),
  groupPhotos: async (req) => api("POST", "/ai/groupPhotos", { args: [req] }),
  priceListing: async (req) => api("POST", "/ai/priceListing", { args: [req] }),
  orientPhotos: async (req) => api("POST", "/ai/orientPhotos", { args: [req] }),
  testAiKey: async () => api("POST", "/ai/testKey", { args: [] }),
  ironTest: async (dataUrl) => api("POST", "/ai/ironTest", { args: [dataUrl] }),

  depotLink,
  depotBatches: async () => api("GET", "/depot/batches"),
  depotBatch: async (id) => api("GET", `/depot/batches/${id}`),
  depotPhoto: async (id, n) => api("GET", `/depot/batches/${id}/photos/${n}`),
  depotDelete: async (id) => api("DELETE", `/depot/batches/${id}`),

  getErrors: async () => [],
  clearErrors: async () => [],
  reportError: async () => null,

  addAccount: extensionOnly("L'ajout d'un compte"),
  captureNow: extensionOnly("L'ajout d'un compte"),
  cancelAdd: async () => null,
  reconnectAccount: extensionOnly("La reconnexion d'un compte"),
  moveToCloud: extensionOnly("L'envoi d'un compte dans le cloud"),
  moveToLocal: extensionOnly("Le retour d'un compte sur l'ordinateur"),
};

export async function webOp(op, args) {
  if (OPS[op]) return OPS[op](...args);
  // Toute autre opération concerne le compte actif.
  return accountOp(await activeUid(), op, args);
}
