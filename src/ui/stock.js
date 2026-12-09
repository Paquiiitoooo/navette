// Page « Stock » : chaque article avec sa référence, son emplacement et où il en est. On coche « emballé » au fil de
// la préparation, et on imprime les étiquettes SKU de la sélection.
import { bg, esc, eur, fmtDate, $, $$, toast } from "./bg.js";
import { printSkuLabels } from "./labels.js";

const STAGES = {
  toPack: ["À emballer", "bad"],
  packed: ["Emballé", "ok"],
  shipped: ["Expédié", ""],
  online: ["En ligne", "wait"],
  reserved: ["Réservé", "wait"],
};
const FILTERS = [
  ["toPack", "À emballer"],
  ["packed", "Emballés"],
  ["online", "En ligne"],
  ["shipped", "Expédiés (30 j)"],
  ["all", "Tout"],
];

export async function stockView(root) {
  root.innerHTML = `<div class="page-head"><div><h1>Stock</h1><p class="lede" style="margin:0">Chargement…</p></div></div>`;
  const [rows, settings] = await Promise.all([bg("stockList"), bg("getSettings")]);
  let filter = rows.some((r) => r.stage === "toPack") ? "toPack" : "online";
  let query = "";
  const selected = new Set();

  const count = (f) => rows.filter((r) => (f === "all" ? true : f === "online" ? r.stage === "online" || r.stage === "reserved" : r.stage === f)).length;
  const visible = () =>
    rows
      .filter((r) => (filter === "all" ? true : filter === "online" ? r.stage === "online" || r.stage === "reserved" : r.stage === filter))
      .filter((r) => !query || `${r.sku} ${r.title} ${r.brand} ${r.location || ""}`.toLowerCase().includes(query))
      .sort((a, b) => String(a.sku || "~").localeCompare(String(b.sku || "~"), "fr", { numeric: true }));

  root.innerHTML = `<div class="page-head"><div><h1>Stock</h1>
      <p class="lede" style="margin:0">Vos articles avec leur référence, leur emplacement et où ils en sont. Cochez « Emballé » au fil de la préparation.</p></div>
      <div class="row"><button class="btn" id="st-print" title="Une étiquette par article sélectionné, au format choisi dans Réglages">Imprimer les étiquettes SKU</button></div></div>
    <div class="row" style="gap:8px;flex-wrap:wrap;margin-bottom:12px" id="st-filters" role="tablist"></div>
    <div class="row" style="gap:8px;margin-bottom:10px"><input id="st-q" type="search" placeholder="Chercher une référence, un titre, un emplacement" aria-label="Chercher dans le stock" style="flex:1;min-width:220px"/>
      <span class="muted small" id="st-sel"></span></div>
    <div class="panel"><div class="table-wrap"><table><thead><tr>
      <th><input type="checkbox" id="st-all" aria-label="Tout sélectionner"/></th><th></th><th>Réf.</th><th>Article</th><th class="num">Prix</th>
      <th>État</th><th>Emballé</th><th>Emplacement</th><th>Note</th></tr></thead><tbody id="st-body"></tbody></table></div></div>`;

  const drawFilters = () => {
    $("#st-filters").innerHTML = FILTERS.map(
      ([k, l]) => `<button class="btn small ${filter === k ? "primary" : ""}" role="tab" aria-selected="${filter === k}" data-f="${k}">${l} <span class="${filter === k ? "" : "muted"}">${count(k)}</span></button>`,
    ).join("");
    for (const b of $$("[data-f]", root)) b.onclick = () => ((filter = b.dataset.f), selected.clear(), draw());
  };

  const draw = () => {
    drawFilters();
    const list = visible();
    $("#st-sel").textContent = selected.size ? `${selected.size} sélectionné${selected.size > 1 ? "s" : ""}` : "";
    $("#st-body").innerHTML =
      list
        .map((r) => {
          const [label, tone] = STAGES[r.stage] || ["", ""];
          const sold = r.stage === "toPack" || r.stage === "packed";
          return `<tr data-k="${esc(r.key)}">
          <td><input type="checkbox" class="st-sel" ${selected.has(r.key) ? "checked" : ""} aria-label="Sélectionner"/></td>
          <td>${r.photo ? `<img class="thumb" src="${esc(r.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer"/>` : `<span class="thumb"></span>`}</td>
          <td><b class="st-sku">${esc(r.sku || "—")}</b></td>
          <td>${r.url ? `<a class="title" href="${esc(r.url)}" target="_blank">${esc(r.title)}</a>` : `<b>${esc(r.title)}</b>`}
            <div class="muted small">${esc([r.brand, r.size].filter(Boolean).join(", "))}${r.soldAt ? ` · vendu le ${fmtDate(r.soldAt)}` : ""}</div></td>
          <td class="num money">${eur(r.price)}</td>
          <td><span class="chip ${tone}">${label}</span></td>
          <td>${sold ? `<label class="row small" style="gap:6px;cursor:pointer"><input type="checkbox" class="st-packed" ${r.packed ? "checked" : ""}/> ${r.packed ? "Oui" : "Non"}</label>` : `<span class="muted small">—</span>`}</td>
          <td><input class="st-loc" value="${esc(r.location || "")}" placeholder="Bac, étagère…" style="width:110px" aria-label="Emplacement"/></td>
          <td><input class="st-note" value="${esc(r.note || "")}" placeholder="Note" style="width:150px" aria-label="Note"/></td></tr>`;
        })
        .join("") || `<tr><td colspan="9"><div class="empty">${filter === "toPack" ? "<b>Rien à emballer.</b>Les ventes à préparer apparaîtront ici." : "<b>Aucun article ici.</b>"}</div></td></tr>`;

    for (const tr of $$("tr[data-k]", root)) {
      const key = tr.dataset.k;
      const row = rows.find((r) => r.key === key);
      $(".st-sel", tr).onchange = (e) => (e.target.checked ? selected.add(key) : selected.delete(key), ($("#st-sel").textContent = selected.size ? `${selected.size} sélectionné${selected.size > 1 ? "s" : ""}` : ""));
      const save = async (patch) => {
        try {
          const next = await bg("stockSet", key, patch);
          rows.splice(0, rows.length, ...next);
        } catch (e) {
          toast(e.message, 6000, "bad");
        }
      };
      const packed = $(".st-packed", tr);
      if (packed)
        packed.onchange = async () => {
          await save({ packed: packed.checked });
          draw();
        };
      $(".st-loc", tr).onchange = (e) => save({ location: e.target.value }).then(() => (row.location = e.target.value));
      $(".st-note", tr).onchange = (e) => save({ note: e.target.value });
    }
    $("#st-all").checked = list.length > 0 && list.every((r) => selected.has(r.key));
  };

  $("#st-all").onchange = (e) => {
    for (const r of visible()) e.target.checked ? selected.add(r.key) : selected.delete(r.key);
    draw();
  };
  $("#st-q").oninput = (e) => ((query = e.target.value.trim().toLowerCase()), draw());
  $("#st-print").onclick = () => {
    const list = (selected.size ? rows.filter((r) => selected.has(r.key)) : visible()).filter((r) => r.sku);
    if (!list.length) return toast("Aucun article avec une référence dans la sélection.");
    const n = printSkuLabels(list, settings.skuLabelSize);
    toast(`${n} étiquette${n > 1 ? "s" : ""} envoyée${n > 1 ? "s" : ""} à l'impression${selected.size ? "" : " (tous les articles affichés)"}.`);
  };
  draw();
}

