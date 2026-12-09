// Toutes les données vivent dans chrome.storage.local (permission unlimitedStorage).
// Les données propres à un compte Vinted sont préfixées par son identifiant :
// c'est ce qui permet le multi-comptes (on change de compte en se connectant à un autre sur Vinted).

export async function get(key, fallback) {
  const res = await chrome.storage.local.get(key);
  return res[key] === undefined ? fallback : res[key];
}

export async function set(key, value) {
  await chrome.storage.local.set({ [key]: value });
  return value;
}

export async function update(key, fallback, fn) {
  const next = await fn(await get(key, fallback));
  return set(key, next);
}

export const accKey = (uid, name) => `acc:${uid}:${name}`;

// Toutes les données d'un compte, pour les transférer vers le cloud ou en revenir.
export async function exportAccount(uid) {
  const all = await chrome.storage.local.get(null);
  const prefix = accKey(uid, "");
  return Object.fromEntries(Object.entries(all).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
}

export async function importAccount(uid, data) {
  await chrome.storage.local.set(Object.fromEntries(Object.entries(data).map(([k, v]) => [accKey(uid, k), v])));
}

export async function deleteAccountData(uid) {
  const all = await chrome.storage.local.get(null);
  await chrome.storage.local.remove(Object.keys(all).filter((k) => k.startsWith(accKey(uid, ""))));
}

export const getAcc = (uid, name, fallback) => get(accKey(uid, name), fallback);
export const setAcc = (uid, name, value) => set(accKey(uid, name), value);
export const updateAcc = (uid, name, fallback, fn) => update(accKey(uid, name), fallback, fn);

export const DEFAULT_SETTINGS = {
  domain: "www.vinted.fr",
  currency: "EUR",
  anthropicKey: "",
  anthropicWorkspace: "",
  geminiKey: "", // clé Google pour la retouche des photos (effet repassé)
  capsolverKey: "", // clé API CapSolver (vérifications DataDome)
  capsolverEnabled: false, // résolution automatique des captchas
  photoCacheEnabled: false, // republication : photos déjà envoyées réutilisées au lieu d'être renvoyées
  skuLabelSize: "50x30", // étiquettes SKU de l'étiqueteuse
  skuLabelsAuto: false, // étiquettes imprimées dès que les annonces partent dans la file
  ironMain: false, // photo principale retouchée : plis lissés
  cloudUrl: "",
  cloudToken: "",
  aiModel: "claude-opus-5-5",
  listingFooter: "",
  // Rédaction des annonces : "structured" (lignes à puces, comme les gros vendeurs) ou "sober" (texte court).
  descStyle: "structured",
  // Profils Vinted à imiter (un lien par ligne) et annonces modèles collées à la main (séparées par ---).
  styleProfiles: "",
  styleSamples: "",
  skuPrefix: "DEP",
  delayMin: 5,
  delayMax: 12,
  keepTabPinned: true,
  seller: { name: "", address: "", siret: "", vat: "", email: "", invoicePrefix: "F" },
};

// ---------------- Rythme prudent ----------------
// Après les vérifications anti-robot de Vinted (décembre 2026), toutes les automatisations ralentissent : 7 jours
// très calmes, puis un rythme prudent durable. Ce sont des limites : un réglage plus lent est gardé, un réglage plus
// rapide est ramené à la limite. « min » : au moins cette valeur (délais, âges) ; « max » : au plus (volumes).
const CAUTION_DAYS = 7;
export const CAUTION = {
  warmup: {
    settings: { delayMin: { min: 8 }, delayMax: { min: 20 } },
    repost: { intervalHours: { min: 168 }, perRun: { max: 2 }, runEveryMinutes: { min: 240 }, queueMinutes: { min: 120 } },
    favourites: { delayMinutes: { min: 30 }, maxPerDay: { max: 20 } },
    negotiation: { maxPerDay: { max: 10 } },
    priceDrop: { minAgeDays: { min: 21 }, everyDays: { min: 10 }, percent: { max: 5 }, minPercentOfOriginal: { min: 60 } },
    postSale: { reviewDelayDays: { min: 4 } },
    publish: { intervalMinutes: { min: 40 }, maxPerDay: { max: 5 } },
  },
  steady: {
    settings: { delayMin: { min: 5 }, delayMax: { min: 12 } },
    repost: { intervalHours: { min: 120 }, perRun: { max: 3 }, runEveryMinutes: { min: 180 }, queueMinutes: { min: 120 } },
    favourites: { delayMinutes: { min: 15 }, maxPerDay: { max: 30 } },
    negotiation: { maxPerDay: { max: 20 } },
    priceDrop: { minAgeDays: { min: 14 }, everyDays: { min: 7 }, percent: { max: 5 }, minPercentOfOriginal: { min: 60 } },
    postSale: { reviewDelayDays: { min: 3 } },
    publish: { intervalMinutes: { min: 30 }, maxPerDay: { max: 8 } },
  },
};

/**
 * Phase du rythme prudent : { phase: "warmup" | "steady", since, until, boosted } (démarre au premier appel).
 * « boosted » : retour au rythme très prudent pendant 48 h, après des vérifications Vinted répétées ou à la main.
 */
export async function cautionPhase() {
  let since = await get("cautionSince", 0);
  if (!since) {
    since = Date.now();
    await set("cautionSince", since);
  }
  const boostUntil = await get("cautionBoostUntil", 0);
  if (Date.now() < boostUntil) return { phase: "warmup", since, until: boostUntil, boosted: true };
  const until = since + CAUTION_DAYS * 86400000;
  return { phase: Date.now() < until ? "warmup" : "steady", since, until, boosted: false };
}

/** Rythme très prudent pendant 48 h (on = true), ou retour immédiat au rythme normal (on = false). */
export async function setCautionBoost(on) {
  await set("cautionBoostUntil", on ? Date.now() + 48 * 3600000 : 0);
  return cautionPhase();
}

/** Vérification Vinted : deux en moins de 6 h, et le rythme très prudent revient pour 48 h. */
export async function noteVintedCheck() {
  const now = Date.now();
  const list = (await get("vintedChecks", [])).filter((t) => now - t < 6 * 3600000);
  list.push(now);
  await set("vintedChecks", list);
  if (list.length >= 2 && (await get("cautionBoostUntil", 0)) < now) {
    await set("cautionBoostUntil", now + 48 * 3600000);
    return true;
  }
  return false;
}

function clampSection(section, limits = {}) {
  const out = { ...section };
  for (const [k, { min, max }] of Object.entries(limits)) {
    const v = Number(out[k]);
    if (!Number.isFinite(v)) continue;
    if (min !== undefined && v < min) out[k] = min;
    if (max !== undefined && v > max) out[k] = max;
  }
  return out;
}

export async function getSettings() {
  const s = await get("settings", {});
  const merged = { ...DEFAULT_SETTINGS, ...s, seller: { ...DEFAULT_SETTINGS.seller, ...(s.seller || {}) } };
  const { phase } = await cautionPhase();
  const clamped = clampSection(merged, CAUTION[phase].settings);
  if (clamped.delayMax < clamped.delayMin) clamped.delayMax = clamped.delayMin;
  return clamped;
}

// Configuration par défaut de chaque automatisation, par compte.
export const DEFAULT_CONFIG = {
  repost: {
    enabled: false,
    intervalHours: 120, // âge minimal d'une annonce avant republication
    perRun: 3, // nombre d'annonces republiées par passage
    runEveryMinutes: 180,
    excludedIds: [], // seules les annonces sans favori ni conversation sont republiées
    rewrite: false, // titre et description réécrits par l'IA à chaque republication
    queueMinutes: 90, // délai moyen entre deux republications de la file (varié au hasard)
    foldedFirst: true, // pull, t-shirt… : photo du vêtement plié en premier
  },
  favourites: {
    enabled: false,
    delayMinutes: 15, // attendre X min après le favori avant d'écrire
    sendOffer: true,
    discountPercent: 10,
    minPrice: 0, // ne jamais proposer sous ce prix
    minItemPrice: 0, // condition : seulement les articles au-dessus de ce prix
    maxPerDay: 30,
    abTest: false,
    variants: [
      {
        id: "A",
        text: "{Bonjour|Hello|Coucou} {prenom} ! J'ai vu que {article} vous plaisait 😊 Je vous propose {prix_offre} € au lieu de {prix} €, l'offre est valable 24h !",
      },
      {
        id: "B",
        text: "Salut {prenom}, merci pour le favori sur {article} ! Je peux vous le faire à {prix_offre} € si ça vous intéresse 🙂",
      },
    ],
  },
  autoReply: {
    enabled: false,
    onlyWhenAway: false,
    rules: [
      { keywords: ["dispo", "disponible", "toujours là"], reply: "Bonjour ! Oui l'article est toujours disponible 😊" },
      { keywords: ["envoi", "expédi", "délai"], reply: "J'expédie sous 24 à 48h après l'achat 📦" },
    ],
  },
  negotiation: {
    enabled: false,
    tone: "amical et concis",
    defaultMinPercent: 80, // prix plancher par défaut = 80 % du prix affiché
    steps: [95, 90, 85], // paliers successifs de contre-offre, en % du prix affiché
    itemFloors: {}, // { itemId: prixPlancher }
    autoAccept: true,
    maxPerDay: 20,
  },
  postSale: {
    enabled: false,
    thanks: "Merci beaucoup pour votre achat {prenom} ! 🙏 Je prépare votre colis et l'expédie au plus vite.",
    shipped: "Votre colis est en route 🚚 Bonne réception !",
    review:
      "Bonjour {prenom}, j'espère que l'article vous plaît ! Si tout est ok, une petite évaluation m'aiderait beaucoup ⭐ Merci !",
    reviewDelayDays: 3,
  },
  priceDrop: {
    enabled: false,
    everyDays: 7,
    percent: 5,
    minPercentOfOriginal: 70,
    minAgeDays: 14,
    excludedIds: [],
  },
  // File de publication : une annonce toutes les ~intervalMinutes (irrégulier), au plus maxPerDay par jour,
  // entre startHour et endHour, à l'heure du fuseau timeZone.
  publish: { paused: false, intervalMinutes: 30, maxPerDay: 8, startHour: 9, endHour: 21, timeZone: "Europe/Paris" },
  stock: { enabled: false, quantities: {} }, // { itemId: quantité restante après la vente en cours }
  labels: { autoOrder: false },
};

export async function getConfig(uid) {
  const saved = await getAcc(uid, "config", {});
  const caution = await cautionPhase();
  const cfg = {};
  for (const [k, v] of Object.entries(DEFAULT_CONFIG)) cfg[k] = clampSection({ ...v, ...(saved[k] || {}) }, CAUTION[caution.phase][k]);
  cfg.caution = { ...caution, limits: CAUTION[caution.phase] }; // pour l'affichage ; jamais relu depuis la sauvegarde
  return cfg;
}

export async function setConfig(uid, cfg) {
  return setAcc(uid, "config", cfg);
}

const MAX_LOG = 500;

const REPEAT_WINDOW = 30 * 60 * 1000;

// Un même message répété dans la demi-heure n'ajoute pas de ligne : on compte les répétitions.
export async function log(uid, feature, message, level = "info") {
  await updateAcc(uid || "global", "log", [], (logs) => {
    const same = logs.findIndex((l) => l.feature === feature && l.message === message && l.level === level && Date.now() - l.t < REPEAT_WINDOW);
    if (same >= 0) {
      const [entry] = logs.splice(same, 1);
      logs.unshift({ ...entry, t: Date.now(), count: (entry.count || 1) + 1 });
    } else {
      logs.unshift({ t: Date.now(), feature, message, level });
    }
    return logs.slice(0, MAX_LOG);
  });
}

// Erreurs techniques (service worker, tableau de bord) : visibles et copiables dans Diagnostic.
export async function reportError(source, error) {
  const message = String(error?.message || error || "Erreur inconnue").slice(0, 500);
  const stack = String(error?.stack || "").split("\n").slice(0, 4).join("\n");
  await update("errors", [], (list) => {
    const same = list.find((e) => e.source === source && e.message === message);
    if (same) {
      same.count = (same.count || 1) + 1;
      same.t = Date.now();
      return list;
    }
    return [{ t: Date.now(), source, message, stack }, ...list].slice(0, 100);
  });
}

// Compteurs journaliers pour respecter les plafonds (messages/jour, etc.).
export async function bumpDaily(uid, counter, by = 1) {
  const day = new Date().toISOString().slice(0, 10);
  let value = 0;
  await updateAcc(uid, "daily", {}, (d) => {
    if (d.day !== day) d = { day };
    d[counter] = (d[counter] || 0) + by;
    value = d[counter];
    return d;
  });
  return value;
}

export async function getDaily(uid, counter) {
  const d = await getAcc(uid, "daily", {});
  return d.day === new Date().toISOString().slice(0, 10) ? d[counter] || 0 : 0;
}
