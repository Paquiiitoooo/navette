// Côté service worker : appelle l'API Vinted au nom d'un compte du coffre (voir session.js).
import { client } from "./session.js";

export async function call(uid, op, ...args) {
  const api = client(uid);
  if (!api[op]) throw new Error(`Opération inconnue: ${op}`);
  return api[op](...args);
}

// Photos : téléchargées ici puis renvoyées à Vinted sous forme de data URL.
export async function toDataUrl(url) {
  if (url.startsWith("data:")) return url;
  const blob = await (await fetch(url)).blob();
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return `data:${blob.type || "image/jpeg"};base64,${btoa(bin)}`;
}

export function photoUrls(item) {
  return (item.photos || [])
    .map((p) => p.full_size_url || p.url || p.thumbnails?.find((t) => t.type === "thumb310x430")?.url)
    .filter(Boolean);
}
