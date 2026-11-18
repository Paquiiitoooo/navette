// Baisse de prix automatique et modification des prix en lot.
import { call } from "../lib/vinted.js";
import { getAcc, setAcc, getConfig, getSettings, log } from "../lib/storage.js";
import { DAY, humanDelay, roundPrice } from "../lib/util.js";
import { getItems, isActive, postedAt, priceOf, setMeta, syncWardrobe } from "./items.js";

export async function run(uid) {
  const cfg = (await getConfig(uid)).priceDrop;
  if (!cfg.enabled) return;
  const { delayMin, delayMax } = await getSettings();
  const items = await getItems(uid, 0);
  const meta = await getAcc(uid, "itemMeta", {});
  const excluded = new Set(cfg.excludedIds.map(String));

  let changed = 0;
  for (const it of items) {
    if (!isActive(it) || excluded.has(String(it.id))) continue;
    const m = meta[it.id] || {};
    if (Date.now() - postedAt(it, meta) < cfg.minAgeDays * DAY) continue;
    if (m.lastDropAt && Date.now() - m.lastDropAt < cfg.everyDays * DAY) continue;

    const price = priceOf(it);
    const original = m.originalPrice ?? price;
    const floor = roundPrice((original * cfg.minPercentOfOriginal) / 100);
    const next = Math.max(floor, roundPrice(price * (1 - cfg.percent / 100)));
    if (next >= price) continue;

    try {
      await call(uid, "updateItem", it.id, { price: next });
      await setMeta(uid, it.id, { lastDropAt: Date.now(), originalPrice: original });
      await log(uid, "Baisse de prix", `« ${it.title} » : ${price} € → ${next} €`);
      changed++;
    } catch (e) {
      await log(uid, "Baisse de prix", `« ${it.title} » : ${e.message}`, "error");
      if (e.status === 429) break;
    }
    await humanDelay(delayMin, delayMax);
  }
  if (changed) await syncWardrobe(uid);
}

// ---------------- Révision des prix d'après les ventes réelles ----------------
// Sans IA (aucun token) : les prix de vente d'articles semblables (même catégorie, marque, état, et taille si possible)
// donnent une fourchette ; le prix conseillé est entre le bas de fourchette et la médiane, pour vendre vite.

const attrOf = (d, code) => (d.item_attributes || []).find((a) => a.code === code)?.ids?.[0] ?? null;

function quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (pos - lo);
}

// Prix « propre » : entier sous 30 €, multiple de 5 au-delà.
export function cleanPrice(v) {
  if (!v || v <= 0) return null;
  if (v < 30) return Math.max(1, Math.round(v));
  return Math.round(v / 5) * 5;
}

export async function priceAdvice(uid, id, { fresh = false } = {}) {
  const cache = await getAcc(uid, "priceAdvice", {});
  const hit = cache[id];
  if (!fresh && hit && Date.now() - hit.at < DAY) return hit.data;
  const d = await call(uid, "itemDetails", id);
  const current = Number(d.price?.amount ?? d.price) || 0;
  const sold = await call(uid, "soldItems", {
    catalogId: d.catalog_id,
    brandId: d.brand_id ?? d.brand_dto?.id ?? null,
    conditionId: d.status_id ?? attrOf(d, "condition"),
    sizeId: d.size_id ?? attrOf(d, "size"),
  }).catch(() => []);
  const prices = sold.map((s) => s.price).filter((p) => p > 0).sort((a, b) => a - b);
  const n = prices.length;
  const low = quantile(prices, 0.25);
  const median = quantile(prices, 0.5);
  const high = quantile(prices, 0.75);
  const suggested = n >= 5 ? cleanPrice((low + median) / 2) : null;
  const verdict = n < 5 ? "few" : current > high * 1.15 ? "high" : current < low * 0.8 ? "low" : "ok";
  const data = {
    id: String(id),
    current,
    n,
    low: cleanPrice(low),
    median: cleanPrice(median),
    high: cleanPrice(high),
    suggested,
    verdict,
    examples: sold.slice(0, 6).map((s) => ({ title: s.title, price: s.price, size: s.size, status: s.status })),
  };
  // Mémoire d'un jour, limitée aux 400 dernières annonces analysées.
  const next = Object.fromEntries(Object.entries({ ...cache, [id]: { at: Date.now(), data } }).sort((a, b) => b[1].at - a[1].at).slice(0, 400));
  await setAcc(uid, "priceAdvice", next);
  return data;
}

/** Applique un prix différent à chaque annonce : [{ id, price }]. */
export async function setPrices(uid, list) {
  const { delayMin, delayMax } = await getSettings();
  const items = await getItems(uid);
  const byId = new Map(items.map((i) => [String(i.id), i]));
  const results = [];
  for (const { id, price: value } of list) {
    const it = byId.get(String(id));
    const target = roundPrice(Number(value));
    if (!it || !(target > 0)) continue;
    const price = priceOf(it);
    if (target === price) continue;
    try {
      await call(uid, "updateItem", id, { price: target });
      await setMeta(uid, id, { originalPrice: target });
      results.push({ id, ok: true, from: price, to: target });
      await log(uid, "Révision des prix", `« ${it.title} » : ${price} € → ${target} €`);
    } catch (e) {
      results.push({ id, ok: false, error: e.message });
      await log(uid, "Révision des prix", `« ${it.title} » : ${e.message}`, "error");
      if (e.status === 429) break;
    }
    await humanDelay(delayMin / 2, delayMax / 2);
  }
  await syncWardrobe(uid);
  return results;
}

/**
 * @param {"percent"|"amount"|"set"} mode  percent : ±%, amount : ±€, set : prix fixe
 */
export async function bulkPrice(uid, ids, mode, value) {
  const { delayMin, delayMax } = await getSettings();
  const items = await getItems(uid);
  const byId = new Map(items.map((i) => [String(i.id), i]));
  const results = [];
  for (const id of ids) {
    const it = byId.get(String(id));
    if (!it) continue;
    const price = priceOf(it);
    const next =
      mode === "set" ? Number(value) : mode === "amount" ? price + Number(value) : price * (1 + Number(value) / 100);
    const target = roundPrice(next);
    try {
      await call(uid, "updateItem", id, { price: target });
      await setMeta(uid, id, { originalPrice: target });
      results.push({ id, ok: true, from: price, to: target });
      await log(uid, "Prix en lot", `« ${it.title} » : ${price} € → ${target} €`);
    } catch (e) {
      results.push({ id, ok: false, error: e.message });
      await log(uid, "Prix en lot", `« ${it.title} » : ${e.message}`, "error");
    }
    await humanDelay(delayMin / 2, delayMax / 2);
  }
  await syncWardrobe(uid);
  return results;
}
