// Baisse de prix automatique et modification des prix en lot.
import { call } from "../lib/vinted.js";
import { getAcc, getConfig, getSettings, log } from "../lib/storage.js";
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
