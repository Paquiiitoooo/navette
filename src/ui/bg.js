import { IS_WEB, webOp } from "./web-bridge.js";

export { IS_WEB };

// Appel d'une opération du service worker depuis une page de l'extension (ou du serveur, en version web).
export async function bg(op, ...args) {
  if (IS_WEB) return webOp(op, args);
  const res = await chrome.runtime.sendMessage({ channel: "bg", op, args });
  if (!res?.ok) throw new Error(res?.error || `Échec de ${op}`);
  return res.data;
}

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// L'espace fine insécable du format français n'existe pas dans la police : on la remplace par une espace insécable.
export const eur = (n) =>
  `${Number(n || 0).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace(/ /g, " ")} €`;

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function toast(msg, ms = 2600, kind = "") {
  const t = $("#toast");
  if (!t) return;
  t.textContent = msg;
  t.className = `toast ${kind}`;
  t.classList.add("show");
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove("show"), ms);
}

// Exécute une action longue sur un bouton : désactivé pendant l'appel, erreurs affichées (jamais relancées).
export async function busy(btn, fn, done = "C'est fait.") {
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = "En cours…";
  try {
    const r = await fn();
    if (done) toast(done);
    return r;
  } catch (e) {
    // L'erreur est montrée à l'utilisateur ; l'appelant reçoit undefined au lieu d'une promesse rejetée.
    toast(e.message, 7000, "bad");
    return undefined;
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

export function download(filename, content, type = "application/json") {
  const url = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export const fmtDate = (t) => (t ? new Date(t).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "—");

// Interrupteur accessible (case à cocher stylée).
export const toggle = (attrs, checked, label = "") =>
  `<label class="toggle"><input type="checkbox" ${attrs} ${checked ? "checked" : ""}/><span class="track"></span>${label ? `<span>${label}</span>` : ""}</label>`;

// Bandeau commun aux files de publication et de republication quand Vinted a demandé une vérification anti-robot.
export function vintedCheckBanner(check) {
  if (!check) return "";
  const at = new Date(check.at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return `<div class="vcheck" role="alert">
    <b>Publications en pause : Vinted demande une vérification anti-robot (depuis ${at}).</b>
    <p>La vérification ne s'affiche pas sur vinted.fr : Vinted l'a demandée aux envois de Navette, en arrière-plan. Navette ne la contourne pas, c'est à vous de la faire :</p>
    <ol>${check.url ? `<li>Cliquez sur « Faire la vérification » : la page de Vinted s'ouvre dans un nouvel onglet. Faites ce qu'elle demande (glisser, cocher…), puis fermez-la.</li>` : `<li>Ouvrez vinted.fr dans ce navigateur, connecté à ce compte, et faites la vérification si elle s'affiche.</li>`}
      <li>Ouvrez ensuite une page de vinted.fr dans ce navigateur (votre profil, par exemple), puis cliquez sur « Reprendre » : Navette reprend la validation obtenue.</li></ol>
    <p class="muted small">Pour qu'elle revienne moins souvent : une publication toutes les 30 à 45 minutes, 5 ou 6 par jour, republications comprises. Si le compte tourne dans le cloud, la vérification vise le serveur et ne peut pas être faite depuis votre navigateur : ramenez-le sur cet ordinateur.</p>
    <div class="row" style="gap:8px">${check.url ? `<a class="btn primary small" href="${esc(check.url)}" target="_blank" rel="noopener noreferrer">Faire la vérification</a>` : ""}
      <button class="btn ${check.url ? "" : "primary "}small" data-vcheck-resume>Reprendre</button></div></div>`;
}

export const monthName = (d = new Date()) => d.toLocaleString("fr-FR", { month: "long" });

export function relTime(t) {
  if (!t) return "jamais";
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return "à l'instant";
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  return new Date(t).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
}
