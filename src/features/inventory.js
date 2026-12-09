// Stock : chaque article avec sa référence (SKU), où il est rangé, et où il en est — en ligne, vendu à emballer,
// emballé, expédié. Les annonces en ligne viennent de Vinted, les ventes de la synchronisation des commandes ;
// l'emballage, l'emplacement et la note sont tenus ici, par compte.
import { getAcc, updateAcc } from "../lib/storage.js";
import { getItems } from "./items.js";
import { coverPhoto } from "../lib/util.js";

const KEY = "inventory"; // { "<clé>": { packed, packedAt, location, note } }
const SKU_RE = /^[ \t]*(?:réf\.?|ref\.?|sku)[ \t]*:[ \t]*(\S.*)$/im;
const SHIPPED = /expédi|en cours d'acheminement|point relais|livr|finalis|shipped|delivered|completed|transit/i;
const KEEP_DAYS = 30; // ventes expédiées gardées dans l'historique

const price = (it) => Number(it?.price?.amount ?? it?.price ?? 0);

// Référence d'un article : notée par Navette à la création, sinon la ligne « Réf. : » de sa description sauvegardée.
function skuOf(id, meta, backups) {
  if (meta[id]?.sku) return meta[id].sku;
  const desc = backups[id]?.details?.description || "";
  return desc.match(SKU_RE)?.[1]?.trim() || "";
}

/** Toutes les lignes du stock : annonces en ligne et ventes (les expédiées des 30 derniers jours). */
export async function list(uid) {
  const [items, meta, backups, orders, state] = await Promise.all([
    getItems(uid).catch(() => []),
    getAcc(uid, "itemMeta", {}),
    getAcc(uid, "backups", {}),
    getAcc(uid, "orders", { sold: [] }),
    getAcc(uid, KEY, {}),
  ]);
  const rows = [];
  const online = new Set();
  for (const it of items) {
    const key = String(it.id);
    online.add(key);
    rows.push({
      key,
      itemId: key,
      sku: skuOf(key, meta, backups),
      title: it.title,
      photo: coverPhoto(it),
      price: price(it),
      size: it.size_title || "",
      brand: it.brand_title || "",
      url: it.url || "",
      stage: it.is_reserved ? "reserved" : "online",
      ...state[key],
    });
  }
  const now = Date.now();
  for (const o of orders.sold || []) {
    const itemId = o.itemId ? String(o.itemId) : null;
    if (itemId && online.has(itemId)) continue; // remise en vente par le stock automatique : déjà listée
    const key = itemId || `t${o.tid}`;
    const shipped = SHIPPED.test(o.status || "");
    const t = new Date(o.date).getTime();
    if (shipped && now - t > KEEP_DAYS * 86400000) continue;
    rows.push({
      key,
      itemId,
      tid: o.tid,
      sku: itemId ? skuOf(itemId, meta, backups) : "",
      title: o.title,
      photo: o.photo || "",
      price: Number(o.amount) || 0,
      size: backups[itemId]?.details?.size_title || "",
      brand: backups[itemId]?.details?.brand_dto?.title || "",
      soldAt: o.date,
      status: o.status,
      stage: shipped ? "shipped" : state[key]?.packed ? "packed" : "toPack",
      ...state[key],
    });
  }
  return rows;
}

/** Emballé / emplacement / note d'une ligne. */
export async function set(uid, key, patch) {
  const clean = {};
  if ("packed" in patch) Object.assign(clean, { packed: !!patch.packed, packedAt: patch.packed ? Date.now() : null });
  if ("location" in patch) clean.location = String(patch.location || "").trim().slice(0, 40);
  if ("note" in patch) clean.note = String(patch.note || "").trim().slice(0, 200);
  await updateAcc(uid, KEY, {}, (all) => ({ ...all, [key]: { ...(all[key] || {}), ...clean } }));
  return list(uid);
}
