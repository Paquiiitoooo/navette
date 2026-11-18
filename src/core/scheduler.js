// Planification des automatisations d'un compte. Partagé entre l'extension (comptes "sur cet ordinateur")
// et le serveur cloud (comptes "dans le cloud") : les deux exécutent exactement le même code.
import { getAcc, setAcc, getConfig, log } from "../lib/storage.js";
import * as repost from "../features/repost.js";
import * as favourites from "../features/favourites.js";
import * as inbox from "../features/inbox.js";
import * as sales from "../features/sales.js";
import * as pricing from "../features/pricing.js";
import * as scheduled from "../features/scheduled.js";
import * as publishQueue from "../features/publishQueue.js";
import { syncWardrobe } from "../features/items.js";

// Fréquence (minutes) de chaque tâche. La republication suit son propre réglage.
export const JOBS = {
  scheduled: { every: 1, run: scheduled.run },
  publish: { every: 1, run: publishQueue.run },
  inbox: { every: 2, run: inbox.run },
  favourites: { every: 5, run: favourites.run },
  sales: { every: 15, run: sales.run },
  repost: { every: (cfg) => cfg.repost.runEveryMinutes, run: repost.run },
  repostQueue: { every: 1, run: repost.runQueue },
  pricing: { every: 360, run: pricing.run },
  wardrobe: { every: 30, run: syncWardrobe },
};

const running = new Set();

// Chaque compte exécute ses tâches l'une après l'autre ; plusieurs comptes peuvent tourner en parallèle.
export async function tickAccount(uid) {
  if (running.has(uid)) return;
  running.add(uid);
  try {
    const cfg = await getConfig(uid);
    const lastRuns = await getAcc(uid, "lastRuns", {});
    for (const [name, job] of Object.entries(JOBS)) {
      const every = typeof job.every === "function" ? job.every(cfg) : job.every;
      if (Date.now() - (lastRuns[name] || 0) < every * 60 * 1000) continue;
      lastRuns[name] = Date.now();
      await setAcc(uid, "lastRuns", lastRuns);
      try {
        await job.run(uid);
      } catch (e) {
        await log(uid, name, e.message, "error");
        if (e.status === 401) break; // session expirée : inutile d'insister
      }
    }
  } finally {
    running.delete(uid);
  }
}
