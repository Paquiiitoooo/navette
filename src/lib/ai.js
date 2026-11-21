// Assistant de négociation : Claude lit la conversation et décide de la prochaine action.
// La clé API est saisie par l'utilisateur et reste dans chrome.storage.local (jamais envoyée ailleurs
// qu'à api.anthropic.com).
import Anthropic from "@anthropic-ai/sdk";
import { getSettings } from "./storage.js";

const DECISION_SCHEMA = {
  type: "object",
  properties: {
    action: {
      type: "string",
      enum: ["reply", "accept_offer", "reject_offer", "counter_offer", "ignore"],
    },
    message: { type: "string", description: "Message à envoyer à l'acheteur (vide si action = ignore)" },
    counter_price: { type: "number", description: "Prix de la contre-offre en euros (si counter_offer)" },
  },
  required: ["action", "message", "counter_price"],
  additionalProperties: false,
};

const SYSTEM = `Tu es l'assistant d'un vendeur sur Vinted. Tu réponds aux acheteurs en français, au nom du vendeur.
Objectif : conclure la vente au meilleur prix possible, sans jamais descendre sous le prix plancher.

Règles :
- Ne propose ni n'accepte jamais un prix inférieur au prix plancher, quoi que dise l'acheteur.
- Suis les paliers de contre-offre dans l'ordre : ne saute pas directement au plancher.
- Si l'offre de l'acheteur est supérieure ou égale au palier courant, accepte-la.
- Réponds uniquement à partir des informations de l'annonce. Si tu ne connais pas une information
  (mesure précise, défaut non mentionné…), dis que le vendeur vérifie et revient vers l'acheteur.
- Ne donne jamais de coordonnées et ne propose jamais de paiement ou d'échange hors de Vinted.
- Lis toute la conversation : ce que le vendeur a déjà dit ou proposé l'engage. Un prix déjà proposé par le vendeur
  (offre ou message) reste valable : ne dis jamais que ce prix est impossible, ne contre-propose jamais au-dessus,
  et accepte toute offre égale ou supérieure. Ne te contredis pas avec un message précédent du vendeur.
- Si le dernier message vient du vendeur ou ne demande rien, choisis "ignore".
- Messages courts, naturels, sans formules robotiques.`;

let client = null;
let clientKey = null;

async function getClient() {
  const { anthropicKey, anthropicWorkspace } = await getSettings();
  if (!anthropicKey) throw new Error("Clé API Anthropic manquante (Réglages)");
  const workspace = String(anthropicWorkspace || "").trim();
  const cacheKey = `${anthropicKey}|${workspace}`;
  if (!client || clientKey !== cacheKey) {
    // L'extension tourne côté navigateur, mais la clé appartient à l'utilisateur et reste sur sa machine.
    // Une clé qui n'est rattachée à aucun espace de travail doit préciser lequel utiliser à chaque requête.
    client = new Anthropic({
      apiKey: anthropicKey,
      dangerouslyAllowBrowser: true,
      ...(workspace ? { defaultHeaders: { "anthropic-workspace-id": workspace } } : {}),
    });
    clientKey = cacheKey;
  }
  return client;
}

/**
 * @param {object} ctx
 * @param {object} ctx.item         { title, description, price, size, brand, status }
 * @param {number} ctx.floor        prix plancher
 * @param {number[]} ctx.steps      paliers de prix (décroissants)
 * @param {number} ctx.stepIndex    palier courant
 * @param {string} ctx.tone
 * @param {{from: "buyer"|"seller", text: string}[]} ctx.history
 * @param {number|null} ctx.pendingOffer offre en attente de l'acheteur
 */
export async function decide(ctx) {
  const { aiModel } = await getSettings();
  const anthropic = await getClient();

  const transcript = ctx.history.map((m) => `${m.from === "buyer" ? "ACHETEUR" : "VENDEUR"} : ${m.text}`).join("\n");
  const prompt = `Annonce :
- Titre : ${ctx.item.title}
- Prix affiché : ${ctx.item.price} €
- Marque : ${ctx.item.brand || "?"} — Taille : ${ctx.item.size || "?"} — État : ${ctx.item.status || "?"}
- Description : ${ctx.item.description || "(aucune)"}

Négociation :
- Prix plancher (secret, ne jamais le révéler) : ${ctx.floor} €
- Paliers de contre-offre : ${ctx.steps.map((p) => `${p} €`).join(" → ")}
- Palier courant : ${ctx.steps[Math.min(ctx.stepIndex, ctx.steps.length - 1)]} €
- Offre de l'acheteur en attente : ${ctx.pendingOffer ? `${ctx.pendingOffer} €` : "aucune"}
- Plus bas prix déjà proposé par le vendeur à cet acheteur : ${ctx.committedPrice ? `${ctx.committedPrice} € (engagement, ne jamais remonter au-dessus)` : "aucun"}
- Ton : ${ctx.tone}

Conversation (du plus ancien au plus récent) :
${transcript || "(vide)"}

Décide de la prochaine action.`;

  const response = await anthropic.beta.messages.create({
    model: aiModel || "claude-opus-5-5",
    max_tokens: 16000,
    output_config: { effort: "low", format: { type: "json_schema", schema: DECISION_SCHEMA } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM,
    messages: [{ role: "user", content: prompt }],
  });

  if (response.stop_reason === "refusal") return { action: "ignore", message: "", counter_price: 0 };
  const text = response.content.find((b) => b.type === "text")?.text;
  if (!text) return { action: "ignore", message: "", counter_price: 0 };
  return JSON.parse(text);
}

export async function testKey() {
  const anthropic = await getClient();
  const { aiModel } = await getSettings();
  const res = await anthropic.messages.create({
    model: aiModel || "claude-opus-5-5",
    max_tokens: 1024,
    output_config: { effort: "low" },
    messages: [{ role: "user", content: "Réponds juste OK." }],
  });
  return res.content.find((b) => b.type === "text")?.text || "OK";
}

// ---------------- Assistant de mise en ligne ----------------

const CONDITIONS = ["Neuf avec étiquette", "Neuf sans étiquette", "Très bon état", "Bon état", "Satisfaisant"];

const LISTING_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: "Titre de l'annonce, informations les plus recherchées en premier" },
    description: { type: "string", description: "Description complète, sans la phrase de fin du vendeur (ajoutée ensuite)" },
    brand: { type: "string", description: "Marque lue sur l'étiquette ou le logo, vide si inconnue" },
    category: { type: "string", description: "Chemin de catégorie Vinted, ex. : Femmes > Vêtements > Pulls et sweats > Pulls col roulé" },
    size: { type: "string", description: "Taille lue sur l'étiquette ou donnée par le vendeur, vide sinon" },
    colors: { type: "array", items: { type: "string" }, description: "Une ou deux couleurs, noms de la liste Vinted" },
    material: { type: "string", description: "Matière principale si lisible sur l'étiquette, vide sinon" },
    condition: { type: "string", enum: CONDITIONS },
    price_low: { type: "number", description: "Bas de la fourchette de prix conseillée, en euros" },
    price_high: { type: "number", description: "Haut de la fourchette de prix conseillée, en euros" },
    price: { type: "number", description: "Prix conseillé pour vendre en une à deux semaines, en euros" },
    to_check: { type: "array", items: { type: "string" }, description: "Points que le vendeur doit vérifier avant de publier" },
  },
  required: ["title", "description", "brand", "category", "size", "colors", "material", "condition", "price_low", "price_high", "price", "to_check"],
  additionalProperties: false,
};

// Consignes de rédaction. Inspirées des annonces des vendeurs qui écoulent le plus de volume sur Vinted France
// et du guide de vente du vendeur : titre bourré de mots-clés utiles, description claire et scannable, prix ronds.
const LISTING_BASE = `Tu rédiges des annonces Vinted (France) à partir des photos d'un article, pour un revendeur qui publie beaucoup et veut vendre vite.
Les acheteurs trouvent les articles par la recherche, puis décident en 3 secondes en survolant l'annonce :
le titre doit contenir les mots qu'ils tapent, la description doit répondre d'un coup d'œil à leurs questions (taille, coupe, état, matière).

TITRE
- Le plus d'informations utiles possible, les plus importantes en premier, car la fin est coupée dans les résultats :
  1. Marque (sinon commencer par le type d'article), 2. type d'article précis (« pull col roulé », « jean droit », pas « haut »),
  3. modèle ou ligne si identifiable (« 501 », « Air Force 1 », « Le Pliage », « Speedcat »), 4. couleur réelle, 5. taille (« taille M », « 38 », « W30 L32 »),
  puis matière noble si lue (laine, cachemire, cuir, lin, soie), coupe (oversize, slim, baggy, cropped), style recherché (vintage, Y2K, workwear, gorpcore),
  motif ou détail distinctif (logo brodé, zip, rayures), et « neuf avec étiquette » si c'est le cas.
- Les 50 premiers caractères doivent suffire à comprendre l'article et sa taille.
- Mots que tapent vraiment les acheteurs. Jamais d'adjectifs vides (« superbe », « magnifique », « top »), d'emoji, de majuscules criardes,
  de hashtag ni de ponctuation décorative. Séparer par des espaces, pas de tirets ni de barres. Aucun mot-clé sans rapport avec l'article.

PRIX
- Fourchette réaliste pour cet article d'occasion, de cette marque et dans cet état, sur Vinted France, et un prix conseillé pour vendre en une à deux semaines.
- Prix ronds ou psychologiques uniquement : 5, 8, 10, 12, 15, 20, 25, 30… ou 9, 14, 19, 24, 29… Jamais de prix comme 8,10 ou 17,43. Pas de prix de neuf.

MÉTHODE (dans cet ordre, avant d'écrire quoi que ce soit)
1. Regarde chaque photo une par une, y compris les gros plans : étiquette de marque, étiquette de taille, étiquette de composition,
   « made in », numéro de modèle, logos, boutons, fermetures. Recopie mot pour mot dans observations tout texte lisible.
2. Note les défauts visibles avec le numéro de la photo (tache, trou, bouloche, décoloration, accroc, semelle usée…).
3. Seulement ensuite, rédige à partir de ces observations. Une information absente des observations et des infos du vendeur n'existe pas.

RÈGLES
- N'invente jamais : marque, taille, matière, composition, mesures ou année uniquement si elles sont lisibles sur les photos ou données par le vendeur.
  Sinon ne les écris pas et ajoute le point dans to_check (« Mesurer longueur et largeur à plat », « Vérifier la composition sur l'étiquette »).
- L'état est évalué d'après les photos (étiquette encore attachée = neuf avec étiquette). Décris les défauts visibles honnêtement et précisément :
  un acheteur rassuré achète, un acheteur déçu laisse une mauvaise note.
- Taille : recopie la taille exacte de l'étiquette (« 48 », « XL », « W32 L34 », « 38 FR »). Une taille non européenne ou inhabituelle
  (« 48 » sur un haut d'homme italien, « US 10 ») : garde-la telle quelle et indique l'équivalence probable dans to_check.
- Matière : uniquement d'après l'étiquette de composition. Jamais « coton » ou « laine » au jugé d'après l'aspect.
- Vintage : seulement si l'étiquette, le logo ou la coupe le montrent clairement (étiquette ancienne, made in d'époque).
- Couleur : celle que tu vois sur la photo de face, nommée précisément, sans l'enjoliver.
- Chaque point de to_check est une action concrète et courte pour le vendeur ; vide si tout est lisible.
- La phrase de fin du vendeur (envoi, lots) est ajoutée automatiquement après ta description : ne parle ni d'envoi, ni de lot, ni de remise.`;

const DESC_STRUCTURED = `DESCRIPTION — format des boutiques qui vendent le plus, lisible en 3 secondes sur téléphone
- Ligne 1 : l'article en une phrase concrète qui donne envie, avec marque, type, modèle, couleur et ce qui le rend désirable
  (coupe, matière, style, pièce recherchée). Pas de formule creuse.
- Ligne vide, puis des lignes courtes, chacune commençant par un symbole, dans cet ordre (sauter une ligne si l'info est inconnue) :
  📏 Taille : la taille de l'étiquette + comment elle taille si c'est visible (« taille normalement », « coupe oversize », « taille petit, conviendra à un S »)
  📐 Mesures à plat : seulement si le vendeur les a données ; sinon pas de ligne de mesures du tout (jamais « mesures sur demande », qui pousse à poser la question au lieu d'acheter)
  🧵 Matière : seulement si lue sur l'étiquette ou donnée par le vendeur
  🎨 Couleur : couleur précise (« vert sapin », « bleu brut », « écru »)
  ✨ État : état Vinted + précision (« aucun défaut », « légère bouloche sur les manches, voir photo 4 »)
  🔎 Détails : 2 à 4 détails concrets qui font vendre (poches, fermeture, doublure, logo brodé, coutures, fabrication…)
- Ligne vide, puis une ligne de 5 à 8 hashtags pertinents, en minuscules sans accents ni espaces : marque, type, modèle, style, synonymes que
  tapent les acheteurs (ex. : #levis #501 #jeanbrut #jeandroit #vintage #denim). Jamais de hashtag sans rapport avec l'article.
- 700 caractères au plus. Phrases courtes, ton direct et naturel, comme un vendeur qui connaît ses pièces.

EXEMPLE DE FORME (le contenu doit venir des photos, ne recopie rien) :
Jean Levi's 501 coupe droite en denim bleu brut, la coupe iconique qui va avec tout.

📏 Taille : W32 L32, taille normalement
🧵 Matière : 100 % coton
🎨 Couleur : bleu brut délavé
✨ État : très bon état, aucun défaut
🔎 Détails : braguette à boutons, patch cuir au dos, 5 poches

#levis #501 #jeanlevis #jeandroit #denim #vintage`;

const DESC_SOBER = `DESCRIPTION
- Première phrase : ce qu'est l'article, en reprenant marque, type, couleur et taille.
- Puis, en lignes courtes : taille et coupe (taille grand, petit, oversize si visible), matière (si lue sur l'étiquette),
  couleur et motif, détails (poches, col, fermeture, doublure…), état réel avec les défauts visibles décrits honnêtement.
- Si le vendeur a donné des mesures ou des infos, les intégrer.
- Une dernière ligne avec 3 à 6 termes de recherche proches, écrits naturellement (ex. : « Idéal style casual, rétro, années 90 »).
- Ton simple et direct, phrases courtes, pas de formule commerciale, pas d'emoji, 600 caractères au plus.`;

const listingSystem = (descStyle) => `${LISTING_BASE}\n\n${descStyle === "sober" ? DESC_SOBER : DESC_STRUCTURED}`;

// Exemples d'annonces à imiter (profils modèles, annonces collées, ou à défaut celles du vendeur).
function styleBlock(style) {
  if (!style?.length) return "";
  const fromModels = style.some((s) => s.source === "pasted" || s.source === "profile");
  const intro = fromModels
    ? `Annonces de vendeurs qui vendent beaucoup, choisies par le vendeur comme modèles. Reprends fidèlement leur structure, leur longueur,
leurs symboles, leur ton et leur façon de présenter taille, état et mots-clés. Ne recopie jamais leur contenu ni leurs informations :
tout ce que tu écris sur l'article vient des photos et des infos du vendeur. Ces modèles priment sur le format de description par défaut.`
    : `Annonces déjà publiées par ce vendeur : reprends leur ton (sans recopier leur contenu).`;
  return `${intro}\n${style.map((s, i) => `--- Modèle ${i + 1}\nTitre : ${s.title}\n${s.description}`).join("\n")}\n---\n\n`;
}

/**
 * Rédige une annonce à partir de photos.
 * @param {{ images: { media_type: string, data: string }[], notes?: string, titleMax?: number }} req
 */
export async function draftListing({ images, notes = "", titleMax = 100, style = [] }) {
  if (!images?.length) throw new Error("Ajoutez au moins une photo.");
  const { aiModel, descStyle } = await getSettings();
  const anthropic = await getClient();
  const content = [
    ...images.slice(0, 8).map((img) => ({ type: "image", source: { type: "base64", media_type: img.media_type, data: img.data } })),
    {
      type: "text",
      text: `${styleBlock(style)}${notes.trim() ? `Infos données par le vendeur : ${notes.trim()}\n\n` : ""}Titre de ${titleMax} caractères au plus. Rédige l'annonce.`,
    },
  ];
  const response = await anthropic.beta.messages.create({
    model: aiModel || "claude-opus-5-5",
    max_tokens: 16000,
    output_config: { effort: "medium", format: { type: "json_schema", schema: LISTING_SCHEMA } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: listingSystem(descStyle),
    messages: [{ role: "user", content }],
  });
  if (response.stop_reason === "refusal") throw new Error("L'IA n'a pas pu rédiger cette annonce.");
  const text = response.content.find((b) => b.type === "text")?.text;
  if (!text) throw new Error("Réponse vide de l'IA, réessayez.");
  const draft = JSON.parse(text);
  draft.title = trimTitle(draft.title, titleMax);
  return draft;
}

// Coupe à la limite sur une fin de mot.
export function trimTitle(title, max) {
  const t = String(title || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), Math.floor(max * 0.6))).trim();
}

// ---------------- Réécriture à la republication ----------------

const REWRITE_SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string" },
    description: { type: "string" },
  },
  required: ["title", "description"],
  additionalProperties: false,
};

/**
 * Réécrit une annonce qui n'a pas trouvé preneur : mêmes informations, nouvelle formulation et meilleurs mots-clés.
 * @param {{ item: { title: string, description: string, brand?: string, size?: string, condition?: string, price?: number },
 *   style?: object[], titleMax?: number }} req
 * Sans photo et avec Haiku : il ne s'agit que de reformuler un texte dont tous les faits sont déjà connus (environ 3 000 tokens, en grande partie en cache).
 */
export async function rewriteListing({ item, style = [], titleMax = 100 }) {
  const { listingFooter, descStyle } = await getSettings();
  const anthropic = await getClient();
  const footer = String(listingFooter || "").trim();
  let old = String(item.description || "").trim();
  if (footer && old.endsWith(footer)) old = old.slice(0, -footer.length).trim();
  const system = [
    { type: "text", text: listingSystem(descStyle) },
    {
      type: "text",
      text: `MODE RÉÉCRITURE. L'annonce ci-dessous est en ligne depuis un moment sans aucun favori : elle va être republiée.
Réécris son titre et sa description pour qu'elle accroche davantage dans les recherches et au premier coup d'œil.
- Garde exactement les mêmes faits : marque, taille, état, défauts, matière, mesures, détails. N'en retire aucun qui compte pour l'acheteur
  (surtout les défauts) et n'en ajoute aucun qui ne soit pas dans l'ancienne annonce.
- Change vraiment la formulation : autre phrase d'accroche, mots-clés de recherche plus pertinents et dans un autre ordre (synonymes que tapent les acheteurs).
- Ignore observations, prix et to_check : seuls le titre et la description sont demandés.
- Ne parle ni d'envoi, ni de lot, ni de remise : la phrase de fin du vendeur est ajoutée ensuite.`,
    },
  ];
  const styleText = styleBlock(style);
  if (styleText) system.push({ type: "text", text: styleText.trim() });
  system[system.length - 1].cache_control = { type: "ephemeral" };
  const facts = [item.brand && `Marque : ${item.brand}`, item.size && `Taille : ${item.size}`, item.condition && `État : ${item.condition}`, item.price && `Prix : ${item.price} €`]
    .filter(Boolean)
    .join("\n");
  const response = await anthropic.beta.messages.create({
    model: "claude-haiku-5-5", // pas de repli serveur pour Haiku : un refus fait republier l'annonce telle quelle
    max_tokens: 8000,
    output_config: { effort: "low", format: { type: "json_schema", schema: REWRITE_SCHEMA } },
    system,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: `${facts}\n\nTitre actuel : ${item.title}\n\nDescription actuelle :\n${old}\n\nTitre de ${titleMax} caractères au plus. Réécris l'annonce.` },
        ],
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new Error("L'IA n'a pas pu réécrire cette annonce.");
  const text = response.content.find((b) => b.type === "text")?.text;
  if (!text) throw new Error("Réponse vide de l'IA.");
  const out = JSON.parse(text);
  const title = trimTitle(out.title, titleMax);
  let description = String(out.description || "").trim();
  if (!title || description.length < 20) throw new Error("Réécriture incomplète.");
  if (footer) description = `${description}\n\n${footer}`;
  return { title, description, usage: response.usage || null };
}

// ---------------- Création d'annonces en lot ----------------

const GROUP_SCHEMA = {
  type: "object",
  properties: {
    groups: {
      type: "array",
      description: "Un élément par article",
      items: {
        type: "object",
        properties: {
          photos: { type: "array", items: { type: "integer" }, description: "Numéros des photos de l'article" },
          sku: { type: "string", description: "Référence (SKU) écrite sur une étiquette ou un ticket visible sur les photos, vide sinon" },
        },
        required: ["photos", "sku"],
        additionalProperties: false,
      },
    },
  },
  required: ["groups"],
  additionalProperties: false,
};

/**
 * Regroupe des photos par article. Les photos sont numérotées dans l'ordre reçu (0, 1, 2…).
 * @param {{ thumbs: string[] }} req  miniatures JPEG en base64
 * @returns {Promise<{ photos: number[], sku: string }[]>}
 */
export async function groupPhotos({ thumbs }) {
  const { aiModel } = await getSettings();
  const anthropic = await getClient();
  const content = [];
  thumbs.forEach((data, i) => {
    content.push({ type: "text", text: `Photo ${i}` });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
  });
  content.push({
    type: "text",
    text: `Ces ${thumbs.length} photos viennent d'un vendeur Vinted qui photographie ses articles les uns après les autres.
Regroupe-les par article : un groupe = un seul et même vêtement, accessoire ou objet (vue de face, de dos, étiquette, détail, défaut).
Les photos d'un même article sont en général consécutives. Une photo d'étiquette ou de détail va avec l'article qu'elle montre.
Chaque photo doit apparaître dans exactement un groupe. Garde l'ordre des photos dans chaque groupe.
Si une référence de stock (SKU) est écrite sur une étiquette, un ticket ou un papier visible, recopie-la exactement dans sku.`,
  });
  const response = await anthropic.beta.messages.create({
    model: aiModel || "claude-opus-5-5",
    max_tokens: 16000,
    output_config: { effort: "medium", format: { type: "json_schema", schema: GROUP_SCHEMA } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    messages: [{ role: "user", content }],
  });
  if (response.stop_reason === "refusal") throw new Error("L'IA n'a pas pu trier ces photos.");
  const text = response.content.find((b) => b.type === "text")?.text;
  if (!text) throw new Error("Réponse vide de l'IA pendant le tri des photos.");
  // Filet de sécurité : chaque photo exactement une fois, les oubliées deviennent un article à part.
  const seen = new Set();
  const groups = JSON.parse(text)
    .groups.map((g) => ({
      photos: g.photos.filter((i) => Number.isInteger(i) && i >= 0 && i < thumbs.length && !seen.has(i) && seen.add(i)).sort((a, b) => a - b),
      sku: String(g.sku || "").trim(),
    }))
    .filter((g) => g.photos.length);
  for (let i = 0; i < thumbs.length; i++) if (!seen.has(i)) groups.push({ photos: [i], sku: "" });
  return groups;
}

const FULL_SCHEMA = {
  type: "object",
  properties: {
    observations: {
      type: "string",
      description: "Rempli en premier. Photo par photo : texte exact des étiquettes (marque, taille, composition, made in, modèle) et défauts visibles. Notes brèves.",
    },
    title: { type: "string" },
    description: { type: "string" },
    catalog_id: { type: "integer", description: "Identifiant de la catégorie la plus précise, pris dans la liste fournie" },
    brand: { type: "string", description: "Marque lue sur l'étiquette ou le logo, vide si inconnue" },
    size: { type: "string", description: "Taille telle qu'écrite sur l'étiquette (M, 38, W30 L32, 42…), vide si illisible" },
    colors: { type: "array", items: { type: "string" }, description: "Une ou deux couleurs principales, en français" },
    material: { type: "string" },
    condition: { type: "string", enum: CONDITIONS },
    package_size: { type: "string", enum: ["Petit", "Moyen", "Grand"], description: "Petit : tient dans une grande enveloppe ; Moyen : boîte à chaussures ; Grand : carton" },
    price: { type: "number" },
    price_low: { type: "number" },
    price_high: { type: "number" },
    to_check: { type: "array", items: { type: "string" } },
    folded_photo: {
      type: "integer",
      description:
        "Haut (pull, sweat, gilet, polo, t-shirt, chemise, veste, mais pas blouson, doudoune ni manteau) : numéro de la photo où il est montré plié, bien à plat. Jean ou pantalon : numéro de la photo où il est à plat en longueur avec une jambe repliée vers le haut. 0 s'il n'y en a pas ou pour tout autre article",
    },
    search_query: {
      type: "string",
      description: "Recherche Vinted de 2 à 5 mots pour trouver des articles semblables : marque + type précis + modèle si connu (ex. : « fila sweat col camionneur »). Sans taille ni couleur.",
    },
  },
  required: ["observations", "title", "description", "catalog_id", "brand", "size", "colors", "material", "condition", "package_size", "price", "price_low", "price_high", "to_check", "folded_photo", "search_query"],
  additionalProperties: false,
};

/**
 * Rédige une annonce complète, catégorie Vinted comprise.
 * @param {{ images: {media_type: string, data: string}[], catalogList: string, style?: {title: string, description: string}[], notes?: string, titleMax?: number }} req
 */
export async function draftFullListing({ images, catalogList, style = [], notes = "", titleMax = 100 }) {
  const { aiModel, listingFooter, descStyle } = await getSettings();
  const anthropic = await getClient();
  const styleText = styleBlock(style);
  // Tout ce qui est identique pour le lot (consignes, catégories, modèles) est dans le système, mis en cache :
  // facturé plein tarif à la première annonce, puis environ 10 fois moins cher pour les suivantes.
  const system = [
    { type: "text", text: listingSystem(descStyle) },
    {
      type: "text",
      text: `CATÉGORIES VINTED. Chaque ligne : « chemin parent : identifiant nom ; identifiant nom… ». Choisis l'identifiant de la catégorie la plus précise qui correspond à l'article ; en cas de doute entre deux, prends la plus générale et signale-le dans to_check.\n${catalogList}`,
    },
  ];
  if (styleText) system.push({ type: "text", text: styleText.trim() });
  system[system.length - 1].cache_control = { type: "ephemeral" };
  const response = await anthropic.beta.messages.create({
    model: aiModel || "claude-opus-5-5",
    max_tokens: 16000,
    output_config: { effort: "medium", format: { type: "json_schema", schema: FULL_SCHEMA } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    messages: [
      {
        role: "user",
        content: [
          ...images.slice(0, 8).flatMap((img, i) => [
            { type: "text", text: `Photo ${i + 1}` },
            { type: "image", source: { type: "base64", media_type: img.media_type, data: img.data } },
          ]),
          {
            type: "text",
            text: `${notes.trim() ? `Infos données par le vendeur : ${notes.trim()}\n\n` : ""}Les photos sont dans l'ordre choisi par le vendeur. Titre de ${titleMax} caractères au plus. Rédige l'annonce complète de cet article.`,
          },
        ],
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new Error("L'IA n'a pas pu rédiger cette annonce.");
  const text = response.content.find((b) => b.type === "text")?.text;
  if (!text) throw new Error("Réponse vide de l'IA, réessayez.");
  const draft = JSON.parse(text);
  draft.title = trimTitle(draft.title, titleMax);
  if (listingFooter?.trim()) draft.description = `${draft.description.trim()}\n\n${listingFooter.trim()}`;
  draft.usage = response.usage || null;
  return draft;
}

// ---------------- Prix d'après le marché ----------------

const PRICE_SCHEMA = {
  type: "object",
  properties: {
    relevant: { type: "array", items: { type: "integer" }, description: "Numéros des annonces vraiment comparables (même type d'article, marque et gamme proches)" },
    price: { type: "number", description: "Prix conseillé pour vendre en une à deux semaines" },
    price_low: { type: "number" },
    price_high: { type: "number" },
    reason: { type: "string", description: "Une phrase pour le vendeur : sur quoi repose ce prix" },
  },
  required: ["relevant", "price", "price_low", "price_high", "reason"],
  additionalProperties: false,
};

/**
 * Fixe le prix d'un article d'après des annonces semblables actuellement en ligne sur Vinted.
 * @param {{ item: { title: string, brand?: string, size?: string, condition?: string, description?: string, price?: number },
 *   comparables: { title: string, price: number, brand?: string, size?: string, status?: string, favourites?: number }[] }} req
 */
export async function priceListing({ item, comparables = [], sold = [] }) {
  if (!comparables?.length && !sold?.length) throw new Error("Aucune annonce comparable.");
  const { aiModel } = await getSettings();
  const anthropic = await getClient();
  const list = comparables
    .slice(0, 40)
    .map((c, i) => `${i + 1}. ${c.price} € | ${c.title} | ${c.brand || "?"} | taille ${c.size || "?"} | ${c.status || "?"} | ${c.favourites || 0} favoris`)
    .join("\n");
  const soldList = sold
    .slice(0, 40)
    .map((c, i) => `V${i + 1}. ${c.price} € | ${c.title} | ${c.brand || "?"} | taille ${c.size || "?"} | ${c.status || "?"}`)
    .join("\n");
  const response = await anthropic.beta.messages.create({
    model: aiModel || "claude-opus-5-5",
    max_tokens: 4000,
    output_config: { effort: "low", format: { type: "json_schema", schema: PRICE_SCHEMA } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: `Tu fixes le prix d'articles de seconde main pour un revendeur sur Vinted France qui veut vendre vite, sans brader.
Tu reçois l'article à vendre, des articles semblables RÉELLEMENT VENDUS récemment (fournis par Vinted, même catégorie, marque et état)
et des annonces actuellement en ligne (la concurrence).
- Les prix de vente réels sont la référence principale : ils disent ce que les acheteurs paient vraiment. Les annonces en ligne
  servent seulement à situer la concurrence (un prix bien au-dessus des ventes réelles ne partira pas vite).
- Garde seulement les annonces vraiment comparables : même type d'article, même marque (ou marque de même gamme), modèle proche.
  Écarte les lots, les articles neufs si le sien est porté (et inversement), les accessoires, les prix aberrants.
- Ce sont des prix demandés, pas des prix de vente : beaucoup d'annonces chères ne partent pas. Les annonces avec beaucoup de favoris
  montrent ce qui intéresse les acheteurs à ce prix.
- Vise le bas du milieu des annonces comparables (autour du premier tiers), ajusté selon l'état, la taille (tailles courantes = plus facile),
  la désirabilité du modèle et les défauts. Laisse un peu de marge pour les offres (les acheteurs négocient souvent de 10 à 20 %).
- Prix ronds ou psychologiques uniquement (5, 8, 10, 12, 15, 18, 20, 25… ou 9, 14, 19, 24…).
- Moins de 3 éléments comparables au total : reste proche du prix proposé à l'origine, et dis-le dans reason.
- relevant : numéros des annonces EN LIGNE vraiment comparables (pas les ventes V…).
- reason : mentionne d'abord les ventes réelles quand il y en a (« 15 sweats Fila vendus entre 4 et 12 €, médiane 7 € ; … »).
- reason : une phrase courte et concrète (« 12 sweats Fila semblables entre 15 et 30 €, la plupart à 20 € ; très bon état. »).`,
    messages: [
      {
        role: "user",
        content: `Article à vendre :
- ${item.title}
- Marque : ${item.brand || "?"} — Taille : ${item.size || "?"} — État : ${item.condition || "?"}
- Prix proposé à l'origine (estimation sans comparaison) : ${item.price || "?"} €
- Description : ${String(item.description || "").slice(0, 600)}

Articles semblables vendus (prix de vente | titre | marque | taille | état) :
${soldList || "(aucun)"}

Annonces en ligne (prix | titre | marque | taille | état | favoris) :
${list || "(aucune)"}`,
      },
    ],
  });
  if (response.stop_reason === "refusal") throw new Error("L'IA n'a pas pu fixer le prix.");
  const text = response.content.find((b) => b.type === "text")?.text;
  if (!text) throw new Error("Réponse vide de l'IA pour le prix.");
  const out = JSON.parse(text);
  out.usage = response.usage || null;
  return out;
}

const ORIENT_SCHEMA = {
  type: "object",
  properties: {
    rotations: {
      type: "array",
      items: {
        type: "object",
        properties: {
          photo: { type: "integer" },
          degrees: { type: "integer", enum: [0, 90, 180, 270] },
        },
        required: ["photo", "degrees"],
        additionalProperties: false,
      },
    },
  },
  required: ["rotations"],
  additionalProperties: false,
};

const FOLDED_SCHEMA = {
  type: "object",
  properties: { photo: { type: "integer", description: "Numéro de la photo où le vêtement est plié, 0 si aucune" } },
  required: ["photo"],
  additionalProperties: false,
};

/**
 * Photo où le vêtement (pull, t-shirt…) est montré plié, pour la mettre en premier. Petites miniatures et Haiku : quelques centaines de tokens.
 * @param {{ thumbs: { media_type: string, data: string }[] }} req
 * @returns {Promise<number>} indice de la photo (à partir de 0), -1 si aucune
 */
export async function foldedPhoto({ thumbs, kind = "top" }) {
  const anthropic = await getClient();
  const content = thumbs.slice(0, 8).flatMap((img, i) => [
    { type: "text", text: `Photo ${i + 1}` },
    { type: "image", source: { type: "base64", media_type: img.media_type, data: img.data } },
  ]);
  const ask =
    kind === "bottom"
      ? "Photos d'un jean ou d'un pantalon d'occasion. Sur laquelle est-il posé à plat en entier, dans sa longueur, avec une jambe repliée vers le haut ? À défaut, celle où il est posé à plat en entier, bien net. Réponds 0 si aucune."
      : "Photos d'un haut d'occasion (pull, t-shirt, veste…). Sur laquelle est-il montré plié, posé bien à plat et net, comme repassé ? Réponds 0 si aucune.";
  content.push({ type: "text", text: ask });
  const response = await anthropic.beta.messages.create({
    model: "claude-haiku-5-5",
    max_tokens: 1000,
    output_config: { effort: "low", format: { type: "json_schema", schema: FOLDED_SCHEMA } },
    messages: [{ role: "user", content }],
  });
  const text = response.content.find((b) => b.type === "text")?.text;
  const n = text ? Number(JSON.parse(text).photo) : 0;
  return Number.isInteger(n) && n >= 1 && n <= Math.min(thumbs.length, 8) ? n - 1 : -1;
}

/**
 * Rotation à appliquer à chaque photo (degrés, sens des aiguilles d'une montre) pour la remettre à l'endroit.
 * @param {{ thumbs: string[] }} req  miniatures JPEG en base64, déjà corrigées de leur orientation EXIF
 * @returns {Promise<number[]>} une valeur par photo, 0 par défaut
 */
export async function orientPhotos({ thumbs }) {
  const { aiModel } = await getSettings();
  const anthropic = await getClient();
  const content = [];
  thumbs.forEach((data, i) => {
    content.push({ type: "text", text: `Photo ${i}` });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data } });
  });
  content.push({
    type: "text",
    text: `Photos d'articles de seconde main (vêtements, chaussures, accessoires, objets). Pour chaque photo, indique de combien de degrés
il faut la tourner dans le sens des aiguilles d'une montre pour qu'elle soit à l'endroit : l'article dans son sens naturel
(col ou ceinture en haut pour un vêtement, même posé à plat ; semelle en bas pour une chaussure) et le texte des étiquettes lisible.
Réponds 0 si elle est déjà à l'endroit ou si tu n'es pas sûr.`,
  });
  const response = await anthropic.beta.messages.create({
    model: aiModel || "claude-opus-5-5",
    max_tokens: 16000,
    output_config: { effort: "low", format: { type: "json_schema", schema: ORIENT_SCHEMA } },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    messages: [{ role: "user", content }],
  });
  const out = thumbs.map(() => 0);
  if (response.stop_reason === "refusal") return out;
  const text = response.content.find((b) => b.type === "text")?.text;
  if (!text) return out;
  for (const r of JSON.parse(text).rotations || []) if (r.photo >= 0 && r.photo < out.length && [90, 180, 270].includes(r.degrees)) out[r.photo] = r.degrees;
  return out;
}
