// Assistant d'annonce, sur la page « Vendre un article » de Vinted :
// - on dépose les photos, elles sont ajoutées au formulaire Vinted et l'IA rédige titre, description et prix ;
// - les modèles enregistrés dans Navette restent disponibles pour pré-remplir le formulaire.
// Le panneau vit dans un Shadow DOM : aucun style ne fuit vers Vinted, ni l'inverse.

import { applyShadowStyle } from "./shadow-style.js";

const FIELDS = {
  title: ["#title", 'input[name="title"]', '[data-testid="title--input"]'],
  description: ["#description", 'textarea[name="description"]', '[data-testid="description--input"]'],
  price: ["#price", 'input[name="price"]', '[data-testid="price-input--input"]'],
};
const MAX_PHOTOS = 8; // envoyées à l'IA (toutes sont ajoutées à l'annonce)

function findField(selectors) {
  for (const s of selectors) {
    const el = document.querySelector(s);
    if (el) return el;
  }
  return null;
}

// Les champs sont contrôlés par React : il faut passer par le setter natif puis émettre "input".
function setNativeValue(el, value) {
  const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
}

// Limite réelle du champ titre de Vinted, si la page la déclare.
const titleLimit = () => {
  const el = findField(FIELDS.title);
  return el?.maxLength > 0 ? el.maxLength : 100;
};

function trimTitle(title, max) {
  const t = String(title || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), Math.floor(max * 0.6))).trim();
}

function fill(values) {
  const missing = [];
  for (const key of ["title", "description", "price"]) {
    if (values[key] === undefined || values[key] === "" || values[key] === null) continue;
    const el = findField(FIELDS[key]);
    if (!el) {
      missing.push({ title: "titre", description: "description", price: "prix" }[key]);
      continue;
    }
    setNativeValue(el, key === "title" ? trimTitle(values.title, titleLimit()) : String(values[key]));
  }
  return missing;
}

// Ajoute les photos au champ d'envoi de Vinted, comme si on les avait choisies.
function addPhotosToVinted(files) {
  const input = [...document.querySelectorAll('input[type="file"]')].find((i) => !i.accept || /image/.test(i.accept));
  if (!input) return false;
  const dt = new DataTransfer();
  files.forEach((f) => dt.items.add(f));
  input.files = dt.files;
  input.dispatchEvent(new Event("change", { bubbles: true }));
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
}

// Photo réduite à 1 568 px de côté (au-delà, l'IA ne voit pas plus de détails) puis encodée en JPEG.
async function toImage(file) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, 1568 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return { media_type: "image/jpeg", data: canvas.toDataURL("image/jpeg", 0.85).split(",")[1] };
}

async function bgCall(op, ...args) {
  const res = await chrome.runtime.sendMessage({ channel: "bg", op, args });
  if (!res?.ok) throw new Error(res?.error || "Navette ne répond pas. Rechargez la page.");
  return res.data;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const eur = (n) => `${Number(n || 0).toLocaleString("fr-FR", { maximumFractionDigits: 2 })} €`;

const LOGO = `<svg viewBox="0 0 64 64" width="20" height="20" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#d2461d"/><path fill="#fff" d="M17 48V16h9l12 19V16h9v32h-9L26 29v19Z"/></svg>`;

const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; }
  .panel { position: fixed; right: 24px; bottom: 92px; z-index: 2147483645; width: 360px; max-height: calc(100vh - 120px);
    display: flex; flex-direction: column; background: #fff; color: #1d2224; border: 1px solid #dcdfdb; border-radius: 14px;
    box-shadow: 0 1px 2px rgba(20,28,30,.06), 0 16px 40px rgba(20,28,30,.18); font: 400 14px/1.45 "Segoe UI", system-ui, sans-serif; overflow: hidden; }
  .head { display: flex; align-items: center; gap: 9px; padding: 12px 12px 12px 14px; border-bottom: 1px solid #e9ebe8; }
  .head b { font-weight: 650; }
  .head .sp { flex: 1; }
  .icon-btn { width: 28px; height: 28px; border: 0; border-radius: 7px; background: none; color: #4b5357; cursor: pointer; font-size: 18px; line-height: 1; }
  .icon-btn:hover { background: #f2f4f1; }
  .body { padding: 14px; overflow: auto; display: flex; flex-direction: column; gap: 12px; }
  .min .body { display: none; }
  .min .head { border-bottom: 0; }
  .drop { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 18px 12px; border: 1.5px dashed #c5cac5; border-radius: 10px;
    background: #f6f7f5; text-align: center; color: #4b5357; cursor: pointer; }
  .drop:hover, .drop.over { border-color: #2c5c78; background: #eef3f6; }
  .drop b { color: #1d2224; font-weight: 600; }
  .drop small { color: #7d8588; font-size: 12.5px; }
  .thumbs { display: grid; grid-template-columns: repeat(5, 1fr); gap: 6px; }
  .thumbs img { width: 100%; aspect-ratio: 3 / 4; object-fit: cover; border-radius: 6px; background: #e9ebe8; display: block; }
  textarea, input, select { font: inherit; font-size: 13.5px; color: #1d2224; background: #fff; border: 1px solid #dcdfdb; border-radius: 7px; padding: 7px 10px; width: 100%; }
  textarea { resize: vertical; min-height: 60px; line-height: 1.45; }
  textarea:focus, input:focus, select:focus { outline: none; border-color: #2c5c78; box-shadow: 0 0 0 3px rgba(44,92,120,.16); }
  .btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 36px; padding: 0 14px; border: 1px solid #dcdfdb; border-radius: 7px;
    background: #fff; color: #1d2224; font: 550 13.5px/1 "Segoe UI", system-ui, sans-serif; cursor: pointer; }
  .btn:hover { background: #f2f4f1; }
  .btn.primary { background: #252b2e; border-color: #252b2e; color: #fff; }
  .btn.primary:hover { background: #3a4144; }
  .btn:disabled { opacity: .5; cursor: default; }
  .btn.small { height: 28px; padding: 0 10px; font-size: 12.5px; }
  .row { display: flex; gap: 8px; }
  .row .btn { flex: 1; }
  .label { display: flex; justify-content: space-between; font-size: 12.5px; color: #7d8588; margin-bottom: 4px; }
  .status { font-size: 13px; color: #4b5357; }
  .status.ok { color: #23774a; }
  .status.bad { color: #b3261e; }
  .busy { display: flex; align-items: center; gap: 10px; color: #4b5357; }
  .spinner { width: 16px; height: 16px; border: 2px solid #dcdfdb; border-top-color: #252b2e; border-radius: 50%; animation: spin .8s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .facts { display: grid; grid-template-columns: auto minmax(0, 1fr) auto; gap: 2px 10px; align-items: center; font-size: 13px; margin: 0; }
  .facts dt { color: #7d8588; }
  .facts dd { margin: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .facts .copy { border: 0; background: none; color: #2c5c78; font: inherit; font-size: 12.5px; cursor: pointer; padding: 3px 4px; border-radius: 5px; }
  .facts .copy:hover { background: #eef3f6; }
  .check { margin: 0; padding: 10px 12px 10px 28px; background: #fbf5ea; border: 1px solid #ecdcbc; border-radius: 9px; color: #6b4a10; font-size: 13px; }
  .price { display: flex; align-items: baseline; gap: 8px; }
  .price b { font-size: 18px; font-weight: 650; }
  .price span { color: #7d8588; font-size: 12.5px; }
  details { border-top: 1px solid #e9ebe8; padding-top: 10px; }
  summary { cursor: pointer; color: #4b5357; font-size: 13px; }
  details .row { margin-top: 8px; }
  @media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 2.4s; } }
`;

async function buildPanel() {
  if (document.querySelector("navette-assistant")) return;
  const host = document.createElement("navette-assistant");
  const root = host.attachShadow({ mode: "closed" });
  applyShadowStyle(root, CSS);
  root.innerHTML = `    <section class="panel" aria-label="Assistant d'annonce Navette">
      <div class="head">${LOGO}<b>Assistant d'annonce</b><span class="sp"></span>
        <button class="icon-btn" id="min" title="Réduire" aria-label="Réduire l'assistant">–</button>
        <button class="icon-btn" id="close" title="Fermer" aria-label="Fermer l'assistant">×</button></div>
      <div class="body" id="body"></div>
    </section>`;
  document.documentElement.append(host);
  const $ = (sel) => root.querySelector(sel);
  const panel = $(".panel");
  $("#min").onclick = () => {
    panel.classList.toggle("min");
    $("#min").textContent = panel.classList.contains("min") ? "+" : "–";
  };
  $("#close").onclick = () => host.remove();

  let files = [];
  let draft = null;
  const { templates = [] } = await chrome.runtime.sendMessage({ channel: "bg", op: "listTemplates" }).catch(() => ({}));

  const templatesBlock = () =>
    templates.length
      ? `<details><summary>Pré-remplir avec un modèle</summary><div class="row"><select id="tpl" aria-label="Modèle">${templates
          .map((t, i) => `<option value="${i}">${esc(t.name)}</option>`)
          .join("")}</select><button class="btn small" id="tpl-fill" style="flex:none">Remplir</button></div></details>`
      : "";

  function bindTemplates() {
    const b = $("#tpl-fill");
    if (!b) return;
    b.onclick = () => {
      const tpl = templates[Number($("#tpl").value)];
      const missing = fill(tpl);
      if (tpl.catalogPath) navigator.clipboard?.writeText(tpl.catalogPath).catch(() => {});
      setStatus(missing.length ? `Champs introuvables : ${missing.join(", ")}.` : tpl.catalogPath ? `Rempli. Catégorie copiée : ${tpl.catalogPath}` : "Modèle appliqué.", missing.length ? "bad" : "ok");
    };
  }

  function setStatus(text, kind = "") {
    const el = $("#status");
    if (!el) return;
    el.textContent = text;
    el.className = `status ${kind}`;
  }

  // Étape 1 : photos et infos facultatives.
  function renderStart() {
    $("#body").innerHTML = `
      <label class="drop" id="drop" tabindex="0"><b>Déposez vos photos</b><span>ou cliquez pour les choisir</span>
        <small>Elles sont aussi ajoutées à l'annonce Vinted.</small><input type="file" id="file" accept="image/*" multiple hidden/></label>
      <div class="thumbs" id="thumbs"></div>
      <div><div class="label"><span>Infos en plus, facultatif</span></div>
        <textarea id="notes" placeholder="Taille, mesures, défauts, ce que l'étiquette ne montre pas…"></textarea></div>
      <button class="btn primary" id="go" ${files.length ? "" : "disabled"}>Rédiger l'annonce</button>
      <div class="status" id="status" role="status"></div>
      ${templatesBlock()}`;
    const drop = $("#drop");
    const input = $("#file");
    const add = (list) => {
      const imgs = [...list].filter((f) => f.type.startsWith("image/"));
      if (!imgs.length) return;
      files = [...files, ...imgs];
      if (!addPhotosToVinted(imgs)) setStatus("Ajoutez aussi ces photos dans le formulaire Vinted : son champ d'envoi est introuvable.", "bad");
      renderThumbs();
    };
    input.onchange = () => add(input.files);
    drop.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), input.click());
    drop.ondragover = (e) => (e.preventDefault(), drop.classList.add("over"));
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = (e) => {
      e.preventDefault();
      drop.classList.remove("over");
      add(e.dataTransfer.files);
    };
    $("#go").onclick = generate;
    renderThumbs();
    bindTemplates();
  }

  function renderThumbs() {
    const box = $("#thumbs");
    if (!box) return;
    box.innerHTML = files.map((f) => `<img src="${URL.createObjectURL(f)}" alt="">`).join("");
    const go = $("#go");
    if (go) {
      go.disabled = !files.length;
      go.textContent = files.length ? `Rédiger l'annonce (${files.length} photo${files.length > 1 ? "s" : ""})` : "Rédiger l'annonce";
    }
  }

  async function generate() {
    const notes = $("#notes").value;
    $("#body").innerHTML = `<div class="busy"><span class="spinner"></span>L'IA regarde les photos et rédige l'annonce…</div>`;
    try {
      const images = await Promise.all(files.slice(0, MAX_PHOTOS).map(toImage));
      draft = await bgCall("draftListing", { images, notes, titleMax: titleLimit() });
      draft.notes = notes;
      renderResult(fill({ title: draft.title, description: draft.description, price: draft.price }));
    } catch (e) {
      renderStart();
      $("#notes").value = notes;
      setStatus(e.message, "bad");
    }
  }

  // Étape 2 : annonce rédigée, champs remplis, suggestions pour les menus de Vinted.
  function renderResult(missing) {
    const facts = [
      ["Marque", draft.brand],
      ["Catégorie", draft.category],
      ["Taille", draft.size],
      ["Couleur", draft.colors.join(", ")],
      ["Matière", draft.material],
      ["État", draft.condition],
    ].filter(([, v]) => v);
    $("#body").innerHTML = `
      <div class="status ${missing.length ? "bad" : "ok"}" id="status" role="status">${
        missing.length ? `Champs introuvables sur la page : ${missing.join(", ")}. Copiez-les depuis ici.` : "Titre, description et prix remplis dans l'annonce."
      }</div>
      <div><div class="label"><span>Titre</span><span id="count"></span></div><input id="title" value="${esc(draft.title)}"/></div>
      <div><div class="label"><span>Description</span></div><textarea id="desc" rows="7">${esc(draft.description)}</textarea></div>
      <div class="price"><b>${eur(draft.price)}</b><span>conseillé, fourchette ${eur(draft.price_low)} à ${eur(draft.price_high)}</span></div>
      ${facts.length ? `<div><div class="label"><span>À choisir dans les menus de Vinted</span></div><dl class="facts">${facts
        .map(([k, v]) => `<dt>${k}</dt><dd title="${esc(v)}">${esc(v)}</dd><button class="copy" data-copy="${esc(v)}">Copier</button>`)
        .join("")}</dl></div>` : ""}
      ${draft.to_check.length ? `<ul class="check">${draft.to_check.map((c) => `<li>${esc(c)}</li>`).join("")}</ul>` : ""}
      <div class="row"><button class="btn primary" id="refill">Remplir à nouveau</button><button class="btn" id="again">Réécrire</button></div>
      <button class="btn small" id="restart">Nouvelle annonce</button>
      ${templatesBlock()}`;
    const count = () => ($("#count").textContent = `${$("#title").value.length} / ${titleLimit()}`);
    $("#title").oninput = count;
    count();
    root.querySelectorAll("[data-copy]").forEach(
      (b) =>
        (b.onclick = async () => {
          await navigator.clipboard?.writeText(b.dataset.copy).catch(() => {});
          b.textContent = "Copié";
          setTimeout(() => (b.textContent = "Copier"), 1400);
        }),
    );
    $("#refill").onclick = () => {
      const m = fill({ title: $("#title").value, description: $("#desc").value, price: draft.price });
      setStatus(m.length ? `Champs introuvables : ${m.join(", ")}.` : "Annonce remplie.", m.length ? "bad" : "ok");
    };
    $("#again").onclick = () => {
      renderStart();
      $("#notes").value = draft.notes || "";
      generate();
    };
    $("#restart").onclick = () => {
      files = [];
      draft = null;
      renderStart();
    };
    bindTemplates();
  }

  renderStart();
}

// Après une mise à jour de l'extension, l'ancien script reste dans la page sans pouvoir la joindre.
const alive = () => {
  try {
    return !!chrome.runtime?.id;
  } catch {
    return false;
  }
};

export function injectTemplatePicker() {
  const check = () => {
    const onNewItem = /\/items\/new/.test(location.pathname);
    const existing = document.querySelector("navette-assistant");
    if (onNewItem && !existing) buildPanel().catch(() => {});
    if (!onNewItem && existing) existing.remove();
  };
  check();
  // Vinted est une SPA : on surveille les changements d'URL, tant que l'extension est joignable.
  let last = location.href;
  const timer = setInterval(() => {
    if (!alive()) {
      clearInterval(timer);
      document.querySelector("navette-assistant")?.remove();
      return;
    }
    if (location.href !== last) {
      last = location.href;
      check();
    }
  }, 1000);
}
