export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const randInt = (min, max) => Math.floor(min + Math.random() * (max - min + 1));

// Pause "humaine" entre deux actions Vinted, pour limiter les 429 et la détection.
export const humanDelay = (minS = 4, maxS = 12) => sleep(randInt(minS * 1000, maxS * 1000));

export const uuid = () => crypto.randomUUID();

export const DAY = 24 * 60 * 60 * 1000;

export const toCents = (v) => Math.round(Number(v) * 100);
export const fromCents = (c) => (c / 100).toFixed(2);

export function roundPrice(value) {
  // Vinted accepte les centimes, mais un prix "propre" convertit mieux.
  return Math.max(1, Math.round(value * 2) / 2);
}

/**
 * Remplace les variables d'un message : {prenom}, {pseudo}, {article}, {prix}, {prix_offre}, {reduction}.
 * Syntaxe {option1|option2} pour varier aléatoirement le texte (spintax).
 */
export function renderTemplate(text, vars = {}) {
  let out = text.replace(/\{([^{}]*\|[^{}]*)\}/g, (_, opts) => {
    const list = opts.split("|");
    return list[randInt(0, list.length - 1)];
  });
  out = out.replace(/\{(\w+)\}/g, (m, key) => (vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : m));
  return out.replace(/ {2,}/g, " ").trim();
}

export function firstName(user) {
  const raw = user?.real_name || user?.first_name || user?.login || "";
  const name = raw.split(/[\s._-]/)[0] || raw;
  return name ? name.charAt(0).toUpperCase() + name.slice(1) : "";
}

export function pick(arr) {
  return arr[randInt(0, arr.length - 1)];
}

export function todayKey(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

export function monthKey(d) {
  return new Date(d).toISOString().slice(0, 7);
}

// Photo de couverture d'une annonce, quelle que soit la forme renvoyée par Vinted : `photo` (ancienne forme)
// ou `photos` (liste, avec la principale marquée is_main), miniature 310x430 ou 150x210 de préférence.
export function coverPhoto(item, sizes = ["thumb310x430", "thumb150x210"]) {
  const photos = Array.isArray(item?.photos) ? item.photos : [];
  const p = item?.photo || photos.find((x) => x?.is_main) || photos[0];
  if (!p) return "";
  if (typeof p === "string") return p;
  for (const type of sizes) {
    const t = p.thumbnails?.find((x) => x.type === type);
    if (t?.url) return t.url;
  }
  return p.url || p.full_size_url || p.image_url || "";
}
