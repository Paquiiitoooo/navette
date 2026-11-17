// Réponses automatiques (règles par mots-clés) et assistant IA de négociation.
import { call } from "../lib/vinted.js";
import { getAcc, updateAcc, getConfig, getSettings, log, bumpDaily, getDaily } from "../lib/storage.js";
import { decide } from "../lib/ai.js";
import { humanDelay, roundPrice } from "../lib/util.js";
import { getItems, priceOf } from "./items.js";
import { trackAb } from "./favourites.js";

// Normalise les messages d'une conversation Vinted en { id, from, text, offer, offerRequestId, status, at }.
const OFFER_STATUS = { 0: "en attente", 1: "acceptée", 2: "refusée", 3: "expirée", 4: "annulée" };
const offerStatusText = (st) => (st === null || st === undefined ? "" : OFFER_STATUS[st] || String(st).toLowerCase());

export function normalizeMessages(conv, uid) {
  return (conv.messages || []).map((m) => {
    const e = m.entity || {};
    const userId = String(e.user_id ?? e.sender_id ?? e.offer_user_id ?? m.user_id ?? "");
    const rawAmount = e.price?.amount ?? e.offer_price?.amount ?? e.original_price?.amount ?? (typeof e.price === "string" || typeof e.price === "number" ? e.price : null);
    const isOffer = /offer/.test(m.entity_type || "");
    const offerAmount = isOffer || rawAmount ? Number(String(rawAmount ?? "").replace(",", ".")) || null : null;
    const from = userId === String(uid) ? "seller" : "buyer";
    const status = e.status ?? null;
    // Une offre est toujours écrite avec son montant et son état : sinon l'IA ne voit qu'un « Offre » sans prix.
    const offerText = offerAmount
      ? `[Offre ${from === "seller" ? "du vendeur" : "de l'acheteur"} : ${offerAmount} €${offerStatusText(status) ? `, ${offerStatusText(status)}` : ""}]`
      : "";
    const body = e.body || (isOffer ? "" : e.title) || "";
    return {
      id: m.id ?? e.id,
      from,
      text: [offerText, body].filter(Boolean).join(" ") || e.title || "",
      offer: offerAmount,
      offerRequestId: isOffer ? e.offer_request_id ?? e.id : null,
      status,
      at: m.created_at_ts ? new Date(m.created_at_ts).getTime() : 0,
      type: m.entity_type,
    };
  });
}

// Plus bas prix que le vendeur a déjà proposé à cet acheteur : offre envoyée (par lui, par Navette ou depuis les
// favoris) ou prix écrit dans un de ses messages (« je peux te le faire à 20 € »). C'est un engagement.
export function sellerLowest(msgs, extra = []) {
  const prices = [...extra.filter((p) => p > 0)];
  for (const m of msgs) {
    if (m.from !== "seller") continue;
    if (m.offer && !/annul|cancel/i.test(String(m.status ?? ""))) prices.push(m.offer);
    for (const hit of String(m.text || "").replace(/\[Offre[^\]]*\]/g, "").matchAll(/(\d{1,4}(?:[.,]\d{1,2})?)\s?(?:€|euros?\b|eur\b)/gi)) {
      prices.push(Number(hit[1].replace(",", ".")));
    }
  }
  return prices.length ? Math.min(...prices) : null;
}

function matchRule(rules, text) {
  const t = (text || "").toLowerCase();
  return rules.find((r) => r.keywords.some((k) => k && t.includes(k.toLowerCase())));
}

function pricePlan(price, cfg, itemId) {
  const floor = Number(cfg.itemFloors[itemId] ?? roundPrice((price * cfg.defaultMinPercent) / 100));
  const steps = [...new Set(cfg.steps.map((p) => roundPrice((price * p) / 100)).filter((p) => p > floor && p < price))];
  steps.push(floor);
  return { floor, steps };
}

export async function run(uid) {
  const config = await getConfig(uid);
  const rulesCfg = config.autoReply;
  const nego = config.negotiation;
  const abStats = await getAcc(uid, "abStats", { conversations: {} });
  const trackingAb = Object.keys(abStats.conversations).length > 0;
  if (!rulesCfg.enabled && !nego.enabled && !trackingAb) return;

  const { anthropicKey, delayMin, delayMax, currency } = await getSettings();
  const handled = await getAcc(uid, "inboxHandled", {});
  const convs = await call(uid, "inbox", 2);
  const items = await getItems(uid);
  const byId = new Map(items.map((i) => [String(i.id), i]));

  for (const c of convs) {
    const stamp = c.updated_at || c.last_message?.created_at || "";
    if (handled[c.id]?.stamp === stamp) continue;
    const isAbConv = !!abStats.conversations[c.id];
    if (!c.unread && !c.is_unread && !isAbConv) {
      handled[c.id] = { ...(handled[c.id] || {}), stamp };
      continue;
    }

    let conv;
    try {
      conv = await call(uid, "conversation", c.id);
    } catch (e) {
      await log(uid, "Messagerie", `Conversation ${c.id} illisible : ${e.message}`, "error");
      continue;
    }
    const msgs = normalizeMessages(conv, uid);
    const last = msgs[msgs.length - 1];
    const state = handled[c.id] || {};

    if (isAbConv && msgs.some((m) => m.from === "buyer" && m.text)) await trackAb(uid, null, "replied", c.id);

    if (!last || last.from !== "buyer" || state.lastMsgId === last.id) {
      handled[c.id] = { ...state, stamp };
      continue;
    }

    const tid = conv.transaction?.id;
    const itemId = String(conv.transaction?.item_id ?? conv.item?.id ?? c.item_id ?? "");
    const item = byId.get(itemId);
    let acted = false;

    try {
      // 1) Règles simples par mots-clés.
      const rule = rulesCfg.enabled && last.text && matchRule(rulesCfg.rules, last.text);
      if (rule) {
        await call(uid, "sendMessage", c.id, rule.reply);
        await log(uid, "Réponses auto", `Réponse « ${rule.keywords[0]} » envoyée à ${conv.opposite_user?.login || c.id}`);
        acted = true;
      } else if (nego.enabled && anthropicKey && item && (await getDaily(uid, "negotiations")) < nego.maxPerDay) {
        // 2) Négociation par IA, bornée par le plancher côté code (jamais confiée au seul modèle).
        const price = priceOf(item);
        const { floor, steps } = pricePlan(price, nego, itemId);
        const pending = [...msgs].reverse().find((m) => m.from === "buyer" && m.offer && (m.status === null || m.status === 0 || /pending/i.test(String(m.status))));
        const buyerId = String(conv.opposite_user?.id ?? "");
        const favOffer = (await getAcc(uid, "favSent", {}))[`${buyerId}:${itemId}`]?.offer;
        const committed = sellerLowest(msgs, favOffer ? [Number(favOffer)] : []);

        // Engagement : si l'acheteur propose au moins ce que le vendeur a déjà proposé, on accepte, sans demander à l'IA.
        if (pending && committed && pending.offer >= committed && nego.autoAccept && tid) {
          await call(uid, "answerOfferRequest", tid, pending.offerRequestId, true);
          await log(uid, "Négociation IA", `Offre de ${pending.offer} € acceptée pour « ${item.title} » (vous aviez proposé ${committed} €)`);
          await bumpDaily(uid, "negotiations");
          handled[c.id] = { ...state, stamp, lastMsgId: last.id };
          await updateAcc(uid, "inboxHandled", {}, (h) => ({ ...h, [c.id]: handled[c.id] }));
          await humanDelay(delayMin, delayMax);
          continue;
        }
        // Les paliers ne remontent jamais au-dessus d'un prix déjà proposé.
        const effFloor = committed ? Math.min(floor, committed) : floor;
        const effSteps = committed ? [...new Set([...steps.filter((p) => p < committed), effFloor])].sort((a, b) => b - a) : steps;
        const details = await call(uid, "itemDetails", itemId).catch(() => item);
        const decision = await decide({
          item: {
            title: item.title,
            price,
            description: details.description,
            brand: item.brand_title || details.brand,
            size: item.size_title,
            status: item.status,
          },
          floor: effFloor,
          steps: effSteps,
          stepIndex: Math.min(state.stepIndex || 0, effSteps.length - 1),
          tone: nego.tone,
          history: msgs.slice(-40).map((m) => ({ from: m.from, text: m.text })),
          pendingOffer: pending?.offer ?? null,
          committedPrice: committed,
        });

        if (decision.action === "accept_offer" && pending && pending.offer >= effFloor && nego.autoAccept && tid) {
          await call(uid, "answerOfferRequest", tid, pending.offerRequestId, true);
          if (decision.message) await call(uid, "sendMessage", c.id, decision.message);
          await log(uid, "Négociation IA", `Offre de ${pending.offer} € acceptée pour « ${item.title} »`);
        } else if (decision.action === "counter_offer" && tid) {
          let counter = Math.max(effFloor, roundPrice(decision.counter_price || effSteps[Math.min(state.stepIndex || 0, effSteps.length - 1)]));
          if (committed) counter = Math.min(counter, committed); // jamais plus cher que ce qui a déjà été proposé
          if (pending) await call(uid, "answerOfferRequest", tid, pending.offerRequestId, false).catch(() => {});
          if (decision.message) await call(uid, "sendMessage", c.id, decision.message);
          await call(uid, "sendOffer", tid, counter, currency);
          state.stepIndex = Math.min((state.stepIndex || 0) + 1, effSteps.length - 1);
          await log(uid, "Négociation IA", `Contre-offre ${counter} € pour « ${item.title} »`);
        } else if (decision.action === "reject_offer" && pending && tid && !(committed && pending.offer >= committed)) {
          await call(uid, "answerOfferRequest", tid, pending.offerRequestId, false);
          if (decision.message) await call(uid, "sendMessage", c.id, decision.message);
          await log(uid, "Négociation IA", `Offre de ${pending.offer} € refusée pour « ${item.title} »`);
        } else if (decision.action === "reply" && decision.message) {
          await call(uid, "sendMessage", c.id, decision.message);
          await log(uid, "Négociation IA", `Réponse envoyée pour « ${item.title} »`);
        }
        if (decision.action !== "ignore") {
          acted = true;
          await bumpDaily(uid, "negotiations");
        }
      }
    } catch (e) {
      await log(uid, "Messagerie", `Erreur sur la conversation ${c.id} : ${e.message}`, "error");
    }

    handled[c.id] = { ...state, stamp, lastMsgId: last.id };
    await updateAcc(uid, "inboxHandled", {}, (h) => ({ ...h, [c.id]: handled[c.id] }));
    if (acted) await humanDelay(delayMin, delayMax);
  }
  await updateAcc(uid, "inboxHandled", {}, (h) => ({ ...h, ...handled }));
}
