// Client de l'API interne de Vinted, indépendant de tout onglet : chaque compte a son propre
// "transport" (voir lib/session.js) qui envoie la requête avec les cookies de ce compte.
//
// ⚠️ Cette API n'est ni publique ni documentée. Les routes ci-dessous sont celles qu'utilise le site
// web de Vinted ; si Vinted en change une, il suffit de la corriger ici (onglet "Diagnostic" du
// tableau de bord pour tester les routes de lecture).

import { getSettings, log } from "../lib/storage.js";
import * as photoCache from "../lib/photoCache.js";

// Marque « Sans marque » du formulaire de Vinted (GET /brands/1 : slug « emptybrand »).
export const NO_BRAND_ID = 1;

export const ROUTES = {
  currentUser: () => `/users/current`,
  user: (id) => `/users/${id}`,
  wardrobe: (uid, page, perPage) => `/wardrobe/${uid}/items?page=${page}&per_page=${perPage}&order=relevance`,
  itemUpload: (id) => `/item_upload/items/${id}`,
  createItem: () => `/item_upload/items`,
  deleteItem: (id) => `/items/${id}/delete`,
  photos: () => `/photos`,
  // Notifications (favoris, offres…).
  // Vinted change régulièrement cette adresse : on essaie la route actuelle du site, puis les anciennes.
  notifications: (page, perPage) => [
    `/web/api/notifications/notifications?page=${page}&per_page=${perPage}`,
    `/notifications?page=${page}&per_page=${perPage}`,
    `/inbox-notifications/v1/notifications?page=${page}&per_page=${perPage}`,
  ],
  inbox: (page, perPage) => `/inbox?page=${page}&per_page=${perPage}`,
  conversation: (id) => `/conversations/${id}`,
  conversations: () => `/conversations`,
  replies: (cid) => `/conversations/${cid}/replies`,
  transaction: (id) => `/transactions/${id}`,
  offers: (tid) => `/transactions/${tid}/offers`,
  offerRequest: (tid, oid, action) => `/transactions/${tid}/offer_requests/${oid}/${action}`,
  myOrders: (type, page, perPage) => `/my_orders?type=${type}&status=all&page=${page}&per_page=${perPage}`,
  labelUrl: (sid) => `/shipments/${sid}/label_url`,
  orderLabel: (sid) => `/shipments/${sid}/label_options`,
  // Listes de référence du formulaire de mise en ligne. Plusieurs routes par liste : celle du formulaire
  // d'abord, puis la route publique ; la première qui répond est utilisée.
  catalogs: () => [`/item_upload/catalogs`, `/catalogs`],
  brands: (q, catalogId) => [
    `/item_upload/brands?keyword=${encodeURIComponent(q)}${catalogId ? `&category_id=${catalogId}` : ""}`,
    `/brands?keyword=${encodeURIComponent(q)}`,
  ],
  sizeGroups: (catalogId) => [`/item_upload/size_groups?catalog_ids=${catalogId}`, `/size_groups?catalog_ids=${catalogId}`],
  colors: () => [`/item_upload/colors`, `/colors`],
  statuses: (catalogId) => [`/item_upload/item_statuses?catalog_id=${catalogId}`, `/item_statuses`],
  // Annonces d'un autre membre (profils modèles) et fiche publique d'une annonce.
  memberItems: (id) => `/wardrobe/${id}/items?page=1&per_page=48&order=relevance`,
  publicItem: (id) => [`/items/${id}/details`, `/items/${id}`],
  packageSizes: (catalogId) => [`/item_upload/package_sizes?catalog_id=${catalogId}`, `/package_sizes`],
  // Recherche du catalogue : page web (l'ancienne route /catalog/items répond 404). Sert à comparer les prix.
  search: (q) => {
    const p = new URLSearchParams({ search_text: q.text || "", order: "relevance" });
    if (q.catalogId) p.append("catalog[]", q.catalogId);
    if (q.brandId) p.append("brand_ids[]", q.brandId);
    return `/catalog?${p}`;
  },
};

const decodeHtml = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;|\u00a0/g, " ");

/** Description d'une annonce, lue dans les données de la page web (/items/ID). Une description longue y est rangée
 *  à part (« "description":"$160" » renvoie à une ligne « 160:T<taille en octets>,<texte> »). */
export function parseItemDescription(html) {
  let data = "";
  const re = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g;
  for (let m; (m = re.exec(html)); ) {
    try {
      data += JSON.parse(`"${m[1]}"`);
    } catch {
      // morceau illisible : ignoré
    }
  }
  for (const m of data.matchAll(/"description":"((?:[^"\\]|\\.)*)"/g)) {
    const ref = m[1].match(/^\$([0-9a-f]+)$/)?.[1];
    if (ref) {
      const row = new RegExp(`(?:^|\\n)${ref}:T([0-9a-f]+),`).exec(data);
      if (!row) continue;
      const start = row.index + row[0].length;
      const bytes = new TextEncoder().encode(data.slice(start, start + parseInt(row[1], 16) + 16));
      const text = new TextDecoder().decode(bytes.slice(0, parseInt(row[1], 16))).trim();
      if (text.length > 20) return text;
      continue;
    }
    if (m[1].length < 20) continue;
    try {
      return JSON.parse(`"${m[1]}"`).trim();
    } catch {
      // suivante
    }
  }
  return "";
}

/** Articles d'une page de recherche Vinted (HTML). */
export function parseCatalogPage(html) {
  const out = new Map();
  const re = /<a [^>]*href="([^"]*\/items\/(\d+)[^"]*)"[^>]*title="([^"]+)"/g;
  for (let m; (m = re.exec(html)); ) {
    const [, href, id, raw] = m;
    if (out.has(id)) continue;
    const t = decodeHtml(raw);
    const field = (name) => t.match(new RegExp(`,\\s*${name}\\s*:\\s*([^,]+)`, "i"))?.[1].trim() || "";
    const prices = [...t.matchAll(/(\d+(?:[.,]\d+)?)\s*€/g)].map((x) => Number(x[1].replace(",", ".")));
    if (!prices.length) continue;
    // Nombre de favoris : bouton du même article, avant le lien de l'article suivant.
    const end = html.indexOf("/items/", m.index + m[0].length);
    const fav = html.slice(m.index, end < 0 ? m.index + 4000 : end).match(/favoris par (\d+) utilisat/)?.[1];
    out.set(id, {
      id,
      title: t.split(/,\s*(?:Marque|Brand|État|Condition|Taille|Size)\s*:/i)[0].trim(),
      price: prices[0],
      brand: field("Marque") || field("Brand"),
      size: field("Taille") || field("Size"),
      status: field("État") || field("Condition"),
      favourites: Number(fav || 0),
      url: href.startsWith("http") ? href.split("?")[0] : `https://www.vinted.fr${href.split("?")[0]}`,
    });
  }
  return [...out.values()];
}

// Couleurs de Vinted (id, nom), pour le cas où la liste ne peut pas être chargée.
const COLORS_FR = [{ id: 1, title: "Noir" }, { id: 3, title: "Gris" }, { id: 12, title: "Blanc" }, { id: 20, title: "Crème" }, { id: 4, title: "Beige" }, { id: 21, title: "Abricot" }, { id: 11, title: "Orange" }, { id: 22, title: "Corail" }, { id: 7, title: "Rouge" }, { id: 23, title: "Bordeaux" }, { id: 5, title: "Fuchsia" }, { id: 24, title: "Rose" }, { id: 6, title: "Violet" }, { id: 25, title: "Lila" }, { id: 26, title: "Bleu clair" }, { id: 9, title: "Bleu" }, { id: 27, title: "Marine" }, { id: 17, title: "Turquoise" }, { id: 30, title: "Menthe" }, { id: 10, title: "Vert" }, { id: 28, title: "Vert foncé" }, { id: 16, title: "Kaki" }, { id: 2, title: "Marron" }, { id: 29, title: "Moutarde" }, { id: 8, title: "Jaune" }, { id: 13, title: "Argenté" }, { id: 14, title: "Doré" }, { id: 15, title: "Multicolore" }, { id: 32, title: "Transparence" }];

export class VintedError extends Error {
  constructor(status, body, path) {
    super(`Vinted ${status} sur ${path}: ${typeof body === "string" ? body.slice(0, 200) : JSON.stringify(body).slice(0, 200)}`);
    this.status = status;
    this.body = body;
  }
}

/**
 * @param {{ request(method: string, path: string, body?: any): Promise<any>, uid: string }} transport
 */
export function createClient(transport) {
  const api = {
    get: (p) => transport.request("GET", p),
    post: (p, b) => transport.request("POST", p, b ?? {}),
    put: (p, b) => transport.request("PUT", p, b ?? {}),
  };

  // ---------- Utilisateur ----------

  async function currentUser() {
    const uid = transport.uid;
    try {
      const data = await api.get(ROUTES.currentUser());
      if (data?.user?.id) return data.user;
    } catch (e) {
      if (!uid) throw e;
    }
    if (!uid) return null;
    return (await api.get(ROUTES.user(uid))).user;
  }

  async function getUser(id) {
    return (await api.get(ROUTES.user(id))).user;
  }

  // ---------- Annonces ----------

  async function wardrobe(uid) {
    const items = [];
    for (let page = 1; page < 100; page++) {
      const data = await api.get(ROUTES.wardrobe(uid, page, 96));
      items.push(...(data.items || []));
      const total = data.pagination?.total_pages ?? 1;
      if (page >= total) break;
    }
    return items;
  }

  async function itemDetails(id) {
    return (await api.get(ROUTES.itemUpload(id))).item;
  }

  // Corps attendu par /item_upload/items à partir d'une annonce existante (GET item_upload).
  // Vinted range l'état et la taille dans item_attributes ({ code: "condition" | "size", ids: [...] }) et non plus
  // dans status_id / size_id. On complète la liste existante (matière…) avec ces deux valeurs.
  function itemAttributes(src) {
    const list = (src.item_attributes || []).map((a) => ({ code: a.code, ids: [...(a.ids || [])] }));
    const put = (code, value) => {
      if (value === undefined || value === null || value === "") return;
      const ids = [Number(value)];
      const at = list.findIndex((a) => a.code === code);
      if (at >= 0) list[at] = { code, ids };
      else list.push({ code, ids });
    };
    put("condition", src.status_id);
    put("size", src.size_id);
    // Couleurs (une ou deux) : depuis décembre 2026, Vinted les exige aussi ici (« Le champ Couleur doit être
    // renseigné ») ; color_ids reste envoyé à côté pour l'ancien format.
    const colors = (src.color_ids || [src.color1_id, src.color2_id]).filter(Boolean).map(Number).slice(0, 2);
    if (colors.length) {
      const at = list.findIndex((a) => a.code === "color");
      if (at >= 0) list[at] = { code: "color", ids: colors };
      else list.push({ code: "color", ids: colors });
    }
    return list;
  }
  const attrId = (src, code) => (src.item_attributes || []).find((a) => a.code === code)?.ids?.[0] ?? null;

  function buildItemPayload(src, { photoIds, price, id = null } = {}) {
    const brandId = src.brand_id || src.brand_dto?.id || null;
    const brand = String(src.brand ?? src.brand_dto?.title ?? "").trim() || null;
    return {
      item: {
        id,
        currency: src.currency || src.price?.currency_code || "EUR",
        temp_uuid: crypto.randomUUID(),
        title: src.title,
        description: src.description,
        // Vinted exige une marque. « Sans marque » dans son formulaire = marque n° 1 (« emptybrand »).
        // Une marque tapée à la main, absente de la liste, reste acceptée (brand_id vide, brand = le nom).
        brand_id: brandId || (brand ? null : NO_BRAND_ID),
        brand,
        size_id: src.size_id ?? attrId(src, "size"),
        catalog_id: src.catalog_id,
        isbn: src.isbn ?? null,
        is_unisex: !!src.is_unisex,
        status_id: src.status_id ?? attrId(src, "condition"),
        video_game_rating_id: src.video_game_rating_id ?? null,
        price: Number(price ?? src.price?.amount ?? src.price),
        package_size_id: src.package_size_id,
        shipment_prices: { domestic: null, international: null },
        color_ids: src.color_ids || [src.color1_id, src.color2_id].filter(Boolean),
        assigned_photos: (photoIds || (src.photos || []).map((p) => p.id)).map((pid) => ({ id: pid, orientation: 0 })),
        measurement_length: src.measurement_length ?? null,
        measurement_width: src.measurement_width ?? null,
        item_attributes: itemAttributes(src),
        manufacturer: src.manufacturer ?? null,
        manufacturer_labelling: src.manufacturer_labelling ?? null,
      },
      feedback_id: null,
      push_up: false,
      parcel: null,
      upload_session_id: crypto.randomUUID(),
    };
  }

  // Envoie une photo (data URL ou URL d'image) et renvoie son id Vinted.
  async function uploadPhoto(source) {
    const blob = await (await fetch(source)).blob();
    const form = new FormData();
    form.append("photo[type]", "item");
    form.append("photo[file]", blob, "photo.jpg");
    form.append("photo[temp_uuid]", crypto.randomUUID());
    const data = await api.post(ROUTES.photos(), form);
    return data.id ?? data.photo?.id;
  }

  async function postItem(src, photoIds, price) {
    const body = buildItemPayload(src, { photoIds, price });
    // Le formulaire de Vinted n'envoie plus size_id ni status_id : taille, état et matière passent par item_attributes.
    body.item.size_id = null;
    body.item.status_id = null;
    if (src.material_ids?.length) body.item.item_attributes.push({ code: "material", ids: src.material_ids.map(Number) });
    const data = await api.post(ROUTES.createItem(), body);
    return data.item;
  }

  /**
   * Crée une annonce. opts.cacheFrom : annonce d'origine (republication, remise en ligne) dont les photos déjà
   * envoyées à Vinted peuvent être réutilisées sans les renvoyer (réglage « Cache des photos »). Le cache ne fait
   * jamais échouer une publication : si Vinted refuse les identifiants réutilisés, tout est renvoyé normalement.
   */
  async function createItem(src, photoSources, price, opts = {}) {
    const uid = transport.uid;
    const useCache = !!uid && !!(await getSettings().catch(() => ({}))).photoCacheEnabled;
    if (!useCache) {
      const photoIds = [];
      for (const p of photoSources) photoIds.push(await uploadPhoto(p));
      return postItem(src, photoIds, price);
    }

    const hashes = [];
    for (const p of photoSources) hashes.push(await photoCache.hashOf(p).catch(() => ""));
    const known = await photoCache.lookup(uid, opts.cacheFrom).catch(() => ({}));
    const ref = opts.cacheFrom || "nouvelle";
    const uploadFresh = async (k) => uploadPhoto(await photoCache.compress(photoSources[k]));

    const photoIds = [];
    const reused = [];
    for (let k = 0; k < photoSources.length; k++) {
      const hit = hashes[k] && known[hashes[k]];
      if (hit) {
        photoIds.push(hit);
        reused.push(k);
        await log(uid, "Cache photo", `Cache photo — réutilisée (annonce ${ref})`);
      } else {
        photoIds.push(await uploadFresh(k));
        await log(uid, "Cache photo", `Cache photo — absente, upload (annonce ${ref})`);
      }
    }

    let item;
    try {
      item = await postItem(src, photoIds, price);
    } catch (e) {
      // Vérification anti-robot, limite de débit, session : rien à voir avec le cache, on n'insiste pas.
      if (!reused.length || e.status === 401 || e.status === 403 || e.status === 429) throw e;
      for (const k of reused) {
        photoIds[k] = await uploadFresh(k);
        await log(uid, "Cache photo", `Cache photo — réutilisation refusée, upload (annonce ${ref})`, "warn");
      }
      item = await postItem(src, photoIds, price);
    }
    if (item?.id) await photoCache.store(uid, item.id, hashes.map((hash, k) => ({ hash, photoId: photoIds[k] }))).catch(() => {});
    return item;
  }

  async function updateItem(id, changes) {
    const src = { ...(await itemDetails(id)), ...changes };
    const data = await api.put(ROUTES.itemUpload(id), buildItemPayload(src, { id, price: changes.price }));
    return data.item;
  }

  async function deleteItem(id) {
    return api.post(ROUTES.deleteItem(id));
  }

  // ---------- Notifications / favoris ----------

  // Route des notifications qui a répondu en dernier (évite de redemander une route disparue à chaque passage).
  let notifRoute = 0;
  async function notifPage(page, perPage) {
    const routes = ROUTES.notifications(page, perPage);
    let lastError = null;
    for (let k = 0; k < routes.length; k++) {
      const i = (notifRoute + k) % routes.length;
      try {
        const data = await api.get(routes[i]);
        notifRoute = i;
        return data;
      } catch (e) {
        lastError = e;
        if (e.status !== 404) throw e; // autre erreur (session, limite) : inutile d'essayer l'autre route
      }
    }
    throw lastError;
  }

  async function notifications(pages = 2) {
    const out = [];
    for (let page = 1; page <= pages; page++) {
      const data = await notifPage(page, 20);
      out.push(...(data.notifications || data.items || []));
      if ((data.pagination?.total_pages ?? 1) <= page) break;
    }
    return out;
  }

  // ---------- Messagerie ----------

  async function inbox(pages = 1) {
    const out = [];
    for (let page = 1; page <= pages; page++) {
      const data = await api.get(ROUTES.inbox(page, 20));
      out.push(...(data.conversations || []));
      if ((data.pagination?.total_pages ?? 1) <= page) break;
    }
    return out;
  }

  async function conversation(id) {
    return (await api.get(ROUTES.conversation(id))).conversation;
  }

  // Nouvelle messagerie (novembre 2026) : la conversation avec un membre s'ouvre sur api.<domaine>/messaging,
  // l'ancienne route /conversations répond 403. Identifiants de conversation au format UUID.
  const isGatewayConv = (id) => /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(String(id));

  async function openConversation(itemId, userId) {
    let gatewayError = null;
    if (transport.gateway) {
      try {
        const d = await transport.gateway("POST", "/messaging/main/inquiries", { item_ids: [String(itemId)], receiver_id: String(userId) });
        if (d?.conversation_id) return { id: d.conversation_id, transaction: d.transaction_id ? { id: Number(d.transaction_id) } : null };
      } catch (e) {
        if (e.status === 429) throw e;
        gatewayError = e; // ancienne route ci-dessous ; si elle échoue aussi, on signale l'erreur de la nouvelle
      }
    }
    const data = await api
      .post(ROUTES.conversations(), {
        initiator: "seller_enters_notification",
        item_id: String(itemId),
        opposite_user_id: String(userId),
      })
      .catch((e) => {
        throw gatewayError || e;
      });
    return data.conversation;
  }

  async function sendMessage(conversationId, body) {
    if (isGatewayConv(conversationId) && transport.gateway)
      return transport.gateway("POST", `/messaging/main/conversations/${conversationId}/replies`, {
        content: body,
        is_personal_data_sharing_check_skipped: false,
        photo_temp_uuids: null,
      });
    return api.post(ROUTES.replies(conversationId), {
      reply: { body, photo_temp_uuids: null, is_personal_data_sharing_check_skipped: false },
    });
  }

  async function sendOffer(transactionId, price, currency = "EUR") {
    return api.post(ROUTES.offers(transactionId), { offer: { price: Number(price).toFixed(2), currency } });
  }

  async function answerOfferRequest(transactionId, offerRequestId, accept) {
    return api.put(ROUTES.offerRequest(transactionId, offerRequestId, accept ? "accept" : "reject"));
  }

  // ---------- Commandes, expéditions ----------

  // Commandes : depuis novembre 2026, sur la passerelle api.<domaine> (service escrow-orders) ; l'ancienne route
  // /my_orders répond 404. Même forme de réponse ({ my_orders, pagination }), mais sans item_id (voir sales.js).
  async function myOrders(type = "sold", maxPages = 20) {
    const pages = async (get) => {
      const out = [];
      for (let page = 1; page <= maxPages; page++) {
        const data = await get(page);
        out.push(...(data.my_orders || []));
        if ((data.pagination?.total_pages ?? 1) <= page) break;
      }
      return out;
    };
    if (transport.gateway) {
      try {
        return await pages((page) => transport.gateway("GET", `/escrow-orders/api/v2/current-user/escrow-orders?page=${page}&per_page=100&type=${type}`));
      } catch (e) {
        if (e.status === 401 || e.status === 429) throw e;
        try {
          return await pages((page) => api.get(ROUTES.myOrders(type, page, 100)));
        } catch {
          throw e; // l'ancienne route a disparu : on signale l'erreur de la nouvelle
        }
      }
    }
    return pages((page) => api.get(ROUTES.myOrders(type, page, 100)));
  }

  async function transaction(id) {
    return (await api.get(ROUTES.transaction(id))).transaction;
  }

  async function shipmentId(transactionId) {
    const t = await transaction(transactionId);
    const sid = t?.shipment?.id || t?.shipment_id || t?.shipping?.id;
    if (!sid) throw new Error("Pas encore d'expédition pour cette vente (bordereau pas commandé, ou vente remise en main propre).");
    return sid;
  }

  async function labelUrl(transactionId) {
    const data = await api.get(ROUTES.labelUrl(await shipmentId(transactionId)));
    const url = data.label_url || data.url || data.shipment?.label_url;
    if (!url) throw new Error("Bordereau pas encore disponible chez Vinted : commandez-le, puis réessayez dans une minute.");
    return url;
  }

  /**
   * Bordereau en PDF, téléchargé avec la session du compte (sur le serveur pour un compte dans le cloud :
   * le navigateur n'y est plus connecté). data est null si le navigateur peut le télécharger lui-même.
   */
  async function labelPdf(transactionId) {
    const url = await labelUrl(transactionId);
    if (!transport.download) return { url, data: null };
    const got = await transport.download(url);
    if (!got) return { url, data: null };
    if (!/pdf|octet-stream/i.test(got.contentType || "") && !got.base64.startsWith("JVBER")) {
      throw new Error(`Vinted a renvoyé ${got.status ? `une réponse ${got.status}` : "une page"} au lieu du PDF. Réessayez, ou commandez le bordereau à nouveau.`);
    }
    return { url, data: got.base64 };
  }

  async function orderLabel(transactionId) {
    return api.post(ROUTES.orderLabel(await shipmentId(transactionId)), { label_type: "printable" });
  }

  // ---------- Listes de référence (mise en ligne) ----------

  // Essaie les routes dans l'ordre ; renvoie le premier résultat non vide.
  async function firstOk(paths, pick) {
    let lastError = null;
    for (const path of paths) {
      try {
        const out = pick(await api.get(path));
        if (out?.length) return out;
      } catch (e) {
        lastError = e;
      }
    }
    if (lastError) throw lastError;
    return [];
  }

  // Arbre des catégories aplati en feuilles : { id, path: "Femmes > Vêtements > Pulls > Pulls col roulé" }.
  async function catalogs() {
    const tree = await firstOk(ROUTES.catalogs(), (d) => d.catalogs || d.catalog?.catalogs);
    const leaves = [];
    const walk = (nodes, trail) => {
      for (const n of nodes || []) {
        const path = [...trail, n.title];
        if (n.catalogs?.length) walk(n.catalogs, path);
        else leaves.push({ id: n.id, path: path.join(" > "), sizeGroups: n.size_group_ids || [] });
      }
    };
    walk(tree, []);
    return leaves;
  }

  async function brands(q, catalogId) {
    const list = await firstOk(ROUTES.brands(q, catalogId), (d) => d.brands);
    return list.map((b) => ({ id: b.id, title: b.title }));
  }

  // Attributs du formulaire de mise en ligne pour une catégorie (taille, état, matière…), comme le site de Vinted.
  // Les tailles y ont de nouveaux identifiants (ex. L = 1740), différents des anciens « size_groups » que Vinted
  // ne reconnaît plus à la création d'une annonce.
  async function uploadAttributes(catalogId) {
    const d = await api.post("/item_upload/attributes", { attributes: [{ code: "category", value: [Number(catalogId)] }] });
    return d.attributes || [];
  }

  // Options d'un attribut, aplaties : { id, title, group }. Les groupes (S/M/L, EU, FR…) gardent leur nom.
  function flattenOptions(options, group = "") {
    const out = [];
    for (const o of options || []) {
      if (o.type === "group" || o.options?.length) out.push(...flattenOptions(o.options, o.title || group));
      else out.push({ id: o.id, title: o.title, group });
    }
    return out;
  }

  async function sizes(catalogId) {
    try {
      const attrs = await uploadAttributes(catalogId);
      const size = attrs.find((a) => a.code === "size");
      const material = attrs.find((a) => a.code === "material");
      return {
        sizes: flattenOptions(size?.configuration?.options).map((o) => ({ id: o.id, title: o.group && !o.title.startsWith(o.group) && o.group !== "S/M/L" ? `${o.group} ${o.title}` : o.title, group: o.group })),
        sizeRequired: !!size?.configuration?.required,
        materials: flattenOptions(material?.configuration?.options).map((o) => ({ id: o.id, title: o.title })),
        source: "attributes",
      };
    } catch {
      // Ancienne route, au cas où : ses identifiants peuvent être refusés à la création.
      const groups = await firstOk(ROUTES.sizeGroups(catalogId), (d) => d.size_groups);
      return { sizes: groups.flatMap((g) => (g.sizes || []).map((sz) => ({ id: sz.id, title: sz.title || sz.size }))), sizeRequired: false, materials: [], source: "legacy" };
    }
  }

  const simple = (key) => (d) => (d[key] || []).map((x) => ({ id: x.id, title: x.title || x.name }));
  // Couleurs : liste de Vinted, ou à défaut (session expirée, route déplacée) la liste officielle relevée sur
  // vinted.fr/api/v2/colors en décembre 2026. Sans couleur, Vinted refuse l'annonce.
  const colors = async () => {
    const list = await firstOk(["/colors", ...ROUTES.colors()], simple("colors")).catch(() => []);
    return list.length ? list : COLORS_FR;
  };
  const statuses = (catalogId) => firstOk(ROUTES.statuses(catalogId), simple("item_statuses"));
  const packageSizes = (catalogId) => firstOk(ROUTES.packageSizes(catalogId), simple("package_sizes"));

  // Annonces les plus « aimées » d'un membre, avec leur description, pour servir de modèles de rédaction.
  async function memberListings(memberId, n = 3) {
    const items = (await api.get(ROUTES.memberItems(memberId))).items || [];
    const top = items
      .filter((it) => !it.is_closed)
      .sort((a, b) => (b.favourite_count || 0) - (a.favourite_count || 0))
      .slice(0, n * 2);
    const out = [];
    for (const it of top) {
      if (out.length >= n) break;
      let description = it.description || "";
      if (!description && transport.page) {
        // Une page à la fois, sans se presser : Vinted limite vite les ouvertures de pages d'annonces.
        await new Promise((r) => setTimeout(r, 1500 + Math.random() * 1500));
        description = parseItemDescription(await transport.page(`/items/${it.id}`).catch(() => ""));
      }
      if (!description) {
        for (const path of ROUTES.publicItem(it.id)) {
          try {
            const d = await api.get(path);
            description = d?.item?.description || d?.description || "";
            if (description) break;
          } catch {
            // route suivante
          }
        }
      }
      if (description.length > 60) out.push({ title: it.title, description });
    }
    return out;
  }

  // Annonces en ligne qui correspondent à une recherche, réduites à ce qui sert à fixer un prix.
  // Chaque article de la page porte un lien dont le titre résume tout :
  // « Sweat Fila bleu, Marque: FILA, État: Très bon état, Taille: L, 12.00 €, 13.30 € » (prix, puis prix avec protection).
  async function searchItems(q) {
    if (!transport.page) return [];
    const html = await transport.page(ROUTES.search(q));
    return parseCatalogPage(html);
  }

  // Articles semblables réellement VENDUS (service utilisé par le formulaire de Vinted pour conseiller un prix).
  // Même catégorie, marque, état et, si possible, même taille.
  async function soldItems({ catalogId, brandId, conditionId, sizeId }) {
    if (!transport.suggestions || !catalogId) return [];
    const ask = (attributes) =>
      transport.suggestions("/item_upload/items/similar_sold_items", {
        category_id: Number(catalogId),
        brand_id: brandId ? Number(brandId) : null,
        condition_id: conditionId ? Number(conditionId) : null,
        price_from: "1.0",
        price_to: "1000.0",
        currency_code: "EUR",
        model_metadata: null,
        image_metadata: [],
        upload_session_id: crypto.randomUUID(),
        attributes,
      });
    const byId = new Map();
    const add = (d) => {
      for (const it of d?.items || []) {
        const [size = "", condition = ""] = String(it.item_box?.second_line || "").split(" · ");
        const price = Number(it.price?.amount) || 0;
        if (price > 0 && !byId.has(it.id)) byId.set(it.id, { id: it.id, title: it.title || "", price, brand: it.item_box?.first_line || "", size, status: condition, sold: true });
      }
    };
    if (sizeId) add(await ask([{ code: "size", value: [Number(sizeId)] }]).catch(() => null));
    if (byId.size < 10) add(await ask([]));
    return [...byId.values()];
  }

  // Pour l'onglet Diagnostic : appel brut d'une route de lecture.
  async function rawGet(path) {
    return api.get(path);
  }

  return { currentUser, getUser, wardrobe, itemDetails, uploadPhoto, createItem, updateItem, deleteItem, notifications, inbox, conversation, openConversation, sendMessage, sendOffer, answerOfferRequest, myOrders, transaction, labelUrl, labelPdf, orderLabel, catalogs, brands, sizes, colors, statuses, packageSizes, memberListings, searchItems, soldItems, rawGet };
}
