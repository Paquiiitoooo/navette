// File de publication : les annonces validées dans « Créer des annonces » attendent ici, puis sont publiées
// une par une à intervalle irrégulier, dans une plage horaire et avec un plafond par jour.
// Tourne là où tourne le compte (ordinateur ou serveur), à l'heure du vendeur (fuseau enregistré dans les réglages).
import { getAcc, setAcc, updateAcc, getConfig, log } from "../lib/storage.js";
import { uuid } from "../lib/util.js";
import { publishListing, catalogDetails } from "./creator.js";
import * as check from "./vintedCheck.js";

const INDEX = "publishQueue"; // entrées légères : titre, SKU, prix, miniature, état
const STATE = "publishState"; // { day, count, nextAt }
const payloadKey = (id) => `pubq:${id}`; // brouillon complet (photos comprises), stocké à part
const KEEP_DONE_DAYS = 7;
const MIN_GAP = 5 * 60000; // au moins 5 minutes entre deux annonces créées, publication et republication confondues

// Jour et minute de la journée dans le fuseau du vendeur.
function localNow(timeZone) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("fr-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

const inWindow = (minutes, start, end) => (end > start ? minutes >= start && minutes < end : minutes >= start || minutes < end);

// Intervalle irrégulier autour de la moyenne choisie : entre 60 % et 140 %.
const nextDelay = (avgMinutes) => Math.round(avgMinutes * (0.6 + Math.random() * 0.8) * 60000);

async function todayState(uid, cfg) {
  const { day } = localNow(cfg.timeZone);
  const st = await getAcc(uid, STATE, { day, count: 0, nextAt: 0 });
  return st.day === day ? st : { day, count: 0, nextAt: st.nextAt || 0 };
}

/** Ajoute des annonces à la fin de la file. Entrée : { title, sku, price, thumb, payload }. */
export async function enqueue(uid, entries) {
  const added = [];
  for (const e of entries) {
    const id = uuid();
    await setAcc(uid, payloadKey(id), e.payload);
    added.push({ id, title: e.title, sku: e.sku || "", price: e.price, thumb: e.thumb || "", addedAt: Date.now(), status: "queued" });
  }
  await updateAcc(uid, INDEX, [], (q) => [...q, ...added]);
  if (added.length) await log(uid, "Publication", `${added.length} annonce${added.length > 1 ? "s" : ""} ajoutée${added.length > 1 ? "s" : ""} à la file`);
  return state(uid);
}

export async function state(uid) {
  const cfg = (await getConfig(uid)).publish;
  const now = Date.now();
  // Les annonces publiées restent visibles quelques jours, puis disparaissent de la liste.
  const queue = (await getAcc(uid, INDEX, [])).filter((e) => e.status !== "published" || now - e.publishedAt < KEEP_DONE_DAYS * 86400000);
  const st = await todayState(uid, cfg);
  return { queue, config: cfg, today: st.count, nextAt: st.nextAt, local: localNow(cfg.timeZone), check: await check.state(uid) };
}

export async function remove(uid, id) {
  await updateAcc(uid, INDEX, [], (q) => q.filter((e) => e.id !== id));
  await chrome.storage.local.remove(`acc:${uid}:${payloadKey(id)}`);
  return state(uid);
}

export async function move(uid, id, dir) {
  await updateAcc(uid, INDEX, [], (q) => {
    const i = q.findIndex((e) => e.id === id);
    const j = i + (dir === "up" ? -1 : 1);
    if (i < 0 || j < 0 || j >= q.length) return q;
    const out = [...q];
    [out[i], out[j]] = [out[j], out[i]];
    return out;
  });
  return state(uid);
}

export async function retry(uid, id) {
  await check.resume(uid);
  await updateAcc(uid, INDEX, [], (q) => q.map((e) => (e.id === id ? { ...e, status: "queued", error: null } : e)));
  return state(uid);
}

// Correction d'une annonce refusée faute de taille : liste des tailles de sa catégorie, puis taille choisie.
export async function sizesFor(uid, id) {
  const payload = await getAcc(uid, payloadKey(id), null);
  if (!payload?.catalogId) return { sizes: [], sizeId: null };
  const d = await catalogDetails(uid, payload.catalogId);
  return { sizes: d.sizes || [], sizeId: payload.sizeId || null };
}

export async function setSize(uid, id, sizeId) {
  const payload = await getAcc(uid, payloadKey(id), null);
  if (!payload) throw new Error("Brouillon introuvable : retirez cette annonce et recréez-la.");
  await setAcc(uid, payloadKey(id), { ...payload, sizeId: Number(sizeId) || null });
  return retry(uid, id);
}

// Modification d'une annonce de la file avant publication : brouillon complet + listes de la catégorie.
export async function getDraft(uid, id) {
  const entry = (await getAcc(uid, INDEX, [])).find((e) => e.id === id);
  const payload = await getAcc(uid, payloadKey(id), null);
  if (!entry || !payload) throw new Error("Brouillon introuvable : retirez cette annonce et recréez-la.");
  const details = payload.catalogId ? await catalogDetails(uid, payload.catalogId).catch(() => null) : null;
  return { entry, payload, details };
}

const EDITABLE = ["title", "description", "price", "brandId", "brand", "sizeId", "statusId", "colorIds", "packageSizeId"];

/**
 * changes : champs modifiés (EDITABLE) et photoOrder (indices des photos gardées, dans le nouvel ordre), thumb.
 * Une annonce en erreur repart dans la file.
 */
export async function updateDraft(uid, id, changes) {
  const entry = (await getAcc(uid, INDEX, [])).find((e) => e.id === id);
  if (!entry) throw new Error("Annonce introuvable dans la file.");
  if (entry.status === "publishing" || entry.status === "published") throw new Error("Cette annonce est déjà en cours de publication ou publiée.");
  const payload = await getAcc(uid, payloadKey(id), null);
  if (!payload) throw new Error("Brouillon introuvable : retirez cette annonce et recréez-la.");
  const next = { ...payload };
  for (const k of EDITABLE) if (k in changes) next[k] = changes[k];
  next.title = String(next.title || "").trim().slice(0, 100);
  next.price = Number(next.price);
  if (!next.title) throw new Error("Le titre est vide.");
  if (!(next.price > 0)) throw new Error("Prix invalide.");
  if (Array.isArray(changes.photoOrder)) {
    const photos = changes.photoOrder.map((i) => payload.photos[i]).filter(Boolean);
    if (!photos.length) throw new Error("Gardez au moins une photo.");
    next.photos = photos;
  }
  await setAcc(uid, payloadKey(id), next);
  await updateAcc(uid, INDEX, [], (q) =>
    q.map((e) =>
      e.id === id
        ? { ...e, title: next.title, price: next.price, ...(changes.thumb ? { thumb: changes.thumb } : {}), ...(e.status === "error" ? { status: "queued", error: null } : {}) }
        : e,
    ),
  );
  await log(uid, "Publication", `« ${next.title} » modifiée dans la file`);
  return state(uid);
}

// Publie une entrée. Compte dans le plafond du jour.
async function publishOne(uid, entry, cfg) {
  const payload = await getAcc(uid, payloadKey(entry.id), null);
  const patch = (p) => updateAcc(uid, INDEX, [], (q) => q.map((e) => (e.id === entry.id ? { ...e, ...p } : e)));
  if (!payload) {
    await patch({ status: "error", error: "Brouillon introuvable : retirez cette annonce et recréez-la." });
    return;
  }
  await patch({ status: "publishing" });
  const st = await todayState(uid, cfg);
  try {
    const res = await publishListing(uid, payload);
    await patch({ status: "published", publishedAt: Date.now(), itemId: res.id, url: res.url, error: null });
    await setAcc(uid, "lastListingAt", Date.now());
    await chrome.storage.local.remove(`acc:${uid}:${payloadKey(entry.id)}`);
    st.count++;
  } catch (e) {
    // Pas maintenant (nuit, plafond du jour, 3 par heure) : l'annonce reste en attente, sans erreur.
    if (e.pace) {
      await patch({ status: "queued", error: null });
      st.nextAt = e.retryAt;
      await setAcc(uid, STATE, st);
      return;
    }
    // Vérification anti-robot : l'annonce reste en attente (rien à corriger dans l'annonce) et tout s'arrête.
    if (check.isCaptcha(e)) {
      await patch({ status: "queued", error: null });
      await check.block(uid, "Publication", e);
      return;
    }
    // Refus pour la taille : on note la taille réellement envoyée, pour distinguer « pas de taille » de « taille refusée ».
    let msg = /"size"|taille/i.test(e.message) ? `${e.message} — taille envoyée : ${payload.sizeId ? `n° ${payload.sizeId}` : "aucune"}, catégorie n° ${payload.catalogId}` : e.message;
    if (/"color"|couleur/i.test(e.message) && (payload.colorIds || []).some(Boolean)) msg = `${e.message} — couleurs envoyées : n° ${payload.colorIds.filter(Boolean).join(", ")}`;
    await patch({ status: "error", error: msg });
    await log(uid, "Publication", `« ${entry.title} » refusée : ${msg}`, "error");
  }
  st.nextAt = Date.now() + nextDelay(cfg.intervalMinutes);
  await setAcc(uid, STATE, st);
}

export async function publishNow(uid, id) {
  const cfg = (await getConfig(uid)).publish;
  const entry = (await getAcc(uid, INDEX, [])).find((e) => e.id === id);
  if (!entry) throw new Error("Annonce introuvable dans la file.");
  await publishOne(uid, entry, cfg);
  return state(uid);
}

// Tâche planifiée (chaque minute) : publie l'annonce suivante si c'est le moment.
export async function run(uid) {
  const cfg = (await getConfig(uid)).publish;
  if (cfg.paused) return;
  if (await check.blocked(uid)) return;
  const next = (await getAcc(uid, INDEX, [])).find((e) => e.status === "queued");
  if (!next) return;
  const st = await todayState(uid, cfg);
  if (st.count >= cfg.maxPerDay) return;
  const { minutes } = localNow(cfg.timeZone);
  if (!inWindow(minutes, cfg.startHour * 60, cfg.endHour * 60)) return;
  if (Date.now() < st.nextAt) return;
  if (Date.now() - (await getAcc(uid, "lastListingAt", 0)) < MIN_GAP) return;
  await publishOne(uid, next, cfg);
}
