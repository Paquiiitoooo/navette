// Republication automatique : recrée l'annonce (nouvelles photos envoyées, même contenu, ou texte réécrit par l'IA si l'option est active)
// puis supprime l'ancienne, ce qui la remet en tête des résultats de recherche.
import { call, toDataUrl, photoUrls } from "../lib/vinted.js";
import { getAcc, setAcc, getConfig, getSettings, log } from "../lib/storage.js";
import { humanDelay } from "../lib/util.js";
import { getItems, isActive, postedAt, remapItemId, setMeta, syncWardrobe } from "./items.js";
import { saveBackup } from "./backup.js";
import { rewriteListing } from "../lib/ai.js";
import { styleExamples } from "./creator.js";

const attrTitle = (d, code) => (d.item_attributes || []).find((a) => a.code === code)?.title || "";

// Nouveau titre et nouvelle description par l'IA. En cas d'échec, l'annonce est republiée telle quelle.
async function rewritten(uid, details, photos) {
  try {
    const images = photos.slice(0, 4).map((p) => {
      const [, media_type, data] = p.match(/^data:([^;]+);base64,(.*)$/) || [];
      return { media_type: /png|webp|gif/.test(media_type) ? media_type : "image/jpeg", data };
    }).filter((i) => i.data);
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
      images,
      style,
    });
    return { ...details, title: r.title, description: r.description };
  } catch (e) {
    await log(uid, "Republication", `Réécriture impossible pour « ${details.title} » (${e.message}) : republiée telle quelle.`, "error");
    return details;
  }
}

export async function repostItem(uid, itemId, { price, rewrite } = {}) {
  const details = await call(uid, "itemDetails", itemId);
  rewrite ??= !!(await getConfig(uid)).repost.rewrite;
  const photos = [];
  for (const url of photoUrls(details)) photos.push(await toDataUrl(url));
  if (!photos.length) throw new Error("Annonce sans photo, republication impossible");

  // Sauvegarde avant toute modification : si la création échoue, rien n'est perdu.
  await saveBackup(uid, itemId, details);

  // On crée d'abord la nouvelle annonce, on ne supprime l'ancienne qu'en cas de succès.
  const src = rewrite ? await rewritten(uid, details, photos) : details;
  const created = await call(uid, "createItem", src, photos, price);
  created.rewritten = src !== details;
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
  const { delayMin, delayMax } = await getSettings();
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
    .filter((it) => !talk.ids.has(String(it.id)))
    .sort((a, b) => postedAt(a, meta) - postedAt(b, meta))
    .slice(0, cfg.perRun);

  let done = 0;
  for (const it of candidates) {
    try {
      const created = await repostItem(uid, it.id);
      done++;
      await log(uid, "Republication", `« ${it.title} » republiée${created.rewritten ? " et réécrite" : ""} (nouvel id ${created.id})`);
    } catch (e) {
      await log(uid, "Republication", `Échec sur « ${it.title} » : ${e.message}`, "error");
      if (e.status === 429) break; // limite de débit : on arrête pour ce passage
    }
    await humanDelay(delayMin * 2, delayMax * 3);
  }
  if (done) await syncWardrobe(uid);
}
