import { PDFDocument } from "pdf-lib";
import { thermalLabels } from "./label-crop.js";
import { bg, esc, eur, fmtDate, relTime, monthName, toggle, $, $$, toast, busy, download } from "./bg.js";
import { CATEGORIES, occurrences } from "../lib/expenses.js";
import { activityResolver } from "../lib/activities.js";

const empty = (title, text) => `<div class="empty"><b>${title}</b>${text}</div>`;

// ---------------- Messagerie centralisée ----------------

export async function messagingView(root, s) {
  root.innerHTML = `<div class="page-head"><div><h1>Messagerie</h1>
      <p class="lede" style="margin:0">Conversations de ${esc(s.account.login)}.</p></div>
      <button class="btn" id="reload">Actualiser</button></div>
    <div class="panel chat section" style="margin-top:20px"><div class="convs" id="convs"><div class="empty">Chargement…</div></div>
      <div class="thread" id="thread">${empty("Aucune conversation ouverte.", "Choisissez une conversation à gauche.")}</div></div>`;
  $("#reload").onclick = () => messagingView(root, s);

  const convs = await bg("inbox", 3);
  $("#convs").innerHTML =
    convs
      .map(
        (c) => `<button class="conv" data-id="${c.id}">
        <img class="avatar" src="${esc(c.opposite_user?.photo?.url || "")}" alt=""/>
        <div style="min-width:0"><div class="name">${c.unread || c.is_unread ? `<i aria-label="Non lu"></i>` : ""}${esc(c.opposite_user?.login || "Membre")}</div>
        <div class="preview">${esc(c.description || "")}</div></div></button>`,
      )
      .join("") || empty("Aucune conversation.", "Les messages des acheteurs apparaîtront ici.");
  $$(".conv", root).forEach(
    (el) =>
      (el.onclick = () => {
        $$(".conv", root).forEach((x) => x.classList.toggle("active", x === el));
        openThread(el.dataset.id);
      }),
  );
}

async function openThread(id) {
  const box = $("#thread");
  box.innerHTML = `<div class="empty">Chargement…</div>`;
  const { conv, messages } = await bg("conversation", id);
  const tid = conv.transaction?.id;
  box.innerHTML = `
    <div class="thread-head"><h2>${esc(conv.opposite_user?.login || "")}</h2>
      <div class="muted small">${esc(conv.transaction?.item_title || conv.subtitle || "")}</div></div>
    <div class="messages" id="msgs">${messages
      .filter((m) => m.text)
      .map((m) => `<div class="bubble ${m.from}">${esc(m.text)}<time>${fmtDate(m.at)}</time></div>`)
      .join("")}</div>
    <div class="composer">
      <textarea id="reply" placeholder="Votre message" aria-label="Votre message"></textarea>
      <div style="display:flex;flex-direction:column;gap:6px">
        <button class="btn primary" id="send">Envoyer</button>
        ${tid ? `<div class="row" style="flex-wrap:nowrap"><input id="offer" type="number" step="0.5" style="width:78px" placeholder="€" aria-label="Montant de l'offre"/><button class="btn" id="sendoffer">Faire une offre</button></div>` : ""}
      </div></div>`;
  const msgs = $("#msgs");
  msgs.scrollTop = msgs.scrollHeight;
  $("#send").onclick = (e) => {
    const body = $("#reply").value.trim();
    if (!body) return;
    busy(e.target, () => bg("sendMessage", id, body), "Message envoyé.").then(() => openThread(id));
  };
  if (tid)
    $("#sendoffer").onclick = (e) => {
      const p = Number($("#offer").value);
      if (!p) return toast("Indiquez le montant de l'offre.");
      busy(e.target, () => bg("sendOffer", tid, p), "Offre envoyée.").then(() => openThread(id));
    };
}

// ---------------- Templates & publications programmées ----------------

export async function templatesView(root) {
  const [templates, queue, items, backups] = await Promise.all([
    bg("getData", "templates", []),
    bg("getData", "scheduled", []),
    bg("items", false),
    bg("getData", "backups", {}),
  ]);
  const sources = [
    ...templates.filter((t) => t.base).map((t) => [`t:${t.id}`, `Template : ${t.name}`]),
    ...Object.values(backups).map((b) => [`b:${b.id}`, `Sauvegarde : ${b.title}`]),
  ];

  root.innerHTML = `<h1>Templates et programmation</h1>
    <p class="lede">Un template pré-remplit le formulaire « Vendre » de Vinted. Créé à partir d'une de vos annonces, il garde aussi la catégorie,
      la marque, la taille et l'état : on peut alors le programmer.</p>

    <section class="section" style="margin-top:0"><div class="section-head"><h2>Templates</h2>
      <div class="row"><select id="srcitem" style="max-width:320px" aria-label="Annonce source"><option value="">Partir d'une de mes annonces</option>
        ${items.map((i) => `<option value="${i.id}">${esc(i.title)}</option>`).join("")}</select>
        <button class="btn" id="fromitem">Créer</button><button class="btn ghost" id="blank">Template vide</button></div></div>
      <div id="tpls"></div>
      <div class="row" style="margin-top:12px"><button class="btn primary" id="savetpl">Enregistrer les templates</button></div></section>

    <section class="section"><div class="section-head"><div><h2>Programmer une publication</h2>
      <p>L'annonce est publiée à l'heure choisie, tant que Chrome est ouvert à ce moment-là.</p></div></div>
      ${sources.length ? `<div class="form">
        <div class="form-row"><label class="label" for="ssrc">À partir de</label><select id="ssrc">${sources.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join("")}</select></div>
        <div class="form-row"><label class="label" for="sat">Date et heure</label><input id="sat" type="datetime-local"/></div>
        <div class="form-row"><label class="label" for="sphotos">Photos<span class="help">Sans nouvelles photos, celles du modèle sont reprises.</span></label><input id="sphotos" type="file" accept="image/*" multiple/></div>
        <div class="form-row"><label class="label" for="stitle">Titre</label><input id="stitle"/></div>
        <div class="form-row"><label class="label" for="sprice">Prix</label><div class="unit"><input id="sprice" type="number" step="0.5"/><span>€</span></div></div>
        <div class="form-row stack"><label class="label" for="sdesc">Description</label><textarea id="sdesc"></textarea></div>
      </div><div class="row" style="margin-top:12px"><button class="btn primary" id="sched">Programmer la publication</button></div>`
      : `<div class="panel">${empty("Rien à programmer pour l'instant.", "Créez un template à partir d'une annonce, ou sauvegardez vos annonces.")}</div>`}</section>

    <section class="section"><h2 style="margin-bottom:12px">Publications prévues</h2>
      <div class="panel table-wrap"><table><thead><tr><th>Annonce</th><th>Prévue le</th><th>État</th><th></th></tr></thead><tbody>
      ${
        queue
          .slice()
          .reverse()
          .map(
            (p) => `<tr><td><b>${esc(p.title)}</b></td><td>${fmtDate(p.at)}</td>
            <td>${p.status === "done" ? `<span class="chip ok">Publiée</span>` : p.status === "error" ? `<span class="chip bad" title="${esc(p.error)}">Échec</span>` : `<span class="chip wait">Prévue</span>`}</td>
            <td>${p.status === "pending" ? `<button class="btn ghost small danger" data-cancel="${p.id}">Annuler</button>` : ""}</td></tr>`,
          )
          .join("") || `<tr><td colspan="4">${empty("Aucune publication prévue.", "Programmez une annonce ci-dessus.")}</td></tr>`
      }</tbody></table></div></section>`;

  const renderTpls = () => {
    $("#tpls").innerHTML =
      templates
        .map(
          (t, i) => `<div class="panel pad" data-tpl="${i}" style="margin-bottom:12px">
          <div class="row"><input class="name" value="${esc(t.name)}" style="font-weight:650;flex:1" aria-label="Nom du template"/>
            ${t.base ? `<span class="chip ok">Programmable</span>` : ""}<button class="btn ghost small danger del">Supprimer</button></div>
          <div class="form" style="margin-top:12px">
            <div class="form-row"><label class="label">Titre</label><input class="title" value="${esc(t.title)}"/></div>
            <div class="form-row"><label class="label">Prix</label><div class="unit"><input class="price" type="number" step="0.5" value="${esc(t.price)}"/><span>€</span></div></div>
            <div class="form-row"><label class="label">Catégorie<span class="help">Aide-mémoire affiché sur la page « Vendre ».</span></label><input class="cat" value="${esc(t.catalogPath || "")}" placeholder="Femmes, Vêtements, Robes"/></div>
            <div class="form-row stack"><label class="label">Description</label><textarea class="desc">${esc(t.description)}</textarea></div>
          </div></div>`,
        )
        .join("") || `<div class="panel">${empty("Aucun template.", "Partez d'une annonce existante pour garder sa catégorie et sa marque.")}</div>`;
    $$("[data-tpl]", root).forEach((el) => {
      $(".del", el).onclick = () => {
        readTpls();
        templates.splice(Number(el.dataset.tpl), 1);
        renderTpls();
      };
    });
  };
  const readTpls = () =>
    $$("[data-tpl]", root).forEach((el) => {
      Object.assign(templates[Number(el.dataset.tpl)], {
        name: $(".name", el).value,
        title: $(".title", el).value,
        price: Number($(".price", el).value) || "",
        catalogPath: $(".cat", el).value,
        description: $(".desc", el).value,
      });
    });
  renderTpls();

  $("#blank").onclick = () => {
    readTpls();
    templates.push({ id: crypto.randomUUID(), name: "Nouveau template", title: "", description: "", price: "" });
    renderTpls();
  };
  $("#fromitem").onclick = async (e) => {
    const id = $("#srcitem").value;
    if (!id) return toast("Choisissez une annonce.");
    const d = await busy(e.target, () => bg("itemDetails", id), null);
    if (!d) return;
    readTpls();
    templates.push({ id: crypto.randomUUID(), name: d.title, title: d.title, description: d.description, price: Number(d.price?.amount ?? d.price), base: d });
    renderTpls();
  };
  $("#savetpl").onclick = (e) => {
    readTpls();
    busy(e.target, () => bg("setData", "templates", templates), "Templates enregistrés.");
  };

  if (sources.length) {
    const sourceOf = () => {
      const [kind, id] = $("#ssrc").value.split(":");
      return [kind, kind === "t" ? templates.find((t) => t.id === id) : backups[id]];
    };
    const fill = () => {
      const [, src] = sourceOf();
      if (!src) return;
      $("#stitle").value = src.title || src.details?.title || "";
      $("#sdesc").value = src.description ?? src.details?.description ?? "";
      $("#sprice").value = src.price ?? "";
    };
    $("#ssrc").onchange = fill;
    fill();
    $("#sched").onclick = async (e) => {
      const [kind, src] = sourceOf();
      const at = new Date($("#sat").value).getTime();
      if (!at) return toast("Choisissez une date et une heure.");
      const base = kind === "t" ? src.base : src.details;
      let photos = await Promise.all([...$("#sphotos").files].map(fileToDataUrl));
      if (!photos.length) photos = kind === "b" && src.photoData?.length ? src.photoData : (base.photos || []).map((p) => p.full_size_url || p.url);
      if (!photos.length) return toast("Ajoutez au moins une photo.");
      await busy(e.target, () => bg("schedule", { at, title: $("#stitle").value, description: $("#sdesc").value, price: Number($("#sprice").value), base, photos }), "Publication programmée.");
      templatesView(root);
    };
  }
  $$("[data-cancel]", root).forEach(
    (b) =>
      (b.onclick = async () => {
        await bg("setData", "scheduled", queue.filter((p) => p.id !== b.dataset.cancel));
        templatesView(root);
      }),
  );
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// ---------------- Sauvegardes ----------------

export async function backupsView(root) {
  const backups = Object.values(await bg("getData", "backups", {})).sort((a, b) => b.savedAt - a.savedAt);
  root.innerHTML = `<div class="page-head"><div><h1>Sauvegardes</h1>
      <p class="lede" style="margin:0">Le contenu complet et les photos de vos annonces, pour les remettre en ligne à l'identique après une suppression ou une vente.</p></div>
      <div class="row"><button class="btn primary" id="all">Sauvegarder toutes les annonces</button>
      <button class="btn" id="export">Exporter</button>
      <label class="btn">Importer<input id="import" type="file" accept="application/json" hidden/></label></div></div>
    <div class="panel table-wrap section"><table><thead><tr><th></th><th>Annonce</th><th class="num">Prix</th><th>Sauvegardée</th><th></th></tr></thead><tbody>
      ${
        backups
          .map(
            (b) => `<tr><td>${b.photos?.[0] ? `<img class="thumb" src="${esc(b.photos[0])}" alt="" referrerpolicy="no-referrer"/>` : `<span class="thumb"></span>`}</td><td><b>${esc(b.title)}</b></td><td class="num money">${eur(b.price)}</td>
            <td class="small" title="${fmtDate(b.savedAt)}">${relTime(b.savedAt)}</td>
            <td><div class="row" style="justify-content:flex-end"><button class="btn small" data-restore="${b.id}">Remettre en ligne</button>
            <button class="btn ghost small danger" data-del="${b.id}">Supprimer</button></div></td></tr>`,
          )
          .join("") || `<tr><td colspan="5">${empty("Aucune sauvegarde.", "Sauvegardez vos annonces pour pouvoir les remettre en ligne plus tard.")}</td></tr>`
      }</tbody></table></div>`;

  $("#all").onclick = (e) => busy(e.target, () => bg("backupAll"), "Annonces sauvegardées.").then(() => backupsView(root));
  $("#export").onclick = async () => download(`sauvegarde-vinted-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await bg("getData", "backups", {})));
  $("#import").onchange = async (e) => {
    const data = JSON.parse(await e.target.files[0].text());
    const current = await bg("getData", "backups", {});
    await bg("setData", "backups", { ...current, ...data });
    toast(`${Object.keys(data).length} sauvegardes importées.`);
    backupsView(root);
  };
  $$("[data-restore]", root).forEach((b) => (b.onclick = () => busy(b, () => bg("restoreBackup", b.dataset.restore), "Annonce remise en ligne.")));
  $$("[data-del]", root).forEach(
    (b) =>
      (b.onclick = async () => {
        const all = await bg("getData", "backups", {});
        delete all[b.dataset.del];
        await bg("setData", "backups", all);
        backupsView(root);
      }),
  );
}

// ---------------- Ventes & bordereaux ----------------

export async function salesView(root) {
  let orders = await bg("getData", "orders", null);
  if (!orders) orders = await bg("syncOrders");
  const sold = orders.sold;
  const hiddenSold = orders.hiddenSold || [];
  const returned = orders.returned || [];

  root.innerHTML = `<div class="page-head"><div><h1>Ventes et bordereaux</h1>
      <p class="lede" style="margin:0">Sélectionnez les ventes à expédier pour récupérer tous les bordereaux d'un coup.</p></div>
      <button class="btn" id="sync">Synchroniser avec Vinted</button></div>
    <div class="panel section">
      <div class="bulkbar no-print">
        <span class="muted" id="lstatus">Aucune vente sélectionnée</span><span class="spacer"></span>
        <select id="fmt" aria-label="Format"><option value="a4">Un PDF, format A4</option><option value="thermal">Imprimante à étiquettes 10 × 15 (étiquette seule)</option><option value="separate">Un fichier par vente</option></select>
        <button class="btn primary" id="labels">Télécharger les bordereaux</button>
        <button class="btn" id="order">Commander</button>
        <button class="btn" id="packing">Liste de préparation</button>
        <button class="btn ghost" id="hide" title="La vente n'est plus comptée dans le tableau de bord ni dans les finances">Retirer</button>
      </div>
      <div class="table-wrap"><table><thead><tr><th><input type="checkbox" id="all" aria-label="Tout sélectionner"/></th><th></th><th>Article</th><th class="num">Prix</th><th>Date</th><th>Statut Vinted</th></tr></thead><tbody>
      ${
        sold
          .map(
            (o) => `<tr data-tid="${o.tid}"><td><input type="checkbox" class="sel" aria-label="Sélectionner"/></td><td>${o.photo ? `<img class="thumb" src="${esc(o.photo)}" alt="" referrerpolicy="no-referrer"/>` : `<span class="thumb"></span>`}</td>
            <td><b>${esc(o.title)}</b></td><td class="num money">${eur(o.amount)}</td><td class="small">${fmtDate(o.date)}</td><td class="small">${esc(o.status)}</td></tr>`,
          )
          .join("") || `<tr><td colspan="6">${empty("Aucune vente pour l'instant.", "Vos ventes apparaîtront ici après la synchronisation.")}</td></tr>`
      }</tbody></table></div></div>
    ${
      hiddenSold.length
        ? `<div class="section no-print"><button class="link-btn" id="show-hidden">${hiddenSold.length} vente${hiddenSold.length > 1 ? "s" : ""} retirée${hiddenSold.length > 1 ? "s" : ""} du tableau de bord</button>
      <div class="panel table-wrap" id="hidden-list" hidden style="margin-top:10px"><table><tbody>
      ${hiddenSold
        .map((o) => `<tr data-hidden="${o.tid}"><td><b>${esc(o.title)}</b></td><td class="num money">${eur(o.amount)}</td><td class="small">${fmtDate(o.date)}</td><td class="num"><button class="btn small restore">Remettre</button></td></tr>`)
        .join("")}</tbody></table></div></div>`
        : ""
    }
    ${
      returned.length
        ? `<div class="section no-print"><button class="link-btn" id="show-returned">${returned.length} retour${returned.length > 1 ? "s" : ""} ou annulation${returned.length > 1 ? "s" : ""}, non compté${returned.length > 1 ? "s" : ""} dans les finances</button>
      <div class="panel table-wrap" id="returned-list" hidden style="margin-top:10px"><table><tbody>
      ${returned.map((o) => `<tr><td><b>${esc(o.title)}</b></td><td class="num money">${eur(o.amount)}</td><td class="small">${fmtDate(o.date)}</td><td class="small">${esc(o.status)}</td></tr>`).join("")}</tbody></table></div></div>`
        : ""
    }
    <div id="print" class="panel pad section" hidden></div>`;
  const showRet = root.querySelector("#show-returned");
  if (showRet) showRet.onclick = () => (root.querySelector("#returned-list").hidden = !root.querySelector("#returned-list").hidden);

  const selected = () => $$("tr[data-tid]", root).filter((tr) => $(".sel", tr).checked).map((tr) => sold.find((o) => o.tid === tr.dataset.tid));
  const status = (t) => ($("#lstatus").textContent = t);
  const updateCount = () => {
    const n = selected().length;
    status(n ? `${n} vente${n > 1 ? "s" : ""} sélectionnée${n > 1 ? "s" : ""}` : "Aucune vente sélectionnée");
  };
  $("#all").onchange = (e) => {
    $$(".sel", root).forEach((c) => (c.checked = e.target.checked));
    updateCount();
  };
  $$(".sel", root).forEach((c) => (c.onchange = updateCount));
  $("#sync").onclick = (e) => busy(e.target, () => bg("syncOrders"), "Ventes synchronisées.").then(() => salesView(root));

  $("#labels").onclick = async (e) => {
    const list = selected();
    if (!list.length) return toast("Sélectionnez au moins une vente.");
    const fmt = $("#fmt").value;
    // Les PDF que le navigateur doit aller chercher lui-même (compte connecté ici) sont hébergés chez Vinted
    // ou le transporteur : on demande l'accès une fois. Pour un compte dans le cloud, c'est le serveur qui les télécharge.
    const granted = !globalThis.chrome?.permissions || (await chrome.permissions.request({ origins: ["https://*/*"] }).catch(() => false));
    const btn = e.target;
    btn.disabled = true;
    const files = [];
    const failed = [];
    for (const [i, o] of list.entries()) {
      status(`Bordereau ${i + 1} sur ${list.length}…`);
      try {
        const { url, data } = await bg("labelPdf", o.tid);
        let bytes = data ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : null;
        if (!bytes && fmt !== "separate" && granted) bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
        files.push({ o, url, bytes });
      } catch (err) {
        failed.push(`${o.title} : ${err.message}`);
      }
    }
    try {
      const name = (o) => `bordereau-${safe(o.title)}-${o.tid}.pdf`;
      if (fmt === "separate" || files.some((f) => !f.bytes)) {
        for (const f of files) {
          if (f.bytes) download(name(f.o), new Blob([f.bytes], { type: "application/pdf" }));
          else if (globalThis.chrome?.downloads) chrome.downloads.download({ url: f.url, filename: `bordereaux/${name(f.o)}` });
          else window.open(f.url, "_blank", "noopener");
        }
      } else if (files.length && fmt === "thermal") {
        // Imprimante thermique : seul le cadre de l'étiquette est gardé, agrandi sur une page 10 × 15 cm.
        status("Découpe des étiquettes…");
        const { pdf, cropped, whole } = await thermalLabels(files.map((f) => f.bytes));
        download(`etiquettes-${new Date().toISOString().slice(0, 10)}.pdf`, new Blob([pdf], { type: "application/pdf" }));
        if (whole) failed.push(`${whole} bordereau${whole > 1 ? "x" : ""} sans cadre d'étiquette repérable : page entière réduite.`);
        else if (!cropped) failed.push("Aucune étiquette repérée.");
      } else if (files.length) {
        const merged = await mergeLabels(files.map((f) => f.bytes), false);
        download(`bordereaux-${new Date().toISOString().slice(0, 10)}.pdf`, new Blob([merged], { type: "application/pdf" }));
      }
    } catch (err) {
      failed.push(`Assemblage du PDF impossible : ${err.message}`);
    }
    btn.disabled = false;
    status(`${files.length} bordereau${files.length > 1 ? "x" : ""} téléchargé${files.length > 1 ? "s" : ""}${failed.length ? `, ${failed.length} en échec` : ""}.`);
    if (failed.length) toast(failed.join("\n"), 12000, "bad");
  };

  // Ventes sans rapport avec l'activité (vente personnelle, par exemple) : retirées des chiffres, pas de Vinted.
  $("#hide").onclick = async () => {
    const list = selected();
    if (!list.length) return toast("Sélectionnez au moins une vente.");
    await bg("hideSales", list.map((o) => o.tid), true);
    toast(`${list.length} vente${list.length > 1 ? "s" : ""} retirée${list.length > 1 ? "s" : ""} du tableau de bord et des finances.`);
    salesView(root);
  };
  if ($("#show-hidden")) $("#show-hidden").onclick = () => ($("#hidden-list").hidden = !$("#hidden-list").hidden);
  $$("[data-hidden] .restore", root).forEach(
    (b) =>
      (b.onclick = async () => {
        await bg("hideSales", [b.closest("tr").dataset.hidden], false);
        toast("Vente remise dans le tableau de bord.");
        salesView(root);
      }),
  );

  $("#order").onclick = async (e) => {
    const list = selected();
    if (!list.length) return toast("Sélectionnez au moins une vente.");
    await busy(e.target, async () => {
      for (const o of list) await bg("orderLabel", o.tid);
    }, "Bordereaux commandés.");
  };

  // Aide à l'emballage : fiche imprimable des articles à préparer.
  $("#packing").onclick = () => {
    const list = selected();
    if (!list.length) return toast("Sélectionnez au moins une vente.");
    const p = $("#print");
    p.hidden = false;
    p.innerHTML = `<h2>Colis à préparer le ${new Date().toLocaleDateString("fr-FR", { day: "numeric", month: "long" })}</h2>
      <table style="margin-top:12px"><thead><tr><th>Fait</th><th></th><th>Article</th><th>Commande</th></tr></thead><tbody>
      ${list.map((o) => `<tr><td>☐</td><td>${o.photo ? `<img class="thumb" src="${esc(o.photo)}" alt="" referrerpolicy="no-referrer"/>` : `<span class="thumb"></span>`}</td><td>${esc(o.title)}</td><td class="small">${o.tid}</td></tr>`).join("")}
      </tbody></table>
      <p class="muted small">Protégez l'article, collez le bordereau bien à plat et gardez la preuve de dépôt.</p>`;
    window.print();
  };
}

const safe = (s) => String(s).replace(/[^\w\-]+/g, "_").slice(0, 40);

// Fusionne les PDF ; en mode thermique chaque page est mise à l'échelle sur 10×15 cm (283×425 pt).
async function mergeLabels(files, thermal) {
  const out = await PDFDocument.create();
  for (const bytes of files) {
    const src = await PDFDocument.load(bytes);
    if (!thermal) {
      const pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach((p) => out.addPage(p));
      continue;
    }
    const embedded = await out.embedPdf(src, src.getPageIndices());
    for (const ep of embedded) {
      const W = 283.46, H = 425.2;
      const landscape = ep.width > ep.height;
      const page = out.addPage([W, H]);
      const scale = landscape ? Math.min(H / ep.width, W / ep.height) : Math.min(W / ep.width, H / ep.height);
      const w = ep.width * scale, h = ep.height * scale;
      if (landscape) page.drawPage(ep, { x: (W + h) / 2, y: (H - w) / 2, width: w, height: h, rotate: { type: "degrees", angle: 90 } });
      else page.drawPage(ep, { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h });
    }
  }
  return out.save();
}

// ---------------- Finances ----------------

// Mêmes teintures que les boutiques : une couleur par catégorie de frais.
const CAT_COLORS = ["#3d4fb8", "#c28a00", "#2a8a78", "#8e3f8f", "#3b7dd8", "#6b7a2a", "#7d8588"];
const catLabel = Object.fromEntries(CATEGORIES);
const catColor = Object.fromEntries(CATEGORIES.map(([k], i) => [k, CAT_COLORS[i]]));
// Une catégorie disparue (ancienne version) est rangée dans « Autre ».
const catOf = (e) => (catLabel[e.category] ? e.category : "other");
const ym = (d = new Date()) => d.toISOString().slice(0, 7);
let financeTab = "sales";
let financeActivity = "all";

const activityOptions = (acts, selected) => acts.list.map((a) => `<option value="${a.id}" ${a.id === selected ? "selected" : ""}>${esc(a.name)}</option>`).join("");

export async function financeView(root) {
  let orders = await bg("getData", "orders", null);
  if (!orders) orders = await bg("syncOrders");
  const [costs, settings, invoices, expenses, acts, itemMeta] = await Promise.all([
    bg("getData", "costs", {}),
    bg("getSettings"),
    bg("getData", "invoices", {}),
    bg("getExpenses"),
    bg("getActivities"),
    bg("getData", "itemMeta", {}),
  ]);
  if (financeActivity !== "all" && !acts.list.some((a) => a.id === financeActivity)) financeActivity = "all";
  const actName = Object.fromEntries(acts.list.map((a) => [a.id, a.name]));
  const resolve = activityResolver(acts, costs, itemMeta);
  const year = new Date().getFullYear();
  const today = new Date().toISOString().slice(0, 10);

  root.innerHTML = `<div class="page-head"><div><h1>Finances</h1>
      <p class="lede">Ventes, coût des articles et frais, séparés par activité : ce qui relève du personnel et ce qui relève du professionnel.</p></div>
    <div class="row">
      <select id="activity" aria-label="Activité"><option value="all">Toutes les activités</option>${activityOptions(acts, financeActivity)}</select>
      <select id="period" aria-label="Période"><option value="month">${monthName()}</option><option value="year" selected>${year}</option><option value="all">Depuis le début</option></select>
      <button class="btn" id="sync">Synchroniser</button></div></div>
    <p class="headline-figures" id="headline"></p>
    <div class="figures" id="figures"></div>
    <div class="panel table-wrap" id="by-activity" style="margin-top:12px"></div>

    <section class="section"><h2 style="margin-bottom:12px">Douze derniers mois</h2>
      <div class="panel"><div class="chart" id="chart"></div>
      <div class="legend"><span><i style="background:var(--ink)"></i>Ventes</span><span><i style="background:var(--text-3)"></i>Articles et frais</span><span><i style="background:var(--thread)"></i>Bénéfice net</span></div></div></section>

    <section class="section">
      <div class="tabs" role="tablist" aria-label="Détail">
        <button role="tab" data-tab="sales">Ventes <span id="n-sales"></span></button>
        <button role="tab" data-tab="expenses">Frais <span id="n-expenses"></span></button>
        <button role="tab" data-tab="activities">Activités <span>${acts.list.length}</span></button>
      </div>
      <div id="tab-sales" role="tabpanel">
        <div class="section-head"><p>Chaque vente prend l'activité de son annonce ; vous pouvez la changer ici. Indiquez ce que l'article vous a coûté et les frais propres à la vente (emballage, envoi).</p>
          <button class="btn small" id="csv-sales">Exporter en CSV</button></div>
        <div class="panel table-wrap"><table><thead><tr><th>Date</th><th>Article</th><th>Activité</th><th class="num">Vendu</th><th class="num">Coût d'achat</th><th class="num">Frais de la vente</th><th class="num">Marge</th><th></th></tr></thead>
        <tbody id="rows"></tbody></table></div>
      </div>
      <div id="tab-expenses" role="tabpanel">
        <div class="section-head"><p>Les frais qui ne dépendent pas d'une vente. Un frais mensuel est compté chaque mois jusqu'à ce que vous l'arrêtiez.</p>
          <button class="btn small" id="csv-expenses">Exporter en CSV</button></div>
        <div class="panel breakdown" id="breakdown"></div>
        <form class="panel add-expense" id="add-expense">
          <input type="date" name="date" value="${today}" aria-label="Date" required/>
          <input name="label" placeholder="Libellé, ex. : sachets d'envoi" aria-label="Libellé" required/>
          <select name="category" aria-label="Catégorie">${CATEGORIES.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select>
          <select name="activity" aria-label="Activité">${activityOptions(acts, financeActivity === "all" ? acts.default : financeActivity)}</select>
          <div class="unit"><input name="amount" type="number" step="0.01" min="0.01" placeholder="0,00" aria-label="Montant" required/><span>€</span></div>
          ${toggle(`name="monthly"`, false, "Tous les mois")}
          <button class="btn primary">Ajouter</button>
        </form>
        <div class="panel table-wrap"><table><thead><tr><th>Date</th><th>Libellé</th><th>Catégorie</th><th>Activité</th><th class="num">Montant</th><th></th></tr></thead>
        <tbody id="expense-rows"></tbody></table></div>
      </div>
      <div id="tab-activities" role="tabpanel">
        <div class="section-head"><p>Créez une activité par usage : ventes personnelles, activité professionnelle, association… L'activité par défaut s'applique à tout ce qui n'a pas été rattaché.</p></div>
        <div class="panel table-wrap"><table><thead><tr><th>Nom</th><th>Par défaut</th><th class="num">Annonces</th><th></th></tr></thead><tbody id="activity-rows"></tbody></table></div>
        <form class="row" id="add-activity" style="margin-top:12px"><input name="name" placeholder="Nouvelle activité, ex. : Association" aria-label="Nom de l'activité" style="width:280px" required/><button class="btn">Ajouter l'activité</button></form>
      </div>
    </section>`;

  const costOf = (o) => {
    const c = costs[o.tid] || {};
    return (Number(c.cost) || 0) + (Number(c.extra) || 0);
  };
  const periodLabel = () => ({ month: `En ${monthName()}`, year: `En ${year}`, all: "Depuis le début" })[$("#period").value];
  const range = () => {
    const p = $("#period").value;
    if (p === "month") return [ym(), ym()];
    if (p === "year") return [`${year}-01`, ym()];
    const firsts = [...orders.sold.map((o) => (o.date || "").slice(0, 7)), ...expenses.map((e) => e.date.slice(0, 7))].filter(Boolean).sort();
    return [firsts[0] || ym(), ym()];
  };
  const inRange = (d, [from, to]) => {
    const m = (d || "").slice(0, 7);
    return m >= from && m <= to;
  };
  const inActivity = (id) => financeActivity === "all" || id === financeActivity;
  const salesIn = (r) => orders.sold.filter((o) => inRange(o.date, r) && inActivity(resolve.sale(o)));
  const expensesIn = (r) => occurrences(expenses, ...r).filter((e) => inActivity(resolve.expense(e)));
  const totals = (sold, occ) => {
    const ca = sum(sold.map((o) => o.amount));
    const goods = sum(sold.map(costOf));
    const fees = sum(occ.map((e) => e.amount));
    return { ca, goods, fees, net: ca - goods - fees };
  };

  const setTab = (tab) => {
    financeTab = tab;
    $$("[data-tab]", root).forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
    for (const t of ["sales", "expenses", "activities"]) $(`#tab-${t}`).hidden = t !== tab;
  };
  $$("[data-tab]", root).forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
  setTab(financeTab);

  const render = () => {
    const r = range();
    const sold = salesIn(r);
    const occ = expensesIn(r);
    const t = totals(sold, occ);
    const scope = financeActivity === "all" ? "" : ` en ${esc(actName[financeActivity]).toLowerCase()}`;

    $("#headline").innerHTML = `${periodLabel()}${scope}, il vous reste <b>${eur(t.net)}</b> sur ${eur(t.ca)} de ventes.`;
    $("#figures").innerHTML = [
      ["Ventes", eur(t.ca), `${sold.length} ventes`],
      ["Coût des articles", eur(t.goods), ""],
      ["Frais", eur(t.fees), `${occ.length} lignes`],
      ["Bénéfice net", eur(t.net), "", t.net < 0],
      ["Marge nette", t.ca ? `${Math.round((t.net / t.ca) * 100)} %` : "—", ""],
    ]
      .map(([l, v, sub, neg]) => `<div><div class="l">${l}</div><div class="v ${neg ? "neg" : ""}">${v}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>`)
      .join("");

    // Toutes activités : une ligne par activité pour voir d'un coup d'œil la part de chacune.
    const byAct = $("#by-activity");
    byAct.hidden = financeActivity !== "all" || acts.list.length < 2;
    if (!byAct.hidden) {
      const allSold = orders.sold.filter((o) => inRange(o.date, r));
      const allOcc = occurrences(expenses, ...r);
      byAct.innerHTML = `<table><thead><tr><th>Activité</th><th class="num">Ventes</th><th class="num">Chiffre d'affaires</th><th class="num">Articles</th><th class="num">Frais</th><th class="num">Bénéfice net</th></tr></thead><tbody>
        ${acts.list
          .map((a) => {
            const s = allSold.filter((o) => resolve.sale(o) === a.id);
            const x = totals(s, allOcc.filter((e) => resolve.expense(e) === a.id));
            return `<tr><td><button class="link-btn" data-pick="${a.id}">${esc(a.name)}</button></td><td class="num">${s.length}</td><td class="num money">${eur(x.ca)}</td>
              <td class="num">${eur(x.goods)}</td><td class="num">${eur(x.fees)}</td><td class="num money ${x.net < 0 ? "neg" : ""}">${eur(x.net)}</td></tr>`;
          })
          .join("")}</tbody></table>`;
      $$("[data-pick]", byAct).forEach(
        (b) =>
          (b.onclick = () => {
            financeActivity = b.dataset.pick;
            $("#activity").value = financeActivity;
            render();
          }),
      );
    }
    $("#n-sales").textContent = sold.length;
    $("#n-expenses").textContent = occ.length;

    const months = [...Array(12)].map((_, i) => {
      const d = new Date();
      d.setDate(1);
      d.setMonth(d.getMonth() - 11 + i);
      return d;
    });
    const byMonth = months.map((d) => {
      const m = ym(d);
      const x = totals(salesIn([m, m]), expensesIn([m, m]));
      return { d, ca: x.ca, out: x.goods + x.fees, profit: x.net };
    });
    const max = Math.max(1, ...byMonth.flatMap((x) => [x.ca, x.out]));
    $("#chart").innerHTML = byMonth
      .map(
        (x) => `<div class="bar" title="${monthName(x.d)} : ${eur(x.ca)} de ventes, ${eur(x.out)} d'articles et frais, ${eur(x.profit)} de bénéfice net">
          <div class="cols"><i style="height:${(x.ca / max) * 100}%"></i><i class="out" style="height:${(x.out / max) * 100}%"></i><i class="net" style="height:${(Math.max(0, x.profit) / max) * 100}%"></i></div>
          <span>${x.d.toLocaleString("fr-FR", { month: "short" }).replace(".", "")}</span></div>`,
      )
      .join("");

    renderSales(sold);
    renderExpenses(occ, t.fees);
    renderActivities();
  };

  const renderSales = (sold) => {
    $("#rows").innerHTML =
      sold
        .map((o) => {
          const c = costs[o.tid] || {};
          return `<tr data-tid="${o.tid}"><td class="small">${fmtDate(o.date)}</td><td>${esc(o.title)}</td>
          <td><select class="act" aria-label="Activité de la vente">${activityOptions(acts, resolve.sale(o))}</select></td>
          <td class="num money">${eur(o.amount)}</td>
          <td class="num"><input class="cost" type="number" step="0.01" style="width:84px" value="${c.cost ?? ""}" aria-label="Coût d'achat"/></td>
          <td class="num"><input class="extra" type="number" step="0.01" style="width:84px" value="${c.extra ?? ""}" aria-label="Frais de la vente"/></td>
          <td class="num money">${eur(o.amount - costOf(o))}</td>
          <td><button class="btn ghost small invoice">Facture</button></td></tr>`;
        })
        .join("") || `<tr><td colspan="8">${empty("Aucune vente sur cette période.", "Changez de période ou d'activité, ou synchronisez avec Vinted.")}</td></tr>`;

    for (const tr of $$("#rows tr[data-tid]")) {
      const tid = tr.dataset.tid;
      const save = async () => {
        costs[tid] = { ...costs[tid], cost: $(".cost", tr).value, extra: $(".extra", tr).value, activity: $(".act", tr).value };
        await bg("setData", "costs", costs);
        render();
      };
      $(".cost", tr).onchange = save;
      $(".extra", tr).onchange = save;
      $(".act", tr).onchange = save;
      $(".invoice", tr).onclick = () => openInvoice(orders.sold.find((o) => o.tid === tid), settings, invoices);
    }
  };

  const renderExpenses = (occ, total) => {
    const byCat = CATEGORIES.map(([k]) => [k, sum(occ.filter((e) => catOf(e) === k).map((e) => e.amount))]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
    $("#breakdown").innerHTML = total
      ? `<div class="split" role="img" aria-label="Répartition des frais par catégorie">${byCat.map(([k, v]) => `<i style="flex:${v};background:${catColor[k]}" title="${catLabel[k]} : ${eur(v)}"></i>`).join("")}</div>
        <ul class="split-legend">${byCat.map(([k, v]) => `<li><i style="background:${catColor[k]}"></i><span>${catLabel[k]}</span><b>${eur(v)}</b><small>${Math.round((v / total) * 100)} %</small></li>`).join("")}</ul>`
      : `<p class="muted" style="margin:0">Aucun frais sur cette période. Ajoutez-en un ci-dessous.</p>`;

    $("#expense-rows").innerHTML =
      occ
        .map((e) => {
          const active = e.monthly && !e.until;
          return `<tr data-id="${e.id}"><td class="small">${new Date(e.date).toLocaleDateString("fr-FR")}</td>
          <td>${esc(e.label)} ${e.monthly ? `<span class="chip">${e.until ? "Mensuel, arrêté" : "Mensuel"}</span>` : ""}</td>
          <td><span class="cat"><i style="background:${catColor[catOf(e)]}"></i>${catLabel[catOf(e)]}</span></td>
          <td class="muted">${esc(actName[resolve.expense(e)])}</td>
          <td class="num money">${eur(e.amount)}</td>
          <td class="num"><div class="row" style="justify-content:flex-end;flex-wrap:nowrap">${active ? `<button class="btn ghost small" data-stop title="Ne plus compter ce frais à partir du mois prochain">Arrêter</button>` : ""}<button class="btn ghost small danger" data-del title="${e.monthly ? "Supprimer ce frais et tous ses mois" : "Supprimer ce frais"}">Supprimer</button></div></td></tr>`;
        })
        .join("") || `<tr><td colspan="6">${empty("Aucun frais sur cette période.", "Les frais ajoutés apparaîtront ici.")}</td></tr>`;

    for (const tr of $$("#expense-rows tr[data-id]")) {
      const id = tr.dataset.id;
      const e = expenses.find((x) => x.id === id);
      $("[data-del]", tr).onclick = async () => {
        if (e.monthly && !confirm(`Supprimer « ${e.label} » et tous ses mois ? Pour garder les mois passés, utilisez plutôt « Arrêter ».`)) return;
        await bg("deleteExpense", id);
        expenses.splice(expenses.indexOf(e), 1);
        toast("Frais supprimé.");
        render();
      };
      const stop = $("[data-stop]", tr);
      if (stop)
        stop.onclick = async () => {
          await bg("stopExpense", id);
          e.until = ym();
          toast(`« ${e.label} » ne sera plus compté à partir du mois prochain.`);
          render();
        };
    }
  };

  const renderActivities = () => {
    const items = Object.entries(itemMeta);
    $("#activity-rows").innerHTML = acts.list
      .map(
        (a) => `<tr data-act="${a.id}"><td><input class="name" value="${esc(a.name)}" aria-label="Nom de l'activité" style="width:240px"/></td>
        <td><input type="radio" name="default-act" ${a.id === acts.default ? "checked" : ""} aria-label="Activité par défaut"/></td>
        <td class="num">${items.filter(([id]) => resolve.item(id) === a.id).length}</td>
        <td class="num"><button class="btn ghost small danger" data-del-act ${acts.list.length < 2 ? "disabled" : ""}>Supprimer</button></td></tr>`,
      )
      .join("");
    for (const tr of $$("#activity-rows tr[data-act]")) {
      const id = tr.dataset.act;
      $(".name", tr).onchange = (e) => busy(e.target, () => bg("saveActivity", { id, name: e.target.value }), "Activité renommée.").then(() => financeView(root));
      $("[name=default-act]", tr).onchange = async () => {
        await bg("setDefaultActivity", id);
        toast("Activité par défaut changée.");
        financeView(root);
      };
      $("[data-del-act]", tr).onclick = async (e) => {
        if (!confirm(`Supprimer l'activité « ${actName[id]} » ? Ce qui y était rattaché passera dans l'activité par défaut.`)) return;
        await busy(e.target, () => bg("deleteActivity", id), "Activité supprimée.");
        financeView(root);
      };
    }
  };

  $("#add-activity").onsubmit = async (ev) => {
    ev.preventDefault();
    const name = ev.target.elements.name.value;
    const ok = await busy($("button", ev.target), () => bg("saveActivity", { name }), "Activité ajoutée.");
    if (ok !== undefined) financeView(root);
  };

  $("#add-expense").onsubmit = async (ev) => {
    ev.preventDefault();
    const f = ev.target.elements;
    const saved = await busy(
      $("button", ev.target),
      () =>
        bg("saveExpense", { date: f.date.value, label: f.label.value, category: f.category.value, activity: f.activity.value, amount: f.amount.value, monthly: f.monthly.checked }),
      "Frais ajouté.",
    );
    if (!saved) return;
    expenses.push(saved);
    f.label.value = "";
    f.amount.value = "";
    f.monthly.checked = false;
    f.label.focus();
    render();
  };

  $("#period").onchange = render;
  $("#activity").onchange = (e) => {
    financeActivity = e.target.value;
    render();
  };
  $("#sync").onclick = (e) => busy(e.target, () => bg("syncOrders"), "Ventes synchronisées.").then(() => financeView(root));
  const suffix = () => `${$("#period").value}${financeActivity === "all" ? "" : `-${actName[financeActivity].toLowerCase().replace(/\W+/g, "-")}`}`;
  $("#csv-sales").onclick = () => {
    const lines = [["date", "article", "activite", "vente", "cout", "marge", "transaction"]];
    for (const o of salesIn(range())) lines.push([o.date, o.title, actName[resolve.sale(o)], o.amount, costOf(o).toFixed(2), (o.amount - costOf(o)).toFixed(2), o.tid]);
    download(`ventes-${suffix()}.csv`, lines.map((l) => l.map(csvCell).join(";")).join("\n"), "text/csv");
  };
  $("#csv-expenses").onclick = () => {
    const lines = [["date", "libelle", "categorie", "activite", "montant", "mensuel"]];
    for (const e of expensesIn(range())) lines.push([e.date, e.label, catLabel[catOf(e)], actName[resolve.expense(e)], e.amount.toFixed(2), e.monthly ? "oui" : "non"]);
    download(`frais-${suffix()}.csv`, lines.map((l) => l.map(csvCell).join(";")).join("\n"), "text/csv");
  };
  render();
}

const sum = (arr) => arr.reduce((a, b) => a + b, 0);
const csvCell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;

// Facture imprimable (Imprimer, puis Enregistrer en PDF). Numérotation continue par compte.
async function openInvoice(order, settings, invoices) {
  if (!invoices[order.tid]) {
    const y = new Date().getFullYear();
    const n = Object.values(invoices).filter((v) => v.startsWith(`${settings.seller.invoicePrefix}${y}`)).length + 1;
    invoices[order.tid] = `${settings.seller.invoicePrefix}${y}-${String(n).padStart(4, "0")}`;
    await bg("setData", "invoices", invoices);
  }
  const s = settings.seller;
  const w = window.open("", "_blank");
  w.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Facture ${invoices[order.tid]}</title>
    <style>body{font:14px system-ui,sans-serif;max-width:720px;margin:40px auto;color:#1e2b4a}table{width:100%;border-collapse:collapse;margin:24px 0}
    td,th{border-bottom:1px solid #d7dbe3;padding:8px;text-align:left}.r{text-align:right}h1{margin:0;font-size:28px}</style></head><body>
    <div style="display:flex;justify-content:space-between"><div><h1>Facture</h1><div>N° ${invoices[order.tid]}</div>
    <div>Date : ${new Date(order.date || Date.now()).toLocaleDateString("fr-FR")}</div></div>
    <div style="text-align:right"><b>${esc(s.name)}</b><br>${esc(s.address).replace(/\n/g, "<br>")}<br>${s.siret ? `SIRET ${esc(s.siret)}<br>` : ""}${s.vat ? `TVA ${esc(s.vat)}<br>` : ""}${esc(s.email)}</div></div>
    <p>Vente réalisée sur Vinted, transaction n° ${esc(order.tid)}</p>
    <table><tr><th>Désignation</th><th class="r">Qté</th><th class="r">Montant</th></tr>
    <tr><td>${esc(order.title)}</td><td class="r">1</td><td class="r">${eur(order.amount)}</td></tr>
    <tr><td colspan="2" class="r"><b>Total</b></td><td class="r"><b>${eur(order.amount)}</b></td></tr></table>
    <p style="font-size:12px;color:#4a5672">${s.vat ? "" : "TVA non applicable, art. 293 B du CGI."}</p>
    </body></html>`);
  w.document.close();
  w.focus();
  w.print();
}
