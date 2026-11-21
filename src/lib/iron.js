// Effet « repassé » sur la photo principale : les plis du tissu sont lissés par un modèle d'édition d'image de Google
// (le moins cher qui sache retoucher une photo, environ 3,4 centimes l'image). Rien d'autre ne doit changer : même
// vêtement, mêmes couleurs, logos, défauts et fond. En cas d'échec, la photo d'origine est gardée.
import { getSettings, getAcc, updateAcc, log } from "./storage.js";

const MODEL = "gemini-3.1-flash-lite-image";
const BASE = "https://generativelanguage.googleapis.com";

// Retouche de surface uniquement : les plis disparaissent franchement, mais rien ne bouge (essais de novembre 2026 :
// une consigne « comme repassé par un pro » faisait aussi remettre les manches droites, trop parfait).
const PROMPT =
  "Retouch this photo of a second-hand garment. This is a surface retouch only, like a photo editor removing wrinkles with a healing " +
  "brush: remove the wrinkles, creases and crumpled folds from the fabric thoroughly, so every part of the garment looks smooth, as if " +
  "it had been steamed while lying exactly where it is. Do NOT move, straighten, reposition, resize or reshape anything: the sleeves, " +
  "hood, collar, pockets, hem and drawstrings must stay at exactly the same place and angle, and the outline of the garment must stay " +
  "identical, including any asymmetry or slightly messy placement. Do not tidy up or improve the layout. Keep the same framing and " +
  "camera angle, colours, fabric texture, logos, labels, prints, seams, ribbing, buttons, zips and any real defect (stains, holes, " +
  "pilling, fading), and the same background and lighting. Do not add or remove any object.";

// Rapports largeur:hauteur acceptés par le modèle : on prend le plus proche de la photo pour ne pas la recadrer.
const RATIOS = ["1:1", "3:2", "2:3", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9"];

/** Dimensions d'une image JPEG, PNG ou WebP en data URL, lues dans son en-tête (marche aussi côté serveur). */
export function imageSize(dataUrl) {
  const b64 = String(dataUrl).split(",")[1] || "";
  const bin = atob(b64.slice(0, 200000));
  const at = (i) => bin.charCodeAt(i);
  const u16 = (i) => (at(i) << 8) | at(i + 1);
  if (bin.startsWith("\x89PNG")) return { width: (u16(16) << 16) | u16(18), height: (u16(20) << 16) | u16(22) };
  if (bin.startsWith("RIFF") && bin.slice(8, 12) === "WEBP") {
    const kind = bin.slice(12, 16);
    if (kind === "VP8X") return { width: 1 + (at(24) | (at(25) << 8) | (at(26) << 16)), height: 1 + (at(27) | (at(28) << 8) | (at(29) << 16)) };
    if (kind === "VP8 ") return { width: (at(26) | (at(27) << 8)) & 0x3fff, height: (at(28) | (at(29) << 8)) & 0x3fff };
    if (kind === "VP8L") {
      const b = at(21) | (at(22) << 8) | (at(23) << 16) | (at(24) << 24);
      return { width: 1 + (b & 0x3fff), height: 1 + ((b >> 14) & 0x3fff) };
    }
  }
  if (at(0) === 0xff && at(1) === 0xd8) {
    for (let i = 2; i < bin.length - 9; ) {
      if (at(i) !== 0xff) { i++; continue; }
      const m = at(i + 1);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { width: u16(i + 7), height: u16(i + 5) };
      i += 2 + u16(i + 2);
    }
  }
  return null;
}

const ratioOf = (s) => { const [w, h] = s.split(":").map(Number); return w / h; };

function nearestRatio(size) {
  if (!size?.width || !size?.height) return "3:4";
  const gap = (s) => Math.abs(Math.log(ratioOf(s) / (size.width / size.height)));
  return RATIOS.reduce((best, s) => (gap(s) < gap(best) ? s : best));
}

// Toutes les images de la réponse, quelle que soit sa forme (API Interactions ou generateContent). La réponse
// Interactions recopie aussi la photo envoyée : on garde la dernière image qui n'est pas celle d'origine.
function findImages(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.type === "image" && typeof node.data === "string" && node.data.length > 100) out.push({ data: node.data, mime: node.mime_type || node.mimeType || "image/png" });
  const inline = node.inlineData || node.inline_data;
  if (inline?.data && /^image\//.test(inline.mimeType || inline.mime_type || "image/")) out.push({ data: inline.data, mime: inline.mimeType || inline.mime_type || "image/png" });
  for (const v of Array.isArray(node) ? node : Object.values(node)) findImages(v, out);
  return out;
}

async function post(path, key, body, extraHeaders = {}) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": key, ...extraHeaders },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const msg = json?.error?.message || `Google a répondu ${res.status}`;
    const reason = (json?.error?.details || []).find((d) => d.reason)?.reason || "";
    throw Object.assign(new Error(msg), { status: res.status, reason });
  }
  return json;
}

// Squelette lisible d'une réponse : les longues chaînes (images en base64) sont remplacées par leur taille.
function skeleton(json) {
  const s = JSON.stringify(json, (k, v) => (typeof v === "string" && v.length > 120 ? `<${v.length} car.>` : v));
  return s.length > 1500 ? `${s.slice(0, 1500)}…` : s;
}

/** Lisse les plis d'une photo : renvoie la photo retouchée (data URL). */
export async function ironPhoto(dataUrl) {
  return (await ironPhotoDetailed(dataUrl)).image;
}

/** Essai depuis les réglages : la photo retouchée et de quoi comprendre ce que Google a renvoyé. */
export async function ironTest(dataUrl) {
  const r = await ironPhotoDetailed(dataUrl);
  const a = imageSize(dataUrl);
  const b = imageSize(r.image);
  return {
    image: r.image,
    info: `Modèle ${MODEL}, via ${r.via}. ${r.count} image(s) dans la réponse. Envoyée ${a ? `${a.width}×${a.height}` : "?"}, reçue ${b ? `${b.width}×${b.height}` : "?"} (${Math.round((r.image.length * 3) / 4 / 1024)} Ko). Réponse : ${r.skeleton}`,
  };
}

// Chaque image produite est facturée (environ 3,4 centimes) : une même photo avec la même consigne n'est jamais
// renvoyée deux fois à Google tant que le processus tourne (essais répétés, republication qui échoue puis reprend).
const cache = new Map();
const CACHE_MAX = 30;

async function cacheKey(data) {
  const bytes = new TextEncoder().encode(`${MODEL}|${PROMPT}|${data}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function ironPhotoDetailed(dataUrl) {
  const key = await cacheKey(String(dataUrl).split(",")[1] || "");
  if (cache.has(key)) return { ...cache.get(key), via: `${cache.get(key).via}, déjà retouchée (cache, rien de facturé)` };
  const r = await ironUncached(dataUrl);
  cache.set(key, r);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return r;
}

async function ironUncached(dataUrl) {
  const { geminiKey } = await getSettings();
  if (!geminiKey) throw new Error("Clé API Google (Gemini) manquante (Réglages)");
  const [, mime = "image/jpeg", data = ""] = String(dataUrl).match(/^data:([^;]+);base64,(.*)$/) || [];
  if (!data) throw new Error("Photo illisible");
  const aspect = nearestRatio(imageSize(dataUrl));

  // L'API Interactions est l'API actuelle de Google ; generateContent ne sert qu'en secours si elle refuse la requête
  // elle-même (erreur 400 ou 404, rien de facturé). Une réponse reçue a déjà été facturée : on ne relance jamais derrière.
  const attempts = [
    ["interactions", () =>
      post("/v1beta/interactions", geminiKey, {
        model: MODEL,
        input: [{ type: "text", text: PROMPT }, { type: "image", mime_type: mime, data }],
        response_format: { type: "image", aspect_ratio: aspect, image_size: "1K" },
      }, { "Api-Revision": "2026-05-20" })],
    ["generateContent", () =>
      post(`/v1beta/models/${MODEL}:generateContent`, geminiKey, {
        contents: [{ role: "user", parts: [{ text: PROMPT }, { inline_data: { mime_type: mime, data } }] }],
        generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: aspect } },
      })],
  ];
  let lastError;
  for (const [via, attempt] of attempts) {
    try {
      const json = await attempt();
      const all = findImages(json);
      const images = all.filter((img) => img.data !== data);
      const img = images[images.length - 1];
      if (img) return { image: `data:${img.mime};base64,${img.data}`, via, count: all.length, skeleton: skeleton(json) };
      throw new Error(`Google n'a pas renvoyé de photo retouchée (photo refusée par son filtre ?) : ${skeleton(json)}`);
    } catch (e) {
      if (e.status === 401 || e.status === 403 || /API_KEY/.test(e.reason)) throw new Error(`Clé Google refusée : ${e.message}`);
      if (e.status === 429) throw new Error(`Quota Google atteint : ${e.message}`);
      if (e.status !== 400 && e.status !== 404) throw e;
      lastError = e;
    }
  }
  throw lastError;
}

/**
 * Retouche la photo principale d'une annonce si l'option est active. Ne lève jamais : en cas d'échec, l'ordre et les
 * photos d'origine sont gardés et l'erreur est notée dans l'activité.
 */
export async function ironMain(uid, photos, title = "") {
  const { ironMain: on, geminiKey } = await getSettings();
  if (!on || !geminiKey || !photos?.length) return { photos, ironed: false };
  try {
    const first = await ironPhoto(photos[0]);
    return { photos: [first, ...photos.slice(1)], ironed: true };
  } catch (e) {
    await log(uid, "Retouche", `Photo principale de « ${title} » gardée telle quelle : ${e.message}`, "warn");
    return { photos, ironed: false };
  }
}

// Annonces dont la photo principale est déjà retouchée : à la republication, on ne la retouche pas une deuxième fois.
export const isIroned = async (uid, itemId) => !!(await getAcc(uid, "ironedItems", {}))[String(itemId)];
export const markIroned = (uid, itemId, previousId) =>
  updateAcc(uid, "ironedItems", {}, (m) => {
    const next = { ...m, [String(itemId)]: Date.now() };
    if (previousId) delete next[String(previousId)];
    return next;
  });
