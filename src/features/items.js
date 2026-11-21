// Cache des annonces du compte + métadonnées locales (date de dernière publication, prix d'origine…).
import { call } from "../lib/vinted.js";
import { getAcc, setAcc, updateAcc, getConfig, setConfig } from "../lib/storage.js";

export const priceOf = (item) => Number(item?.price?.amount ?? item?.price ?? 0);

export function isActive(item) {
  return !(item.is_closed || item.is_hidden || item.is_draft || item.is_reserved || item.item_closing_action);
}

// Date de mise en ligne : notre propre trace si on a republié, sinon l'horodatage de la photo principale.
export function postedAt(item, meta) {
  const m = meta?.[item.id];
  if (m?.postedAt) return m.postedAt;
  const ts = item.photo?.high_resolution?.timestamp || item.photos?.[0]?.high_resolution?.timestamp;
  if (ts) return ts * 1000;
  if (item.created_at_ts) return new Date(item.created_at_ts).getTime();
  return m?.firstSeen || Date.now();
}

export async function syncWardrobe(uid) {
  const items = await call(uid, "wardrobe", uid);
  const now = Date.now();
  await setAcc(uid, "items", items);
  await setAcc(uid, "itemsSyncedAt", now);
  await updateAcc(uid, "itemMeta", {}, (meta) => {
    for (const it of items) {
      meta[it.id] ??= {};
      meta[it.id].firstSeen ??= now;
      meta[it.id].originalPrice ??= priceOf(it);
      meta[it.id].title = it.title; // pour retrouver l'annonce d'une vente (et son activité)
    }
    return meta;
  });
  await recordStats(uid, items, now);
  return items;
}

// Historique pour l'onglet Analyse : un relevé par jour (le dernier de la journée) des vues et favoris de chaque annonce,
// { "AAAA-MM-JJ": { t, i: { id: [vues, favoris] } } }, gardé 60 jours. Vinted ne donne que les totaux actuels.
const STATS_DAYS = 60;
export async function recordStats(uid, items, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const snap = { t: now, i: {} };
  for (const it of items) snap.i[it.id] = [Number(it.view_count) || 0, Number(it.favourite_count) || 0];
  await updateAcc(uid, "statsHistory", {}, (h) => {
    h[day] = snap;
    const keep = Object.keys(h).sort().slice(-STATS_DAYS);
    return Object.fromEntries(keep.map((d) => [d, h[d]]));
  });
}

export async function getItems(uid, maxAgeMs = 30 * 60 * 1000) {
  const syncedAt = await getAcc(uid, "itemsSyncedAt", 0);
  if (Date.now() - syncedAt > maxAgeMs) return syncWardrobe(uid);
  return getAcc(uid, "items", []);
}

// Quand une annonce est republiée elle change d'id : on reporte tous les réglages sur le nouvel id.
export async function remapItemId(uid, oldId, newId) {
  const cfg = await getConfig(uid);
  const moveKey = (obj) => {
    if (obj && obj[oldId] !== undefined) {
      obj[newId] = obj[oldId];
      delete obj[oldId];
    }
  };
  const moveList = (list) => list.map((id) => (String(id) === String(oldId) ? newId : id));

  moveKey(cfg.negotiation.itemFloors);
  moveKey(cfg.stock.quantities);
  cfg.repost.excludedIds = moveList(cfg.repost.excludedIds);
  cfg.priceDrop.excludedIds = moveList(cfg.priceDrop.excludedIds);
  await setConfig(uid, cfg);

  await updateAcc(uid, "itemMeta", {}, (meta) => {
    moveKey(meta);
    return meta;
  });
  await updateAcc(uid, "backups", {}, (b) => {
    if (b[oldId]) {
      b[newId] = { ...b[oldId], id: newId };
      delete b[oldId];
    }
    return b;
  });
}

export async function setMeta(uid, itemId, patch) {
  await updateAcc(uid, "itemMeta", {}, (meta) => {
    meta[itemId] = { ...(meta[itemId] || {}), ...patch };
    return meta;
  });
}
