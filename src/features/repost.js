// Republication automatique : recrée l'annonce (nouvelles photos envoyées, même contenu, ou texte réécrit par l'IA si l'option est active)
// puis supprime l'ancienne, ce qui la remet en tête des résultats de recherche.
import { call, toDataUrl, photoUrls } from "../lib/vinted.js";
import { getAcc, setAcc, getConfig, getSettings, log } from "../lib/storage.js";
import { humanDelay } from "../lib/util.js";
import { getItems, isActive, postedAt, remapItemId, setMeta, syncWardrobe } from "./items.js";
import { saveBackup } from "./backup.js";
import { rewriteListing, foldedPhoto } from "../lib/ai.js";
import { isIroned, markIroned } from "../lib/iron.js";
import * as retouch from "./retouch.js";
import * as check from "./vintedCheck.js";
import * as pace from "./pace.js";
import { styleExamples } from "./creator.js";

// Photo principale selon le vêtement : hauts (pas les blousons, doudounes, manteaux) → la photo pliée, bien à plat ;
// jeans et pantalons → la photo à plat en longueur, une jambe repliée vers le haut.
const TOP = /(pull|pullover|sweat|sweatshirt|hoodie|t-?shirt|tee-?shirt|\btee\b|gilet|cardigan|polo|col roul[ée]|maille|tricot|jumper|crewneck|chemise|surchemise|veste)/i;
const OUTERWEAR = /(blouson|doudoune|parka|manteau|bomber|coupe-?vent|anorak|puffer|trench|caban)/i;
const BOTTOM = /(\bjeans?\b|denim|pantalon|chino|cargo|jogging|jogger)/i;

export function photoKind(title = "") {
  if (OUTERWEAR.test(title)) return null;
  if (TOP.test(title)) return "top";
  if (BOTTOM.test(title)) return "bottom";
  return null;
}

async function foldedFirst(uid, details, photos) {
  const kind = photoKind(details.title || "");
  if (photos.length < 2 || !kind) return photos;
  try {
    // Miniatures de Vinted (310 px) : quelques centaines de tokens pour toute l'annonce.
    const thumbs = [];
    for (const p of (details.photos || []).slice(0, 8)) {
      const url = p.thumbnails?.find((t) => t.type === "thumb310x430")?.url || p.url;
      const [, media_type, data] = (url ? await toDataUrl(url) : "").match(/^data:([^;]+);base64,(.*)$/) || [];
      thumbs.push({ media_type: /png|webp|gif/.test(media_type) ? media_type : "image/jpeg", data: data || "" });
    }
    if (thumbs.some((t) => !t.data) || thumbs.length !== Math.min(8, photos.length)) return photos;
    const i = await foldedPhoto({ thumbs, kind });
    return i > 0 ? [photos[i], ...photos.filter((_, k) => k !== i)] : photos;
  } catch {
    return photos; // sans clé API ou en cas d'erreur, l'ordre ne change pas
  }
}

const attrTitle = (d, code) => (d.item_attributes || []).find((a) => a.code === code)?.title || "";

// Ligne de référence (SKU) d'une description : « Réf. : DEP12 » écrit par Navette, ou « SKU : … » / « Ref : … » à la main.
const SKU_RE = /^[ \t]*(?:réf\.?|ref\.?|sku)[ \t]*:[ \t]*\S.*$/im;
export const skuLine = (desc = "") => String(desc).match(SKU_RE)?.[0].trim() || "";

/** Remet la ligne SKU à la fin de la description si elle n'y est plus (réécriture IA, modification à la main…). */
export function withSkuLine(desc, line) {
  const text = String(desc || "").trimEnd();
  if (!line || skuLine(text)) return text;
  return `${text}\n\n${line}`;
}

// Référence de l'annonce : dans sa description, sinon celle notée par Navette à la création.
async function skuOf(uid, itemId, details) {
  const line = skuLine(details.description);
  if (line) return line;
  const sku = (await getAcc(uid, "itemMeta", {}))[itemId]?.sku;
  return sku ? `Réf. : ${sku}` : "";
}

/**
 * Annonces en ligne dont la description a perdu sa référence, alors que Navette la connaît (notée à la création).
 * dryRun : liste seulement ; sinon remet « Réf. : … » à la fin de chaque description, sans republier.
 */
export async function restoreSkus(uid, { dryRun = true } = {}) {
  const meta = await getAcc(uid, "itemMeta", {});
  const items = (await getItems(uid)).filter((it) => meta[it.id]?.sku);
  const { delayMin, delayMax } = await getSettings();
  const missing = [];
  for (const it of items) {
    const d = await call(uid, "itemDetails", it.id).catch(() => null);
    if (!d || skuLine(d.description)) continue;
    missing.push({ id: String(it.id), title: d.title, sku: meta[it.id].sku, description: d.description });
  }
  if (dryRun) return missing.map(({ id, title, sku }) => ({ id, title, sku }));
  let done = 0;
  for (const [k, m] of missing.entries()) {
    if (k) await humanDelay(delayMin, delayMax);
    try {
      await call(uid, "updateItem", m.id, { description: withSkuLine(m.description, `Réf. : ${m.sku}`) });
      done++;
    } catch (e) {
      await log(uid, "Republication", `Référence non remise sur « ${m.title} » : ${e.message}`, "error");
    }
  }
  if (done) await log(uid, "Republication", `Référence remise dans la description de ${done} annonce${done > 1 ? "s" : ""}`);
  return { done, total: missing.length };
}

// Nouveau titre et nouvelle description par l'IA. En cas d'échec, l'annonce est republiée telle quelle.
// La ligne SKU de l'ancienne description est toujours recopiée à la fin de la nouvelle.
async function rewritten(uid, details) {
  try {
    const style = await styleExamples(uid).catch(() => []);
    const r = await rewriteListing({
      item: {
        title: details.title,
        description: details.description,
        brand: details.brand_dto?.title || details.brand || "",
        size: details.size_title || attrTitle(details, "size"),
        condition: details.status || attrTitle(details, "condition"),
        price: Number(details.price?.amount ?? details.price) || null,
      },
      style,
    });
    return { ...details, title: r.title, description: withSkuLine(r.description, await skuOf(uid, details.id, details)) };
  } catch (e) {
    await log(uid, "Republication", `Réécriture impossible pour « ${details.title} » (${e.message}) : republiée telle quelle.`, "error");
    return details;
  }
}

// Photos d'une annonce dans leur ordre, avec l'identifiant Vinted de chacune (pour le choix de la photo principale).
const photoList = (details) =>
  (details.photos || [])
    .map((p) => ({ id: String(p.id), url: p.full_size_url || p.url || p.thumbnails?.find((t) => t.type === "thumb310x430")?.url }))
    .filter((p) => p.url);

/**
 * @param {object} [opts]
 * @param {number} [opts.price]          nouveau prix (sinon le prix actuel)
 * @param {boolean} [opts.rewrite]       réécriture par l'IA (sinon le réglage)
 * @param {string} [opts.firstPhotoId]   photo à mettre en premier, choisie dans la file (remplace le choix automatique)
 * @param {boolean} [opts.ironed]        une version repassée de cette photo a été validée dans la file
 */
export async function repostItem(uid, itemId, { price, rewrite, firstPhotoId, ironed: useIroned } = {}) {
  await pace.guard(uid, "repost"); // nuit, 12 par jour, 2 h entre deux republications
  const details = await call(uid, "itemDetails", itemId);
  const cfg = (await getConfig(uid)).repost;
  rewrite ??= !!cfg.rewrite;
  let list = photoList(details);
  if (!list.length) list = photoUrls(details).map((url, i) => ({ id: `n${i}`, url }));
  const chosen = firstPhotoId ? list.findIndex((p) => p.id === String(firstPhotoId)) : -1;
  if (chosen > 0) list = [list[chosen], ...list.filter((_, i) => i !== chosen)];
  let photos = [];
  for (const p of list) photos.push(await toDataUrl(p.url));
  if (!photos.length) throw new Error("Annonce sans photo, republication impossible");
  const original = photos;
  // Photo principale déjà retouchée lors d'une publication précédente : ordre gardé tel quel.
  const alreadyIroned = (await isIroned(uid, itemId)) && chosen <= 0;
  let folded = false;
  if (chosen < 0 && !alreadyIroned && cfg.foldedFirst !== false) {
    photos = await foldedFirst(uid, details, photos);
    folded = photos !== original;
  }
  // Version repassée validée à la main dans la file : elle passe en premier, la photo d'origine juste derrière.
  const ironedImage = useIroned ? await retouch.validatedFor(uid, itemId, list[0]?.id) : null;
  if (ironedImage) photos = [ironedImage, ...photos].slice(0, 20);
  const ironed = !!ironedImage;

  // Sauvegarde avant toute modification : si la création échoue, rien n'est perdu.
  await saveBackup(uid, itemId, details);

  // On crée d'abord la nouvelle annonce, on ne supprime l'ancienne qu'en cas de succès.
  const base = { ...details, description: withSkuLine(details.description, await skuOf(uid, itemId, details)) };
  const src = rewrite ? await rewritten(uid, base) : base;
  const created = await call(uid, "createItem", src, photos, price, { cacheFrom: itemId });
  await pace.note(uid, "repost");
  created.rewritten = src !== base;
  created.folded = folded;
  created.ironed = ironed;
  if (ironed || alreadyIroned) await markIroned(uid, created.id, itemId);
  if (useIroned) await retouch.forget(uid, itemId);
  await retouch.moveVault(uid, itemId, created.id); // les photos d'origine suivent l'annonce
  await setAcc(uid, "lastListingAt", Date.now());
  await call(uid, "deleteItem", itemId);
  await remapItemId(uid, itemId, created.id);
  const prevCount = (await getAcc(uid, "itemMeta", {}))[created.id]?.repostCount || 0;
  await setMeta(uid, created.id, { postedAt: Date.now(), repostCount: prevCount + 1 });
  await saveBackup(uid, created.id, await call(uid, "itemDetails", created.id).catch(() => details));
  return created;
}

// Annonces qui ont une conversation (question, offre, message aux favoris…). La republication change l'identifiant
// de l'annonce : la conversation resterait rattachée à l'ancienne, supprimée. On ne touche donc jamais à ces annonces.
// L'annonce de chaque conversation est mémorisée (elle ne change pas) pour ne lire chaque conversation qu'une fois.
async function itemsInConversation(uid) {
  const convs = await call(uid, "inbox", 3);
  const known = await getAcc(uid, "convItems", {});
  const ids = new Set();
  let fetched = 0;
  let unknown = 0;
  let changed = false;
  for (const c of convs) {
    let itemId = c.item_id ?? c.item?.id ?? c.transaction?.item_id ?? known[c.id];
    if (!itemId && fetched < 40) {
      fetched++;
      const conv = await call(uid, "conversation", c.id).catch(() => null);
      itemId = conv?.transaction?.item_id ?? conv?.item?.id ?? null;
      // Conversation lue mais sans annonce (lot, annonce disparue) : notée « - » pour ne pas la relire.
      if (conv) {
        known[c.id] = itemId ? String(itemId) : "-";
        itemId ??= "-";
        changed = true;
      }
    }
    if (!itemId) unknown++; // conversation illisible ou pas encore lue : on ne prend pas de risque
    else if (itemId !== "-") ids.add(String(itemId));
  }
  if (changed) await setAcc(uid, "convItems", known);
  return { ids, complete: unknown === 0 };
}

// Seules les annonces qui n'intéressent personne sont republiées : aucun favori, aucune conversation (les vues
// ne comptent pas : quelques vues sans suite, c'est une annonce qui n'accroche pas). Les autres gardent leur historique.
export const isDead = (it) => !it.favourite_count;

export async function run(uid) {
  const cfg = (await getConfig(uid)).repost;
  if (!cfg.enabled) return;
  const queued = new Set((await getAcc(uid, QUEUE, [])).map((e) => String(e.id)));
  const items = await getItems(uid, 0);
  const meta = await getAcc(uid, "itemMeta", {});
  const excluded = new Set(cfg.excludedIds.map(String));
  const minAge = cfg.intervalHours * 3600 * 1000;

  const dead = items
    .filter((it) => isActive(it) && !excluded.has(String(it.id)) && isDead(it))
    .filter((it) => Date.now() - postedAt(it, meta) >= minAge);
  if (!dead.length) return;

  const talk = await itemsInConversation(uid);
  if (!talk.complete) {
    // Conversations pas encore toutes lues : on attend le prochain passage plutôt que de risquer d'en casser une.
    await log(uid, "Republication", "Lecture des conversations en cours, republication au prochain passage.");
    return;
  }
  const candidates = dead
    .filter((it) => !talk.ids.has(String(it.id)) && !queued.has(String(it.id)))
    .sort((a, b) => postedAt(a, meta) - postedAt(b, meta))
    .slice(0, cfg.perRun);

  if (candidates.length) await enqueue(uid, candidates.map((it) => it.id), "automatique");
}

// ---------------- File de republication ----------------
// Les annonces cochées (bouton « Republier ») et celles de la republication automatique attendent ici,
// puis sont republiées une par une, espacées d'un délai irrégulier, pour ne pas créer une rafale d'annonces.

const QUEUE = "repostQueue"; // [{ id, title, addedAt, firstPhotoId?, price? }]
const QSTATE = "repostQueueState"; // { nextAt }
const MIN_GAP = 5 * 60000; // au moins 5 minutes après la dernière annonce créée (publication comprise)
const nextDelay = (avg) => Math.round(Math.max(1, avg) * (0.6 + Math.random() * 0.8) * 60000);

export async function queueState(uid) {
  const cfg = (await getConfig(uid)).repost;
  const queue = await getAcc(uid, QUEUE, []);
  const { nextAt = 0 } = await getAcc(uid, QSTATE, {});
  const last = await getAcc(uid, "lastListingAt", 0);
  return { queue, nextAt: queue.length ? Math.max(nextAt, last + MIN_GAP, Date.now()) : null, queueMinutes: cfg.queueMinutes, check: await check.state(uid) };
}

export async function enqueue(uid, ids, source = "") {
  const items = await getItems(uid);
  const byId = new Map(items.map((i) => [String(i.id), i]));
  const queue = await getAcc(uid, QUEUE, []);
  const have = new Set(queue.map((e) => String(e.id)));
  const added = ids.map(String).filter((id) => !have.has(id)).map((id) => ({ id, title: byId.get(id)?.title || `Annonce ${id}`, addedAt: Date.now() }));
  if (added.length) {
    await setAcc(uid, QUEUE, [...queue, ...added]);
    const n = added.length;
    await log(uid, "Republication", `${n} annonce${n > 1 ? "s" : ""} ajoutée${n > 1 ? "s" : ""} à la file de republication${source ? ` (${source})` : ""}`);
  }
  return queueState(uid);
}

// Fenêtre « Modifier » de la file : les photos de l'annonce (miniatures) et ce qui est déjà choisi.
export async function queueEntry(uid, id) {
  const entry = (await getAcc(uid, QUEUE, [])).find((e) => String(e.id) === String(id));
  if (!entry) throw new Error("Cette annonce n'est plus dans la file.");
  const details = await call(uid, "itemDetails", id);
  const photos = (details.photos || []).map((p) => ({
    id: String(p.id),
    thumb: p.thumbnails?.find((t) => t.type === "thumb310x430")?.url || p.url || p.full_size_url,
    full: p.full_size_url || p.url || "",
  }));
  return { entry, photos, price: Number(details.price?.amount ?? details.price) || null, title: details.title };
}

/** Modifie une entrée de la file : photo principale (firstPhotoId) et prix ; null remet le choix automatique / le prix actuel. */
export async function editQueued(uid, id, patch = {}) {
  const queue = await getAcc(uid, QUEUE, []);
  if (!queue.some((e) => String(e.id) === String(id))) throw new Error("Cette annonce n'est plus dans la file.");
  const clean = (e) => {
    const next = { ...e };
    if ("firstPhotoId" in patch && String(patch.firstPhotoId || "") !== String(e.firstPhotoId || "")) delete next.ironed; // autre photo : la version repassée ne vaut plus
    if ("firstPhotoId" in patch) patch.firstPhotoId ? (next.firstPhotoId = String(patch.firstPhotoId)) : delete next.firstPhotoId;
    if ("price" in patch) Number(patch.price) > 0 ? (next.price = Number(patch.price)) : delete next.price;
    return next;
  };
  await setAcc(uid, QUEUE, queue.map((e) => (String(e.id) === String(id) ? clean(e) : e)));
  return queueState(uid);
}

export async function dequeue(uid, id) {
  await setAcc(uid, QUEUE, (await getAcc(uid, QUEUE, [])).filter((e) => String(e.id) !== String(id)));
  return queueState(uid);
}

export async function clearQueue(uid) {
  await setAcc(uid, QUEUE, []);
  return queueState(uid);
}

// Tâche planifiée (chaque minute) : republie l'annonce suivante si le délai est écoulé.
export async function runQueue(uid) {
  const queue = await getAcc(uid, QUEUE, []);
  if (!queue.length) return;
  if (await check.blocked(uid)) return;
  const st = await getAcc(uid, QSTATE, { nextAt: 0 });
  if (Date.now() < st.nextAt) return;
  if (Date.now() - (await getAcc(uid, "lastListingAt", 0)) < MIN_GAP) return;
  const cfg = (await getConfig(uid)).repost;
  const [entry, ...rest] = queue;
  await setAcc(uid, QUEUE, rest); // retirée d'abord : une annonce en échec ne bloque pas la file
  try {
    const created = await repostItem(uid, entry.id, { firstPhotoId: entry.firstPhotoId, price: entry.price, ironed: entry.ironed });
    const extras = [created.rewritten && "réécrite", entry.firstPhotoId && "photo principale choisie", entry.price && `prix ${entry.price} €`, created.folded && "photo pliée en premier", created.ironed && "version repassée validée en premier, originale juste derrière"].filter(Boolean).join(", ");
    await log(uid, "Republication", `« ${entry.title} » republiée${extras ? ` (${extras})` : ""}, nouvel id ${created.id}`);
    await setAcc(uid, QSTATE, { nextAt: Date.now() + nextDelay(cfg.queueMinutes) });
    await syncWardrobe(uid);
  } catch (e) {
    // Pas maintenant (nuit, plafond, écart de 2 h) : l'annonce reprend sa place, sans erreur.
    if (e.pace) {
      await setAcc(uid, QUEUE, [entry, ...(await getAcc(uid, QUEUE, []))]);
      await setAcc(uid, QSTATE, { nextAt: e.retryAt });
      return;
    }
    // Vérification anti-robot : l'annonce reprend sa place, tout s'arrête jusqu'à « Reprendre ».
    if (check.isCaptcha(e)) {
      await setAcc(uid, QUEUE, [entry, ...(await getAcc(uid, QUEUE, []))]);
      await check.block(uid, "Republication", e);
      return;
    }
    await log(uid, "Republication", `Échec sur « ${entry.title} » : ${e.message}`, "error");
    if (e.status === 429) {
      // Limite de débit : l'annonce reprend sa place, nouvel essai dans 30 minutes.
      await setAcc(uid, QUEUE, [entry, ...(await getAcc(uid, QUEUE, []))]);
      await setAcc(uid, QSTATE, { nextAt: Date.now() + 30 * 60000 });
    } else await setAcc(uid, QSTATE, { nextAt: Date.now() + nextDelay(cfg.queueMinutes) / 3 });
  }
}
