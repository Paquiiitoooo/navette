// Retouche « effet repassé » à la main : rien n'est automatique. Dans la file de republication, on génère une version
// de la photo principale, on la regarde, on la valide (ou on régénère, ou on renonce). À la republication, la photo
// validée passe en premier ET la photo d'origine reste juste derrière : l'acheteur voit le vrai vêtement et l'originale
// n'est jamais perdue. Un panneau permet aussi de défaire les retouches déjà publiées, sans republier (favoris gardés).
import { call, toDataUrl } from "../lib/vinted.js";
import { getAcc, setAcc, updateAcc, log } from "../lib/storage.js";
import { ironPhoto } from "../lib/iron.js";
import { getItems, syncWardrobe } from "./items.js";

const draftKey = (id) => `repostIron:${id}`;

// ---------- Coffre des photos d'origine ----------
// Toute photo passée par l'IA est d'abord copiée ici (image complète, sur l'ordinateur ou le serveur, pas chez Vinted) :
// même si l'annonce est supprimée, republiée ou modifiée, l'originale reste. Une clé par annonce, déplacée à chaque
// republication avec l'annonce. [{ photoId, data (data URL), at }]
const vaultKey = (id) => `photoVault:${id}`;
export const vault = (uid, itemId) => getAcc(uid, vaultKey(itemId), []);
async function keepOriginal(uid, itemId, photoId, data) {
  await updateAcc(uid, vaultKey(itemId), [], (list) => (list.some((x) => x.photoId === String(photoId)) ? list : [...list, { photoId: String(photoId), data, at: Date.now() }]));
}
/** Suit l'annonce quand elle change d'identifiant (republication, remise en ligne). */
export async function moveVault(uid, oldId, newId) {
  const list = await vault(uid, oldId);
  if (!list.length) return;
  await updateAcc(uid, vaultKey(newId), [], (cur) => [...cur, ...list.filter((x) => !cur.some((c) => c.photoId === x.photoId))]);
  await chrome.storage.local.remove(`acc:${uid}:${vaultKey(oldId)}`);
}
const fullUrl = (p) => p?.full_size_url || p?.url || p?.thumbnails?.find((t) => t.type === "thumb310x430")?.url || "";
const thumbUrl = (p) => p?.thumbnails?.find((t) => t.type === "thumb310x430")?.url || p?.url || p?.full_size_url || "";

// ---------- Assistant de la file de republication ----------

/** Génère (ou régénère) la version repassée d'une photo de l'annonce. Rien n'est publié. */
export async function preview(uid, itemId, photoId) {
  const d = await call(uid, "itemDetails", itemId);
  const photos = d.photos || [];
  const p = photos.find((x) => String(x.id) === String(photoId)) || photos[0];
  if (!p) throw new Error("Annonce sans photo.");
  const before = await toDataUrl(fullUrl(p));
  await keepOriginal(uid, itemId, p.id, before); // l'originale d'abord, avant tout appel à l'IA
  const image = await ironPhoto(before, { fresh: true });
  const draft = { photoId: String(p.id), image, at: Date.now(), validated: false };
  await setAcc(uid, draftKey(itemId), draft);
  return { photoId: draft.photoId, before: fullUrl(p), after: image, validated: false };
}

/** Version déjà générée pour cette annonce (pour rouvrir la fenêtre sans repayer). */
export async function current(uid, itemId) {
  const draft = await getAcc(uid, draftKey(itemId), null);
  return draft ? { photoId: draft.photoId, after: draft.image, validated: draft.validated } : null;
}

/** Valide la version générée : elle sera la photo principale à la republication, l'originale juste derrière. */
export async function accept(uid, itemId) {
  const draft = await getAcc(uid, draftKey(itemId), null);
  if (!draft) throw new Error("Aucune version générée pour cette annonce.");
  await setAcc(uid, draftKey(itemId), { ...draft, validated: true });
  await updateAcc(uid, "repostQueue", [], (q) => q.map((e) => (String(e.id) === String(itemId) ? { ...e, firstPhotoId: draft.photoId, ironed: true } : e)));
  return true;
}

/** Renonce à la retouche : la photo d'origine reste la principale. */
export async function discard(uid, itemId) {
  await chrome.storage.local.remove(`acc:${uid}:${draftKey(itemId)}`);
  await updateAcc(uid, "repostQueue", [], (q) =>
    q.map((e) => {
      if (String(e.id) !== String(itemId)) return e;
      const rest = { ...e };
      delete rest.ironed;
      return rest;
    }),
  );
  return true;
}

/** Photo validée à utiliser à la republication (null sinon), et ménage une fois utilisée. */
export async function validatedFor(uid, itemId, photoId) {
  const draft = await getAcc(uid, draftKey(itemId), null);
  if (!draft?.validated || (photoId && String(draft.photoId) !== String(photoId))) return null;
  return draft.image;
}
export const forget = (uid, itemId) => chrome.storage.local.remove(`acc:${uid}:${draftKey(itemId)}`);

// ---------- Défaire les retouches déjà publiées ----------

/** Annonces en ligne dont la photo principale a été retouchée par l'IA, avec toutes leurs photos. */
export async function ironedList(uid) {
  const marks = await getAcc(uid, "ironedItems", {});
  const items = (await getItems(uid)).filter((it) => marks[String(it.id)]);
  const out = [];
  for (const it of items) {
    const d = await call(uid, "itemDetails", it.id).catch(() => null);
    if (!d) continue;
    const originals = await vault(uid, it.id);
    out.push({ id: String(it.id), title: d.title, url: d.url || it.url || "", at: marks[String(it.id)], hasOriginal: originals.length > 0, photos: (d.photos || []).map((p) => ({ id: String(p.id), thumb: thumbUrl(p), full: fullUrl(p) })) });
  }
  return out;
}

const unmark = (uid, itemId) =>
  updateAcc(uid, "ironedItems", {}, (m) => {
    const next = { ...m };
    delete next[String(itemId)];
    return next;
  });

/** Retire la photo principale (la retouche IA) : la photo suivante, une vraie, devient la principale. Sans republier. */
export async function removeMain(uid, itemId) {
  const d = await call(uid, "itemDetails", itemId);
  const photos = d.photos || [];
  if (photos.length < 2) throw new Error("L'annonce n'a qu'une photo : remplacez-la plutôt par une photo de votre galerie.");
  await call(uid, "updateItem", itemId, { photos: photos.slice(1) });
  await unmark(uid, itemId);
  await syncWardrobe(uid).catch(() => {});
  await log(uid, "Retouche", `« ${d.title} » : photo retouchée retirée, la photo suivante est maintenant la principale`);
  return true;
}

/** Remplace la photo principale par une photo choisie (data URL), sans republier. */
export async function replaceMain(uid, itemId, dataUrl) {
  const d = await call(uid, "itemDetails", itemId);
  const id = await call(uid, "uploadPhoto", dataUrl);
  if (!id) throw new Error("Vinted n'a pas accepté la photo.");
  await call(uid, "updateItem", itemId, { photos: [{ id }, ...(d.photos || []).slice(1)] });
  await unmark(uid, itemId);
  await syncWardrobe(uid).catch(() => {});
  await log(uid, "Retouche", `« ${d.title} » : photo principale remplacée par une photo de la galerie`);
  return true;
}

/** Remet la photo d'origine (gardée dans le coffre) à la place de la photo IA, sans republier. */
export async function restoreOriginal(uid, itemId) {
  const list = await vault(uid, itemId);
  if (!list.length) throw new Error("Aucune photo d'origine sauvegardée pour cette annonce (retouche faite avant la sauvegarde automatique).");
  const d = await call(uid, "itemDetails", itemId);
  const id = await call(uid, "uploadPhoto", list[list.length - 1].data);
  if (!id) throw new Error("Vinted n'a pas accepté la photo.");
  await call(uid, "updateItem", itemId, { photos: [{ id }, ...(d.photos || []).slice(1)] });
  await unmark(uid, itemId);
  await syncWardrobe(uid).catch(() => {});
  await log(uid, "Retouche", `« ${d.title} » : photo d'origine remise en premier`);
  return true;
}

/** La retouche convient : l'annonce sort de la liste « à vérifier ». */
export const keep = (uid, itemId) => unmark(uid, itemId);
