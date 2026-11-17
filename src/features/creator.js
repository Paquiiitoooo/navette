// Création d'annonces en lot : listes de référence de Vinted (mises en cache), exemples du style du vendeur,
// et publication d'une annonce préparée par l'IA puis relue par le vendeur.
import { call } from "../lib/vinted.js";
import { getAcc, setAcc, getSettings, log } from "../lib/storage.js";
import { setMeta } from "./items.js";

const WEEK = 7 * 86400000;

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
  return cached(uid, "creatorRef", WEEK, async () => {
    const catalogs = await call(uid, "catalogs");
    if (!catalogs.length) throw new Error("Vinted n'a renvoyé aucune catégorie.");
    const colors = await call(uid, "colors").catch(() => []);
    return { catalogs, colors };
  });
}

// Tailles, états et formats de colis d'une catégorie.
export async function catalogDetails(uid, catalogId) {
  const all = await getAcc(uid, "creatorCatalogs", {});
  const hit = all[catalogId];
  if (hit && Date.now() - hit.at < WEEK) return hit.data;
  const [sizes, statuses, packages] = await Promise.all([
    call(uid, "sizes", catalogId).catch(() => []),
    call(uid, "statuses", catalogId).catch(() => []),
    call(uid, "packageSizes", catalogId).catch(() => []),
  ]);
  const data = {
    sizes,
    statuses: statuses.length ? statuses : DEFAULT_STATUSES,
    packages: packages.length ? packages : DEFAULT_PACKAGES,
  };
  all[catalogId] = { at: Date.now(), data };
  await setAcc(uid, "creatorCatalogs", all);
  return data;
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
    models = await cached(uid, `creatorModels:${ids.join(",")}`, 3 * 86400000, async () => {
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
  const src = {
    title: l.title,
    description: l.description,
    catalog_id: l.catalogId,
    brand_id: l.brandId || null,
    brand: l.brandId ? null : l.brand || null,
    size_id: l.sizeId || null,
    status_id: l.statusId,
    color_ids: (l.colorIds || []).filter(Boolean).slice(0, 2),
    package_size_id: l.packageSizeId,
    currency: "EUR",
  };
  const item = await call(uid, "createItem", src, l.photos, l.price);
  if (item?.id) await setMeta(uid, item.id, { activity: l.activity || null, title: l.title, sku: l.sku || null });
  await log(uid, "Création", `Annonce publiée : « ${l.title} »${l.sku ? ` (${l.sku})` : ""}, ${l.price} €`);
  return { id: item?.id, url: item?.url || null };
}
