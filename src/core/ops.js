// Opérations sur un compte, appelées par le tableau de bord. Partagées entre l'extension et le serveur cloud :
// pour un compte dans le cloud, l'extension transmet l'appel au serveur, qui exécute la même fonction.
import { call } from "../lib/vinted.js";
import { getAcc, setAcc, updateAcc, getConfig, setConfig, getSettings, log, setCautionBoost } from "../lib/storage.js";
import { uuid, humanDelay } from "../lib/util.js";
import * as repost from "../features/repost.js";
import * as retouch from "../features/retouch.js";
import * as inventory from "../features/inventory.js";
import * as inbox from "../features/inbox.js";
import * as sales from "../features/sales.js";
import * as pricing from "../features/pricing.js";
import * as backup from "../features/backup.js";
import * as expenses from "../features/expenses.js";
import * as activities from "../features/activities.js";
import * as creator from "../features/creator.js";
import * as publishQueue from "../features/publishQueue.js";
import * as vintedCheck from "../features/vintedCheck.js";
import { syncWardrobe, getItems } from "../features/items.js";
import { JOBS } from "./scheduler.js";

export function accountOps(uid) {
  return {
    getConfig: () => getConfig(uid),
    saveConfig: (cfg) => setConfig(uid, cfg),
    async runNow(job) {
      await JOBS[job].run(uid);
      await updateAcc(uid, "lastRuns", {}, (r) => ({ ...r, [job]: Date.now() }));
      return true;
    },
    getData: (name, fallback) => getAcc(uid, name, fallback),
    setData: (name, value) => setAcc(uid, name, value),
    items: (force) => (force ? syncWardrobe(uid) : getItems(uid)),
    repostQueue: () => repost.queueState(uid),
    repostEnqueue: (ids) => repost.enqueue(uid, ids),
    repostDequeue: (id) => repost.dequeue(uid, id),
    repostQueueEntry: (id) => repost.queueEntry(uid, id),
    repostEditQueued: (id, patch) => repost.editQueued(uid, id, patch),
    restoreSkus: (dryRun) => repost.restoreSkus(uid, { dryRun }),
    cautionBoost: (on) => setCautionBoost(!!on),
    stockList: () => inventory.list(uid),
    stockSet: (key, patch) => inventory.set(uid, key, patch),
    retouchPreview: (id, photoId) => retouch.preview(uid, id, photoId),
    retouchCurrent: (id) => retouch.current(uid, id),
    retouchAccept: (id) => retouch.accept(uid, id),
    retouchDiscard: (id) => retouch.discard(uid, id),
    retouchIronedList: () => retouch.ironedList(uid),
    retouchRemoveMain: (id) => retouch.removeMain(uid, id),
    retouchReplaceMain: (id, dataUrl) => retouch.replaceMain(uid, id, dataUrl),
    retouchKeep: (id) => retouch.keep(uid, id),
    retouchRestoreOriginal: (id) => retouch.restoreOriginal(uid, id),
    repostClearQueue: () => repost.clearQueue(uid),
    async repostItem(id) {
      const created = await repost.repostItem(uid, id);
      await syncWardrobe(uid);
      return created;
    },
    // Suppression sur Vinted. Chaque annonce est d'abord sauvegardée (onglet Sauvegardes) pour pouvoir la remettre en ligne.
    async deleteItems(ids) {
      const { delayMin, delayMax } = await getSettings();
      const deleted = [];
      const errors = [];
      for (const [i, id] of ids.entries()) {
        if (i) await humanDelay(delayMin, delayMax);
        try {
          const details = await call(uid, "itemDetails", id).catch(() => null);
          if (details) await backup.saveBackup(uid, id, details);
          await call(uid, "deleteItem", id);
          deleted.push(String(id));
        } catch (e) {
          errors.push({ id, error: e.message });
          if (e.status === 429) break;
        }
      }
      if (deleted.length) {
        const gone = new Set(deleted);
        await updateAcc(uid, "items", [], (items) => items.filter((it) => !gone.has(String(it.id))));
        const cfg = await getConfig(uid);
        for (const id of deleted) delete cfg.stock.quantities[id];
        await setConfig(uid, cfg);
        await log(uid, "Annonces", `${deleted.length} annonce${deleted.length > 1 ? "s" : ""} supprimée${deleted.length > 1 ? "s" : ""} (sauvegardées)`);
      }
      return { deleted: deleted.length, errors };
    },
    bulkPrice: (ids, mode, value) => pricing.bulkPrice(uid, ids, mode, value),
    priceAdvice: (id, opts) => pricing.priceAdvice(uid, id, opts),
    setPrices: (list) => pricing.setPrices(uid, list),
    backupAll: () => backup.backupAll(uid),
    restoreBackup: (id, overrides) => backup.restore(uid, id, overrides),
    // Stock auto : on garde une copie des photos pour pouvoir remettre l'annonce en ligne après la vente.
    async setStock(itemId, qty) {
      const cfg = await getConfig(uid);
      if (qty > 0) {
        cfg.stock.quantities[itemId] = qty;
        await backup.saveBackup(uid, itemId, await call(uid, "itemDetails", itemId), { withPhotoData: true });
      } else delete cfg.stock.quantities[itemId];
      await setConfig(uid, cfg);
      return cfg.stock.quantities;
    },
    syncOrders: () => sales.syncOrders(uid),
    hideSales: (tids, hide) => sales.setSalesHidden(uid, tids, hide !== false),
    getExpenses: () => expenses.listExpenses(uid),
    saveExpense: (e) => expenses.saveExpense(uid, e),
    deleteExpense: (id) => expenses.deleteExpense(uid, id),
    stopExpense: (id) => expenses.stopExpense(uid, id),
    creatorReference: () => creator.reference(uid),
    creatorCatalog: (catalogId) => creator.catalogDetails(uid, catalogId),
    creatorBrand: (name, catalogId) => creator.findBrand(uid, name, catalogId),
    creatorStyle: () => creator.styleExamples(uid),
    creatorComparables: (q) => creator.comparables(uid, q),
    creatorSold: (q) => creator.soldComparables(uid, q),
    publishListing: (l) => creator.publishListing(uid, l),
    nextDeposit: () => creator.nextDeposit(uid),
    queueState: () => publishQueue.state(uid),
    queueAdd: (entries) => publishQueue.enqueue(uid, entries),
    queueRemove: (id) => publishQueue.remove(uid, id),
    queueMove: (id, dir) => publishQueue.move(uid, id, dir),
    queueRetry: (id) => publishQueue.retry(uid, id),
    vintedCheckResume: async () => {
      // Extension : reprend le cookie de validation de la vérification que le vendeur vient de faire.
      await globalThis.navetteAdoptVerification?.(uid, true).catch(() => {});
      await vintedCheck.resume(uid);
      // Les annonces arrêtées par la vérification avant ce correctif repartent aussi.
      await updateAcc(uid, "publishQueue", [], (q) => q.map((e) => (e.status === "error" && /captcha/i.test(e.error || "") ? { ...e, status: "queued", error: null } : e)));
      return true;
    },
    queueSizes: (id) => publishQueue.sizesFor(uid, id),
    queueSetSize: (id, sizeId) => publishQueue.setSize(uid, id, sizeId),
    queuePublishNow: (id) => publishQueue.publishNow(uid, id),
    queueDraft: (id) => publishQueue.getDraft(uid, id),
    queueUpdate: (id, changes) => publishQueue.updateDraft(uid, id, changes),
    async queueConfig(patch) {
      const cfg = await getConfig(uid);
      cfg.publish = { ...cfg.publish, ...patch };
      await setConfig(uid, cfg);
      return publishQueue.state(uid);
    },
    getActivities: () => activities.getActivities(uid),
    saveActivity: (a) => activities.saveActivity(uid, a),
    deleteActivity: (id) => activities.deleteActivity(uid, id),
    setDefaultActivity: (id) => activities.setDefaultActivity(uid, id),
    setItemsActivity: (ids, activity) => activities.setItemsActivity(uid, ids, activity),
    labelUrl: (tid) => call(uid, "labelUrl", tid),
    labelPdf: (tid) => call(uid, "labelPdf", tid),
    orderLabel: (tid) => call(uid, "orderLabel", tid),
    inbox: (pages) => call(uid, "inbox", pages || 1),
    async conversation(id) {
      const conv = await call(uid, "conversation", id);
      return { conv, messages: inbox.normalizeMessages(conv, uid) };
    },
    sendMessage: (cid, body) => call(uid, "sendMessage", cid, body),
    async sendOffer(tid, price) {
      const { currency } = await getSettings();
      return call(uid, "sendOffer", tid, price, currency);
    },
    itemDetails: (id) => call(uid, "itemDetails", id),
    async schedule(entry) {
      await updateAcc(uid, "scheduled", [], (q) => [...q, { ...entry, id: uuid(), status: "pending" }]);
      return true;
    },
    rawGet: (path) => call(uid, "rawGet", path),
    clearLog: () => setAcc(uid, "log", []),

    // Résumé affiché sur l'étiquette du compte et état de la page d'accueil.
    async summary() {
      const cfg = await getConfig(uid);
      const orders = await getAcc(uid, "orders", { sold: [] });
      const month = new Date().toISOString().slice(0, 7);
      const monthSales = orders.sold.filter((o) => (o.date || "").startsWith(month));
      const lastError = (await getAcc(uid, "log", [])).find((l) => l.level === "error");
      return {
        items: (await getAcc(uid, "items", [])).length,
        automations: Object.entries(cfg).filter(([k, v]) => v.enabled && k !== "labels").map(([k]) => k),
        monthRevenue: monthSales.reduce((s, o) => s + o.amount, 0),
        monthSales: monthSales.length,
        lastError: lastError && Date.now() - lastError.t < 86400000 ? lastError : null,
      };
    },
    async state() {
      return {
        config: await getConfig(uid),
        lastRuns: await getAcc(uid, "lastRuns", {}),
        items: (await getAcc(uid, "items", [])).length,
      };
    },
  };
}

export const ACCOUNT_OPS = Object.keys(accountOps("0"));
