// Publications programmées : une annonce (depuis un template ou une sauvegarde) est publiée à l'heure dite.
import { call, toDataUrl } from "../lib/vinted.js";
import { getAcc, updateAcc, log } from "../lib/storage.js";
import { setMeta } from "./items.js";
import { saveBackup } from "./backup.js";

/**
 * Entrée : { id, at, title, description, price, base (détails Vinted servant de modèle), photos: [dataUrl|url] }
 */
export async function run(uid) {
  const queue = await getAcc(uid, "scheduled", []);
  const due = queue.filter((p) => p.status === "pending" && p.at <= Date.now());
  for (const p of due) {
    try {
      const photos = [];
      for (const src of p.photos) photos.push(await toDataUrl(src));
      const details = { ...p.base, title: p.title, description: p.description };
      const created = await call(uid, "createItem", details, photos, p.price);
      await setMeta(uid, created.id, { postedAt: Date.now(), originalPrice: Number(p.price) });
      await saveBackup(uid, created.id, { ...details, price: p.price, photos: p.base.photos || [] });
      await setStatus(uid, p.id, { status: "done", itemId: created.id, doneAt: Date.now() });
      await log(uid, "Publications programmées", `« ${p.title} » publiée (id ${created.id})`);
    } catch (e) {
      await setStatus(uid, p.id, { status: "error", error: e.message });
      await log(uid, "Publications programmées", `« ${p.title} » : ${e.message}`, "error");
    }
  }
}

async function setStatus(uid, id, patch) {
  await updateAcc(uid, "scheduled", [], (q) => q.map((p) => (p.id === id ? { ...p, ...patch } : p)));
}
