// Dépôts de photos envoyés depuis le téléphone (page /depot), en attente d'import dans l'extension.
// Chaque dépôt est un dossier : meta.json (articles, SKU, ordre) et une image JPEG par photo.
import fs from "node:fs";
import path from "node:path";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

const DIR = path.join(process.env.DATA_DIR || "./data", "depot");
const MAX_PHOTOS = 500;
const MAX_AGE = 30 * 86400000; // dépôts non importés effacés après 30 jours
fs.mkdirSync(DIR, { recursive: true });

// Clé de dépôt : dérivée du jeton du serveur, elle ne permet que d'envoyer des photos.
// L'extension calcule la même (HMAC-SHA256 du mot « navette-depot » avec le jeton) pour le lien et le QR code.
export const depotKey = (token) => createHmac("sha256", token).update("navette-depot").digest("hex").slice(0, 40);

export function depotAuthorized(req, token) {
  const given = Buffer.from(req.headers.authorization?.replace(/^Bearer /, "") || "");
  const expected = Buffer.from(depotKey(token));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const err = (msg, httpStatus = 400) => Object.assign(new Error(msg), { httpStatus });
const safeId = (id) => {
  if (!/^[a-z0-9-]{8,40}$/.test(id)) throw err("Dépôt inconnu", 404);
  return id;
};
const metaFile = (id) => path.join(DIR, safeId(id), "meta.json");
const readMeta = (id) => {
  const f = metaFile(id);
  if (!fs.existsSync(f)) throw err("Dépôt inconnu", 404);
  return JSON.parse(fs.readFileSync(f, "utf8"));
};
const writeMeta = (m) => fs.writeFileSync(metaFile(m.id), JSON.stringify(m));
const summary = (m) => ({
  id: m.id,
  createdAt: m.createdAt,
  status: m.status,
  mode: m.mode,
  photos: m.photos.length,
  articles: m.mode === "groups" ? new Set(m.photos.map((p) => p.group)).size : null,
});

export function createBatch({ mode }) {
  const id = `${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
  fs.mkdirSync(path.join(DIR, id));
  const m = { id, createdAt: Date.now(), status: "uploading", mode: mode === "loose" ? "loose" : "groups", photos: [] };
  writeMeta(m);
  return summary(m);
}

// Une photo par requête (JPEG en base64), pour afficher la progression et reprendre en cas de coupure.
export function addPhoto(id, { data, group, sku, name, order }) {
  const m = readMeta(id);
  if (m.status !== "uploading") throw err("Ce dépôt est déjà terminé.");
  if (m.photos.length >= MAX_PHOTOS) throw err(`${MAX_PHOTOS} photos au maximum par dépôt.`);
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data || ""), "base64");
  if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) throw err("Ce fichier n'est pas une photo JPEG.");
  const n = Number.isInteger(order) ? order : m.photos.length;
  if (m.photos.some((p) => p.n === n)) return summary(m); // renvoi après coupure : déjà reçue
  fs.writeFileSync(path.join(DIR, id, `${n}.jpg`), buf);
  m.photos.push({ n, group: Number(group) || 0, sku: String(sku || "").trim().slice(0, 40), name: String(name || `photo-${n}.jpg`).slice(0, 120) });
  m.photos.sort((a, b) => a.n - b.n);
  writeMeta(m);
  return summary(m);
}

// Photo envoyée en binaire (image/jpeg), dès qu'elle est prête sur le téléphone : article et SKU sont fixés à la fin.
export function addPhotoRaw(id, buf, query) {
  return addPhoto(id, { data: buf, group: Number(query.get("group")) || 0, sku: query.get("sku") || "", name: query.get("name") || "", order: Number(query.get("n")) });
}

/** Fin du dépôt. photos (facultatif) : [{ n, group, sku }] dans l'ordre voulu ; les photos absentes de la liste sont effacées. */
export function finishBatch(id, { photos, mode } = {}) {
  const m = readMeta(id);
  if (mode) m.mode = mode === "loose" ? "loose" : "groups";
  if (Array.isArray(photos)) {
    const byN = new Map(m.photos.map((p) => [p.n, p]));
    const kept = [];
    for (const [order, a] of photos.entries()) {
      const p = byN.get(Number(a.n));
      if (!p) continue;
      kept.push({ ...p, group: Number(a.group) || 0, sku: String(a.sku || "").trim().slice(0, 40), order });
      byN.delete(p.n);
    }
    for (const p of byN.values()) fs.rmSync(path.join(DIR, id, `${p.n}.jpg`), { force: true });
    m.photos = kept;
  }
  if (!m.photos.length) {
    fs.rmSync(path.join(DIR, id), { recursive: true, force: true });
    throw err("Aucune photo reçue.");
  }
  m.status = "ready";
  writeMeta(m);
  return summary(m);
}

export function listBatches() {
  cleanup();
  return fs
    .readdirSync(DIR)
    .filter((d) => fs.existsSync(path.join(DIR, d, "meta.json")))
    .map((d) => summary(readMeta(d)))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export const getBatch = (id) => readMeta(id);

export function getPhoto(id, n) {
  readMeta(id);
  const f = path.join(DIR, safeId(id), `${Number(n)}.jpg`);
  if (!fs.existsSync(f)) throw err("Photo introuvable", 404);
  return { data: fs.readFileSync(f).toString("base64") };
}

export function deleteBatch(id) {
  fs.rmSync(path.join(DIR, safeId(id)), { recursive: true, force: true });
  return true;
}

function cleanup() {
  for (const d of fs.readdirSync(DIR)) {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(DIR, d, "meta.json"), "utf8"));
      if (Date.now() - m.createdAt > MAX_AGE) fs.rmSync(path.join(DIR, d), { recursive: true, force: true });
    } catch {
      // dossier incomplet : ignoré
    }
  }
}
