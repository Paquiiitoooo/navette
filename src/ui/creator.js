// Créer des annonces : on dépose les photos (avec ou sans SKU), l'IA regroupe et rédige chaque annonce,
// le vendeur relit, puis tout est publié sur le compte actif.
// L'état vit dans le module : il survit aux changements d'onglet du tableau de bord, pas à la fermeture de la page.
import qrcode from "qrcode-generator";
import { bg, esc, eur, $, $$, toast, vintedCheckBanner } from "./bg.js";
import { printSkuLabels } from "./labels.js";

const S = { photos: [], listings: [], phase: "photos", ref: null, style: [], acts: null, activity: null, busy: "", accountId: null, skuFromName: false };
let seq = 0;
const uid = () => `p${++seq}`;
const GROUP_CHUNK = 36; // miniatures envoyées à l'IA par requête de tri
const DRAFT_WORKERS = 3; // annonces rédigées en parallèle

const norm = (s) =>
  String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

// Une annonce est réglée quand elle est publiée ou confiée à la file de publication.
const isDone = (l) => l.status === "published" || l.status === "enqueued";

const STATUS_IDS = { "Neuf avec étiquette": 6, "Neuf sans étiquette": 1, "Très bon état": 2, "Bon état": 3, Satisfaisant: 4 };

window.addEventListener("beforeunload", (e) => {
  const done = S.listings.length && S.listings.every(isDone);
  if (!done && (S.photos.length || S.listings.length)) e.preventDefault();
});

// ---------- Images ----------

// Photo prête à l'emploi : orientation du téléphone (EXIF) appliquée, rotation demandée (p.rotate, en degrés,
// sens des aiguilles d'une montre), et, si elle reste en paysage, mise au format portrait 3:4 sur un fond flouté
// tiré de la photo (rien n'est rogné). Réduite à `max` px de côté.
async function renderPhoto(p, max, quality, { portrait = true } = {}) {
  const bmp = await createImageBitmap(p.file, { imageOrientation: "from-image" });
  const r = (((p.rotate || 0) % 360) + 360) % 360;
  const [w, h] = r % 180 ? [bmp.height, bmp.width] : [bmp.width, bmp.height]; // dimensions une fois à l'endroit
  const [cw, ch] = portrait && w > h ? [w, Math.round((w * 4) / 3)] : [w, h];
  const scale = Math.min(1, max / Math.max(cw, ch));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(cw * scale);
  canvas.height = Math.round(ch * scale);
  const ctx = canvas.getContext("2d");
  const draw = (dx, dy, dw, dh) => {
    ctx.save();
    ctx.translate(dx + dw / 2, dy + dh / 2);
    ctx.rotate((r * Math.PI) / 180);
    const [bw, bh] = r % 180 ? [dh, dw] : [dw, dh];
    ctx.drawImage(bmp, -bw / 2, -bh / 2, bw, bh);
    ctx.restore();
  };
  if (ch !== h) {
    // Fond : la photo agrandie pour couvrir le cadre, floutée et un peu éclaircie.
    const cover = Math.max(canvas.width / w, canvas.height / h);
    ctx.filter = "blur(28px) brightness(1.05)";
    draw((canvas.width - w * cover) / 2, (canvas.height - h * cover) / 2, w * cover, h * cover);
    ctx.filter = "none";
  }
  draw((canvas.width - w * scale) / 2, (canvas.height - h * scale) / 2, w * scale, h * scale);
  bmp.close();
  return canvas.toDataURL("image/jpeg", quality);
}
const toJpeg = (file, max, quality) => renderPhoto({ file }, max, quality, { portrait: false });

// Aperçu affiché dans les cartes, recalculé quand la photo est tournée.
async function refreshPreview(p) {
  if (p.url?.startsWith("blob:")) URL.revokeObjectURL(p.url);
  p.url = await renderPhoto(p, 360, 0.8);
}
const b64 = (dataUrl) => dataUrl.split(",")[1];

// SKU déduit du chemin : sous-dossier (Lot/SKU123/photo.jpg), ou début du nom de fichier si l'option est cochée.
function skuFromPath(file) {
  const parts = (file.webkitRelativePath || "").split("/");
  if (parts.length > 2) return parts[parts.length - 2].trim();
  if (S.skuFromName) {
    const m = file.name.match(/^([A-Za-z0-9]+(?:[-][A-Za-z0-9]+)*?)[_ ]/) || file.name.match(/^([A-Za-z0-9]+)-\d+\./);
    // Noms donnés par les appareils photo et téléphones : ce ne sont pas des SKU.
    if (m && !/^(img|dsc|dscn|dscf|pxl|dcim|photo|image|whatsapp|screenshot|capture|snapchat|mvimg|p\d+)$/i.test(m[1])) return m[1];
  }
  return "";
}

// ---------- Visionneuse : une photo en grand, pour relire étiquettes et défauts sans reprendre le téléphone ----------

export function openViewer(list, start = 0) {
  if (!list.length) return;
  document.querySelector(".viewer")?.remove();
  let i = Math.max(0, Math.min(start, list.length - 1));
  const box = document.createElement("div");
  box.className = "viewer";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", "Photo agrandie");
  box.innerHTML = `<button class="v-close" aria-label="Fermer">✕</button>
    <button class="v-nav v-prev" aria-label="Photo précédente">‹</button>
    <figure><img alt=""/><figcaption></figcaption></figure>
    <button class="v-nav v-next" aria-label="Photo suivante">›</button>`;
  document.body.appendChild(box);
  const img = box.querySelector("img");
  const cap = box.querySelector("figcaption");
  let token = 0;
  const show = async () => {
    const p = list[i];
    const mine = ++token;
    img.src = p.url; // aperçu immédiat, remplacé par la version nette
    cap.textContent = `${i + 1} / ${list.length}${p.name ? ` · ${p.name}` : ""}`;
    box.querySelector(".v-prev").hidden = box.querySelector(".v-next").hidden = list.length < 2;
    const full = await renderPhoto(p, 1800, 0.9, { portrait: false }).catch(() => null);
    if (full && mine === token) img.src = full;
  };
  const go = (d) => ((i = (i + d + list.length) % list.length), show());
  const close = () => (box.remove(), document.removeEventListener("keydown", onKey));
  const onKey = (e) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowLeft") go(-1);
    else if (e.key === "ArrowRight") go(1);
  };
  document.addEventListener("keydown", onKey);
  box.onclick = (e) => e.target === box && close();
  box.querySelector(".v-close").onclick = close;
  box.querySelector(".v-prev").onclick = () => go(-1);
  box.querySelector(".v-next").onclick = () => go(1);
  // Zoom : un clic sur la photo l'affiche en taille réelle (on déplace avec le défilement), un second clic revient.
  img.onclick = () => box.classList.toggle("zoomed");
  show();
  box.querySelector(".v-close").focus();
}

// ---------- Correspondances avec les listes Vinted ----------

function matchSize(sizes, size) {
  const n = norm(size).replace(/^taille /, "");
  if (!n || !sizes.length) return null;
  const tokens = (t) => norm(t).split(/\s+/).filter(Boolean);
  return (
    sizes.find((s) => norm(s.title) === n) ||
    sizes.find((s) => String(s.title).split("/").map(norm).includes(n)) ||
    sizes.find((s) => tokens(s.title).includes(n)) ||
    null
  );
}
// Options de taille regroupées comme sur Vinted (S/M/L, EU, FR, UK…).
function sizeOptions(sizes, selected) {
  const groups = new Map();
  for (const z of sizes) {
    const g = z.group || "";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(`<option value="${z.id}" ${z.id === selected ? "selected" : ""}>${esc(z.title)}</option>`);
  }
  return [...groups].map(([g, opts]) => (g && groups.size > 1 ? `<optgroup label="${esc(g)}">${opts.join("")}</optgroup>` : opts.join(""))).join("");
}

// Matières Vinted lues dans la composition (« 80 % coton, 20 % polyester » → Coton, Polyester).
const matchMaterials = (materials, text) => {
  const n = norm(text);
  if (!n || !materials?.length) return [];
  return materials
    .filter((m) => norm(m.title).length > 2 && new RegExp(`(^| )${norm(m.title)}( |$)`).test(n))
    .slice(0, 3)
    .map((m) => m.id);
};

const matchColors = (colors, names) =>
  names
    .map((name) => colors.find((c) => norm(c.title) === norm(name)) || colors.find((c) => norm(c.title).includes(norm(name)) || norm(name).includes(norm(c.title))))
    .filter(Boolean)
    .slice(0, 2)
    .map((c) => c.id);
const matchStatus = (statuses, condition) => (statuses.find((s) => norm(s.title) === norm(condition)) || {}).id || STATUS_IDS[condition] || null;
const matchPackage = (packages, size) => {
  const i = ["Petit", "Moyen", "Grand"].indexOf(size);
  return (packages.find((p) => norm(p.title).includes(norm(size))) || packages[i] || packages[0] || {}).id || null;
};

// Le SKU termine la description, sur sa propre ligne : il est remplacé si on le change.
const SKU_LINE = /\n*Réf\. : .*$/;
const withSku = (desc, sku) => `${String(desc || "").replace(SKU_LINE, "").trimEnd()}${sku ? `\n\nRéf. : ${sku}` : ""}`;

// ---------- Vue ----------

export async function creatorView(root, s) {
  if (S.accountId && S.accountId !== s.account.id && (S.photos.length || S.listings.length)) {
    root.innerHTML = `<div class="page-head"><div><h1>Créer des annonces</h1></div></div>
      <div class="notice">Un lot est en cours pour une autre boutique. Revenez sur cette boutique pour le terminer, ou abandonnez-le.</div>
      <button class="btn danger" id="drop-batch">Abandonner le lot en cours</button>`;
    $("#drop-batch").onclick = () => (reset(), creatorView(root, s));
    return;
  }
  S.accountId = s.account.id;
  const [settings, acts] = await Promise.all([bg("getSettings"), bg("getActivities")]);
  S.acts = acts;
  S.activity ??= acts.default;
  S.settings = settings;
  S.nextDeposit = (await bg("getData", "depositCounter", 0).catch(() => 0)) + 1;
  S.root = root;
  if (!settings.anthropicKey) {
    root.innerHTML = `<div class="page-head"><div><h1>Créer des annonces</h1></div></div>
      <div class="notice">L'IA a besoin de votre clé API Anthropic. Ajoutez-la dans <a href="#settings">Réglages</a>, puis revenez ici.</div>`;
    return;
  }
  render();
}

function reset() {
  S.photos.forEach((p) => URL.revokeObjectURL(p.url));
  Object.assign(S, { photos: [], listings: [], phase: "photos", busy: "", accountId: null });
}

function render() {
  const root = S.root;
  if (!root?.isConnected) return;
  if (S.phase === "photos") renderPhotos(root);
  else renderReview(root);
}

// Étape 1 : dépôt des photos et attribution des SKU.
function renderPhotos(root) {
  const nSku = S.photos.filter((p) => p.sku).length;
  root.innerHTML = `<div class="page-head"><div><h1>Créer des annonces</h1>
      <p class="lede">Déposez les photos de vos articles. Donnez un SKU aux photos d'un même article pour les regrouper vous-même ; l'IA regroupe celles qui n'en ont pas, puis rédige chaque annonce.</p></div></div>
    <section class="queue panel" id="queue"></section>
    <section class="phone panel" id="phone"></section>
    <label class="dropzone" id="drop" tabindex="0"><b>Déposez vos photos ici</b><span>ou <u>choisissez des fichiers</u> · <button type="button" class="link-btn" id="pick-dir">choisissez un dossier</button></span>
      <small>Un sous-dossier par article ? Son nom devient le SKU.</small>
      <input type="file" id="files" accept="image/*" multiple hidden/><input type="file" id="dir" webkitdirectory multiple hidden/></label>
    ${
      S.photos.length
        ? `<div class="ph-bar">
        <span><b>${S.photos.length}</b> photo${S.photos.length > 1 ? "s" : ""}, ${nSku} avec SKU</span><span class="spacer"></span>
        <span class="muted small" id="selinfo">Cliquez pour sélectionner, Maj+clic pour une plage</span>
        <input id="sku-input" placeholder="SKU" style="width:140px" aria-label="SKU à assigner"/>
        <button class="btn small" id="sku-assign">Assigner aux photos sélectionnées</button>
        <button class="btn small ghost" id="sku-clear">Retirer le SKU</button>
        <button class="btn small ghost danger" id="ph-remove">Supprimer</button>
      </div>
      <div class="ph-grid" id="grid">${S.photos
        .map(
          (p, i) => `<button class="ph ${p.sel ? "sel" : ""}" data-i="${i}" title="${esc(p.name)}"><img src="${p.url}" alt="" loading="lazy"/><span class="zoom" data-zoom="${i}" title="Agrandir">⤢</span>${
            p.sku ? `<span class="sku">${esc(p.sku)}</span>` : ""
          }</button>`,
        )
        .join("")}</div>
      <div class="ph-foot">
        <label class="row small"><input type="checkbox" id="from-name" ${S.skuFromName ? "checked" : ""}/> Le SKU est au début du nom de fichier (ex. : AB123_1.jpg)</label>
        <span class="spacer"></span>
        <label class="row small" title="Les articles sans SKU sont numérotés automatiquement, dans l'ordre des photos">SKU automatiques <input id="sku-prefix" value="${esc(prefix())}" style="width:70px" aria-label="Préfixe des dépôts"/>
          <span class="muted" id="sku-preview">${esc(skuPreview())}</span></label>
        <label class="row small">Activité <select id="activity">${S.acts.list.map((a) => `<option value="${a.id}" ${a.id === S.activity ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>
        <button class="btn ghost" id="clear-all">Tout effacer</button>
        <button class="btn primary" id="start">Créer les annonces</button>
      </div>`
        : ""
    }`;

  const add = (list) => {
    const files = [...list].filter((f) => f.type.startsWith("image/")).sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(b.webkitRelativePath || b.name, "fr", { numeric: true }));
    for (const file of files) S.photos.push({ id: uid(), file, name: file.webkitRelativePath || file.name, url: URL.createObjectURL(file), sku: skuFromPath(file), sel: false });
    render();
  };
  const drop = $("#drop");
  $("#files").onchange = (e) => add(e.target.files);
  $("#dir").onchange = (e) => add(e.target.files);
  $("#pick-dir").onclick = (e) => (e.preventDefault(), $("#dir").click());
  drop.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), $("#files").click());
  drop.ondragover = (e) => (e.preventDefault(), drop.classList.add("over"));
  drop.ondragleave = () => drop.classList.remove("over");
  drop.ondrop = (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    add(e.dataTransfer.files);
  };
  renderPhone();
  renderQueue();
  if (!S.photos.length) return;

  let last = null;
  $$(".ph", root).forEach(
    (b) =>
      (b.onclick = (e) => {
        const i = Number(b.dataset.i);
        if (e.target.closest(".zoom")) return openViewer(S.photos, i);
        if (e.shiftKey && last !== null) {
          const [a, z] = [Math.min(last, i), Math.max(last, i)];
          for (let k = a; k <= z; k++) S.photos[k].sel = true;
        } else S.photos[i].sel = !S.photos[i].sel;
        last = i;
        $$(".ph", root).forEach((el) => el.classList.toggle("sel", S.photos[Number(el.dataset.i)].sel));
        const n = S.photos.filter((p) => p.sel).length;
        $("#selinfo").textContent = n ? `${n} sélectionnée${n > 1 ? "s" : ""}` : "Cliquez pour sélectionner, Maj+clic pour une plage";
      }),
  );
  const selected = () => S.photos.filter((p) => p.sel);
  $("#sku-assign").onclick = () => {
    const sku = $("#sku-input").value.trim();
    if (!sku) return toast("Tapez un SKU.");
    if (!selected().length) return toast("Sélectionnez des photos.");
    selected().forEach((p) => Object.assign(p, { sku, sel: false, manual: true }));
    render();
    $("#sku-input").focus();
  };
  $("#sku-input").onkeydown = (e) => e.key === "Enter" && $("#sku-assign").click();
  $("#sku-clear").onclick = () => (selected().forEach((p) => Object.assign(p, { sku: "", sel: false, manual: true })), render());
  $("#ph-remove").onclick = () => {
    selected().forEach((p) => URL.revokeObjectURL(p.url));
    S.photos = S.photos.filter((p) => !p.sel);
    render();
  };
  $("#from-name").onchange = (e) => {
    S.skuFromName = e.target.checked;
    S.photos.forEach((p) => !p.manual && (p.sku = skuFromPath(p.file)));
    render();
  };
  $("#activity").onchange = (e) => (S.activity = e.target.value);
  $("#sku-prefix").oninput = (e) => ($("#sku-preview").textContent = skuPreview(e.target.value));
  $("#sku-prefix").onchange = async (e) => {
    S.settings = { ...S.settings, skuPrefix: e.target.value.trim() || "DEP" };
    await bg("saveSettings", S.settings);
  };
  $("#clear-all").onclick = () => confirm("Effacer toutes les photos déposées ?") && (reset(), render());
  $("#start").onclick = start;
}

// ---------- Traitement : regroupement puis rédaction ----------

async function start() {
  S.phase = "review";
  S.listings = [];
  setBusy("Chargement des catégories Vinted…");
  try {
    S.ref = await bg("creatorReference");
    S.style = await bg("creatorStyle").catch(() => []);
    const models = S.style.filter((s) => s.source === "pasted" || s.source === "profile").length;
    if (models) toast(`Rédaction calquée sur ${models} annonce${models > 1 ? "s" : ""} modèle${models > 1 ? "s" : ""}.`);
  } catch (e) {
    S.phase = "photos";
    setBusy("");
    return toast(`Listes Vinted indisponibles : ${e.message}. Testez les routes « /item_upload/catalogs » et « /catalogs » dans Diagnostic.`, 10000, "bad");
  }

  // 0. Remise à l'endroit : l'IA indique la rotation de chaque photo (sur des miniatures), puis aperçus recalculés.
  for (let i = 0; i < S.photos.length; i += GROUP_CHUNK) {
    const chunk = S.photos.slice(i, i + GROUP_CHUNK);
    setBusy(`Remise à l'endroit des photos… ${Math.min(i + GROUP_CHUNK, S.photos.length)} / ${S.photos.length}`);
    try {
      const thumbs = await Promise.all(chunk.map(async (p) => b64(await toJpeg(p.file, 384, 0.7))));
      const rot = await bg("orientPhotos", { thumbs });
      chunk.forEach((p, k) => (p.rotate = rot[k] || 0));
    } catch {
      // Sans réponse de l'IA, les photos gardent l'orientation du téléphone.
    }
  }
  await Promise.all(S.photos.map(refreshPreview));

  // 1. Les photos qui ont un SKU forment directement une annonce par SKU.
  //    Les articles déclarés sur le téléphone (sans SKU) forment aussi une annonce chacun.
  const bySku = new Map();
  for (const p of S.photos) {
    const k = p.sku ? `sku:${p.sku}` : p.groupKey ? `grp:${p.groupKey}` : null;
    if (k) bySku.set(k, [...(bySku.get(k) || []), p]);
  }
  for (const [, ps] of bySku) S.listings.push(newListing(ps.map((p) => p.id), ps[0].sku));

  // 2. Les autres sont regroupées par l'IA, par paquets ; le dernier groupe d'un paquet est repris dans le suivant
  //    au cas où l'article continue.
  const loose = S.photos.filter((p) => !p.sku && !p.groupKey);
  let carry = [];
  for (let i = 0; i < loose.length; ) {
    const chunk = [...carry, ...loose.slice(i, i + GROUP_CHUNK - carry.length)];
    i += chunk.length - carry.length;
    setBusy(`Tri des photos par article… ${Math.min(i, loose.length)} / ${loose.length}`);
    let groups;
    try {
      const thumbs = await Promise.all(chunk.map(async (p) => b64(await renderPhoto(p, 384, 0.7))));
      groups = await bg("groupPhotos", { thumbs });
    } catch (e) {
      toast(`Tri impossible : ${e.message}. Ces photos forment une seule annonce, à corriger à la main.`, 8000, "bad");
      groups = [{ photos: chunk.map((_, k) => k), sku: "" }];
    }
    const isLast = i >= loose.length;
    const keep = isLast ? groups : groups.slice(0, -1);
    for (const g of keep) S.listings.push(newListing(g.photos.map((k) => chunk[k].id), g.sku));
    carry = isLast ? [] : groups[groups.length - 1].photos.map((k) => chunk[k]);
  }

  // 3. Annonces dans l'ordre des photos, puis SKU automatiques du dépôt (DEP4-001, DEP4-002…) pour celles qui n'en ont pas.
  const pos = new Map(S.photos.map((p, i) => [p.id, i]));
  S.listings.sort((a, b) => pos.get(a.photoIds[0]) - pos.get(b.photoIds[0]));
  const missing = S.listings.filter((l) => !l.sku);
  if (missing.length) {
    const dep = await bg("nextDeposit").catch(() => S.nextDeposit);
    S.nextDeposit = dep + 1;
    const width = Math.max(3, String(missing.length).length);
    missing.forEach((l, k) => (l.sku = `${prefix()}${dep}-${String(k + 1).padStart(width, "0")}`));
  }

  setBusy("");
  render();
  await draftAll(S.listings);
}

const prefix = (v) => (v ?? S.settings?.skuPrefix ?? "DEP").trim() || "DEP";
const skuPreview = (v) => `Ce dépôt : ${prefix(v)}${S.nextDeposit}-001, ${prefix(v)}${S.nextDeposit}-002…`;

// ---------- Dépôts depuis le téléphone ----------

let phoneTimer = null;

async function renderPhone() {
  const box = $("#phone");
  if (!box) return;
  clearTimeout(phoneTimer);
  const link = await bg("depotLink").catch(() => null);
  if (!link) {
    box.innerHTML = `<div class="phone-off"><b>Déposer depuis le téléphone</b><span class="muted">Connectez votre serveur Navette (<a href="#settings">Réglages</a>, Serveur cloud) pour envoyer vos photos directement depuis le téléphone.</span></div>`;
    return;
  }
  const qr = qrcode(0, "M");
  qr.addData(link);
  qr.make();
  let batches = [];
  let error = "";
  try {
    batches = (await bg("depotBatches")).filter((b) => b.status === "ready" || Date.now() - b.createdAt < 3600000);
  } catch (e) {
    error = e.message;
  }
  if (!box.isConnected) return;
  const when = (t) => new Date(t).toLocaleString("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  box.innerHTML = `<div class="phone-qr" title="Scannez avec l'appareil photo du téléphone">${qr.createSvgTag({ cellSize: 3, margin: 2, scalable: true })}</div>
    <div class="phone-body">
      <b>Déposer depuis le téléphone</b>
      <span class="muted small">Scannez ce code avec l'appareil photo du téléphone, prenez vos photos article par article, puis envoyez : le dépôt apparaît ici.</span>
      <div class="row"><button class="btn small ghost" id="copy-link">Copier le lien</button></div>
      ${
        error
          ? `<p class="bad-text small">${
              /route inconnue/i.test(error)
                ? "Votre serveur n'est pas à jour : renvoyez le dernier server.mjs sur Plesk, puis redémarrez l'application."
                : `Serveur injoignable : ${esc(error)}`
            }</p>`
          : ""
      }
      ${
        batches.length
          ? `<ul class="phone-list">${batches
              .map(
                (b) => `<li><span><b>${b.photos} photo${b.photos > 1 ? "s" : ""}</b>${b.articles ? `, ${b.articles} article${b.articles > 1 ? "s" : ""}` : ", en vrac"}
                <span class="muted small">· ${when(b.createdAt)}${b.status === "uploading" ? " · envoi en cours…" : ""}</span></span>
                <span class="row">${b.status === "ready" ? `<button class="btn small primary" data-import="${b.id}">Importer</button>` : ""}<button class="btn small ghost danger" data-drop="${b.id}">Supprimer</button></span></li>`,
              )
              .join("")}</ul>`
          : `<span class="muted small">Aucun dépôt en attente.</span>`
      }
    </div>`;
  $("#copy-link").onclick = async () => {
    await navigator.clipboard.writeText(link);
    toast("Lien copié. Il donne seulement le droit de déposer des photos.");
  };
  $$("[data-import]", box).forEach((b) => (b.onclick = () => importBatch(b.dataset.import, b)));
  $$("[data-drop]", box).forEach(
    (b) =>
      (b.onclick = async () => {
        if (!confirm("Supprimer ce dépôt et ses photos du serveur ?")) return;
        await bg("depotDelete", b.dataset.drop).catch((e) => toast(e.message, 5000, "bad"));
        renderPhone();
      }),
  );
  // Vérifie l'arrivée de nouveaux dépôts tant que l'étape photos est affichée.
  phoneTimer = setTimeout(() => S.phase === "photos" && box.isConnected && renderPhone(), 10000);
}

async function importBatch(id, btn) {
  btn.disabled = true;
  try {
    const meta = await bg("depotBatch", id);
    let done = 0;
    for (const ph of meta.photos) {
      btn.textContent = `Import ${++done} / ${meta.photos.length}…`;
      const { data } = await bg("depotPhoto", id, ph.n);
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const file = new File([bytes], ph.name || `photo-${ph.n}.jpg`, { type: "image/jpeg" });
      S.photos.push({
        id: uid(),
        file,
        name: file.name,
        url: URL.createObjectURL(file),
        sku: ph.sku || "",
        manual: !!ph.sku,
        groupKey: meta.mode === "groups" ? `${id}:${ph.group}` : "",
        sel: false,
      });
    }
    await bg("depotDelete", id).catch(() => {});
    toast(`${meta.photos.length} photo${meta.photos.length > 1 ? "s" : ""} importée${meta.photos.length > 1 ? "s" : ""} depuis le téléphone.`);
    render();
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "Importer";
    toast(`Import impossible : ${e.message}`, 6000, "bad");
  }
}

function newListing(photoIds, sku) {
  return { key: uid(), photoIds, sku: sku || "", status: "queued", include: true, notes: "", colorIds: [], sizes: [], statuses: [], packages: [], brandOptions: [], toCheck: [] };
}

async function draftAll(list) {
  const queue = [...list];
  S.usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  // La première annonce seule : elle met en cache les consignes et les catégories, que les suivantes relisent
  // à prix réduit. Lancées toutes ensemble, chacune paierait la liste complète.
  const first = queue.shift();
  if (first) await draft(first);
  const worker = async () => {
    for (let l = queue.shift(); l; l = queue.shift()) await draft(l);
  };
  await Promise.all(Array.from({ length: DRAFT_WORKERS }, worker));
  const ok = S.listings.filter((l) => l.status === "ready").length;
  const u = S.usage;
  console.info("[Navette] jetons IA du lot", u);
  toast(`${ok} annonce${ok > 1 ? "s" : ""} prête${ok > 1 ? "s" : ""} à relire. IA : ${Math.round((u.input + u.cacheWrite + u.cacheRead) / 1000)} k jetons lus, dont ${Math.round(u.cacheRead / 1000)} k depuis le cache.`, 7000);
}

const photosOf = (l) => l.photoIds.map((id) => S.photos.find((p) => p.id === id)).filter(Boolean);
// Catégories regroupées par parent : « Femmes > Vêtements > Jeans : 123 Boyfriend ; 124 Droits ». Environ 3 fois
// moins de jetons qu'un chemin complet par ligne. Calculée une fois par lot (texte identique = cache réutilisé).
let catalogMemo = { ref: null, text: "" };
function catalogList() {
  if (catalogMemo.ref === S.ref) return catalogMemo.text;
  const byParent = new Map();
  for (const c of S.ref.catalogs) {
    const parts = c.path.split(" > ");
    const leaf = parts.pop();
    const parent = parts.join(" > ") || "-";
    if (!byParent.has(parent)) byParent.set(parent, []);
    byParent.get(parent).push(`${c.id} ${leaf}`);
  }
  catalogMemo = { ref: S.ref, text: [...byParent].map(([p, xs]) => `${p} : ${xs.join(" ; ")}`).join("\n") };
  return catalogMemo.text;
}

async function draft(l) {
  l.status = "drafting";
  l.error = "";
  renderCard(l);
  try {
    // Toutes les photos (8 au plus) en 800 px : les étiquettes sont souvent sur les dernières. L'ordre du vendeur
    // est respecté tel quel : l'IA ne réordonne plus les photos.
    const images = await Promise.all(photosOf(l).slice(0, 8).map(async (p) => ({ media_type: "image/jpeg", data: b64(await renderPhoto(p, 800, 0.82)) })));
    const d = await bg("draftFullListing", { images, catalogList: catalogList(), style: S.style, notes: l.notes, titleMax: 100 });
    addUsage(d.usage);
    // Pull, t-shirt… : la photo du vêtement plié passe en premier (photo de couverture).
    const fold = Number(d.folded_photo);
    if (fold > 1 && fold <= Math.min(8, l.photoIds.length)) l.photoIds = [l.photoIds[fold - 1], ...l.photoIds.filter((_, i) => i !== fold - 1)];
    l.title = d.title;
    l.description = withSku(d.description, l.sku);
    l.price = d.price;
    l.priceLow = d.price_low;
    l.priceHigh = d.price_high;
    l.priceNote = "Estimation de l'IA, sans comparaison avec le marché.";
    l.comparables = [];
    l.toCheck = d.to_check || [];
    l.ai = d;
    const cat = S.ref.catalogs.find((c) => c.id === d.catalog_id);
    if (!cat) l.toCheck.unshift("Catégorie à choisir : l'IA n'a pas trouvé de correspondance exacte.");
    await setCatalog(l, cat || null);
    l.colorIds = matchColors(S.ref.colors || [], d.colors || []);
    if (d.brand) {
      const { match, options } = await bg("creatorBrand", d.brand, l.catalogId).catch(() => ({ match: null, options: [] }));
      l.brandTitle = match?.title || d.brand;
      l.brandId = match?.id || null;
      l.brandOptions = options;
    }
    await priceFromMarket(l);
    l.status = "ready";
  } catch (e) {
    l.status = "error";
    l.error = e.message;
  }
  renderCard(l);
}

function addUsage(u) {
  if (!u || !S.usage) return;
  S.usage.input += u.input_tokens || 0;
  S.usage.cacheRead += u.cache_read_input_tokens || 0;
  S.usage.cacheWrite += u.cache_creation_input_tokens || 0;
  S.usage.output += u.output_tokens || 0;
}

// Prix d'après le marché : annonces semblables en ligne sur Vinted, puis l'IA garde les vraies comparables et fixe
// le prix. En cas d'échec, le prix estimé à la rédaction reste, signalé comme tel.
async function priceFromMarket(l) {
  try {
    // Ventes réelles (référence) et annonces en ligne (concurrence), en parallèle.
    const [sold, found] = await Promise.all([
      bg("creatorSold", { catalogId: l.catalogId, brandId: l.brandId, conditionId: l.statusId, sizeId: l.sizeId }).catch(() => []),
      bg("creatorComparables", { text: l.ai?.search_query || l.title, catalogId: l.catalogId, brandId: l.brandId }).catch(() => ({ items: [] })),
    ]);
    l.sold = sold || [];
    if (!found.items.length && !l.sold.length) {
      l.priceNote = "Aucun article comparable trouvé sur Vinted : prix estimé par l'IA, à vérifier.";
      return;
    }
    const p = await bg("priceListing", {
      item: { title: l.title, brand: l.brandTitle, size: l.ai?.size, condition: l.ai?.condition, description: l.description, price: l.price },
      comparables: found.items,
      sold: l.sold,
    });
    addUsage(p.usage);
    const keep = (p.relevant || []).map((i) => found.items[i - 1]).filter(Boolean);
    l.comparables = (keep.length ? keep : found.items).slice(0, 12);
    if (Number(p.price) > 0) {
      l.price = p.price;
      l.priceLow = p.price_low;
      l.priceHigh = p.price_high;
    }
    l.priceNote = p.reason || `D'après ${l.comparables.length} annonces semblables.`;
  } catch (e) {
    l.priceNote = `Comparaison des prix impossible (${e.message}) : prix estimé par l'IA, à vérifier.`;
  }
}

async function setCatalog(l, cat) {
  l.catalogId = cat?.id || null;
  l.catalogPath = cat?.path || "";
  const details = cat ? await bg("creatorCatalog", cat.id).catch(() => null) : null;
  l.sizes = details?.sizes || [];
  l.materialIds = matchMaterials(details?.materials, l.ai?.material);
  // Liste des tailles injoignable : Vinted refuserait l'annonce sans taille, on bloque la publication.
  l.sizesError = !!cat && (!details || details.sizesError);
  l.statuses = details?.statuses || Object.entries(STATUS_IDS).map(([title, id]) => ({ id, title }));
  l.packages = details?.packages || [];
  l.sizeId = matchSize(l.sizes, l.ai?.size)?.id || null;
  l.statusId = matchStatus(l.statuses, l.ai?.condition) || l.statusId || null;
  l.packageSizeId = matchPackage(l.packages, l.ai?.package_size) || null;
  if (l.ai?.size && l.sizes.length && !l.sizeId) l.toCheck.push(`Taille « ${l.ai.size} » à choisir dans la liste.`);
}

function setBusy(text) {
  S.busy = text;
  const el = $("#busy");
  if (el) el.innerHTML = text ? `<span class="spinner"></span>${esc(text)}` : "";
  else if (text) render();
}

// ---------- Étape 2 : relecture et publication ----------

function problems(l) {
  const p = [];
  if (!l.title?.trim()) p.push("titre");
  if (!l.catalogId) p.push("catégorie");
  if ((l.sizes.length || l.sizesError) && !l.sizeId) p.push(l.sizesError && !l.sizes.length ? "taille (liste des tailles indisponible : rechoisissez la catégorie)" : "taille");
  if (!l.statusId) p.push("état");
  // Vinted refuse désormais une annonce sans couleur (« Le champ Couleur doit être renseigné »).
  if (!(l.colorIds || []).some(Boolean)) p.push("couleur");
  if (!(Number(l.price) > 0)) p.push("prix");
  if (!photosOf(l).length) p.push("photos");
  return p;
}

function renderReview(root) {
  const publishable = S.listings.filter((l) => l.status === "ready" && l.include);
  root.innerHTML = `<div class="page-head"><div><h1>Créer des annonces</h1>
      <p class="lede">${S.listings.length} annonce${S.listings.length > 1 ? "s" : ""} pour ${S.photos.length} photos. Relisez, corrigez ce qui est signalé, puis publiez.</p></div>
    <div class="row">${
      S.listings.length && S.listings.every(isDone)
        ? `<button class="btn primary" id="new-batch">Nouveau dépôt</button>`
        : `<button class="btn ghost" id="back">Revenir aux photos</button>`
    }</div></div>
    <div class="review-bar">
      <span class="busy" id="busy">${S.busy ? `<span class="spinner"></span>${esc(S.busy)}` : ""}</span>
      <span class="muted small" id="counts">${countsText()}</span>
      <span class="spacer"></span>
      <button class="btn ghost" id="print-skus" title="Une étiquette par annonce, avec sa référence et son code-barres">Étiquettes SKU</button>
      <button class="btn ghost" id="publish-now" ${publishable.length && !S.publishing ? "" : "disabled"} title="Publier tout de suite, sans passer par la file">Publier tout de suite</button>
      <button class="btn primary" id="publish" ${publishable.length && !S.publishing ? "" : "disabled"}>Mettre en file ${publishable.length} annonce${publishable.length > 1 ? "s" : ""}</button>
    </div>
    <datalist id="cat-list">${(S.ref?.catalogs || []).map((c) => `<option value="${esc(c.path)}"></option>`).join("")}</datalist>
    <div class="lcards" id="cards">${S.listings.map((l) => `<article class="lcard" data-key="${l.key}"></article>`).join("")}</div>`;
  S.listings.forEach(renderCard);
  const nb = $("#new-batch");
  if (nb)
    nb.onclick = () => {
      const account = { id: S.accountId };
      reset();
      creatorView(S.root, { account });
    };
  const back = $("#back");
  if (back) back.onclick = () => {
    if (S.listings.some((l) => l.status !== "published") && !confirm("Revenir aux photos ? Les annonces non publiées seront refaites.")) return;
    S.listings = [];
    S.phase = "photos";
    render();
  };
  $("#publish").onclick = enqueueAll;
  $("#publish-now").onclick = publishAll;
  $("#print-skus").onclick = () => {
    const n = printSkuLabels(labelRows(S.listings.filter((l) => l.include)), S.settings?.skuLabelSize);
    toast(n ? `${n} étiquette${n > 1 ? "s" : ""} envoyée${n > 1 ? "s" : ""} à l'impression.` : "Aucune annonce n'a de référence SKU.");
  };
}

function countsText() {
  const c = { ready: 0, drafting: 0, error: 0, published: 0, enqueued: 0 };
  for (const l of S.listings) c[l.status === "queued" || l.status === "publishing" ? "drafting" : l.status]++;
  const pl = (n, w) => `${n} ${w}${n > 1 ? "s" : ""}`;
  return [pl(c.ready, "prête"), c.drafting && `${c.drafting} en cours`, c.error && pl(c.error, "erreur"), c.enqueued && `${c.enqueued} en file`, c.published && pl(c.published, "publiée")].filter(Boolean).join(", ");
}

function refreshBar() {
  if (S.phase !== "review" || !S.root?.isConnected) return;
  const counts = $("#counts");
  if (counts) counts.textContent = countsText();
  const publishable = S.listings.filter((l) => l.status === "ready" && l.include).length;
  const b = $("#publish");
  if (b) {
    b.disabled = !publishable || S.publishing;
    b.textContent = S.publishing ? "En cours…" : `Mettre en file ${publishable} annonce${publishable > 1 ? "s" : ""}`;
  }
  const now = $("#publish-now");
  if (now) now.disabled = !publishable || S.publishing;
}

function renderCard(l) {
  const el = S.root?.querySelector(`.lcard[data-key="${l.key}"]`);
  if (!el) return;
  const idx = S.listings.indexOf(l) + 1;
  const photos = photosOf(l);
  const strip = photos
    .map(
      (p, i) => `<figure class="lph ${i === 0 ? "main" : ""}" draggable="${!isDone(l)}" data-photo="${p.id}" title="Glisser pour changer l'ordre">
      <img src="${p.url}" alt="" loading="lazy" draggable="false"/>${i === 0 ? `<span class="main-tag">Principale</span>` : ""}
      ${isDone(l) ? "" : `<button type="button" class="rot" data-photo="${p.id}" aria-label="Pivoter la photo d'un quart de tour" title="Pivoter d'un quart de tour (clic droit : dans l'autre sens)">↻</button>`}
      <select class="move" data-photo="${p.id}" aria-label="Actions sur cette photo" title="Actions sur cette photo"><option value="">⋯</option>
        ${i ? `<option value="first">Mettre en premier</option>` : ""}
        <option value="rot90">Pivoter à droite</option><option value="rot270">Pivoter à gauche</option>
        ${S.listings.filter((x) => x !== l && x.status !== "published").map((x) => `<option value="${x.key}">Vers ${esc(x.sku || `annonce ${S.listings.indexOf(x) + 1}`)}</option>`).join("")}
        <option value="new">Nouvelle annonce</option><option value="remove">Retirer</option></select></figure>`,
    )
    .join("");
  el.className = `lcard ${l.status}${l.include ? "" : " off"}`;
  const head = `<header><label class="row"><input type="checkbox" class="inc" ${l.include ? "checked" : ""} ${isDone(l) ? "disabled" : ""} aria-label="Publier cette annonce"/><b>#${idx}</b></label>
    <input class="sku-in" value="${esc(l.sku)}" placeholder="SKU" aria-label="SKU" ${isDone(l) ? "disabled" : ""}/>
    <span class="spacer"></span>${statusChip(l)}</header><div class="lstrip">${strip}</div>`;

  if (l.status === "queued" || l.status === "drafting") {
    el.innerHTML = `${head}<div class="lbody busy"><span class="spinner"></span>${l.status === "queued" ? "En attente…" : "L'IA rédige l'annonce…"}</div>`;
  } else if (l.status === "error") {
    el.innerHTML = `${head}<div class="lbody"><p class="bad-text">${esc(l.error)}</p>
      <textarea class="notes" placeholder="Infos pour l'IA (facultatif)">${esc(l.notes)}</textarea>
      <div class="row"><button class="btn small" data-act="redo">Réessayer</button><button class="btn small ghost danger" data-act="del">Supprimer</button></div></div>`;
  } else if (l.status === "enqueued") {
    el.innerHTML = `${head}<div class="lbody"><b>${esc(l.title)}</b><p class="muted small">${eur(l.price)} · dans la file de publication</p></div>`;
  } else if (l.status === "published") {
    el.innerHTML = `${head}<div class="lbody"><b>${esc(l.title)}</b><p class="muted small">${eur(l.price)}${l.itemUrl ? ` · <a href="${esc(l.itemUrl)}" target="_blank">Voir sur Vinted</a>` : ""}</p></div>`;
  } else {
    const prob = problems(l);
    el.innerHTML = `${head}<div class="lbody">
      <label class="fld"><span>Titre <em>${(l.title || "").length} / 100</em></span><input class="f-title" maxlength="100" value="${esc(l.title)}"/></label>
      <label class="fld"><span>Description</span><textarea class="f-desc" rows="6">${esc(l.description)}</textarea></label>
      <label class="fld"><span>Catégorie</span><input class="f-cat" list="cat-list" value="${esc(l.catalogPath)}" placeholder="Tapez pour chercher…"/></label>
      <div class="fgrid">
        <label class="fld"><span>Marque</span><input class="f-brand" list="brands-${l.key}" value="${esc(l.brandTitle || "")}" placeholder="Sans marque"/>
          <datalist id="brands-${l.key}">${l.brandOptions.map((b) => `<option value="${esc(b.title)}"></option>`).join("")}</datalist></label>
        <label class="fld"><span>Taille</span><select class="f-size" ${l.sizes.length ? "" : "disabled"}><option value="">${l.sizes.length ? "À choisir" : "Sans taille"}</option>${sizeOptions(l.sizes, l.sizeId)}</select></label>
        <label class="fld"><span>État</span><select class="f-status"><option value="">À choisir</option>${l.statuses.map((z) => `<option value="${z.id}" ${z.id === l.statusId ? "selected" : ""}>${esc(z.title)}</option>`).join("")}</select></label>
        <label class="fld"><span>Couleurs</span><span class="row" style="flex-wrap:nowrap">${[0, 1]
          .map(
            (k) => `<select class="f-color" data-k="${k}"><option value="">${k ? "Aucune" : "À choisir"}</option>${(S.ref?.colors || [])
              .map((c) => `<option value="${c.id}" ${c.id === l.colorIds[k] ? "selected" : ""}>${esc(c.title)}</option>`)
              .join("")}</select>`,
          )
          .join("")}</span></label>
        <label class="fld"><span>Colis</span><select class="f-pack">${l.packages.map((z) => `<option value="${z.id}" ${z.id === l.packageSizeId ? "selected" : ""}>${esc(z.title)}</option>`).join("")}</select></label>
        <label class="fld"><span>Prix <em>${l.priceLow ? `conseillé ${eur(l.priceLow)} à ${eur(l.priceHigh)}` : ""}</em></span><div class="unit"><input class="f-price" type="number" step="0.5" min="1" value="${l.price ?? ""}"/><span>€</span></div></label>
      </div>
      ${l.priceNote ? `<p class="muted small price-note">${esc(l.priceNote)}</p>` : ""}
      ${
        l.sold?.length
          ? `<details class="comps small"><summary>${l.sold.length} article${l.sold.length > 1 ? "s" : ""} semblable${l.sold.length > 1 ? "s" : ""} vendu${l.sold.length > 1 ? "s" : ""} (prix réels)</summary><ul>${[...l.sold]
              .sort((a, b) => a.price - b.price)
              .slice(0, 20)
              .map((c) => `<li><b class="money">${eur(c.price)}</b> ${esc(c.title)} <span class="muted">${esc([c.size, c.status].filter(Boolean).join(" · "))}</span></li>`)
              .join("")}</ul></details>`
          : ""
      }
      ${
        l.comparables?.length
          ? `<details class="comps small"><summary>${l.comparables.length} annonce${l.comparables.length > 1 ? "s" : ""} comparable${l.comparables.length > 1 ? "s" : ""} en ligne</summary><ul>${l.comparables
              .map(
                (c) =>
                  `<li><b class="money">${eur(c.price)}</b> ${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.title)}</a>` : esc(c.title)} <span class="muted">${esc([c.size, c.status, c.favourites ? `${c.favourites} ♥` : ""].filter(Boolean).join(" · "))}</span></li>`,
              )
              .join("")}</ul></details>`
          : ""
      }
      ${l.toCheck.length ? `<ul class="tocheck">${l.toCheck.map((t) => `<li>${esc(t)}</li>`).join("")}</ul>` : ""}
      ${prob.length ? `<p class="bad-text small">À compléter avant publication : ${prob.join(", ")}.</p>` : ""}
      <div class="row"><button class="btn small ghost" data-act="redo" title="Refaire l'annonce avec l'IA">Réécrire</button><button class="btn small ghost danger" data-act="del">Supprimer</button></div>
    </div>`;
    bindFields(el, l);
  }
  bindCommon(el, l);
  refreshBar();
}

function statusChip(l) {
  if (l.status === "published") return `<span class="chip ok">Publiée</span>`;
  if (l.status === "enqueued") return `<span class="chip">En file</span>`;
  if (l.status === "error") return `<span class="chip bad">Erreur</span>`;
  if (l.status === "publishing") return `<span class="chip wait">Publication…</span>`;
  if (l.status !== "ready") return `<span class="chip">En cours</span>`;
  return problems(l).length ? `<span class="chip wait">À compléter</span>` : `<span class="chip ok">Prête</span>`;
}

function bindCommon(el, l) {
  const inc = $(".inc", el);
  if (inc) inc.onchange = () => ((l.include = inc.checked), el.classList.toggle("off", !l.include), refreshBar());
  const sku = $(".sku-in", el);
  if (sku)
    sku.onchange = () => {
      l.sku = sku.value.trim();
      if (l.description) l.description = withSku(l.description, l.sku);
      renderCard(l);
    };
  $$(".move", el).forEach(
    (sel) =>
      (sel.onchange = () => {
        const pid = sel.dataset.photo;
        const to = sel.value;
        if (to === "rot90" || to === "rot270") {
          const ph = S.photos.find((x) => x.id === pid);
          ph.rotate = ((ph.rotate || 0) + (to === "rot90" ? 90 : 270)) % 360;
          refreshPreview(ph).then(() => renderCard(l));
          return;
        }
        l.photoIds = l.photoIds.filter((x) => x !== pid);
        if (to === "first") {
          l.photoIds = [pid, ...l.photoIds];
          renderCard(l);
          return;
        }
        if (to === "new") {
          const n = newListing([pid], "");
          n.status = "error";
          n.error = "Nouvelle annonce : cliquez sur Réessayer pour la faire rédiger.";
          S.listings.push(n);
          renderReview(S.root);
          return;
        }
        if (to !== "remove") S.listings.find((x) => x.key === to)?.photoIds.push(pid);
        renderReview(S.root);
      }),
  );
  // Bouton ↻ : un quart de tour à droite au clic, à gauche au clic droit.
  $$(".rot", el).forEach((btn) => {
    const turn = async (deg, e) => {
      e.preventDefault();
      e.stopPropagation();
      const ph = S.photos.find((x) => x.id === btn.dataset.photo);
      if (!ph || btn.disabled) return;
      btn.disabled = true;
      ph.rotate = (((ph.rotate || 0) + deg) % 360 + 360) % 360;
      await refreshPreview(ph);
      renderCard(l);
    };
    btn.onclick = (e) => turn(90, e);
    btn.oncontextmenu = (e) => turn(270, e);
  });
  // Clic sur une miniature : la photo en grand, avec les autres photos de l'annonce.
  $$(".lph img", el).forEach((img) => {
    img.style.cursor = "zoom-in";
    img.onclick = () => {
      const list = photosOf(l);
      openViewer(list, list.findIndex((p) => p.id === img.closest(".lph").dataset.photo));
    };
  });
  // Glisser-déposer des miniatures pour changer l'ordre (la première est la photo principale).
  let dragged = null;
  $$(".lph[draggable=true]", el).forEach((fig) => {
    fig.ondragstart = (e) => {
      dragged = fig.dataset.photo;
      e.dataTransfer.effectAllowed = "move";
      fig.classList.add("dragging");
    };
    fig.ondragend = () => fig.classList.remove("dragging");
    fig.ondragover = (e) => {
      if (!dragged || dragged === fig.dataset.photo) return;
      e.preventDefault();
      fig.classList.add("drop-before");
    };
    fig.ondragleave = () => fig.classList.remove("drop-before");
    fig.ondrop = (e) => {
      e.preventDefault();
      const target = fig.dataset.photo;
      if (!dragged || dragged === target) return;
      const ids = l.photoIds.filter((x) => x !== dragged);
      ids.splice(ids.indexOf(target), 0, dragged);
      l.photoIds = ids;
      dragged = null;
      renderCard(l);
    };
  });

  $$("[data-act]", el).forEach(
    (b) =>
      (b.onclick = () => {
        if (b.dataset.act === "del") {
          S.listings = S.listings.filter((x) => x !== l);
          renderReview(S.root);
        } else {
          const notes = $(".notes", el);
          if (notes) l.notes = notes.value;
          draft(l);
        }
      }),
  );
}

function bindFields(el, l) {
  const on = (sel, ev, fn) => {
    const x = $(sel, el);
    if (x) x[ev] = fn;
  };
  on(".f-title", "oninput", (e) => {
    l.title = e.target.value;
    e.target.closest(".fld").querySelector("em").textContent = `${l.title.length} / 100`;
  });
  on(".f-title", "onchange", () => renderCard(l));
  on(".f-desc", "onchange", (e) => (l.description = e.target.value));
  on(".f-cat", "onchange", async (e) => {
    const cat = S.ref.catalogs.find((c) => c.path === e.target.value);
    if (!cat) return toast("Choisissez une catégorie dans la liste proposée.");
    await setCatalog(l, cat);
    renderCard(l);
  });
  let timer = null;
  on(".f-brand", "oninput", (e) => {
    const v = e.target.value;
    l.brandTitle = v;
    l.brandId = (l.brandOptions.find((b) => b.title === v) || {}).id || null;
    clearTimeout(timer);
    if (v.trim().length < 2 || l.brandId) return;
    timer = setTimeout(async () => {
      const { match, options } = await bg("creatorBrand", v, l.catalogId).catch(() => ({ match: null, options: [] }));
      l.brandOptions = options;
      if (match && norm(match.title) === norm(l.brandTitle)) l.brandId = match.id;
      const dl = el.querySelector(`#brands-${l.key}`);
      if (dl) dl.innerHTML = options.map((b) => `<option value="${esc(b.title)}"></option>`).join("");
    }, 400);
  });
  on(".f-size", "onchange", (e) => ((l.sizeId = Number(e.target.value) || null), renderCard(l)));
  on(".f-status", "onchange", (e) => ((l.statusId = Number(e.target.value) || null), renderCard(l)));
  on(".f-pack", "onchange", (e) => (l.packageSizeId = Number(e.target.value) || null));
  on(".f-price", "onchange", (e) => ((l.price = Number(e.target.value) || null), renderCard(l)));
  $$(".f-color", el).forEach((s) => (s.onchange = () => (l.colorIds[Number(s.dataset.k)] = Number(s.value) || null)));
}

async function publishAll() {
  const list = S.listings.filter((l) => l.status === "ready" && l.include);
  const blocked = list.filter((l) => problems(l).length);
  if (blocked.length) return toast(`${blocked.length} annonce${blocked.length > 1 ? "s sont" : " est"} à compléter (voir les cartes signalées).`, 6000, "bad");
  if (!confirm(`Publier ${list.length} annonce${list.length > 1 ? "s" : ""} sur Vinted maintenant ?`)) return;
  S.publishing = true;
  const { delayMin = 4, delayMax = 12 } = S.settings;
  let done = 0;
  for (const l of list) {
    l.status = "publishing";
    renderCard(l);
    setBusy(`Publication ${done + 1} / ${list.length}…`);
    try {
      const res = await bg("publishListing", await payloadOf(l, 0.88));
      l.status = "published";
      l.itemUrl = res.url;
      done++;
    } catch (e) {
      l.status = "ready";
      // Limite de rythme (nuit, plafond du jour, 3 par heure) : on arrête le lot, les autres passeront par la file.
      if (/Plafond du jour|cette heure-ci|Rien n'est mis en ligne/.test(e.message)) {
        renderCard(l);
        toast(`${e.message} Ajoutez les annonces restantes à la file : elles partiront à leur tour.`, 9000);
        break;
      }
      l.toCheck = [`Publication refusée par Vinted : ${e.message}`, ...l.toCheck];
    }
    renderCard(l);
    // Pause entre deux publications, comme pour les autres automatisations.
    if (l !== list[list.length - 1]) await new Promise((r) => setTimeout(r, 1000 * (delayMin + Math.random() * Math.max(0, delayMax - delayMin))));
  }
  S.publishing = false;
  setBusy("");
  refreshBar();
  toast(`${done} annonce${done > 1 ? "s" : ""} publiée${done > 1 ? "s" : ""} sur Vinted.`, 5000);
  if (S.settings?.skuLabelsAuto) printSkuLabels(labelRows(list.filter((l) => l.status === "published")), S.settings.skuLabelSize);
  if (S.listings.every(isDone)) renderReview(S.root);
}

// Annonce prête à publier : champs Vinted, photos remises à l'endroit, activité et SKU.
async function payloadOf(l, quality) {
  return {
    title: l.title,
    description: l.description,
    catalogId: l.catalogId,
    brandId: l.brandId,
    brand: l.brandTitle,
    sizeId: l.sizeId,
    materialIds: l.materialIds || [],
    statusId: l.statusId,
    colorIds: l.colorIds,
    packageSizeId: l.packageSizeId,
    price: Number(l.price),
    photos: await Promise.all(photosOf(l).map((p) => renderPhoto(p, 1600, quality))),
    activity: S.activity,
    sku: l.sku,
  };
}

// « Mettre en file » : les annonces partent dans la file de publication du compte, publiées ensuite
// une par une à intervalle irrégulier (réglages de la file).
async function enqueueAll() {
  const list = S.listings.filter((l) => l.status === "ready" && l.include);
  const blocked = list.filter((l) => problems(l).length);
  if (blocked.length) return toast(`${blocked.length} annonce${blocked.length > 1 ? "s sont" : " est"} à compléter (voir les cartes signalées).`, 6000, "bad");
  S.publishing = true;
  refreshBar();
  let done = 0;
  for (const l of list) {
    setBusy(`Ajout à la file ${done + 1} / ${list.length}…`);
    try {
      const payload = await payloadOf(l, 0.85);
      const thumb = await renderPhoto(photosOf(l)[0], 200, 0.7);
      await bg("queueAdd", [{ title: l.title, sku: l.sku, price: Number(l.price), thumb, payload }]);
      l.status = "enqueued";
      done++;
    } catch (e) {
      l.toCheck = [`Ajout à la file impossible : ${e.message}`, ...l.toCheck];
    }
    renderCard(l);
  }
  S.publishing = false;
  setBusy("");
  refreshBar();
  // Impression au dépôt : les étiquettes des annonces mises en file partent tout de suite à l'imprimante.
  if (S.settings?.skuLabelsAuto) printSkuLabels(labelRows(list.filter((l) => l.status === "enqueued")), S.settings.skuLabelSize);
  const st = await bg("queueState").catch(() => null);
  const c = st?.config;
  toast(
    `${done} annonce${done > 1 ? "s" : ""} dans la file.${c ? ` Publication environ toutes les ${c.intervalMinutes} min, ${c.maxPerDay} par jour au plus, entre ${c.startHour} h et ${c.endHour} h.` : ""}`,
    7000,
  );
  if (S.listings.every(isDone)) renderReview(S.root);
}

// Lignes d'étiquettes SKU d'un lot d'annonces : référence, marque, taille, titre.
function labelRows(list) {
  return list.map((l) => ({ sku: l.sku, title: l.title, brand: l.brandTitle || l.brand || "", size: (l.sizes || []).find((s) => s.id === l.sizeId)?.title || "" }));
}

// ---------- File de publication (étape photos) ----------

let queueTimer = null;

function queueSummary(st) {
  const c = st.config;
  const waiting = st.queue.filter((e) => e.status === "queued").length;
  if (c.paused) return "En pause : rien ne sera publié.";
  if (st.check) return "En pause : Vinted demande une vérification (voir ci-dessous).";
  if (!waiting) return "Rien en attente.";
  if (st.today >= c.maxPerDay) return `Plafond du jour atteint (${c.maxPerDay}). Reprise demain à partir de ${c.startHour} h.`;
  const start = c.startHour * 60;
  const end = c.endHour * 60;
  const m = st.local.minutes;
  const open = end > start ? m >= start && m < end : m >= start || m < end;
  if (!open) return `Prochaine publication à partir de ${c.startHour} h.`;
  if (st.nextAt > Date.now()) return `Prochaine publication vers ${new Date(st.nextAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}.`;
  return "Prochaine publication dans la minute.";
}

// Miniature (200 px) d'une photo en data URL, pour la liste de la file.
async function thumbOf(dataUrl) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const k = Math.min(1, 200 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.7);
}

// Fenêtre de modification d'une annonce de la file (avant publication).
async function editQueued(id) {
  clearTimeout(queueTimer);
  document.querySelector(".qmodal-back")?.remove();
  const back = document.createElement("div");
  back.className = "qmodal-back";
  back.innerHTML = `<div class="qmodal" role="dialog" aria-modal="true" aria-label="Modifier l'annonce"><p class="muted"><span class="spinner"></span> Chargement…</p></div>`;
  document.body.appendChild(back);
  const box = back.firstElementChild;
  const onKey = (e) => e.key === "Escape" && close();
  const close = () => {
    back.remove();
    document.removeEventListener("keydown", onKey);
    renderQueue();
  };
  document.addEventListener("keydown", onKey);
  back.onclick = (e) => e.target === back && close();

  let draft;
  try {
    draft = await bg("queueDraft", id);
  } catch (e) {
    box.innerHTML = `<p class="bad-text">${esc(e.message)}</p><div class="row"><button class="btn" data-close>Fermer</button></div>`;
    box.querySelector("[data-close]").onclick = close;
    return;
  }
  const p = draft.payload;
  const d = draft.details || {};
  const sizes = d.sizes || [];
  const statuses = d.statuses || [];
  const packages = d.packages || [];
  // La liste des couleurs n'est chargée qu'au lancement d'une création : la fenêtre la charge elle-même au besoin
  // (sans elle, pas de menu Couleurs, et Vinted refuse l'annonce).
  if (!S.ref?.colors?.length) S.ref = { ...(S.ref || {}), ...((await bg("creatorReference").catch(() => null)) || {}) };
  const colors = S.ref?.colors || [];
  let order = p.photos.map((_, i) => i);
  let brandOptions = [];
  const brandState = { id: p.brandId || null, title: p.brand || "" };

  box.innerHTML = `<div class="qm-head"><h2>Modifier l'annonce</h2><button class="btn ghost small" data-close aria-label="Fermer">✕</button></div>
    ${draft.entry.error ? `<p class="bad-text small">${esc(draft.entry.error)}</p>` : ""}
    <div class="qm-photos"></div>
    <label class="fld"><span>Titre <em class="qm-count"></em></span><input class="q-title" maxlength="100" value="${esc(p.title)}"/></label>
    <label class="fld"><span>Description</span><textarea class="q-desc" rows="8">${esc(p.description)}</textarea></label>
    <div class="fgrid">
      <label class="fld"><span>Marque</span><input class="q-brand" list="q-brands" value="${esc(p.brand || "")}" placeholder="Sans marque"/><datalist id="q-brands"></datalist></label>
      <label class="fld"><span>Taille</span><select class="q-size" ${sizes.length ? "" : "disabled"}><option value="">${sizes.length ? "À choisir" : "Sans taille"}</option>${sizeOptions(sizes, p.sizeId)}</select></label>
      <label class="fld"><span>État</span><select class="q-status"><option value="">À choisir</option>${statuses.map((z) => `<option value="${z.id}" ${z.id === p.statusId ? "selected" : ""}>${esc(z.title)}</option>`).join("")}</select></label>
      ${
        colors.length
          ? `<label class="fld"><span>Couleurs</span><span class="row" style="flex-wrap:nowrap">${[0, 1]
              .map(
                (k) => `<select class="q-color" data-k="${k}"><option value="">${k ? "Aucune" : "À choisir"}</option>${colors
                  .map((c) => `<option value="${c.id}" ${c.id === (p.colorIds || [])[k] ? "selected" : ""}>${esc(c.title)}</option>`)
                  .join("")}</select>`,
              )
              .join("")}</span></label>`
          : ""
      }
      <label class="fld"><span>Colis</span><select class="q-pack">${packages.map((z) => `<option value="${z.id}" ${z.id === p.packageSizeId ? "selected" : ""}>${esc(z.title)}</option>`).join("")}</select></label>
      <label class="fld"><span>Prix</span><div class="unit"><input class="q-price" type="number" step="0.5" min="1" value="${p.price ?? ""}"/><span>€</span></div></label>
    </div>
    <div class="qm-foot"><button class="btn ghost" data-close>Annuler</button><span class="spacer"></span>
      <button class="btn" data-save>Enregistrer</button><button class="btn primary" data-save="now">Enregistrer et publier</button></div>`;

  const $q = (s) => box.querySelector(s);
  const count = () => ($q(".qm-count").textContent = `${$q(".q-title").value.length} / 100`);
  $q(".q-title").oninput = count;
  count();

  const drawPhotos = () => {
    $q(".qm-photos").innerHTML = order
      .map(
        (pi, k) => `<figure data-k="${k}"><img src="${p.photos[pi]}" alt="Photo ${k + 1}"/>
          <div class="qm-pbar"><button class="btn ghost small" data-pm="left" ${k ? "" : "disabled"} aria-label="Avancer la photo">‹</button>
          <button class="btn ghost small danger" data-pm="del" ${order.length > 1 ? "" : "disabled"} aria-label="Retirer la photo">✕</button>
          <button class="btn ghost small" data-pm="right" ${k < order.length - 1 ? "" : "disabled"} aria-label="Reculer la photo">›</button></div></figure>`,
      )
      .join("");
    box.querySelectorAll("[data-pm]").forEach(
      (b) =>
        (b.onclick = () => {
          const k = Number(b.closest("figure").dataset.k);
          if (b.dataset.pm === "del") order.splice(k, 1);
          else {
            const j = k + (b.dataset.pm === "left" ? -1 : 1);
            [order[k], order[j]] = [order[j], order[k]];
          }
          drawPhotos();
        }),
    );
    box.querySelectorAll(".qm-photos img").forEach(
      (img, k) => (img.onclick = () => openViewer(order.map((pi, n) => ({ url: p.photos[pi], file: null, name: `Photo ${n + 1}` })), k)),
    );
  };
  drawPhotos();

  // Marque : suggestions Vinted pendant la frappe ; une marque absente de la liste part comme texte libre, vide = « Sans marque ».
  let brandTimer;
  $q(".q-brand").oninput = (e) => {
    const v = e.target.value;
    brandState.title = v;
    brandState.id = (brandOptions.find((b) => b.title === v) || {}).id || null;
    clearTimeout(brandTimer);
    if (v.trim().length < 2 || brandState.id) return;
    brandTimer = setTimeout(async () => {
      const { match, options } = await bg("creatorBrand", v, p.catalogId).catch(() => ({ match: null, options: [] }));
      brandOptions = options;
      if (match && norm(match.title) === norm(brandState.title)) brandState.id = match.id;
      $q("#q-brands").innerHTML = options.map((b) => `<option value="${esc(b.title)}"></option>`).join("");
    }, 300);
  };

  box.querySelectorAll("[data-close]").forEach((b) => (b.onclick = close));
  box.querySelectorAll("[data-save]").forEach(
    (b) =>
      (b.onclick = async () => {
        const changes = {
          title: $q(".q-title").value,
          description: $q(".q-desc").value,
          price: Number($q(".q-price").value),
          brandId: brandState.id,
          brand: brandState.title.trim(),
          sizeId: Number($q(".q-size").value) || null,
          statusId: Number($q(".q-status").value) || p.statusId,
          packageSizeId: Number($q(".q-pack").value) || p.packageSizeId,
        };
        if (colors.length) changes.colorIds = [...box.querySelectorAll(".q-color")].map((s) => Number(s.value)).filter(Boolean);
        const moved = order.length !== p.photos.length || order.some((pi, k) => pi !== k);
        if (moved) {
          changes.photoOrder = order;
          if (order[0] !== 0) changes.thumb = await thumbOf(p.photos[order[0]]).catch(() => undefined);
        }
        if (sizes.length && d.sizeRequired && !changes.sizeId) return toast("Choisissez une taille : Vinted l'exige pour cette catégorie.", 6000, "bad");
        box.querySelectorAll("button").forEach((x) => (x.disabled = true));
        try {
          await bg("queueUpdate", id, changes);
          if (b.dataset.save === "now") {
            toast("Modifications enregistrées, publication en cours…");
            const st = await bg("queuePublishNow", id);
            const e = st?.queue?.find((x) => x.id === id);
            if (e?.status === "published") toast("Annonce publiée sur Vinted.");
            else toast(`Refusée par Vinted : ${e?.error || "erreur inconnue"}`, 10000, "bad");
          } else toast("Modifications enregistrées.");
          close();
        } catch (e) {
          toast(e.message, 8000, "bad");
          box.querySelectorAll("button").forEach((x) => (x.disabled = false));
        }
      }),
  );
  $q(".q-title").focus();
}

async function renderQueue() {
  const box = $("#queue");
  if (!box) return;
  clearTimeout(queueTimer);
  let st;
  try {
    st = await bg("queueState");
  } catch (e) {
    box.innerHTML = `<p class="bad-text small">File de publication indisponible : ${esc(e.message)}</p>`;
    return;
  }
  if (!box.isConnected) return;
  const c = st.config;
  const waiting = st.queue.filter((e) => e.status === "queued").length;
  const chip = (e) =>
    ({
      queued: `<span class="chip">En attente</span>`,
      publishing: `<span class="chip wait">Publication…</span>`,
      published: `<span class="chip ok">Publiée</span>`,
      error: `<span class="chip bad">Erreur</span>`,
    })[e.status] || "";
  box.innerHTML = `<div class="queue-head">
      <div><b>File de publication</b> <span class="muted small">${waiting} en attente · ${st.today} / ${c.maxPerDay} aujourd'hui</span>
        <div class="small" id="queue-next">${esc(queueSummary(st))}</div></div>
      <span class="spacer"></span>
      ${toggleHtml(!c.paused)}
    </div>
    ${vintedCheckBanner(st.check)}
    <div class="queue-cfg small">
      Environ toutes les <input type="number" min="5" max="240" step="1" data-cfg="intervalMinutes" value="${c.intervalMinutes}"/> min,
      au plus <input type="number" min="1" max="100" data-cfg="maxPerDay" value="${c.maxPerDay}"/> par jour,
      entre <input type="number" min="0" max="23" data-cfg="startHour" value="${c.startHour}"/> h et <input type="number" min="1" max="24" data-cfg="endHour" value="${c.endHour}"/> h.
      <span class="muted">L'intervalle varie au hasard entre 60 % et 140 % de la valeur choisie.</span>
    </div>
    ${
      st.queue.length
        ? `<ul class="queue-list">${st.queue
            .map(
              (e, i) => `<li data-id="${e.id}">${e.thumb ? `<img src="${e.thumb}" alt=""/>` : `<span class="qthumb"></span>`}
          <span class="qmain"><b>${esc(e.title)}</b><span class="muted small">${esc(e.sku || "")}${e.sku ? " · " : ""}${eur(e.price)}${
            e.status === "published" && e.publishedAt ? ` · publiée ${new Date(e.publishedAt).toLocaleString("fr-FR", { weekday: "short", hour: "2-digit", minute: "2-digit" })}` : ""
          }</span>${e.error ? `<span class="bad-text small">${esc(e.error)}</span>` : ""}${
            e.status === "error" && /taille|"size"/i.test(e.error || "")
              ? `<span class="row small">Taille : <select data-qsize><option value="">Chargement…</option></select></span>`
              : ""
          }</span>
          ${chip(e)}
          <span class="qact">${
            e.status === "queued" || e.status === "error" ? `<button class="btn small" data-q="edit">Modifier</button>` : ""
          }${
            e.status === "queued"
              ? `<button class="btn small ghost" data-q="up" ${i ? "" : "disabled"} title="Monter">↑</button><button class="btn small ghost" data-q="down" title="Descendre">↓</button><button class="btn small ghost" data-q="now">Publier maintenant</button>`
              : ""
          }${e.status === "error" ? `<button class="btn small ghost" data-q="retry">Réessayer</button>` : ""}${
            e.status === "published" && e.url ? `<a class="btn small ghost" href="${esc(e.url)}" target="_blank">Voir</a>` : ""
          }${e.status !== "publishing" ? `<button class="btn small ghost danger" data-q="remove">${e.status === "published" ? "Masquer" : "Retirer"}</button>` : ""}</span></li>`,
            )
            .join("")}</ul>`
        : ""
    }`;
  const sw = $(".queue-head input[type=checkbox]", box);
  if (sw) sw.onchange = () => saveQueueCfg({ paused: !sw.checked });
  $$("[data-cfg]", box).forEach((inp) => (inp.onchange = () => saveQueueCfg({ [inp.dataset.cfg]: Number(inp.value) })));
  const resumeBtn = $("[data-vcheck-resume]", box);
  if (resumeBtn)
    resumeBtn.onclick = async () => {
      resumeBtn.disabled = true;
      try {
        await bg("vintedCheckResume");
        toast("Publications et republications reprises.");
      } catch (e) {
        toast(e.message, 6000, "bad");
      }
      renderQueue();
    };
  // Annonce refusée faute de taille : on choisit la taille ici, puis elle repart dans la file.
  $$("[data-qsize]", box).forEach(async (sel) => {
    const id = sel.closest("li").dataset.id;
    const { sizes, sizeId } = await bg("queueSizes", id).catch(() => ({ sizes: [] }));
    sel.innerHTML = sizes.length
      ? `<option value="">À choisir</option>${sizeOptions(sizes, sizeId)}`
      : `<option value="">Liste indisponible, réessayez plus tard</option>`;
    sel.onchange = async () => {
      if (!sel.value) return;
      clearTimeout(queueTimer);
      sel.disabled = true;
      try {
        await bg("queueSetSize", id, Number(sel.value));
        // Publication tout de suite : on sait immédiatement si Vinted accepte la taille.
        toast("Taille enregistrée, publication en cours…");
        const st = await bg("queuePublishNow", id);
        const e = st?.queue?.find((x) => x.id === id);
        if (e?.status === "published") toast("Annonce publiée sur Vinted.");
        else toast(`Toujours refusée : ${e?.error || "erreur inconnue"}`, 10000, "bad");
      } catch (e) {
        toast(e.message, 8000, "bad");
      }
      renderQueue();
    };
  });
  $$("[data-q]", box).forEach(
    (b) =>
      (b.onclick = async () => {
        const id = b.closest("li").dataset.id;
        const act = b.dataset.q;
        if (act === "edit") return editQueued(id);
        if (act === "remove" && !b.textContent.includes("Masquer") && !confirm("Retirer cette annonce de la file ? Son brouillon sera supprimé.")) return;
        b.disabled = true;
        try {
          if (act === "up" || act === "down") await bg("queueMove", id, act);
          else if (act === "retry") await bg("queueRetry", id);
          else if (act === "remove") await bg("queueRemove", id);
          else if (act === "now") {
            b.textContent = "Publication…";
            await bg("queuePublishNow", id);
          }
        } catch (e) {
          toast(e.message, 6000, "bad");
        }
        renderQueue();
      }),
  );
  queueTimer = setTimeout(() => S.phase === "photos" && box.isConnected && !document.activeElement?.matches?.("[data-qsize]") && renderQueue(), 30000);
}

const toggleHtml = (on) =>
  `<label class="toggle"><input type="checkbox" ${on ? "checked" : ""} aria-label="Publication automatique"/><span class="track"></span><span>${on ? "Active" : "En pause"}</span></label>`;

async function saveQueueCfg(patch) {
  const p = { ...patch, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Paris" };
  if (p.intervalMinutes !== undefined) p.intervalMinutes = Math.min(240, Math.max(5, p.intervalMinutes || 15));
  if (p.maxPerDay !== undefined) p.maxPerDay = Math.min(100, Math.max(1, p.maxPerDay || 10));
  if (p.startHour !== undefined) p.startHour = Math.min(23, Math.max(0, p.startHour || 0));
  if (p.endHour !== undefined) p.endHour = Math.min(24, Math.max(1, p.endHour || 24));
  try {
    await bg("queueConfig", p);
    toast("Réglages de la file enregistrés.");
  } catch (e) {
    toast(e.message, 6000, "bad");
  }
  renderQueue();
}
