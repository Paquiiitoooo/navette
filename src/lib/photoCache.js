// Cache des photos envoyées à Vinted : à la republication, une photo déjà envoyée pour cette annonce n'est pas renvoyée,
// on réutilise l'identifiant que Vinted lui a donné. Économise le proxy facturé au gigaoctet (15 à 20 Mo par annonce).
// Par compte, indexé par annonce et par empreinte des octets de la photo :
//   photoCache: { "<itemId>": [{ hash, photoId, at }] }
// Une empreinte change dès que l'image change (retouche IA comprise). Purge : plus de 30 jours, 200 entrées au plus.
import { getAcc, updateAcc } from "./storage.js";

const KEY = "photoCache";
const MAX_AGE = 30 * 86400000;
const MAX_ENTRIES = 200;
const MAX_SIDE = 1600;

const bytesOf = async (source) => new Uint8Array(await (await fetch(source)).arrayBuffer());

/** Empreinte d'une photo : SHA-256 de ses octets, 16 premiers caractères hexadécimaux. */
export async function hashOf(source) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await bytesOf(source)));
  return Array.from(digest.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Identifiants Vinted connus pour les photos de cette annonce : { hash: photoId }. */
export async function lookup(uid, itemId) {
  if (!itemId) return {};
  const list = (await getAcc(uid, KEY, {}))[String(itemId)] || [];
  return Object.fromEntries(list.filter((e) => Date.now() - e.at < MAX_AGE).map((e) => [e.hash, e.photoId]));
}

/** Retient les photos d'une annonce publiée ([{ hash, photoId }]), puis purge le cache du compte. */
export async function store(uid, itemId, entries) {
  if (!itemId || !entries.length) return;
  const now = Date.now();
  await updateAcc(uid, KEY, {}, (cache) => {
    cache[String(itemId)] = entries.filter((e) => e.hash && e.photoId).map((e) => ({ hash: e.hash, photoId: String(e.photoId), at: now }));
    // Purge : entrées trop vieilles, puis les plus anciennes au-delà de 200.
    const all = [];
    for (const [id, list] of Object.entries(cache)) for (const e of list) if (now - e.at < MAX_AGE) all.push([id, e]);
    all.sort((a, b) => b[1].at - a[1].at);
    const out = {};
    for (const [id, e] of all.slice(0, MAX_ENTRIES)) (out[id] ||= []).push(e);
    return out;
  });
}

/**
 * Réduit une photo à 1600 px sur le plus grand côté, JPEG qualité 0.9, avant un envoi sans cache. Seulement là où
 * le navigateur sait redessiner une image (extension) ; sur le serveur, sans bibliothèque d'images, la photo part
 * telle quelle (celles de « Créer des annonces » et de Vinted font déjà 1600 px au plus).
 */
export async function compress(source) {
  if (typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") return source;
  try {
    const blob = await (await fetch(source)).blob();
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    if (scale === 1 && blob.type === "image/jpeg") {
      bmp.close();
      return source;
    }
    const canvas = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale));
    canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const out = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    const buf = new Uint8Array(await out.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return `data:image/jpeg;base64,${btoa(bin)}`;
  } catch {
    return source;
  }
}
