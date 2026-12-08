// Création d'annonces en lot : listes de référence de Vinted (mises en cache), exemples du style du vendeur,
// et publication d'une annonce préparée par l'IA puis relue par le vendeur.
import { call } from "../lib/vinted.js";
import { getAcc, setAcc, getSettings, log } from "../lib/storage.js";
import { setMeta } from "./items.js";
import * as pace from "./pace.js";

const WEEK = 7 * 86400000;
// v2 : tailles du nouveau formulaire de Vinted (les anciennes en mémoire ne sont plus valables).
const CAT_KEY = "creatorCatalogs2";

// Valeurs utilisées quand Vinted ne renvoie pas ces listes : ce sont les identifiants du formulaire de Vinted.
export const DEFAULT_STATUSES = [
  { id: 6, title: "Neuf avec étiquette" },
  { id: 1, title: "Neuf sans étiquette" },
  { id: 2, title: "Très bon état" },
  { id: 3, title: "Bon état" },
  { id: 4, title: "Satisfaisant" },
];
export const DEFAULT_PACKAGES = [
  { id: 1, title: "Petit" },
  { id: 2, title: "Moyen" },
  { id: 3, title: "Grand" },
];

async function cached(uid, key, maxAge, load) {
  const c = await getAcc(uid, key, null);
  if (c && Date.now() - c.at < maxAge) return c.data;
  const data = await load();
  await setAcc(uid, key, { at: Date.now(), data });
  return data;
}

// Catégories (feuilles), couleurs : communes à tout le formulaire. Les catégories sont indispensables.
export async function reference(uid) {
  const ref = await cached(uid, "creatorRef", WEEK, async () => {
    const catalogs = await call(uid, "catalogs");
    if (!catalogs.length) throw new Error("Vinted n'a renvoyé aucune catégorie.");
    const colors = await call(uid, "colors").catch(() => []);
    return { catalogs, colors };
  });
  // Liste de couleurs gardée vide (chargée pendant une session expirée) : on la recharge, sinon plus aucune
  // annonce ne peut avoir de couleur pendant une semaine.
  if (!ref.colors?.length) {
    ref.colors = await call(uid, "colors").catch(() => []);
    if (ref.colors.length) await setAcc(uid, "creatorRef", { at: Date.now(), data: ref });
  }
  return ref;
}

// Tailles, états et formats de colis d'une catégorie.
export async function catalogDetails(uid, catalogId) {
  const all = await getAcc(uid, CAT_KEY, {});
  const hit = all[catalogId];
  if (hit && Date.now() - hit.at < WEEK && (hit.data.sizes?.length || hit.sizesOk)) return hit.data;
  let sizesError = false;
  const [sz, statuses, packages] = await Promise.all([
    call(uid, "sizes", catalogId).catch(() => ((sizesError = true), { sizes: [] })),
    call(uid, "statuses", catalogId).catch(() => []),
    call(uid, "packageSizes", catalogId).catch(() => []),
  ]);
  const sizes = sz.sizes || [];
  const data = {
    sizes,
    sizeRequired: !!sz.sizeRequired,
    materials: sz.materials || [],
    statuses: statuses.length ? statuses : DEFAULT_STATUSES,
    packages: packages.length ? packages : DEFAULT_PACKAGES,
  };
  // Liste des tailles indisponible : on ne la garde pas en mémoire, et l'annonce le signale (Vinted exige la taille).
  if (sizesError) return { ...data, sizesError: true };
  all[catalogId] = { at: Date.now(), data, sizesOk: true };
  await setAcc(uid, CAT_KEY, all);
  return data;
}

// Annonces semblables en ligne, pour fixer le prix d'après le marché plutôt qu'au jugé. On cherche d'abord au plus
// près (même catégorie et même marque), puis on élargit si trop peu de résultats.
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : 0;
};
const quantile = (xs, q) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0;
};

// Articles semblables vendus récemment (prix réels de vente, d'après Vinted).
export async function soldComparables(uid, q) {
  const items = await call(uid, "soldItems", q).catch(() => []);
  return items.slice(0, 40);
}

export async function comparables(uid, { text, catalogId, brandId }) {
  const q = String(text || "").trim().slice(0, 80);
  if (!q && !brandId) return { items: [], stats: null, query: "" };
  const attempts = [
    { text: q, catalogId, brandId },
    { text: q, catalogId },
    { text: q, brandId },
    { text: q },
  ].filter((a, i, arr) => arr.findIndex((b) => JSON.stringify(b) === JSON.stringify(a)) === i);
  const byId = new Map();
  let used = attempts[0];
  for (const a of attempts) {
    const got = await call(uid, "searchItems", a).catch(() => []);
    for (const it of got) if (!byId.has(it.id)) byId.set(it.id, it);
    used = a;
    if (byId.size >= 15) break;
  }
  const items = [...byId.values()].slice(0, 40);
  const prices = items.map((it) => it.price);
  const stats = prices.length
    ? { n: prices.length, median: median(prices), p25: quantile(prices, 0.25), p75: quantile(prices, 0.75), min: Math.min(...prices), max: Math.max(...prices) }
    : null;
  return { items, stats, query: [used.text, used.catalogId ? "même catégorie" : "", used.brandId ? "même marque" : ""].filter(Boolean).join(", ") };
}

const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Marque Vinted la plus proche du nom lu par l'IA (correspondance exacte d'abord).
export async function findBrand(uid, name, catalogId) {
  if (!norm(name)) return { match: null, options: [] };
  const options = await call(uid, "brands", name, catalogId).catch(() => []);
  const n = norm(name);
  const match = options.find((b) => norm(b.title) === n) || options.find((b) => norm(b.title).startsWith(n)) || null;
  return { match, options: options.slice(0, 12) };
}

// Modèles de rédaction, par ordre de priorité : annonces collées dans les réglages, annonces les plus aimées des
// profils modèles, et à défaut trois annonces du vendeur lui-même.
const memberId = (line) => line.match(/member\/(\d+)/)?.[1] || line.match(/^\s*(\d+)\s*$/)?.[1] || null;

export function parseSamples(text) {
  return String(text || "")
    .split(/^\s*-{3,}\s*$/m)
    .map((b) => b.trim())
    .filter((b) => b.length > 40)
    .map((b) => {
      const lines = b.split("\n");
      const t = lines[0].replace(/^titre\s*:\s*/i, "").trim();
      return /^titre\s*:/i.test(lines[0]) ? { title: t, description: lines.slice(1).join("\n").trim() } : { title: "", description: b };
    });
}

export async function styleExamples(uid) {
  const { styleProfiles, styleSamples } = await getSettings();
  const pasted = parseSamples(styleSamples).slice(0, 6).map((s) => ({ ...s, description: s.description.slice(0, 1200), source: "pasted" }));
  const ids = [...new Set(String(styleProfiles || "").split("\n").map(memberId).filter(Boolean))].slice(0, 5);
  let models = [];
  if (ids.length && pasted.length < 4) {
    models = await cached(uid, `creatorModels2:${ids.join(",")}`, 3 * 86400000, async () => {
      const out = [];
      for (const id of ids) {
        const got = await call(uid, "memberListings", id, ids.length > 2 ? 2 : 3).catch(() => []);
        out.push(...got.map((s) => ({ title: s.title, description: s.description.slice(0, 1200), source: "profile" })));
      }
      return out;
    });
  }
  const chosen = [...pasted, ...models].slice(0, 6);
  if (chosen.length) return chosen;
  return cached(uid, "creatorStyle", 86400000, async () => {
    const items = (await getAcc(uid, "items", [])).slice(0, 8);
    const out = [];
    for (const it of items) {
      if (out.length >= 3) break;
      const d = await call(uid, "itemDetails", it.id).catch(() => null);
      if (d?.description?.length > 60) out.push({ title: d.title, description: d.description.slice(0, 900), source: "own" });
    }
    return out;
  });
}

/**
 * Publie une annonce relue. Photos en data URL (JPEG), dans l'ordre d'affichage.
 * @param {{ title: string, description: string, catalogId: number, brandId?: number|null, brand?: string, sizeId?: number|null,
 *   statusId: number, colorIds: number[], packageSizeId: number, price: number, photos: string[], activity?: string, sku?: string }} l
 */
// Numéro de dépôt : chaque lot de photos reçoit le suivant (DEP1, DEP2…), propre au compte.
export async function nextDeposit(uid) {
  const n = (await getAcc(uid, "depositCounter", 0)) + 1;
  await setAcc(uid, "depositCounter", n);
  return n;
}

export async function publishListing(uid, l) {
  if (!l.photos?.length) throw new Error("Aucune photo.");
  await pace.guard(uid, "publish"); // nuit, plafond du jour, 3 par heure : l'annonce attend son tour
  const src = {
    title: l.title,
    description: l.description,
    catalog_id: l.catalogId,
    brand_id: l.brandId || null,
    brand: l.brandId ? null : l.brand || null,
    size_id: l.sizeId || null,
    material_ids: (l.materialIds || []).filter(Boolean).slice(0, 3),
    status_id: l.statusId,
    color_ids: (l.colorIds || []).filter(Boolean).slice(0, 2),
    package_size_id: l.packageSizeId,
    currency: "EUR",
  };
  // Vinted refuse une annonce sans couleur : on le dit avant d'envoyer les photos, avec la marche à suivre.
  if (!src.color_ids.length) throw new Error("Couleur manquante : cliquez sur « Modifier », choisissez au moins une couleur, enregistrez, puis « Réessayer ».");
  const item = await call(uid, "createItem", src, l.photos, l.price);
  await pace.note(uid, "publish");
  if (item?.id) await setMeta(uid, item.id, { activity: l.activity || null, title: l.title, sku: l.sku || null });
  await log(uid, "Création", `Annonce publiée : « ${l.title} »${l.sku ? ` (${l.sku})` : ""}, ${l.price} €`);
  return { id: item?.id, url: item?.url || null };
}
