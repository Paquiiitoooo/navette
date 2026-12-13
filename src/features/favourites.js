// Messages aux favoris : quand un membre met un article en favori, on lui écrit (message + offre).
// Gère aussi les tests A/B de messages (taux de réponse et de vente par variante).
import { call } from "../lib/vinted.js";
import { getAcc, updateAcc, getConfig, getSettings, log, bumpDaily, getDaily } from "../lib/storage.js";
import { humanDelay, renderTemplate, firstName, roundPrice, pick } from "../lib/util.js";
import { getItems, priceOf } from "./items.js";

// Les notifications de favori n'ont pas de type documenté : on les reconnaît par leur type ou leur texte.
function parseFavourite(n) {
  const text = `${n.body || ""} ${n.title || ""}`;
  const isFav = n.entry_type === 20 || /favori|favourite|favorite|aime/i.test(text);
  if (!isFav) return null;
  // Le membre qui a mis en favori est dans le lien (« /items/ID/want_it/new?offering_id=MEMBRE ») ; user_id est le
  // destinataire de la notification, c'est-à-dire le vendeur lui-même (novembre 2026).
  const userId =
    n.link?.match(/offering_id=(\d+)/)?.[1] || n.link?.match(/member[s]?[/?=](?:id=)?(\d+)/)?.[1] || n.link?.match(/user_id=(\d+)/)?.[1] || n.user_id;
  const itemId = n.subject_id || n.link?.match(/items?[/?=](?:id=)?(\d+)/)?.[1];
  if (!userId || !itemId) return null;
  const at = n.updated_at ? new Date(n.updated_at).getTime() : Date.now();
  return { userId: String(userId), itemId: String(itemId), at, notifId: n.id };
}

export async function run(uid) {
  const cfg = (await getConfig(uid)).favourites;
  if (!cfg.enabled) return;
  const { delayMin, delayMax, currency } = await getSettings();

  let notifs;
  try {
    notifs = await call(uid, "notifications", 2);
  } catch (e) {
    if (e.status !== 404) throw e;
    // Route introuvable chez Vinted : un seul avertissement par jour au lieu d'une erreur à chaque passage.
    const day = new Date().toISOString().slice(0, 10);
    if ((await getAcc(uid, "favRouteWarned", "")) !== day) {
      await updateAcc(uid, "favRouteWarned", "", () => day);
      await log(uid, "Favoris", "Vinted ne fournit plus la liste des notifications à cette adresse : messages aux favoris en attente. Testez « Notifications » dans Diagnostic.", "warn");
    }
    return;
  }
  const favs = notifs.map(parseFavourite).filter((f) => f && f.userId !== String(uid)); // jamais à soi-même
  if (!favs.length) return;

  const items = await getItems(uid);
  const byId = new Map(items.map((i) => [String(i.id), i]));
  const sent = await getAcc(uid, "favSent", {});

  for (const fav of favs) {
    const key = `${fav.userId}:${fav.itemId}`;
    if (sent[key]) continue;
    if (Date.now() - fav.at < cfg.delayMinutes * 60 * 1000) continue;
    if ((await getDaily(uid, "favMessages")) >= cfg.maxPerDay) {
      await log(uid, "Favoris", `Plafond journalier atteint (${cfg.maxPerDay})`, "warn");
      return;
    }

    const item = byId.get(fav.itemId);
    if (!item) continue; // article vendu, supprimé ou pas à nous
    const price = priceOf(item);
    if (price < cfg.minItemPrice) {
      sent[key] = { skipped: "prix", at: Date.now() };
      continue;
    }

    const offer = Math.max(cfg.minPrice, roundPrice(price * (1 - cfg.discountPercent / 100)));
    const variants = cfg.variants.filter((v) => v.text?.trim());
    const variant = cfg.abTest ? pick(variants) : variants[0];
    // Pas de vraie remise possible (petit prix, arrondi ou prix minimum ≥ prix affiché) : un message
    // « 7 € au lieu de 7 € » ferait amateur. On n'écrit pas du tout pour ce favori.
    if (offer >= price && (cfg.sendOffer || /\{prix_offre\}/.test(variant?.text || ""))) {
      sent[key] = { skipped: "remise", at: Date.now() };
      await updateAcc(uid, "favSent", {}, (s) => ({ ...s, [key]: sent[key] }));
      await log(uid, "Favoris", `Pas de message pour « ${item.title} » : la remise donnerait ${offer} € pour un prix de ${price} €`);
      continue;
    }

    try {
      const user = await call(uid, "getUser", fav.userId).catch(() => null);
      const conv = await call(uid, "openConversation", fav.itemId, fav.userId);
      const body = renderTemplate(variant.text, {
        prenom: firstName(user),
        pseudo: user?.login || "",
        article: item.title,
        prix: price.toFixed(2).replace(".00", ""),
        prix_offre: offer.toFixed(2).replace(".00", ""),
        reduction: `${cfg.discountPercent} %`,
      });
      await call(uid, "sendMessage", conv.id, body);

      // L'offre a besoin de la transaction de la conversation. Vinted ne la renvoie pas toujours à l'ouverture :
      // on relit la conversation. Le message est déjà parti, donc un échec de l'offre est signalé à part.
      let offerNote = "";
      let offerSent = null;
      if (cfg.sendOffer) {
        {
          try {
            let tid = conv.transaction?.id;
            if (!tid) tid = (await call(uid, "conversation", conv.id).catch(() => null))?.transaction?.id;
            if (!tid) throw new Error("Vinted n'a pas créé de transaction pour cette conversation");
            await call(uid, "sendOffer", tid, offer, currency);
            offerSent = offer;
            offerNote = ` + offre ${offer} €`;
          } catch (err) {
            offerNote = `, offre de ${offer} € non envoyée : ${err.message}`;
            await log(uid, "Favoris", `Offre non envoyée à ${user?.login || fav.userId} pour « ${item.title} » : ${err.message}`, "error");
            if (err.status === 429) return;
          }
        }
      }

      sent[key] = { at: Date.now(), conversationId: conv.id, variant: variant.id, offer: offerSent };
      await updateAcc(uid, "favSent", {}, (s) => ({ ...s, [key]: sent[key] }));
      await trackAb(uid, variant.id, "sent", conv.id);
      await bumpDaily(uid, "favMessages");
      await log(uid, "Favoris", `Message ${cfg.abTest ? `(variante ${variant.id}) ` : ""}envoyé à ${user?.login || fav.userId} pour « ${item.title} »${offerNote}`);
    } catch (e) {
      await log(uid, "Favoris", `Échec pour « ${item.title} » : ${e.message}`, "error");
      if (e.status === 429) return;
      sent[key] = { error: e.message, at: Date.now() };
      await updateAcc(uid, "favSent", {}, (s) => ({ ...s, [key]: sent[key] }));
    }
    await humanDelay(delayMin, delayMax);
  }
}

// Statistiques A/B : { [variantId]: { sent, replied, sold } } + conversation → variante.
export async function trackAb(uid, variantId, event, conversationId) {
  await updateAcc(uid, "abStats", { variants: {}, conversations: {} }, (s) => {
    if (event === "sent") s.conversations[conversationId] = { variant: variantId };
    const conv = s.conversations[conversationId];
    const vid = variantId || conv?.variant;
    if (!vid) return s;
    if (event !== "sent") {
      if (!conv || conv[event]) return s; // une seule fois par conversation
      conv[event] = Date.now();
    }
    s.variants[vid] ??= { sent: 0, replied: 0, sold: 0 };
    s.variants[vid][event]++;
    return s;
  });
}
