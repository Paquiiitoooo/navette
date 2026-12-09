import { bg, esc, eur, fmtDate, relTime, monthName, toggle, $, $$, toast, busy, IS_WEB, vintedCheckBanner } from "./bg.js";
import { logout } from "./web-bridge.js";
import { messagingView, templatesView, backupsView, salesView, financeView } from "./views.js";
import { icon } from "./icons.js";
import { activityResolver } from "../lib/activities.js";
import { creatorView } from "./creator.js";
import { statsView } from "./stats.js";
import { stockView } from "./stock.js";
import { LABEL_SIZES } from "./labels.js";
import { coverPhoto } from "../lib/util.js";

// Modules de la barre de navigation ; Réglages et Diagnostic sont à droite de la barre du haut.
const NAV = [
  ["home", "Tableau de bord", "house"],
  ["items", "Annonces", "shirt"],
  ["create", "Créer des annonces", "plus"],
  ["messaging", "Messagerie", "messageSquare"],
  ["automations", "Automatisations", "repeat"],
  ["templates", "Programmation", "calendarClock"],
  ["stock", "Stock", "boxes"],
  ["sales", "Ventes", "package"],
  ["finance", "Finances", "chartColumn"],
  ["stats", "Analyse", "chartLine"],
  ["backups", "Sauvegardes", "archive"],
];
const TOOLS = [
  ["settings", "Réglages", "settings"],
  ["diagnostic", "Diagnostic", "stethoscope"],
];
const VIEWS = {
  home: homeView,
  items: itemsView,
  create: creatorView,
  automations: automationsView,
  messaging: messagingView,
  templates: templatesView,
  backups: backupsView,
  stock: stockView,
  sales: salesView,
  finance: financeView,
  stats: statsView,
  settings: settingsView,
  diagnostic: diagnosticView,
};
const ACCOUNTLESS = ["settings", "diagnostic"];

// Couleur de fil de chaque boutique (ordre d'ajout), d'après les teintures textiles naturelles.
const DYES = ["#2d5bff", "#e0582b", "#0f9d74", "#b8860b", "#8b3fd1", "#d63a6a", "#3a8fb7"];
const dyeOf = (index) => DYES[index % DYES.length];

const LOGO = `<svg viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="6" fill="var(--brand)"/><path fill="#fff" d="M17 48V16h9l12 19V16h9v32h-9L26 29v19Z"/></svg>`;

// Affiché dans le panneau latéral d'une page Vinted (voir overlay.js) : mise en page compacte.
const EMBED = new URLSearchParams(location.search).has("embed");
if (EMBED) document.documentElement.classList.add("embed");
const closePanel = () => window.parent.postMessage({ navette: "overlay", action: "close" }, "*");

let status = null;
let pollTimer = null;
let currentView = null;

// Erreurs de cette page : conservées pour la page Diagnostic.
window.addEventListener("error", (e) => bg("reportError", "Tableau de bord", e.message, e.error?.stack).catch(() => {}));
window.addEventListener("unhandledrejection", (e) => bg("reportError", "Tableau de bord", String(e.reason?.message || e.reason), e.reason?.stack).catch(() => {}));

// Rendu d'une page : l'ancien contenu reste affiché jusqu'à ce que le nouveau soit prêt (pas de page blanche).
async function route() {
  const key = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : "home";
  $$("[data-view]").forEach((b) => b.toggleAttribute("aria-current", b.dataset.view === key));
  const root = $("#view");
  try {
    status = await bg("status");
    renderShell();
    watchPendingAdd();
    if (!status.account && !ACCOUNTLESS.includes(key)) {
      welcomeView(root);
    } else {
      await VIEWS[key](root, status);
    }
    if (currentView !== key) window.scrollTo(0, 0);
    currentView = key;
  } catch (e) {
    root.innerHTML = `<div class="empty"><b>Cette page n'a pas pu se charger.</b>${esc(e.message)}</div>`;
  }
}

// « Navette Web » (servie par le serveur) ou « Navette Ext » (extension Chrome), pour savoir où l'on est.
const EDITION = IS_WEB ? "Web" : "Ext";
$("#brand").innerHTML = `${LOGO}<span>Navette</span><em class="edition ${EDITION.toLowerCase()}">${EDITION}</em>`;
document.title = `Navette ${EDITION}`;
$("#menu").innerHTML = NAV.map(([k, l]) => `<a class="module" href="#${k}" data-view="${k}">${l}</a>`).join("");
window.addEventListener("hashchange", route);
if (EMBED)
  window.addEventListener("message", (e) => {
    if (e.source === window.parent && e.data?.navette === "overlay" && e.data.action === "refresh") route();
  });
route();

// ---------------- Barre du haut : sélecteur de boutique et outils ----------------

function accountState(a) {
  if (a.unreachable) return ["bad", "Serveur injoignable"];
  if (a.status === "expired") return ["bad", "Session expirée"];
  if (status.paused || a.paused) return ["off", "En pause"];
  if (!a.automations.length) return ["off", "Aucune automatisation"];
  return ["", a.mode === "cloud" ? "En marche sur le serveur" : "En marche"];
}

function renderShell() {
  const index = status.accounts.findIndex((a) => a.id === status.account?.id);
  document.documentElement.style.setProperty("--thread", index >= 0 ? dyeOf(index) : "var(--brand)");

  const box = $("#switcher");
  const a = status.account;
  const wasOpen = !$("#switch-pop", box)?.hidden;
  box.innerHTML = `
    <button class="switcher" id="switch-btn" aria-haspopup="true" aria-expanded="false">
      ${a ? `<span class="swatch"></span><span class="who"><b>${esc(a.login)}</b><span>${accountState(a)[1]}</span></span>`
          : `<span class="swatch" style="--c:var(--brand)"></span><span class="who"><b>Navette</b><span>Aucune boutique</span></span>`}
      ${icon("chevronsUpDown")}
    </button>
    <div class="menu-pop" id="switch-pop" role="menu" hidden>
      ${status.accounts
        .map((acc, i) => {
          const [cls, label] = accountState(acc);
          return `<button role="menuitem" data-acc="${acc.id}" title="${esc(label)}">
            <span class="swatch sm" style="--c:${dyeOf(i)}"></span>
            <span class="name ${acc.id === a?.id ? "current" : ""}">${esc(acc.login)}</span>
            <span class="sub"><span class="dot ${cls}"></span> ${eur(acc.monthRevenue)}</span></button>`;
        })
        .join("")}
      ${status.accounts.length ? "<hr/>" : ""}
      <button class="add" id="add-account" role="menuitem">${icon("plus")}<span>Ajouter un compte Vinted</span></button>
    </div>`;
  const btn = $("#switch-btn", box);
  const pop = $("#switch-pop", box);
  const setOpen = (open) => {
    pop.hidden = !open;
    btn.setAttribute("aria-expanded", String(open));
  };
  setOpen(wasOpen && false);
  btn.onclick = (e) => {
    e.stopPropagation();
    setOpen(pop.hidden);
  };
  document.onclick = (e) => {
    if (!box.contains(e.target)) setOpen(false);
  };
  document.onkeydown = (e) => {
    if (e.key !== "Escape") return;
    if (!pop.hidden) setOpen(false);
    else if (EMBED) closePanel();
  };
  $$("[data-acc]", pop).forEach(
    (el) =>
      (el.onclick = async () => {
        setOpen(false);
        if (el.dataset.acc === a?.id) return;
        await bg("setActive", el.dataset.acc);
        route();
      }),
  );
  $("#add-account", pop).onclick = () => {
    setOpen(false);
    startAddAccount();
  };

  const current = location.hash.slice(1);
  $("#tools").innerHTML = `
    ${toggle(`id="global-run" aria-label="Automatisations de toutes les boutiques"`, !status.paused, status.paused ? "Automatisations en pause" : "Automatisations actives")}
    ${TOOLS.map(([k, l, ic]) => `<a class="tool" href="#${k}" data-view="${k}" ${k === current ? "aria-current" : ""} title="${l}">${icon(ic)}<span>${l}</span></a>`).join("")}
    ${EMBED ? `<button class="tool" id="full-page" title="Ouvrir en pleine page">${icon("maximize")}<span>Pleine page</span></button>
      <button class="tool" id="close-panel" title="Fermer le panneau (Échap)">${icon("x")}<span>Fermer</span></button>` : ""}
    ${IS_WEB ? `<button class="tool" id="logout" title="Se déconnecter de ce navigateur">${icon("logOut")}<span>Déconnexion</span></button>` : ""}`;
  if (IS_WEB) $("#logout").onclick = logout;
  if (EMBED) {
    $("#full-page").onclick = () => chrome.tabs.create({ url: chrome.runtime.getURL(`dashboard.html${location.hash}`) });
    $("#close-panel").onclick = closePanel;
  }
  $("#global-run").onchange = async (e) => {
    await bg("setPaused", !e.target.checked);
    toast(e.target.checked ? "Les automatisations reprennent." : "Toutes les automatisations sont en pause.");
    route();
  };
}

async function startAddAccount() {
  // Version web : seule l'extension Chrome peut lire une session Vinted. On explique comment faire au lieu de ne rien faire.
  if (IS_WEB) return webAddAccountHelp();
  try {
    const settings = await bg("getSettings");
    await bg("addAccount", settings.domain);
    toast("Connectez-vous au compte à ajouter dans l'onglet Vinted qui vient de s'ouvrir.", 6000);
  } catch (e) {
    toast(e.message, 8000, "bad");
  }
  route();
}

function webAddAccountHelp() {
  document.querySelector(".qmodal-back")?.remove();
  const back = document.createElement("div");
  back.className = "qmodal-back";
  back.innerHTML = `<div class="qmodal" role="dialog" aria-modal="true" aria-label="Ajouter un compte">
    <div class="qm-head"><h2>Ajouter un compte</h2><button class="btn ghost small" data-close aria-label="Fermer">✕</button></div>
    <p style="margin:0">Un compte Vinted s'ajoute depuis l'<b>extension Chrome Navette</b> : elle seule peut lire votre session Vinted. Ensuite, on l'envoie sur le serveur, et il apparaît ici.</p>
    <ol style="margin:0;padding-left:20px;display:flex;flex-direction:column;gap:6px">
      <li>Dans Chrome, connectez-vous à vinted.fr avec le compte à ajouter.</li>
      <li>Ouvrez le tableau de bord de l'extension Navette (badge « Ext »), puis <b>Réglages</b>.</li>
      <li>Si le compte n'y est pas encore : <b>Ajouter un compte</b>. S'il y est déjà : passez à l'étape suivante.</li>
      <li>Sur sa ligne, cliquez sur <b>« Envoyer dans le cloud »</b>, case proxy vide.</li>
      <li>Revenez ici et rechargez la page : le compte apparaît, marqué « Serveur cloud ».</li></ol>
    <div class="qm-foot"><span class="spacer"></span><button class="btn primary" data-close>Compris</button></div></div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  back.onclick = (e) => e.target === back && close();
  back.querySelectorAll("[data-close]").forEach((b) => (b.onclick = close));
}

// Pendant un ajout, on vérifie discrètement l'arrivée du compte : la page n'est redessinée qu'en cas de changement.
function watchPendingAdd() {
  clearTimeout(pollTimer);
  if (!status.pendingAdd) return;
  const before = status.accounts.map((a) => a.id).join();
  pollTimer = setTimeout(async () => {
    const s = await bg("status").catch(() => null);
    if (!s) return watchPendingAdd();
    const changed = s.accounts.map((a) => a.id).join() !== before || !s.pendingAdd;
    if (changed) {
      if (s.accounts.length > before.split(",").filter(Boolean).length) toast(`${s.account.login} a été ajouté.`);
      route();
    } else watchPendingAdd();
  }, 2500);
}

function pendingBanner() {
  if (!status.pendingAdd) return "";
  return `<div class="pending-add"><div><b>En attente de connexion.</b> Connectez-vous au compte à ajouter dans l'onglet Vinted ouvert.
    Il apparaîtra ici dès que la connexion est faite.</div><span class="spacer"></span>
    <button class="btn small primary" id="capture-now">Je suis connecté</button>
    <button class="btn small" id="cancel-add">Annuler</button></div>`;
}
function bindPending(root) {
  const b = $("#cancel-add", root);
  if (b) b.onclick = async () => (await bg("cancelAdd"), route());
  const c = $("#capture-now", root);
  if (c)
    c.onclick = async () => {
      const acc = await busy(c, () => bg("captureNow"), null);
      if (acc) {
        toast(`${acc.login} a été ajouté.`);
        route();
      }
    };
}

function welcomeView(root) {
  root.innerHTML = `<div class="welcome">
    ${LOGO.replace("<svg", '<svg class="mark"')}
    <h1>Ajoutez votre première boutique</h1>
    <p>Connectez un compte Vinted : Navette garde sa session et fait tourner ses automatisations.
      Vous pourrez ajouter d'autres comptes ensuite, ils tournent en parallèle.</p>
    ${pendingBanner() || `<button class="btn primary" id="go-add">Connecter un compte Vinted</button>`}
    <p class="fine">Pour passer d'un compte à l'autre sur Vinted, passez par « Ajouter un compte » plutôt que par « Se déconnecter » :
      la déconnexion fermerait aussi la session gardée par Navette.</p></div>`;
  const go = $("#go-add", root);
  if (go) go.onclick = startAddAccount;
  bindPending(root);
}

// ---------------- Vue d'ensemble ----------------

const JOBS = [
  ["repost", "repost", "Republication automatique"],
  ["favourites", "favourites", "Messages aux favoris"],
  ["autoReply", "inbox", "Réponses automatiques"],
  ["negotiation", "inbox", "Négociation par IA"],
  ["postSale", "sales", "Messages après la vente"],
  ["priceDrop", "pricing", "Baisse de prix automatique"],
  ["stock", "sales", "Stock automatique"],
];

function logRows(log, limit = 80) {
  if (!log.length) return `<div class="empty"><b>Rien pour l'instant.</b>Les actions des automatisations s'afficheront ici.</div>`;
  return log
    .slice(0, limit)
    .map(
      (l) => `<div class="log-row ${l.level}"><time datetime="${new Date(l.t).toISOString()}" title="${fmtDate(l.t)}">${relTime(l.t)}</time>
        <span class="who">${esc(l.feature)}</span><span class="what">${esc(l.message)}${l.count > 1 ? `<span class="times">${l.count} fois</span>` : ""}</span></div>`,
    )
    .join("");
}

async function homeView(root, s) {
  const [orders, log, daily] = await Promise.all([
    bg("getData", "orders", { sold: [] }),
    bg("getData", "log", []),
    bg("getData", "daily", {}),
  ]);
  const a = s.account;
  const month = new Date().toISOString().slice(0, 7);
  const monthSales = orders.sold.filter((o) => (o.date || "").startsWith(month));
  const revenue = monthSales.reduce((x, o) => x + o.amount, 0);
  const today = daily.day === new Date().toISOString().slice(0, 10) ? daily : {};
  const cfg = s.config;
  const where = a.mode === "cloud" ? `sur le serveur cloud${a.proxyHost ? `, via ${esc(a.proxyHost)}` : ""}` : "sur cet ordinateur";

  root.innerHTML = `${pendingBanner()}
    ${a.status === "expired" ? `<div class="pending-add"><div><b>La session de ${esc(a.login)} a expiré.</b> Ses automatisations sont arrêtées jusqu'à la reconnexion.</div><span class="spacer"></span><button class="btn primary small" id="reconnect">Reconnecter</button></div>` : ""}
    <div class="page-head"><div><h1>Vue d'ensemble</h1>
      <p class="lede">${esc(a.login)}, ${esc(a.domain.replace("www.", ""))}${a.rating ? `, note ${(a.rating * 5).toFixed(1)} sur 5` : ""}. Tourne ${where}.</p></div>
      <button class="btn" id="pause-acc">${a.paused ? "Reprendre ce compte" : "Mettre ce compte en pause"}</button></div>

    <div class="figures">
      <div><div class="l">Encaissé en ${monthName()}</div><div class="v">${eur(revenue)}</div></div>
      <div><div class="l">Ventes en ${monthName()}</div><div class="v">${monthSales.length}</div></div>
      <div><div class="l">Annonces en ligne</div><div class="v">${s.items}</div></div>
      <div><div class="l">Messages aux favoris aujourd'hui</div><div class="v">${today.favMessages || 0}</div></div>
      <div><div class="l">Négociations aujourd'hui</div><div class="v">${today.negotiations || 0}</div></div>
    </div>

    <section class="section"><div class="section-head"><div><h2>Automatisations</h2>
      <p>${a.mode === "cloud" ? "Elles tournent sur le serveur, même ordinateur éteint." : "Elles tournent tant que Chrome est ouvert."} Réglages détaillés dans <a href="#automations">Automatisations</a>.</p></div></div>
      <div class="panel robots-list">${JOBS.map(
        ([k, job, label]) => `<div><div><div>${label}</div><div class="when">Dernier passage ${relTime(s.lastRuns[job])}</div></div>
          <div class="row"><button class="btn ghost small" data-run="${job}" title="Lancer un passage maintenant">Lancer</button>${toggle(`data-toggle="${k}" aria-label="${label}"`, cfg[k].enabled)}</div></div>`,
      ).join("")}</div></section>

    <section class="section"><div class="section-head"><h2>Activité</h2><button class="btn ghost small" id="clearlog">Vider le journal</button></div>
      <div class="panel log">${logRows(log)}</div></section>`;

  bindPending(root);
  if ($("#reconnect")) $("#reconnect").onclick = () => bg("reconnectAccount", a.id).then(route);
  $("#pause-acc").onclick = async () => {
    await bg("setAccountPaused", a.id, !a.paused);
    route();
  };
  $$("[data-toggle]", root).forEach(
    (el) =>
      (el.onchange = async () => {
        const c = await bg("getConfig");
        c[el.dataset.toggle].enabled = el.checked;
        await bg("saveConfig", c);
        toast(el.checked ? "Automatisation activée." : "Automatisation désactivée.");
        status = await bg("status");
        renderShell();
      }),
  );
  $$("[data-run]", root).forEach((b) => (b.onclick = () => busy(b, () => bg("runNow", b.dataset.run), "Passage terminé.").then(route)));
  $("#clearlog").onclick = async () => (await bg("clearLog"), route());
}

// ---------------- Annonces ----------------

async function itemsView(root) {
  const [items, meta, cfg, acts] = await Promise.all([bg("items", false), bg("getData", "itemMeta", {}), bg("getConfig"), bg("getActivities")]);
  const activityOf = activityResolver(acts, {}, meta).item;
  const actOptions = (sel) => acts.list.map((a) => `<option value="${a.id}" ${a.id === sel ? "selected" : ""}>${esc(a.name)}</option>`).join("");
  const price = (it) => Number(it.price?.amount ?? it.price ?? 0);
  const photo = (it) => coverPhoto(it);
  const postedTs = (it) =>
    meta[it.id]?.postedAt || ((it.photo || it.photos?.[0])?.high_resolution?.timestamp ? (it.photo || it.photos[0]).high_resolution.timestamp * 1000 : meta[it.id]?.firstSeen);
  const excluded = (key, id) => cfg[key].excludedIds.map(String).includes(String(id));

  root.innerHTML = `<div class="page-head"><div><h1>Annonces</h1>
      <p class="lede" style="margin:0">${items.length} annonces en ligne. Réglez ici le stock, le prix plancher accepté en négociation et les exclusions.</p></div>
      <div class="row"><button class="btn primary" id="review-prices" title="Compare chaque prix aux ventes réelles d'articles semblables, sans IA">Réviser les prix</button>
      <button class="btn" id="restore-skus" title="Remet « Réf. : … » dans la description des annonces qui l'ont perdu, sans republier">Remettre les SKU</button>
      <button class="btn" id="refresh">Synchroniser avec Vinted</button></div></div>
    <div id="price-review"></div>
    <div id="ironed-panel"></div>
    <div id="repost-queue"></div>
    <div class="panel section">
      <div class="bulkbar no-print">
        <span id="selcount" class="muted">Aucune annonce sélectionnée</span><span class="spacer"></span>
        <select id="bmode" aria-label="Type de modification"><option value="percent">Variation en %</option><option value="amount">Variation en €</option><option value="set">Nouveau prix en €</option></select>
        <input id="bval" type="number" step="0.5" style="width:96px" placeholder="-10" aria-label="Valeur"/>
        <button class="btn" id="bapply">Changer les prix</button>
        <button class="btn" id="brepost">Republier</button>
        <button class="btn danger" id="bdelete">Supprimer</button>
        <select id="bact" aria-label="Activité des annonces sélectionnées"><option value="">Changer l'activité…</option>${actOptions("")}</select>
      </div>
      <div class="table-wrap"><table>
        <thead><tr><th><input type="checkbox" id="all" aria-label="Tout sélectionner"/></th><th></th><th>Annonce</th><th class="num">Prix</th><th title="Les ventes de cette annonce seront comptées dans cette activité">Activité</th>
          <th class="num">Favoris</th><th class="num">Vues</th><th>En ligne depuis</th>
          <th title="Exemplaires supplémentaires, remis en ligne après chaque vente">Stock</th>
          <th title="Prix minimum accepté par la négociation">Plancher</th>
          <th>Sans republication</th><th>Sans baisse</th><th></th></tr></thead>
        <tbody>${
          items
            .map(
              (it) => `<tr data-id="${it.id}">
            <td><input type="checkbox" class="sel" aria-label="Sélectionner"/></td>
            <td>${photo(it) ? `<img class="thumb" src="${esc(photo(it))}" alt="" loading="lazy" referrerpolicy="no-referrer"/>` : `<span class="thumb"></span>`}</td>
            <td><a class="title" href="${esc(it.url || "")}" target="_blank">${esc(it.title)}</a><div class="muted small">${esc([it.brand_title, it.size_title].filter(Boolean).join(", "))}${it.is_reserved ? ", réservée" : ""}</div></td>
            <td class="num money">${eur(price(it))}</td>
            <td><select class="act" aria-label="Activité">${actOptions(activityOf(it.id))}</select></td>
            <td class="num">${it.favourite_count ?? 0}</td>
            <td class="num">${it.view_count ?? "—"}</td>
            <td class="small">${postedTs(it) ? relTime(postedTs(it)) : "—"}</td>
            <td><input type="number" min="0" class="stock" style="width:64px" value="${cfg.stock.quantities[it.id] ?? ""}" aria-label="Stock"/></td>
            <td><input type="number" step="0.5" class="floor" style="width:80px" value="${cfg.negotiation.itemFloors[it.id] ?? ""}" placeholder="auto" aria-label="Prix plancher"/></td>
            <td><input type="checkbox" class="norepost" ${excluded("repost", it.id) ? "checked" : ""} aria-label="Exclure de la republication"/></td>
            <td><input type="checkbox" class="nodrop" ${excluded("priceDrop", it.id) ? "checked" : ""} aria-label="Exclure de la baisse de prix"/></td>
            <td><div class="row" style="gap:4px;flex-wrap:nowrap"><button class="btn ghost small repost">Republier</button><button class="btn ghost small danger del" title="Supprimer de Vinted">Supprimer</button></div></td></tr>`,
            )
            .join("") || `<tr><td colspan="13"><div class="empty"><b>Aucune annonce trouvée.</b>Synchronisez avec Vinted pour charger vos annonces.</div></td></tr>`
        }</tbody>
      </table></div></div>`;

  const selected = () => $$("tr[data-id]", root).filter((tr) => $(".sel", tr).checked).map((tr) => tr.dataset.id);
  const updateCount = () => {
    const n = selected().length;
    $("#selcount").textContent = n ? `${n} annonce${n > 1 ? "s" : ""} sélectionnée${n > 1 ? "s" : ""}` : "Aucune annonce sélectionnée";
  };
  $("#all").onchange = (e) => {
    $$(".sel", root).forEach((c) => (c.checked = e.target.checked));
    updateCount();
  };
  $$(".sel", root).forEach((c) => (c.onchange = updateCount));
  $("#restore-skus").onclick = async (e) => {
    const list = await busy(e.target, () => bg("restoreSkus", true), "");
    if (!list) return;
    if (!list.length) return toast("Toutes les annonces dont Navette connaît le SKU l'ont bien dans leur description.");
    const names = list.slice(0, 12).map((m) => `• ${m.title} (${m.sku})`).join("\n");
    if (!confirm(`${list.length} annonce${list.length > 1 ? "s ont" : " a"} perdu leur SKU :\n${names}${list.length > 12 ? "\n…" : ""}\n\nRemettre « Réf. : … » à la fin de leur description ? (sans republier)`)) return;
    const r = await busy(e.target, () => bg("restoreSkus", false), "");
    if (r) toast(`SKU remis sur ${r.done} annonce${r.done > 1 ? "s" : ""} sur ${r.total}.`, 6000);
  };
  $("#refresh").onclick = (e) => busy(e.target, () => bg("items", true), "Annonces synchronisées.").then(() => itemsView(root));
  $("#review-prices").onclick = () => priceReview($("#price-review"), items.filter((it) => !it.is_reserved), () => itemsView(root));

  $("#bapply").onclick = (e) => {
    const ids = selected();
    const value = Number($("#bval").value);
    if (!ids.length) return toast("Sélectionnez au moins une annonce.");
    if (!value) return toast("Indiquez une valeur.");
    busy(e.target, () => bg("bulkPrice", ids, $("#bmode").value, value), "Prix changés.").then(() => itemsView(root));
  };
  // Republication en lot : les annonces cochées passent par la file, une toutes les quelques minutes.
  $("#brepost").onclick = async (e) => {
    const ids = selected();
    if (!ids.length) return toast("Sélectionnez au moins une annonce.");
    const st = await busy(e.target, () => bg("repostEnqueue", ids), "");
    if (!st) return;
    toast(`${ids.length} annonce${ids.length > 1 ? "s" : ""} dans la file : une republication toutes les ${st.queueMinutes} minutes environ.`, 6000);
    repostQueueView($("#repost-queue"), st);
  };
  bg("repostQueue").then((st) => repostQueueView($("#repost-queue"), st)).catch(() => {});
  ironedPanel($("#ironed-panel"));

  // Suppression : confirmation, puis une annonce après l'autre avec une pause, comme les autres actions.
  const removeItems = async (btn, ids) => {
    const n = ids.length;
    if (!confirm(`Supprimer ${n} annonce${n > 1 ? "s" : ""} de Vinted ?

${n > 1 ? "Elles seront sauvegardées" : "Elle sera sauvegardée"} avant (onglet Sauvegardes) : vous pourrez la remettre en ligne, mais favoris et vues seront perdus.`)) return;
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = n > 1 ? `Suppression de ${n}…` : "Suppression…";
    try {
      const res = await bg("deleteItems", ids);
      if (res.errors.length) toast(`${res.deleted} supprimée${res.deleted > 1 ? "s" : ""}, ${res.errors.length} échec${res.errors.length > 1 ? "s" : ""} : ${res.errors[0].error}`, 9000, "bad");
      else toast(`${res.deleted} annonce${res.deleted > 1 ? "s" : ""} supprimée${res.deleted > 1 ? "s" : ""}.`);
    } catch (e) {
      toast(`Suppression impossible : ${e.message}`, 8000, "bad");
    }
    btn.disabled = false;
    btn.textContent = label;
    itemsView(root);
  };
  $("#bdelete").onclick = (e) => {
    const ids = selected();
    if (!ids.length) return toast("Sélectionnez au moins une annonce.");
    removeItems(e.target, ids);
  };

  $("#bact").onchange = async (e) => {
    const ids = selected();
    const act = e.target.value;
    e.target.value = "";
    if (!act) return;
    if (!ids.length) return toast("Sélectionnez au moins une annonce.");
    await bg("setItemsActivity", ids, act);
    toast(`${ids.length} annonce${ids.length > 1 ? "s" : ""} rattachée${ids.length > 1 ? "s" : ""} à « ${acts.list.find((a) => a.id === act).name} ».`);
    itemsView(root);
  };

  for (const tr of $$("tr[data-id]", root)) {
    const id = tr.dataset.id;
    $(".act", tr).onchange = async (e) => {
      await bg("setItemsActivity", [id], e.target.value);
      toast("Activité enregistrée.");
    };
    $(".repost", tr).onclick = (e) => busy(e.target, () => bg("repostItem", id), "Annonce republiée.").then(() => itemsView(root));
    $(".del", tr).onclick = (e) => removeItems(e.target, [id]);
    $(".stock", tr).onchange = (e) => busy(e.target, () => bg("setStock", id, Number(e.target.value) || 0), "Stock enregistré.");
    const saveCfg = async (mutate) => {
      const c = await bg("getConfig");
      mutate(c);
      await bg("saveConfig", c);
      toast("Enregistré.");
    };
    $(".floor", tr).onchange = (e) =>
      saveCfg((c) => {
        if (e.target.value) c.negotiation.itemFloors[id] = Number(e.target.value);
        else delete c.negotiation.itemFloors[id];
      });
    const toggleList = (key, on) => (c) => {
      const list = c[key].excludedIds.map(String).filter((x) => x !== id);
      if (on) list.push(id);
      c[key].excludedIds = list;
    };
    $(".norepost", tr).onchange = (e) => saveCfg(toggleList("repost", e.target.checked));
    $(".nodrop", tr).onchange = (e) => saveCfg(toggleList("priceDrop", e.target.checked));
  }
}

// ---------------- Visionneuse de photos ----------------
// Photo en grand au clic, avec flèches (clavier ou boutons) pour passer d'une photo à l'autre, par exemple
// de l'originale à la version IA. Échap ou clic à côté pour fermer.
function zoom(list, start = 0) {
  document.querySelector(".zoom-back")?.remove();
  let i = start;
  const back = document.createElement("div");
  back.className = "zoom-back";
  back.setAttribute("role", "dialog");
  back.setAttribute("aria-modal", "true");
  back.setAttribute("aria-label", "Photo en grand");
  document.body.appendChild(back);
  const close = () => {
    back.remove();
    window.removeEventListener("keydown", onKey, true);
  };
  const go = (d) => ((i = (i + d + list.length) % list.length), draw());
  // Écouté avant la fenêtre « Modifier » : Échap ferme la photo, pas la fenêtre en dessous.
  const onKey = (e) => {
    if (["Escape", "ArrowRight", "ArrowLeft"].includes(e.key)) e.stopPropagation();
    if (e.key === "Escape") close();
    else if (e.key === "ArrowRight") go(1);
    else if (e.key === "ArrowLeft") go(-1);
  };
  const draw = () => {
    const it = list[i];
    back.innerHTML = `<figure class="zoom-fig"><img src="${esc(it.src)}" alt="${esc(it.label || "")}" referrerpolicy="no-referrer"/>
      <figcaption>${esc(it.label || "")}${list.length > 1 ? ` <span class="muted">(${i + 1} / ${list.length})</span>` : ""}</figcaption></figure>
      <button class="zoom-btn zoom-close" aria-label="Fermer">✕</button>
      ${list.length > 1 ? `<button class="zoom-btn zoom-prev" aria-label="Photo précédente">‹</button><button class="zoom-btn zoom-next" aria-label="Photo suivante">›</button>` : ""}`;
    $(".zoom-close", back).onclick = close;
    if (list.length > 1) {
      $(".zoom-prev", back).onclick = () => go(-1);
      $(".zoom-next", back).onclick = () => go(1);
    }
    $(".zoom-close", back).focus();
  };
  back.onclick = (e) => e.target === back && close();
  window.addEventListener("keydown", onKey, true);
  draw();
}

// ---------------- Photos retouchées par l'IA, à vérifier ----------------
// Annonces en ligne dont la photo principale a été retouchée : on la retire (la photo suivante devient la principale),
// on la remplace par une photo de la galerie, ou on la garde. Modification de l'annonce, sans republier.

async function ironedPanel(box) {
  if (!box) return;
  let list;
  try {
    list = await bg("retouchIronedList");
  } catch {
    return;
  }
  if (!list?.length) {
    box.innerHTML = "";
    return;
  }
  box.innerHTML = `<section class="panel pad section">
    <h2 style="margin:0">Photos retouchées par l'IA, à vérifier</h2>
    <p class="muted small" style="margin:4px 0 12px">La photo principale de ces annonces a été générée par l'IA. Toute photo passée par l'IA est désormais sauvegardée avant la retouche : « Remettre l'originale » la remet en premier. Si elle ne ressemble pas au vêtement, retirez-la : la photo suivante, une vraie, devient la principale. L'annonce est modifiée sans être republiée, ses favoris restent.</p>
    <div class="st-ironed" style="display:flex;flex-direction:column;gap:14px">${list
      .map(
        (it) => `<div data-ir="${esc(it.id)}" style="border-top:1px solid var(--line-soft);padding-top:12px">
        <div class="row" style="justify-content:space-between;gap:8px;flex-wrap:wrap"><a class="title" href="${esc(it.url)}" target="_blank">${esc(it.title)}</a>
          <div class="row" style="gap:6px;flex-wrap:wrap">
            ${it.hasOriginal ? `<button class="btn primary small" data-a="restore">Remettre l'originale</button>` : ""}
            <button class="btn ${it.hasOriginal ? "" : "primary "}small" data-a="remove" ${it.photos.length < 2 ? "disabled" : ""}>Retirer la photo IA</button>
            <button class="btn small" data-a="replace">Remplacer par une photo…</button><input type="file" accept="image/*" hidden/>
            <button class="btn ghost small" data-a="keep" title="La retouche convient : ne plus la proposer ici">Elle est bien</button></div></div>
        <div class="row" style="gap:6px;margin-top:8px;flex-wrap:nowrap;overflow-x:auto">${it.photos
          .map(
            (p, i) => `<figure style="margin:0;flex:0 0 72px"><button type="button" class="zoomable" data-zi="${i}" aria-label="Agrandir la photo ${i + 1}"><img src="${esc(p.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" style="width:72px;aspect-ratio:3/4;object-fit:cover;border-radius:6px;display:block;${i ? "" : "outline:2px solid var(--bad);outline-offset:1px"}"/></button>
            <figcaption class="muted small" style="font-size:11px">${i ? `photo ${i + 1}` : "IA"}</figcaption></figure>`,
          )
          .join("")}</div></div>`,
      )
      .join("")}</div></section>`;
  for (const row of $$("[data-ir]", box)) {
    const id = row.dataset.ir;
    const done = (r) => r !== undefined && ironedPanel(box);
    const it = list.find((x) => x.id === id);
    const gallery = it.photos.map((p, i) => ({ src: p.full || p.thumb, label: i ? `Photo ${i + 1}` : "Photo principale (générée par l'IA)" }));
    for (const b of $$("[data-zi]", row)) b.onclick = () => zoom(gallery, Number(b.dataset.zi));
    $("[data-a=remove]", row).onclick = async (e) => {
      if (!confirm("Retirer la photo générée par l'IA de cette annonce ? La photo suivante deviendra la principale.")) return;
      done(await busy(e.target, () => bg("retouchRemoveMain", id), "Photo IA retirée de l'annonce."));
    };
    $("[data-a=keep]", row).onclick = async (e) => done(await busy(e.target, () => bg("retouchKeep", id), ""));
    if ($("[data-a=restore]", row)) $("[data-a=restore]", row).onclick = async (e) => done(await busy(e.target, () => bg("retouchRestoreOriginal", id), "Photo d'origine remise en premier."));
    const file = $("input[type=file]", row);
    $("[data-a=replace]", row).onclick = () => file.click();
    file.onchange = async () => {
      const f = file.files[0];
      file.value = "";
      if (!f) return;
      const bmp = await createImageBitmap(f, { imageOrientation: "from-image" });
      const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * k);
      c.height = Math.round(bmp.height * k);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close();
      done(await busy($("[data-a=replace]", row), () => bg("retouchReplaceMain", id, c.toDataURL("image/jpeg", 0.9)), "Photo principale remplacée."));
    };
  }
}

// ---------------- File de republication ----------------

function repostQueueView(box, st) {
  if (!box) return;
  if (!st?.queue?.length) {
    box.innerHTML = "";
    return;
  }
  const at = st.nextAt ? new Date(st.nextAt).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "";
  const n = st.queue.length;
  box.innerHTML = `<section class="panel pad section">
    <div class="row" style="justify-content:space-between;align-items:flex-start">
      <div><h2 style="margin:0">File de republication</h2>
        <p class="muted small" style="margin:4px 0 0">${n} annonce${n > 1 ? "s" : ""} en attente. Une republication toutes les ${st.queueMinutes} minutes environ (délai varié au hasard)${at ? `, prochaine vers ${at}` : ""}.</p></div>
      <button class="btn" id="rq-clear">Vider la file</button></div>
    ${vintedCheckBanner(st.check)}
    <ol class="small" style="margin:10px 0 0;padding-left:20px">${st.queue
      .map((e) => {
        const tags = [e.firstPhotoId && "photo principale choisie", e.ironed && "version repassée validée", e.price && `${e.price} €`].filter(Boolean).join(" · ");
        return `<li data-rq="${esc(e.id)}" style="margin:4px 0">${esc(e.title)}${tags ? ` <span class="muted">(${esc(tags)})</span>` : ""}
          <button class="btn ghost small rq-edit" title="Choisir la photo principale, la retoucher, changer le prix">Modifier</button>
          <button class="btn ghost small rq-del" title="Retirer de la file">Retirer</button></li>`;
      })
      .join("")}</ol></section>`;
  // busy() renvoie undefined en cas d'erreur : on ne vide pas la liste pour autant.
  const redraw = (next) => next && repostQueueView(box, next);
  $("#rq-clear", box).onclick = async (e) => {
    if (!confirm("Retirer toutes les annonces de la file de republication ?")) return;
    redraw(await busy(e.target, () => bg("repostClearQueue")));
  };
  const resumeBtn = $("[data-vcheck-resume]", box);
  if (resumeBtn) resumeBtn.onclick = async (e) => (await busy(e.target, () => bg("vintedCheckResume"), "Publications et republications reprises.")) && redraw(await bg("repostQueue"));
  for (const li of $$("li[data-rq]", box)) {
    $(".rq-del", li).onclick = async (e) => redraw(await busy(e.target, () => bg("repostDequeue", li.dataset.rq)));
    $(".rq-edit", li).onclick = () => editRepostEntry(li.dataset.rq, redraw);
  }
}

// Fenêtre « Modifier » d'une annonce de la file : photo principale (clic sur une photo) et prix de la republication.
async function editRepostEntry(id, redraw) {
  document.querySelector(".qmodal-back")?.remove();
  const back = document.createElement("div");
  back.className = "qmodal-back";
  back.innerHTML = `<div class="qmodal" role="dialog" aria-modal="true" aria-label="Modifier la republication"><p class="muted"><span class="spinner"></span> Chargement des photos…</p></div>`;
  document.body.appendChild(back);
  const box = back.firstElementChild;
  const onKey = (e) => e.key === "Escape" && close();
  const close = () => {
    back.remove();
    document.removeEventListener("keydown", onKey);
  };
  document.addEventListener("keydown", onKey);
  back.onclick = (e) => e.target === back && close();

  let data;
  try {
    data = await bg("repostQueueEntry", id);
  } catch (e) {
    box.innerHTML = `<p class="bad-text">${esc(e.message)}</p><div class="row"><button class="btn" data-close>Fermer</button></div>`;
    $("[data-close]", box).onclick = close;
    return;
  }
  let first = data.entry.firstPhotoId || null;
  let retouch = await bg("retouchCurrent", id).catch(() => null); // { photoId, after, validated }
  box.innerHTML = `<div class="qm-head"><h2>Modifier la republication</h2><button class="btn ghost small" data-close aria-label="Fermer">✕</button></div>
    <p class="muted small" style="margin:0">${esc(data.title || data.entry.title)}</p>
    <div><span class="label">Photo principale</span>
      <p class="muted small" style="margin:2px 0 8px">Touchez la photo à mettre en premier. Sans choix, Navette choisit seule (photo pliée pour les hauts, jambe repliée pour les jeans).</p>
      <div class="rq-photos" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:8px"></div></div>
    <div><span class="label">Effet repassé (facultatif)</span>
      <p class="muted small" style="margin:2px 0 8px">Génère une version défroissée de la photo principale choisie. Rien n'est publié tant que vous ne l'avez pas validée. La photo d'origine est sauvegardée avant la retouche et reste juste derrière dans l'annonce. Environ 3 centimes par génération.</p>
      <div class="rq-retouch"></div></div>
    <label class="fld"><span>Prix à la republication</span><div class="unit"><input class="rq-price" type="number" step="0.5" min="1" value="${data.entry.price ?? ""}" placeholder="${data.price ?? ""}"/><span>€</span></div></label>
    <div class="qm-foot"><button class="btn ghost" data-close>Annuler</button><span class="spacer"></span><button class="btn primary" data-save>Enregistrer</button></div>`;
  const draw = () => {
    $(".rq-photos", box).innerHTML = data.photos
      .map((p, i) => {
        const on = !!first && p.id === first;
        return `<button type="button" data-pid="${esc(p.id)}" aria-pressed="${on}" aria-label="Photo ${i + 1}${on ? ", en premier" : ""}"
          style="position:relative;padding:0;border:3px solid ${on ? "var(--accent, #0b7a75)" : "transparent"};border-radius:10px;background:none;cursor:pointer;overflow:hidden">
          <img src="${esc(p.thumb)}" alt="" loading="lazy" referrerpolicy="no-referrer" style="width:100%;aspect-ratio:3/4;object-fit:cover;display:block"/>
          ${on ? `<span style="position:absolute;left:4px;top:4px;background:var(--accent, #0b7a75);color:#fff;font-size:11px;padding:1px 6px;border-radius:6px">1re</span>` : ""}
          ${i === 0 && !on ? `<span style="position:absolute;left:4px;top:4px;background:rgba(0,0,0,.55);color:#fff;font-size:11px;padding:1px 6px;border-radius:6px">actuelle</span>` : ""}</button>`;
      })
      .join("");
    for (const b of $$("[data-pid]", box)) b.onclick = () => ((first = first === b.dataset.pid ? null : b.dataset.pid), draw(), drawRetouch());
  };
  // Assistant : générer, regarder, valider ou régénérer. La version ne vaut que pour la photo dont elle est issue.
  const target = () => first || data.photos[0]?.id;
  const drawRetouch = () => {
    const el = $(".rq-retouch", box);
    const fits = retouch && retouch.photoId === target();
    const photo = data.photos.find((p) => p.id === target());
    const src = photo?.thumb || "";
    const fig = (s, l, k) => `<figure style="margin:0;flex:1;min-width:0;max-width:240px"><button type="button" class="zoomable" data-zk="${k}" aria-label="Agrandir : ${l}"><img src="${esc(s)}" alt="${l}" referrerpolicy="no-referrer" style="width:100%;aspect-ratio:3/4;object-fit:cover;border-radius:8px;display:block"/></button><figcaption class="muted small" style="margin-top:4px">${l} · cliquer pour agrandir</figcaption></figure>`;
    el.innerHTML = fits
      ? `<div class="row" style="gap:10px;align-items:flex-start;flex-wrap:nowrap">${fig(src, "Originale", 0)}${fig(retouch.after, retouch.validated ? "Version validée" : "Version repassée, à vérifier", 1)}</div>
         <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap">
           ${retouch.validated ? `<span class="small" style="align-self:center">Validée : elle passera en premier à la republication.</span>` : `<button class="btn primary small" data-rt="accept">Utiliser cette version</button>`}
           <button class="btn small" data-rt="again">Régénérer</button>
           <button class="btn ghost small" data-rt="discard">Ne pas retoucher</button></div>`
      : `<button class="btn small" data-rt="gen">Générer la version repassée de la photo principale</button>`;
    if (fits) {
      const pair = [
        { src: photo?.full || src, label: "Originale" },
        { src: retouch.after, label: retouch.validated ? "Version validée" : "Version repassée, à vérifier" },
      ];
      for (const b of $$("[data-zk]", el)) b.onclick = () => zoom(pair, Number(b.dataset.zk));
    }
    const act = async (btn, fn) => {
      const r = await busy(btn, fn, "");
      if (r !== undefined) drawRetouch();
    };
    const gen = (btn) => act(btn, async () => (retouch = await bg("retouchPreview", id, target())));
    if ($("[data-rt=gen]", el)) $("[data-rt=gen]", el).onclick = (e) => gen(e.target);
    if ($("[data-rt=again]", el)) $("[data-rt=again]", el).onclick = (e) => gen(e.target);
    if ($("[data-rt=accept]", el))
      $("[data-rt=accept]", el).onclick = (e) =>
        act(e.target, async () => {
          await bg("retouchAccept", id);
          first = retouch.photoId;
          retouch = { ...retouch, validated: true };
          draw();
          return true;
        });
    if ($("[data-rt=discard]", el))
      $("[data-rt=discard]", el).onclick = (e) =>
        act(e.target, async () => {
          await bg("retouchDiscard", id);
          retouch = null;
          return true;
        });
  };
  draw();
  drawRetouch();
  for (const b of $$("[data-close]", box)) b.onclick = close;
  $("[data-save]", box).onclick = async (e) => {
    const price = Number($(".rq-price", box).value) || null;
    const next = await busy(e.target, () => bg("repostEditQueued", id, { firstPhotoId: first, price }), "Republication modifiée.");
    if (!next) return;
    close();
    redraw(next);
  };
}

// ---------------- Révision des prix ----------------
// Chaque annonce est comparée aux ventes réelles d'articles semblables (même catégorie, marque, état, taille si possible).
// Une annonce à la fois, avec une pause, pour ne pas se faire limiter par Vinted. Les prix trop hauts sont cochés.

const VERDICT = {
  high: ["Trop cher", "bad"],
  low: ["Bas", "wait"],
  ok: ["Dans le marché", "ok"],
  few: ["Pas assez de ventes", ""],
  error: ["Erreur", "bad"],
};

async function priceReview(box, items, done) {
  const st = { stop: false, rows: [] };
  box.innerHTML = `<section class="panel pad section review-prices">
    <div class="row" style="justify-content:space-between;align-items:flex-start">
      <div><h2 style="margin:0">Révision des prix</h2>
        <p class="muted small" style="margin:4px 0 0">Comparaison avec les prix de vente réels d'articles semblables vendus sur Vinted. Sans IA, aucun token consommé.
        Prix conseillé : entre le bas de la fourchette et la médiane, pour vendre en une à deux semaines. Les prix trop élevés sont cochés.</p></div>
      <div class="row"><button class="btn" id="rv-stop">Arrêter</button><button class="btn primary" id="rv-apply" disabled>Appliquer les prix cochés</button></div></div>
    <p id="rv-progress" class="small" style="margin:10px 0"></p>
    <div class="table-wrap"><table><thead><tr><th><input type="checkbox" id="rv-all" aria-label="Tout cocher"/></th><th></th><th>Annonce</th><th class="num">Prix actuel</th>
      <th>Ventes réelles</th><th></th><th>Nouveau prix</th></tr></thead><tbody id="rv-body"></tbody></table></div></section>`;
  box.scrollIntoView({ behavior: "smooth", block: "start" });
  const body = $("#rv-body", box);
  const progress = $("#rv-progress", box);
  const counts = () => {
    const by = (v) => st.rows.filter((r) => r.verdict === v).length;
    progress.textContent = `${st.rows.length} / ${items.length} annonces analysées · ${by("high")} trop chères · ${by("ok")} dans le marché · ${by("low")} basses · ${by("few")} sans assez de ventes${st.stop || st.rows.length === items.length ? "" : "…"}`;
    $("#rv-apply", box).disabled = !$$(".rv-sel:checked", box).length;
  };
  $("#rv-stop", box).onclick = (e) => {
    st.stop = true;
    e.target.disabled = true;
    counts();
  };
  $("#rv-all", box).onchange = (e) => {
    $$(".rv-sel", box).forEach((c) => (c.checked = e.target.checked));
    counts();
  };
  $("#rv-apply", box).onclick = async (e) => {
    const list = $$("tr[data-rv]", box)
      .filter((tr) => $(".rv-sel", tr).checked)
      .map((tr) => ({ id: tr.dataset.rv, price: Number($(".rv-price", tr).value) }))
      .filter((x) => x.price > 0);
    if (!list.length) return toast("Cochez au moins une annonce.");
    if (!confirm(`Changer le prix de ${list.length} annonce${list.length > 1 ? "s" : ""} sur Vinted ?`)) return;
    st.stop = true;
    await busy(e.target, async () => {
      const res = await bg("setPrices", list);
      const bad = res.filter((r) => !r.ok);
      if (bad.length) throw new Error(`${res.length - bad.length} prix changés, ${bad.length} échec${bad.length > 1 ? "s" : ""} : ${bad[0].error}`);
    }, "Prix mis à jour sur Vinted.");
    done();
  };

  for (const it of items) {
    if (st.stop) break;
    let a;
    try {
      a = await bg("priceAdvice", it.id);
    } catch (err) {
      a = { id: String(it.id), current: Number(it.price?.amount ?? it.price ?? 0), verdict: "error", n: 0, error: err.message };
    }
    st.rows.push(a);
    const [label, tone] = VERDICT[a.verdict] || VERDICT.few;
    const photo = coverPhoto(it);
    const tr = document.createElement("tr");
    tr.dataset.rv = a.id;
    tr.innerHTML = `<td><input type="checkbox" class="rv-sel" ${a.verdict === "high" ? "checked" : ""} ${a.suggested ? "" : "disabled"} aria-label="Changer ce prix"/></td>
      <td>${photo ? `<img class="thumb" src="${esc(photo)}" alt="" loading="lazy" referrerpolicy="no-referrer"/>` : `<span class="thumb"></span>`}</td>
      <td><a class="title" href="${esc(it.url || "")}" target="_blank">${esc(it.title)}</a><div class="muted small">${esc([it.brand_title, it.size_title].filter(Boolean).join(", "))}</div></td>
      <td class="num money">${eur(a.current)}</td>
      <td class="small">${a.error ? esc(a.error) : a.n ? `${a.n} vendus : ${eur(a.low)} à ${eur(a.high)}, médiane ${eur(a.median)}` : "Aucune vente trouvée"}
        ${a.examples?.length ? `<details><summary class="muted">Exemples</summary>${a.examples.map((x) => `<div>${eur(x.price)} · ${esc(x.title)}${x.size ? ` · ${esc(x.size)}` : ""}</div>`).join("")}</details>` : ""}</td>
      <td><span class="chip ${tone}">${label}</span></td>
      <td><div class="unit"><input type="number" step="1" min="1" class="rv-price" style="width:80px" value="${a.suggested ?? ""}" ${a.suggested ? "" : "disabled"} aria-label="Nouveau prix"/><span>€</span></div></td>`;
    $(".rv-sel", tr).onchange = counts;
    $(".rv-price", tr).oninput = () => {
      $(".rv-sel", tr).checked = true;
      counts();
    };
    body.append(tr);
    counts();
    if (!st.stop) await new Promise((r) => setTimeout(r, 1200 + Math.random() * 1200));
  }
  st.stop = true;
  $("#rv-stop", box).disabled = true;
  counts();
}

// ---------------- Automatisations ----------------

// Ligne de formulaire : libellé et aide à gauche, champ à droite. data-path = "section.cle".
function num(path, label, help = "", unit = "", extra = "") {
  return `<div class="form-row"><label class="label" for="f-${path}">${label}${help ? `<span class="help">${help}</span>` : ""}</label>
    <div class="unit"><input id="f-${path}" data-path="${path}" type="number" ${extra}/>${unit ? `<span>${unit}</span>` : ""}</div></div>`;
}
function text(path, label, help = "") {
  return `<div class="form-row"><label class="label" for="f-${path}">${label}${help ? `<span class="help">${help}</span>` : ""}</label>
    <input id="f-${path}" data-path="${path}" type="text"/></div>`;
}
function sw(path, label, help = "") {
  return `<div class="form-row"><span class="label">${label}${help ? `<span class="help">${help}</span>` : ""}</span>
    <div>${toggle(`data-path="${path}" aria-label="${esc(label)}"`, false)}</div></div>`;
}
function area(path, label, help = "") {
  return `<div class="form-row stack"><label class="label" for="f-${path}">${label}${help ? `<span class="help">${help}</span>` : ""}</label>
    <textarea id="f-${path}" data-path="${path}"></textarea></div>`;
}
function robot(key, title, desc, body) {
  return `<section class="panel robot" data-robot="${key}"><div class="robot-head"><div><h2>${title}</h2><p>${desc}</p></div>
    ${toggle(`data-path="${key}.enabled" aria-label="Activer : ${esc(title)}"`, false)}</div><div class="form">${body}</div></section>`;
}

const getPath = (obj, path) => path.split(".").reduce((o, k) => o?.[k], obj);
function setPath(obj, path, v) {
  const keys = path.split(".");
  const last = keys.pop();
  keys.reduce((o, k) => o[k], obj)[last] = v;
}

const VARS_HELP = "Variables : {prenom}, {pseudo}, {article}, {prix}, {prix_offre}, {reduction}. Écrivez {Bonjour|Salut} pour varier au hasard.";
const pct = (a, b) => (b ? `${Math.round((a / b) * 100)} %` : "—");

// Rythme prudent : limites appliquées à tous les réglages (un réglage plus rapide est ramené à la limite).
function cautionNotice(c) {
  if (!c) return "";
  const L = c.limits;
  const until = new Date(c.until).toLocaleDateString("fr-FR", { day: "numeric", month: "long" });
  const rows = [
    ["Pause entre deux actions", `${L.settings.delayMin.min} à ${L.settings.delayMax.min} s au moins`],
    ["Publication", `une toutes les ${L.publish.intervalMinutes.min} min au moins, ${L.publish.maxPerDay.max} par jour au plus`],
    ["Republication", `après ${L.repost.intervalHours.min / 24} jours en ligne, ${L.repost.perRun.max} par passage, un passage toutes les ${L.repost.runEveryMinutes.min / 60} h, ${L.repost.queueMinutes.min} min entre deux en file`],
    ["Messages aux favoris", `${L.favourites.delayMinutes.min} min après le favori, ${L.favourites.maxPerDay.max} par jour au plus`],
    ["Négociation", `${L.negotiation.maxPerDay.max} par jour au plus`],
    ["Baisse de prix", `annonce de ${L.priceDrop.minAgeDays.min} jours au moins, tous les ${L.priceDrop.everyDays.min} jours, ${L.priceDrop.percent.max} % au plus, jamais sous ${L.priceDrop.minPercentOfOriginal.min} % du prix de départ`],
    ["Demande d'évaluation", `${L.postSale.reviewDelayDays.min} jours après la vente`],
  ];
  const untilTxt = c.boosted ? new Date(c.until).toLocaleString("fr-FR", { weekday: "long", hour: "2-digit", minute: "2-digit" }) : until;
  rows.push(["Toutes les mises en ligne", "dans la plage horaire de la file de publication (9 h-21 h conseillé, réglable dans « Créer des annonces ») ; 3 annonces par heure au plus ; une republication toutes les 2 h, 12 par jour au plus"]);
  return `<section class="panel pad section"><div class="row" style="justify-content:space-between;gap:8px;flex-wrap:wrap">
    <h2 style="margin:0">${c.phase === "warmup" ? `Rythme très prudent jusqu'${c.boosted ? "à " : "au "}${untilTxt}` : "Rythme prudent"}</h2>
    ${c.boosted ? `<button class="btn small" data-boost="off">Revenir au rythme normal</button>` : `<button class="btn small" data-boost="on" title="En cas de vérifications Vinted répétées">Rythme très prudent 48 h</button>`}</div>
    <p class="muted small" style="margin:4px 0 10px">${c.boosted ? "Vérifications Vinted répétées (ou choix manuel) : 48 h au ralenti, puis retour automatique au rythme normal." : c.phase === "warmup" ? "Pendant 7 jours, toutes les automatisations tournent au ralenti, puis passent au rythme prudent durable." : "Limites durables pour éviter les vérifications anti-robot de Vinted."} Un réglage plus lent ci-dessous est respecté ; un réglage plus rapide est ramené à ces limites.</p>
    <table class="small"><tbody>${rows.map(([k, v]) => `<tr><td style="padding:3px 16px 3px 0;white-space:nowrap"><b>${k}</b></td><td style="padding:3px 0">${v}</td></tr>`).join("")}</tbody></table></section>`;
}

async function automationsView(root, s) {
  const [cfg, ab, settings] = await Promise.all([bg("getConfig"), bg("getData", "abStats", { variants: {} }), bg("getSettings")]);
  const abRows = Object.entries(ab.variants || {});

  root.innerHTML = `<div class="page-head"><div><h1>Automatisations</h1>
      <p class="lede" style="margin:0">Réglages de ${esc(s.account.login)}. Chaque compte a les siens.</p></div>
      <button class="btn primary" id="save">Enregistrer</button></div>
    <p class="notice">${s.account.mode === "cloud"
      ? "Ce compte tourne sur le serveur cloud, avec une pause aléatoire entre chaque action."
      : "Les actions partent de votre navigateur, avec une pause aléatoire entre chacune. Laissez Chrome ouvert pour qu'elles tournent."}</p>
    <div id="caution">${cautionNotice(cfg.caution)}</div>

    ${robot("repost", "Republication automatique", "Recrée les annonces qui n'intéressent personne (aucun favori, aucune conversation, quel que soit le nombre de vues) puis supprime l'ancienne, pour les remettre en tête des recherches. Les autres ne sont jamais touchées.",
      num("repost.intervalHours", "Republier après", "Âge minimum d'une annonce avant de la republier.", "heures") +
      num("repost.perRun", "Annonces par passage", "", "annonces") +
      num("repost.runEveryMinutes", "Un passage toutes les", "", "minutes") +
      num("repost.queueMinutes", "Délai entre deux republications", "En moyenne, varié au hasard. Vaut aussi pour les annonces cochées puis « Republier ».", "minutes", 'min="5"') +
      sw("repost.foldedFirst", "Photo pliée en premier", "Hauts (pull, t-shirt, veste… pas les blousons ni manteaux) : la photo pliée passe en premier. Jeans et pantalons : la photo à plat avec une jambe repliée. À la republication (petite analyse des miniatures par l'IA, très peu de tokens).") +
      sw("repost.rewrite", "Réécrire l'annonce avec l'IA", "Nouveau titre et nouvelle description à chaque republication, avec les mêmes informations (taille, état, défauts), dans le style de vos profils modèles. S'applique aussi au bouton « Republier ». Sans clé API, l'annonce est republiée telle quelle."))}

    ${robot("favourites", "Messages aux favoris", "Écrit aux membres qui ajoutent un article en favori, avec une offre si vous le souhaitez.",
      num("favourites.delayMinutes", "Attendre avant d'écrire", "Laisse le temps à l'acheteur de continuer sa visite.", "minutes") +
      sw("favourites.sendOffer", "Joindre une offre de prix") +
      num("favourites.discountPercent", "Réduction proposée", "", "%") +
      num("favourites.minPrice", "Ne jamais proposer moins de", "", "€", 'step="0.5"') +
      num("favourites.minItemPrice", "Seulement pour les articles à partir de", "", "€", 'step="0.5"') +
      num("favourites.maxPerDay", "Maximum par jour", "Au-delà, Vinted peut limiter le compte.", "messages") +
      area("favourites.variants.0.text", "Message A", VARS_HELP) +
      sw("favourites.abTest", "Tester un second message", "Les deux messages sont envoyés en alternance pour comparer leurs résultats.") +
      area("favourites.variants.1.text", "Message B") +
      `<div class="form-row stack"><span class="label">Résultats des messages</span>
        ${abRows.length ? `<table><thead><tr><th>Message</th><th class="num">Envoyés</th><th class="num">Réponses</th><th class="num">Ventes</th><th class="num">Taux de vente</th></tr></thead><tbody>${abRows
          .map(([v, x]) => `<tr><td>Message ${esc(v)}</td><td class="num">${x.sent}</td><td class="num">${x.replied} (${pct(x.replied, x.sent)})</td><td class="num">${x.sold}</td><td class="num">${pct(x.sold, x.sent)}</td></tr>`)
          .join("")}</tbody></table>` : `<span class="muted">Les résultats apparaîtront après les premiers envois.</span>`}</div>`)}

    ${robot("autoReply", "Réponses automatiques", "Quand le dernier message d'un acheteur contient un mot-clé, la réponse associée part toute seule.",
      `<div class="form-row stack"><div id="rules"></div><div><button class="btn small" id="addrule">Ajouter une règle</button></div></div>`)}

    ${robot("negotiation", "Négociation par IA", `Claude répond aux acheteurs et fait des contre-offres en suivant vos paliers. Le prix plancher est vérifié par Navette, jamais laissé à la seule IA.${settings.anthropicKey ? "" : ` <a href="#settings">Ajoutez d'abord votre clé API.</a>`}`,
      num("negotiation.defaultMinPercent", "Prix plancher par défaut", "En pourcentage du prix affiché. Réglable par article dans Annonces.", "%") +
      `<div class="form-row"><label class="label" for="steps">Paliers de contre-offre<span class="help">En pourcentage du prix affiché, du plus haut au plus bas.</span></label><input id="steps" placeholder="95, 90, 85"/></div>` +
      sw("negotiation.autoAccept", "Accepter les offres au-dessus du plancher") +
      text("negotiation.tone", "Ton des réponses") +
      num("negotiation.maxPerDay", "Maximum par jour", "", "conversations"))}

    ${robot("postSale", "Messages après la vente", "Remerciement, suivi d'expédition et demande d'évaluation, envoyés au bon moment.",
      area("postSale.thanks", "Juste après la vente", "Variables : {prenom}, {article}, {prix}.") +
      area("postSale.shipped", "Quand le colis est expédié") +
      area("postSale.review", "Demande d'évaluation") +
      num("postSale.reviewDelayDays", "Demander l'évaluation après", "", "jours"))}

    ${robot("priceDrop", "Baisse de prix automatique", "Baisse progressivement le prix des annonces qui ne partent pas.",
      num("priceDrop.minAgeDays", "Annonces en ligne depuis au moins", "", "jours") +
      num("priceDrop.everyDays", "Une baisse tous les", "", "jours") +
      num("priceDrop.percent", "Baisse à chaque fois", "", "%") +
      num("priceDrop.minPercentOfOriginal", "Ne pas descendre sous", "En pourcentage du prix de départ.", "%"))}

    ${robot("stock", "Stock automatique", "Après une vente, remet en ligne une annonce identique tant qu'il reste des exemplaires. Les quantités se règlent dans Annonces.",
      sw("labels.autoOrder", "Commander le bordereau à chaque vente"))}`;

  for (const el of $$("[data-path]", root)) {
    const v = getPath(cfg, el.dataset.path);
    if (el.type === "checkbox") el.checked = !!v;
    else el.value = v ?? "";
  }
  $("#steps").value = cfg.negotiation.steps.join(", ");
  const syncOff = () => $$("[data-robot]", root).forEach((r) => r.classList.toggle("off", !$(`[data-path="${r.dataset.robot}.enabled"]`, r).checked));
  syncOff();
  $$('[data-path$=".enabled"]', root).forEach((el) => el.addEventListener("change", syncOff));

  const renderRules = () => {
    $("#rules").innerHTML =
      cfg.autoReply.rules
        .map(
          (r, i) => `<div class="row" style="margin-bottom:8px" data-rule="${i}">
          <input class="kw" style="flex:1" placeholder="dispo, disponible" value="${esc(r.keywords.join(", "))}" aria-label="Mots-clés"/>
          <input class="rep" style="flex:2" placeholder="Réponse envoyée" value="${esc(r.reply)}" aria-label="Réponse"/>
          <button class="btn ghost small del" aria-label="Supprimer la règle">Supprimer</button></div>`,
        )
        .join("") || `<p class="muted" style="margin:0 0 8px">Aucune règle.</p>`;
    $$("[data-rule]", root).forEach((row) => {
      $(".del", row).onclick = () => {
        readRules();
        cfg.autoReply.rules.splice(Number(row.dataset.rule), 1);
        renderRules();
      };
    });
  };
  const readRules = () => {
    cfg.autoReply.rules = $$("[data-rule]", root).map((row) => ({
      keywords: $(".kw", row).value.split(",").map((x) => x.trim()).filter(Boolean),
      reply: $(".rep", row).value,
    }));
  };
  renderRules();
  $("#addrule").onclick = () => {
    readRules();
    cfg.autoReply.rules.push({ keywords: [], reply: "" });
    renderRules();
  };

  // Rythme très prudent 48 h, ou retour au rythme normal : un clic.
  for (const b of $$("[data-boost]", root))
    b.onclick = async (e) => {
      const c = await busy(e.target, () => bg("cautionBoost", b.dataset.boost === "on"), b.dataset.boost === "on" ? "Rythme très prudent pendant 48 h." : "Retour au rythme normal.");
      if (c) automationsView(root, s);
    };
  $("#save").onclick = async (e) => {
    for (const el of $$("[data-path]", root)) {
      const v = el.type === "checkbox" ? el.checked : el.type === "number" ? Number(el.value) : el.value;
      setPath(cfg, el.dataset.path, v);
    }
    cfg.negotiation.steps = $("#steps").value.split(",").map(Number).filter((n) => n > 0 && n < 100).sort((a, b) => b - a);
    readRules();
    cfg.autoReply.rules = cfg.autoReply.rules.filter((r) => r.keywords.length && r.reply);
    await busy(e.target, () => bg("saveConfig", cfg), "Réglages enregistrés.");
    status = await bg("status");
    renderShell();
  };
}

// ---------------- Réglages et comptes ----------------

const DOMAINS = ["fr", "be", "es", "it", "de", "nl", "lu", "at", "pt", "pl", "cz", "lt", "co.uk", "com"];

async function settingsView(root, s) {
  const settings = await bg("getSettings");
  const stateChip = (a) =>
    a.unreachable
      ? `<span class="chip bad">Serveur injoignable</span>`
      : a.status === "expired"
        ? `<span class="chip bad">Session expirée</span>`
        : a.paused
          ? `<span class="chip wait">En pause</span>`
          : `<span class="chip ok">Actif</span>`;
  const where = (a) =>
    a.mode === "cloud"
      ? `Serveur cloud<div class="muted small">${a.proxyHost ? `Proxy ${esc(a.proxyHost)}` : "Sans proxy"}</div>`
      : "Cet ordinateur";
  const cloudReady = !!(settings.cloudUrl && settings.cloudToken);

  root.innerHTML = `${pendingBanner()}<div class="page-head"><div><h1>Réglages et comptes</h1></div>
      <button class="btn primary" id="save">Enregistrer</button></div>

    <section class="section" style="margin-top:18px"><div class="section-head"><div><h2>Comptes</h2>
      <p>Navette garde la session de chaque compte. Pour en ajouter un, ne passez pas par « Se déconnecter » sur Vinted : ça fermerait aussi la session gardée ici.</p></div>
      <button class="btn" id="add">Ajouter un compte</button></div>
      <div class="panel table-wrap"><table><thead><tr><th>Compte</th><th>Où il tourne</th><th>État</th><th class="num">Annonces</th><th></th></tr></thead><tbody>
      ${
        s.accounts
          .map(
            (a) => `<tr data-acc="${a.id}"><td><b>${esc(a.login)}</b><div class="muted small">${esc(a.domain.replace("www.", ""))}</div></td>
            <td>${where(a)}</td><td>${stateChip(a)}</td><td class="num">${a.items}</td>
            <td><div class="row" style="justify-content:flex-end">
              ${a.mode === "cloud" ? `<button class="btn ghost small" data-act="cloud">Proxy et IP</button>` : cloudReady ? `<button class="btn ghost small" data-act="cloud">Envoyer dans le cloud</button>` : ""}
              <button class="btn ghost small" data-act="pause">${a.paused ? "Reprendre" : "Mettre en pause"}</button>
              <button class="btn ghost small" data-act="reconnect">Reconnecter</button>
              <button class="btn ghost small danger" data-act="remove">Retirer</button></div></td></tr>
            <tr data-detail="${a.id}" hidden><td colspan="5" style="background:var(--linen)"><div class="form" style="border-top:0">
              <div class="form-row"><label class="label" for="proxy-${a.id}">Proxy de ce compte
                <span class="help">Format http://utilisateur:motdepasse@hôte:port. Un proxy différent par compte, situé dans son pays. Laissez vide pour passer par l'IP du serveur.</span></label>
                <input id="proxy-${a.id}" class="proxy" placeholder="${a.proxyHost ? `Actuel : ${esc(a.proxyHost)}` : "http://…"}" autocomplete="off"/></div>
              <div class="row" style="padding:12px 0">
                ${
                  a.mode === "cloud"
                    ? `<button class="btn" data-act="setproxy">Changer le proxy</button><button class="btn" data-act="ip">Vérifier l'IP</button><span class="muted small ip"></span>
                       <span class="spacer"></span><button class="btn ghost" data-act="local">Ramener sur cet ordinateur</button>`
                    : `<button class="btn primary" data-act="send">Envoyer dans le cloud</button>
                       <span class="muted small">Ses réglages et ses données partent sur le serveur, qui prend le relais. S'il est connecté dans ce navigateur, il y sera déconnecté.</span>`
                }</div></div></td></tr>`,
          )
          .join("") || `<tr><td colspan="5"><div class="empty"><b>Aucun compte.</b>Ajoutez votre premier compte Vinted.</div></td></tr>`
      }</tbody></table></div></section>

    <section class="section" ${IS_WEB ? "hidden" : ""}><div class="section-head"><div><h2>Serveur cloud</h2>
      <p>Un serveur fait tourner les comptes envoyés dans le cloud 24 h/24, ordinateur éteint, chacun derrière son propre proxy.
        Il s'installe à partir du dossier server/ (voir le README).</p></div></div>
      <div class="form">
        <div class="form-row"><label class="label" for="cloudUrl">Adresse du serveur</label><input id="cloudUrl" placeholder="https://booster.mondomaine.fr"/></div>
        <div class="form-row"><label class="label" for="cloudToken">Jeton d'accès<span class="help">La valeur de CLOUD_TOKEN choisie à l'installation du serveur.</span></label>
          <input id="cloudToken" type="password" autocomplete="off"/></div>
        <div class="form-row"><span class="label">Connexion</span><div class="row"><button class="btn" id="connectcloud">Connecter le serveur</button>
          ${cloudReady ? `<span class="chip ok">Configuré</span>` : ""}</div></div>
      </div></section>

    <section class="section"><h2>Vinted</h2><div class="form" style="margin-top:12px">
      <div class="form-row"><label class="label" for="domain">Site des nouveaux comptes</label><select id="domain">${DOMAINS.map((d) => `<option value="www.vinted.${d}">vinted.${d}</option>`).join("")}</select></div>
      <div class="form-row"><label class="label" for="currency">Devise</label><input id="currency"/></div>
      <div class="form-row"><label class="label" for="delayMin">Pause entre deux actions<span class="help">Durée minimum et maximum, tirée au hasard à chaque action.</span></label>
        <div class="unit"><input id="delayMin" type="number"/><span>à</span><input id="delayMax" type="number"/><span>s</span></div></div>
      <div class="form-row"><label class="label" for="capsolverKey">Clé API CapSolver<span class="help">Résout automatiquement les vérifications anti-robot de Vinted, avec le proxy du compte. À créer sur capsolver.com, puis créditer le compte : environ 1 à 3 millièmes d'euro par vérification.</span></label>
        <input id="capsolverKey" type="password" placeholder="CAP-…" autocomplete="off"/></div>
      <div class="form-row"><span class="label">Résolution automatique des captchas<span class="help">Sans clé ou après un échec, Navette met l'annonce en pause et vous laisse faire la vérification à la main.</span></span>
        <div><label class="row small" style="gap:8px;cursor:pointer"><input id="capsolverEnabled" type="checkbox"/> Activée</label></div></div>
      <div class="form-row"><label class="label" for="skuLabelSize">Étiquettes SKU<span class="help">Format des étiquettes de l'étiqueteuse (Stock, Créer des annonces) : référence, code-barres, marque et taille. Réglez le même format dans les préférences de l'imprimante.</span></label>
        <select id="skuLabelSize">${Object.entries(LABEL_SIZES).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join("")}</select></div>
      <div class="form-row"><label class="label" for="skuLabelsAuto">Impression au dépôt<span class="help">Quand des annonces partent dans la file (ou sont publiées), leurs étiquettes SKU s'impriment aussitôt : la fenêtre d'impression s'ouvre, il suffit de valider.</span></label>
        <div><label class="row small" style="gap:8px;cursor:pointer"><input id="skuLabelsAuto" type="checkbox"/> Activée</label></div></div>
      <div class="form-row"><label class="label" for="photoCacheEnabled">Cache des photos<span class="help">À la republication, les photos déjà envoyées à Vinted pour cette annonce sont réutilisées au lieu d'être renvoyées : quelques dizaines de Ko au lieu de 15 à 20 Mo par annonce sur le proxy. Si Vinted refuse, les photos sont renvoyées normalement. Le journal d'activité (« Cache photo ») montre le taux de réutilisation.</span></label>
        <div><label class="row small" style="gap:8px;cursor:pointer"><input id="photoCacheEnabled" type="checkbox"/> Activé</label></div></div>
    </div></section>

    <section class="section"><h2>Intelligence artificielle</h2><p class="muted" style="margin:2px 0 0">Utilisée pour la négociation et pour rédiger les annonces à partir des photos.</p><div class="form" style="margin-top:12px">
      <div class="form-row"><label class="label" for="anthropicKey">Clé API Anthropic<span class="help">À créer sur console.anthropic.com. Elle reste dans votre navigateur, et sur votre serveur si vous en utilisez un.</span></label>
        <input id="anthropicKey" type="password" placeholder="sk-ant-…" autocomplete="off"/></div>
      <div class="form-row"><label class="label" for="anthropicWorkspace">Espace de travail<span class="help">Seulement si la clé n'est rattachée à aucun espace de travail (message « not scoped to a workspace »). Identifiant visible dans la console, rubrique Workspaces, il commence par wrkspc_.</span></label>
        <input id="anthropicWorkspace" placeholder="wrkspc_…" autocomplete="off"/></div>
      <div class="form-row"><label class="label" for="aiModel">Modèle</label><select id="aiModel">
        <option value="claude-opus-5-5">Claude Opus 5.5, réponses les plus fines</option>
        <option value="claude-sonnet-5-5">Claude Sonnet 5.5, plus rapide</option>
        <option value="claude-haiku-5-5">Claude Haiku 5.5, le moins cher</option></select></div>
      <div class="form-row"><label class="label" for="descStyle">Style des descriptions<span class="help">« Structuré » : lignes taille, mesures, matière, état, détails et hashtags, comme les boutiques qui vendent le plus. « Sobre » : quelques phrases courtes.</span></label>
        <select id="descStyle"><option value="structured">Structuré, avec puces et hashtags</option><option value="sober">Sobre, texte court sans emoji</option></select></div>
      <div class="form-row stack"><label class="label" for="styleProfiles">Profils modèles<span class="help">Liens de profils Vinted qui vendent beaucoup, un par ligne (vinted.fr/member/…). Navette lit leurs annonces les plus aimées et l'IA imite leur façon d'écrire, jamais leur contenu. Rafraîchi tous les 3 jours.</span></label>
        <textarea id="styleProfiles" placeholder="https://www.vinted.fr/member/12345678-boutique"></textarea>
        <div><button class="btn ghost small" id="suggestProfiles" type="button">Proposer des boutiques vintage qui vendent beaucoup</button></div></div>
      <div class="form-row stack"><label class="label" for="styleSamples">Annonces modèles<span class="help">Collez des descriptions qui vendent (les vôtres ou d'autres), séparées par une ligne « --- ». Prioritaires sur les profils. Une première ligne « Titre : … » est facultative.</span></label>
        <textarea id="styleSamples" rows="6" placeholder="Titre : Pull Ralph Lauren col rond bleu marine taille M&#10;Pull Ralph Lauren en maille de coton, le basique preppy par excellence.&#10;📏 Taille : M, taille normalement&#10;…&#10;---&#10;(annonce suivante)"></textarea></div>
      <div class="form-row"><span class="label">Vérifier la clé</span><div><button class="btn" id="testai">Tester la clé</button></div></div>
      <div class="form-row"><label class="label" for="geminiKey">Clé API Google (retouche des photos)<span class="help">Pour l'effet repassé. À créer sur aistudio.google.com, rubrique « Get API key », avec la facturation activée (pas d'offre gratuite pour les images). Environ 3,5 centimes par photo retouchée.</span></label>
        <input id="geminiKey" type="password" placeholder="AIza…" autocomplete="off"/></div>
      <div class="form-row stack"><span class="label">Essayer la retouche<span class="help">Choisissez une photo froissée : Navette montre l'avant et l'après, rien n'est publié.</span></span>
        <div><button class="btn" id="irontest" type="button">Essayer sur une photo</button><input id="ironfile" type="file" accept="image/*" hidden/></div>
        <div id="ironresult" class="row" style="gap:12px;flex-wrap:wrap"></div></div>
      <div class="form-row stack"><label class="label" for="listingFooter">Fin des descriptions rédigées par l'IA<span class="help">Ajoutée telle quelle à la fin de chaque annonce, par exemple vos conditions d'envoi. Laissez vide pour ne rien ajouter.</span></label>
        <textarea id="listingFooter" placeholder="Envoi soigné sous 48 h. Pensez au lot pour économiser les frais de port."></textarea></div>
    </div></section>

    <section class="section"><h2>Factures</h2><div class="form" style="margin-top:12px">
      ${[
        ["name", "Nom ou raison sociale"],
        ["address", "Adresse"],
        ["siret", "SIRET"],
        ["vat", "Numéro de TVA", "Laissez vide si vous n'êtes pas assujetti."],
        ["email", "E-mail"],
        ["invoicePrefix", "Préfixe des numéros", "Exemple : F donne F2026-0001."],
      ]
        .map(([k, l, h]) => `<div class="form-row"><label class="label" for="s-${k}">${l}${h ? `<span class="help">${h}</span>` : ""}</label><input id="s-${k}" data-seller="${k}"/></div>`)
        .join("")}
    </div></section>`;

  for (const k of ["domain", "currency", "delayMin", "delayMax", "capsolverKey", "anthropicKey", "anthropicWorkspace", "aiModel", "descStyle", "styleProfiles", "styleSamples", "listingFooter", "cloudUrl", "cloudToken"]) $(`#${k}`).value = settings[k] ?? "";
  $$("[data-seller]", root).forEach((el) => (el.value = settings.seller[el.dataset.seller] || ""));
  $("#geminiKey").value = settings.geminiKey || "";
  $("#capsolverEnabled").checked = !!settings.capsolverEnabled;
  $("#photoCacheEnabled").checked = !!settings.photoCacheEnabled;
  $("#skuLabelSize").value = settings.skuLabelSize || "50x30";
  $("#skuLabelsAuto").checked = !!settings.skuLabelsAuto;
  bindPending(root);

  const read = () => ({
    ...settings,
    domain: $("#domain").value,
    currency: $("#currency").value || "EUR",
    delayMin: Number($("#delayMin").value) || 4,
    delayMax: Math.max(Number($("#delayMax").value) || 12, Number($("#delayMin").value) || 4),
    anthropicKey: $("#anthropicKey").value.trim(),
    anthropicWorkspace: $("#anthropicWorkspace").value.trim(),
    geminiKey: $("#geminiKey").value.trim(),
    capsolverKey: $("#capsolverKey").value.trim(),
    capsolverEnabled: $("#capsolverEnabled").checked,
    photoCacheEnabled: $("#photoCacheEnabled").checked,
    skuLabelSize: $("#skuLabelSize").value,
    skuLabelsAuto: $("#skuLabelsAuto").checked,
    ironMain: false,
    aiModel: $("#aiModel").value,
    listingFooter: $("#listingFooter").value,
    descStyle: $("#descStyle").value || "structured",
    styleProfiles: $("#styleProfiles").value,
    styleSamples: $("#styleSamples").value,
    cloudUrl: $("#cloudUrl").value.trim().replace(/\/$/, ""),
    cloudToken: $("#cloudToken").value.trim(),
    seller: Object.fromEntries($$("[data-seller]", root).map((el) => [el.dataset.seller, el.value])),
  });
  $("#save").onclick = (e) => busy(e.target, () => bg("saveSettings", read()), "Réglages enregistrés.");
  // Boutiques françaises d'achat-revente vintage avec beaucoup de ventes (relevé de novembre 2026).
  $("#suggestProfiles").onclick = () => {
    const el = $("#styleProfiles");
    const have = el.value.trim();
    const add = [
      "https://www.vinted.fr/member/54740251-french-59-vintage",
      "https://www.vinted.fr/member/156690736-msvintagepicks",
      "https://www.vinted.fr/member/3187503957-vintwearhouse",
      "https://www.vinted.fr/member/27571678-bartiz59",
      "https://www.vinted.fr/member/14496247-floriane-homont",
    ].filter((u) => !have.includes(u.match(/member\/(\d+)/)[1]));
    el.value = [have, ...add].filter(Boolean).join("\n");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    toast("Profils ajoutés : pensez à enregistrer. Navette en utilise 5 au plus.");
  };
  // Essai de l'effet repassé : la photo est réduite à 1600 px puis retouchée, l'avant et l'après s'affichent côte à côte.
  $("#irontest").onclick = () => $("#ironfile").click();
  $("#ironfile").onchange = async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale);
    c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    const before = c.toDataURL("image/jpeg", 0.88);
    const box = $("#ironresult");
    const fig = (src, label) => `<figure style="margin:0;width:min(260px,45%)"><img src="${src}" alt="${label}" style="width:100%;border-radius:8px;display:block"/><figcaption class="muted small" style="margin-top:4px">${label}</figcaption></figure>`;
    box.innerHTML = fig(before, "Avant") + `<p class="muted small">Retouche en cours (10 à 30 secondes)…</p>`;
    const res = await busy($("#irontest"), async () => {
      await bg("saveSettings", read());
      return bg("ironTest", before);
    }, "Retouche terminée.");
    box.innerHTML =
      fig(before, "Avant") +
      (res?.image ? fig(res.image, "Après") + `<p class="muted small" style="flex-basis:100%;word-break:break-all">${esc(res.info || "")}</p>` : `<p class="muted small">La retouche n'a pas abouti.</p>`);
  };
  $("#testai").onclick = (e) =>
    busy(e.target, async () => {
      await bg("saveSettings", read());
      await bg("testAiKey");
    }, "La clé fonctionne.");
  $("#add").onclick = async () => {
    await bg("saveSettings", read());
    startAddAccount();
  };
  $("#connectcloud").onclick = async (e) => {
    const next = read();
    let origin;
    try {
      origin = new URL(next.cloudUrl).origin;
    } catch {
      return toast("L'adresse du serveur n'est pas valide.", 5000, "bad");
    }
    // Navette doit être autorisée à joindre ce serveur (demandé une seule fois).
    const granted = IS_WEB || (await chrome.permissions.request({ origins: [`${origin}/*`] }).catch(() => false));
    if (!granted) return toast("Autorisation refusée : Navette ne pourra pas joindre le serveur.", 6000, "bad");
    const list = await busy(e.target, async () => {
      await bg("saveSettings", next);
      return bg("testCloud");
    }, null);
    if (!list) return;
    toast(`Serveur connecté. ${list.length ? `${list.length} compte(s) y tournent déjà.` : "Vous pouvez y envoyer vos comptes."}`, 5000);
    route();
  };

  for (const tr of $$("tr[data-acc]", root)) {
    const a = s.accounts.find((x) => x.id === tr.dataset.acc);
    const detail = $(`tr[data-detail="${a.id}"]`, root);
    const proxyValue = () => $(".proxy", detail).value.trim();
    $('[data-act="pause"]', tr).onclick = async () => (await bg("setAccountPaused", a.id, !a.paused), route());
    $('[data-act="reconnect"]', tr).onclick = async () => {
      await bg("reconnectAccount", a.id);
      toast(`Connectez-vous à ${a.login} dans l'onglet Vinted ouvert.`, 6000);
      route();
    };
    $('[data-act="remove"]', tr).onclick = async (e) => {
      if (e.target.dataset.confirm !== "1") {
        e.target.dataset.confirm = "1";
        e.target.textContent = "Confirmer le retrait";
        return;
      }
      await bg("removeAccount", a.id);
      toast(`${a.login} a été retiré.`);
      route();
    };
    const cloudBtn = $('[data-act="cloud"]', tr);
    if (cloudBtn) cloudBtn.onclick = () => (detail.hidden = !detail.hidden);
    const on = (act, fn) => {
      const b = $(`[data-act="${act}"]`, detail);
      if (b) b.onclick = (e) => fn(e.target);
    };
    on("send", (b) => busy(b, () => bg("moveToCloud", a.id, proxyValue()), `${a.login} tourne maintenant sur le serveur.`).then(route));
    on("setproxy", (b) => busy(b, () => bg("setProxy", a.id, proxyValue()), proxyValue() ? "Proxy enregistré." : "Proxy retiré.").then(route));
    on("ip", (b) =>
      busy(b, async () => {
        const { ip } = await bg("checkIp", a.id);
        $(".ip", detail).textContent = `Vinted voit ce compte depuis l'IP ${ip}.`;
      }, null),
    );
    on("local", (b) => busy(b, () => bg("moveToLocal", a.id), `${a.login} tourne de nouveau sur cet ordinateur.`).then(route));
  }
}

// ---------------- Diagnostic ----------------

async function diagnosticView(root, s) {
  const uid = s.account?.id;
  const tests = [
    ["Profil", `/users/${uid}`],
    ["Annonces", `/wardrobe/${uid}/items?page=1&per_page=5`],
    ["Notifications", "/web/api/notifications/notifications?page=1&per_page=5"],
    ["Notifications (ancienne route)", "/notifications?page=1&per_page=5"],
    ["Messagerie", "/inbox?page=1&per_page=5"],
    ["Ventes", "/my_orders?type=sold&status=all&page=1&per_page=5"],
    ["Achats", "/my_orders?type=purchased&status=all&page=1&per_page=5"],
  ];
  const errors = await bg("getErrors");
  const manifest = IS_WEB ? { version: "web" } : chrome.runtime.getManifest();

  root.innerHTML = `<div class="page-head"><div><h1>Diagnostic</h1>
      <p class="lede">Navette ${esc(manifest.version)}. Vérifie les adresses de Vinted utilisées${s.account ? ` avec la session de ${esc(s.account.login)}` : ""}, et liste les erreurs techniques.</p></div></div>

    <section><div class="section-head"><div><h2>Erreurs techniques</h2>
      <p>Les erreurs inattendues de Navette. Copiez-les pour les transmettre : elles ne contiennent ni cookie ni mot de passe.</p></div>
      ${errors.length ? `<div class="row"><button class="btn small" id="copy-errors">Copier</button><button class="btn ghost small" id="clear-errors">Effacer</button></div>` : ""}</div>
      <div class="panel log">${
        errors.length
          ? errors
              .map((e) => `<div class="log-row error"><time title="${fmtDate(e.t)}">${relTime(e.t)}</time><span class="who">${esc(e.source)}</span>
                <span class="what">${esc(e.message)}${e.count > 1 ? `<span class="times">${e.count} fois</span>` : ""}</span></div>`)
              .join("")
          : `<div class="empty"><b>Aucune erreur.</b>Tout fonctionne normalement.</div>`
      }</div></section>

    <section class="section"><div class="section-head"><div><h2>Adresses Vinted</h2>
      <p>Si une adresse échoue après une mise à jour de Vinted, elle se corrige dans src/vinted/api.js.</p></div></div>
    ${uid ? `<div class="panel">${tests
      .map(([l, p], i) => `<div class="robots-list" style="display:block"><div><div><div>${l}</div><div class="when">${esc(p)}</div></div>
        <div class="row"><span id="r${i}"></span><button class="btn small" data-t="${i}">Tester</button></div></div></div>`)
      .join("")}
      <div class="bulkbar" style="border-top:1px solid var(--line);border-bottom:0"><input id="path" style="flex:1" placeholder="/items/123456" aria-label="Adresse à tester"/><button class="btn" id="go">Tester cette adresse</button></div>
      <pre id="out" class="out" hidden></pre></div>` : `<div class="panel"><div class="empty"><b>Aucun compte.</b>Ajoutez un compte pour tester les adresses.</div></div>`}</section>`;

  const copy = $("#copy-errors", root);
  if (copy)
    copy.onclick = async () => {
      const text = errors
        .map((e) => `[${new Date(e.t).toISOString()}] ${e.source} (x${e.count || 1}) : ${e.message}${e.stack ? `\n${e.stack}` : ""}`)
        .join("\n\n");
      await navigator.clipboard.writeText(`Navette ${manifest.version}\n\n${text}`);
      toast("Erreurs copiées.");
    };
  const clear = $("#clear-errors", root);
  if (clear) clear.onclick = async () => (await bg("clearErrors"), route());
  if (!uid) return;

  const run = async (path, out) => {
    const pre = $("#out");
    pre.hidden = false;
    try {
      const data = await bg("rawGet", path);
      if (out) out.innerHTML = `<span class="chip ok">Répond</span>`;
      // Les photos (miniatures, URL signées) noient le reste : on n'en garde qu'un résumé.
      const text = JSON.stringify(
        data,
        (k, v) => (k === "photos" && Array.isArray(v) ? `${v.length} photo(s) : ${v.map((p) => p.id).join(", ")}` : k === "thumbnails" ? undefined : v),
        2,
      );
      pre.textContent = text.length > 60000 ? `${text.slice(0, 60000)}
… (réponse coupée à 60 000 caractères)` : text;
      let copy = $("#copy-out");
      if (!copy) {
        copy = Object.assign(document.createElement("button"), { id: "copy-out", className: "btn small", textContent: "Copier la réponse" });
        copy.style.margin = "8px 16px";
        pre.before(copy);
      }
      copy.onclick = async () => {
        await navigator.clipboard.writeText(text);
        toast("Réponse copiée.");
      };
    } catch (e) {
      if (out) out.innerHTML = `<span class="chip bad">Échec</span>`;
      pre.textContent = e.message;
    }
  };
  $$("[data-t]", root).forEach((b) => (b.onclick = () => run(tests[b.dataset.t][1], $(`#r${b.dataset.t}`))));
  $("#go").onclick = () => run($("#path").value.trim());
}
