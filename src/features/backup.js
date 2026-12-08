// Sauvegarde des annonces (contenu complet + photos) et restauration à l'identique.
import { call, toDataUrl, photoUrls } from "../lib/vinted.js";
import { getAcc, updateAcc, log } from "../lib/storage.js";
import { sleep } from "../lib/util.js";
import { getItems, setMeta } from "./items.js";
import { isIroned, markIroned } from "../lib/iron.js";

export async function saveBackup(uid, itemId, details, { withPhotoData = false } = {}) {
  const photos = photoUrls(details);
  let photoData;
  if (withPhotoData) {
    photoData = [];
    for (const url of photos) photoData.push(await toDataUrl(url));
  }
  await updateAcc(uid, "backups", {}, (b) => {
    const prev = b[itemId] || {};
    b[itemId] = {
      id: itemId,
      title: details.title,
      price: Number(details.price?.amount ?? details.price),
      details,
      photos,
      photoData: photoData || prev.photoData,
      savedAt: Date.now(),
    };
    return b;
  });
}

export async function backupAll(uid) {
  const items = await getItems(uid, 0);
  let n = 0;
  for (const it of items) {
    try {
      await saveBackup(uid, it.id, await call(uid, "itemDetails", it.id));
      n++;
    } catch (e) {
      await log(uid, "Sauvegarde", `« ${it.title} » : ${e.message}`, "error");
    }
    await sleep(800);
  }
  await log(uid, "Sauvegarde", `${n} annonce(s) sauvegardée(s)`);
  return n;
}

// Republie une annonce sauvegardée (supprimée, vendue, ou stock à remettre en ligne).
export async function restore(uid, itemId, overrides = {}) {
  const b = (await getAcc(uid, "backups", {}))[itemId];
  if (!b) throw new Error("Aucune sauvegarde pour cette annonce");
  let photos = b.photoData;
  if (!photos?.length) {
    photos = [];
    for (const url of b.photos) photos.push(await toDataUrl(url));
  }
  const details = { ...b.details, ...overrides };
  const created = await call(uid, "createItem", details, photos, overrides.price, { cacheFrom: itemId });
  await setMeta(uid, created.id, { postedAt: Date.now(), restoredFrom: itemId });
  // La photo principale retouchée (effet repassé) est reprise telle quelle : la nouvelle annonce ne sera pas retouchée à nouveau.
  if (await isIroned(uid, itemId)) await markIroned(uid, created.id);
  // Copie (et non déplacement) : l'ancienne sauvegarde peut resservir.
  const originals = await getAcc(uid, `photoVault:${itemId}`, []);
  if (originals.length) await updateAcc(uid, `photoVault:${created.id}`, [], (cur) => (cur.length ? cur : originals));
  await saveBackup(uid, created.id, { ...details, photos: b.details.photos });
  await updateAcc(uid, "backups", {}, (all) => {
    all[created.id].photoData = b.photoData;
    return all;
  });
  await log(uid, "Sauvegarde", `« ${details.title} » remise en ligne (id ${created.id})`);
  return created;
}
