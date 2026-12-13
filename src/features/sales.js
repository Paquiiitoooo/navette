// Suivi des ventes : récupère achats et ventes, envoie les messages post-vente,
// gère le stock automatique et la commande automatique des bordereaux.
import { call } from "../lib/vinted.js";
import { getAcc, setAcc, getConfig, setConfig, getSettings, log } from "../lib/storage.js";
import { DAY, humanDelay, renderTemplate, firstName, coverPhoto } from "../lib/util.js";
import { restore } from "./backup.js";
import { trackAb } from "./favourites.js";
import { syncWardrobe } from "./items.js";

// La nouvelle liste des commandes répond en anglais quelle que soit la langue demandée (novembre 2026) : on remet
// les statuts connus en français, pour l'affichage et pour les règles d'envoi ci-dessous. Inconnu : laissé tel quel.
const STATUS_FR = [
  [/shipping label sent to seller/i, "Bordereau envoyé au vendeur"],
  [/label.*(not|yet).*(generated|ready)|waiting for (the )?label/i, "Bordereau en attente"],
  [/ready for pick-?up|pick-?up point/i, "Colis disponible au point relais"],
  [/shipped and on its way|order shipped|in transit|on its way/i, "Commande expédiée et en cours d'acheminement !"],
  [/delivered/i, "Colis livré"],
  [/completed successfully|buyer accepted/i, "Commande finalisée : l'acheteur a accepté l'article"],
  [/return(ed)?.*(refund|accepted|received)|item (was )?returned/i, "Article retourné, remboursement effectué"],
  [/return (request|requested|in progress)|being returned/i, "Retour en cours"],
  [/cancel+ed.*refund/i, "Annulée, remboursement effectué"],
  [/cancel+ed/i, "Annulée"],
  [/payment (successful|completed)|paid/i, "Payée, bordereau à venir"],
];
export const statusFr = (s = "") => STATUS_FR.find(([re]) => re.test(s))?.[1] || s;

export function normalizeOrder(o, type) {
  return {
    tid: String(o.transaction_id ?? o.id),
    conversationId: o.conversation_id ? String(o.conversation_id) : null,
    title: o.title,
    itemId: o.item_id ?? o.item?.id ?? null,
    amount: Number(o.price?.amount ?? o.price ?? 0),
    currency: o.price?.currency_code || "EUR",
    date: o.date || o.created_at || o.updated_at,
    status: statusFr(o.status || o.transaction_user_status || ""),
    userStatus: o.transaction_user_status || null, // needs_action, waiting, completed, failed
    photo: orderPhoto(o) || null,
    type,
  };
}

// La photo d'une commande n'est pas rangée au même endroit selon les versions de Vinted.
function orderPhoto(o) {
  const direct = coverPhoto(o) || coverPhoto(o.item) || coverPhoto(o.order?.items?.[0]) || coverPhoto(o.items?.[0]);
  if (direct) return direct;
  const img = o.image || o.thumbnail || o.item_photo;
  return typeof img === "string" ? img : img?.url || o.photo_url || o.thumbnail_url || "";
}

// Ventes sans photo dans la liste : on la cherche dans la sauvegarde de l'annonce, sinon dans le détail de la
// transaction (quelques-unes par synchronisation), et on la garde en mémoire pour les fois suivantes.
async function fillPhotos(uid, orders) {
  const known = await getAcc(uid, "orderPhotos", {});
  const backups = await getAcc(uid, "backups", {});
  let fetched = 0;
  let changed = false;
  for (const o of orders) {
    if (o.photo) continue;
    if (known[o.tid]) {
      o.photo = known[o.tid];
      continue;
    }
    const b = o.itemId && backups[o.itemId];
    let url = b ? coverPhoto(b.details) || b.photos?.[0] || "" : "";
    if (!url && fetched < 15) {
      fetched++;
      const t = await call(uid, "transaction", o.tid).catch(() => null);
      url = t ? coverPhoto(t.item) || coverPhoto(t.order?.items?.[0]) || coverPhoto(t) : "";
    }
    if (url) {
      o.photo = known[o.tid] = url;
      changed = true;
    }
  }
  if (changed) await setAcc(uid, "orderPhotos", known);
}

// Ventes retirées par le vendeur (sans rapport avec son activité) : rangées à part dans hiddenSold, elles ne
// comptent plus dans le tableau de bord ni dans les finances. Les messages après-vente les suivent quand même.
// Ventes retournées, annulées ou remboursées : rangées à part (returned), elles ne comptent plus nulle part
// (tableau de bord, finances, analyse, stock). Reconnues au statut Vinted, en français ou en anglais.
const RETURNED = /annul|rembours|retourn|retour accept|return|refund|cancel/i;
export const isReturned = (o) => RETURNED.test(o?.status || "") || o?.userStatus === "failed";

function partition(all, hiddenIds) {
  const hidden = new Set(hiddenIds.map(String));
  const returned = all.filter(isReturned);
  const kept = all.filter((o) => !isReturned(o));
  return { sold: kept.filter((o) => !hidden.has(o.tid)), hiddenSold: kept.filter((o) => hidden.has(o.tid)), returned };
}

// La liste des commandes ne donne plus l'article vendu (novembre 2026) : on le lit dans le détail de la transaction,
// une seule fois par vente (15 au plus par synchronisation), et on le garde pour les fois suivantes.
async function fillItemIds(uid, orders) {
  const known = await getAcc(uid, "orderItemIds", {});
  let fetched = 0;
  let changed = false;
  for (const o of orders) {
    if (o.itemId) continue;
    if (known[o.tid]) {
      o.itemId = known[o.tid];
      continue;
    }
    if (fetched >= 15) continue;
    fetched++;
    const t = await call(uid, "transaction", o.tid).catch(() => null);
    const id = t?.item_id ?? t?.order?.items?.[0]?.item_id ?? t?.order?.items?.[0]?.id ?? null;
    if (id) {
      o.itemId = known[o.tid] = id;
      changed = true;
    }
  }
  if (changed) await setAcc(uid, "orderItemIds", known);
}

export async function syncOrders(uid) {
  const [sold, purchased] = await Promise.all([call(uid, "myOrders", "sold"), call(uid, "myOrders", "purchased")]);
  const all = sold.map((o) => normalizeOrder(o, "sold"));
  await fillItemIds(uid, all).catch(() => {});
  await fillPhotos(uid, all).catch(() => {});
  const orders = {
    ...partition(all, await getAcc(uid, "hiddenSales", [])),
    purchased: purchased.map((o) => normalizeOrder(o, "purchased")),
    syncedAt: Date.now(),
  };
  await setAcc(uid, "orders", orders);
  return orders;
}

/** Retire des ventes du tableau de bord et des finances (hide = true), ou les y remet. */
export async function setSalesHidden(uid, tids, hide = true) {
  const ids = new Set((await getAcc(uid, "hiddenSales", [])).map(String));
  for (const t of tids) hide ? ids.add(String(t)) : ids.delete(String(t));
  await setAcc(uid, "hiddenSales", [...ids]);
  const orders = await getAcc(uid, "orders", { sold: [], hiddenSold: [], purchased: [] });
  const next = { ...orders, ...partition([...(orders.sold || []), ...(orders.hiddenSold || []), ...(orders.returned || [])], [...ids]) };
  next.sold.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  await setAcc(uid, "orders", next);
  return next;
}

// « À envoyer », « Envoie le colis avant… » ne veulent pas dire que le colis est parti : on les exclut.
const NOT_YET = /à envoyer|a envoyer|envoyer avant|envoie le colis|to ship|not shipped|bordereau|en attente/i;
const isShipped = (status) => !NOT_YET.test(status) && /expédié|envoyé|shipped|en transit|en cours de livraison|livré|delivered|en route|point relais|pick-?up/i.test(status);
const isCompleted = (status) => /terminée?|completed|finalisée?|reçu/i.test(status);
// « Colis disponible au point relais » ne compte pas : l'acheteur ne l'a pas encore entre les mains.
const isDelivered = (status) => /colis livré|\bdelivered\b|\blivrée?\b/i.test(status) && !/point relais|pick-?up/i.test(status);
const HOUR = 3600000;

// Un seul passage à la fois par compte : deux passages en parallèle enverraient chacun le même message.
const running = new Set();

export async function run(uid) {
  if (running.has(uid)) return;
  running.add(uid);
  try {
    await runOnce(uid);
  } finally {
    running.delete(uid);
  }
}

async function runOnce(uid) {
  const cfg = await getConfig(uid);
  const { delayMin, delayMax } = await getSettings();
  const orders = await syncOrders(uid);
  const state = await getAcc(uid, "postSale", { initialized: false, tx: {} });

  // Premier passage : on ne renvoie rien aux anciennes ventes, on les marque comme traitées.
  if (!state.initialized) {
    for (const o of [...orders.sold, ...orders.hiddenSold]) state.tx[o.tid] = { seenAt: Date.now(), legacy: true };
    state.initialized = true;
    await setAcc(uid, "postSale", state);
    return;
  }

  let newSale = false;
  const seen = new Set();
  for (const o of [...orders.sold, ...orders.hiddenSold]) {
    if (seen.has(o.tid)) continue; // une vente listée deux fois par Vinted
    seen.add(o.tid);
    const s = (state.tx[o.tid] ??= { seenAt: Date.now() });
    if (s.legacy) continue;

    try {
      if (!s.processed) {
        s.processed = Date.now();
        newSale = true;
        await log(uid, "Ventes", `Nouvelle vente : « ${o.title} » (${o.amount} €)`);
        if (o.conversationId) await trackAb(uid, null, "sold", o.conversationId);
        if (cfg.stock.enabled) await handleStock(uid, o, cfg);
        if (cfg.labels.autoOrder) {
          await call(uid, "orderLabel", o.tid)
            .then(() => log(uid, "Bordereaux", `Bordereau commandé pour « ${o.title} »`))
            .catch((e) => log(uid, "Bordereaux", `Commande du bordereau impossible : ${e.message}`, "error"));
        }
      }

      if (cfg.postSale.enabled && o.conversationId) {
        const vars = { prenom: s.buyerName ?? "", article: o.title, prix: o.amount };
        if (!s.buyerName) {
          const conv = await call(uid, "conversation", o.conversationId).catch(() => null);
          s.buyerName = vars.prenom = firstName(conv?.opposite_user);
        }
        // Au plus un message par vente et par passage, et au moins une heure entre deux messages : jamais deux
        // messages d'un coup. Chaque envoi est noté (et enregistré) avant de partir : en cas d'erreur réseau,
        // on préfère un message manquant à un message en double.
        const send = async (field, template) => {
          s[field] = Date.now();
          await setAcc(uid, "postSale", state);
          await call(uid, "sendMessage", o.conversationId, renderTemplate(template, vars));
          await humanDelay(delayMin, delayMax);
        };
        // L'évaluation se demande une fois le colis entre les mains de l'acheteur : commande finalisée, ou colis
        // livré depuis au moins un jour (le temps de l'essayer). Jamais avant, quel que soit le délai écoulé.
        const completed = isCompleted(o.status) || o.userStatus === "completed";
        if (!s.deliveredAt && (completed || isDelivered(o.status))) s.deliveredAt = Date.now();
        const received = completed || (s.deliveredAt && Date.now() - s.deliveredAt > DAY);
        const lastSent = Math.max(s.thanksAt || 0, s.shippedAt || 0, s.reviewAt || 0);
        const quiet = Date.now() - lastSent > HOUR;
        if (!s.thanksAt && cfg.postSale.thanks) await send("thanksAt", cfg.postSale.thanks);
        else if (quiet && !s.shippedAt && cfg.postSale.shipped && isShipped(o.status) && !s.deliveredAt) await send("shippedAt", cfg.postSale.shipped);
        else if (quiet && !s.reviewAt && cfg.postSale.review && received) await send("reviewAt", cfg.postSale.review);
      }
    } catch (e) {
      await log(uid, "Ventes", `« ${o.title} » : ${e.message}`, "error");
    }
    await setAcc(uid, "postSale", state);
  }
  if (newSale) await syncWardrobe(uid).catch(() => {});
}

// Stock auto : si l'article vendu a encore du stock, on remet une annonce identique en ligne.
async function handleStock(uid, order, cfg) {
  const t = await call(uid, "transaction", order.tid).catch(() => null);
  const itemId = String(t?.item_id ?? t?.item?.id ?? t?.order?.items?.[0]?.id ?? "");
  const qty = cfg.stock.quantities[itemId];
  if (!itemId || !qty || qty <= 0) return;

  const backups = await getAcc(uid, "backups", {});
  if (!backups[itemId]) {
    await log(uid, "Stock auto", `Pas de sauvegarde pour « ${order.title} », impossible de remettre en ligne`, "error");
    return;
  }
  const created = await restore(uid, itemId);
  const config = await getConfig(uid);
  delete config.stock.quantities[itemId];
  if (qty - 1 > 0) config.stock.quantities[created.id] = qty - 1;
  await setConfig(uid, config);
  await log(uid, "Stock auto", `« ${order.title} » remis en ligne, stock restant : ${qty - 1}`);
}
