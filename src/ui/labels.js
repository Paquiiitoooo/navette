// Étiquettes SKU pour l'étiqueteuse : la référence en gros, son code-barres (Code 128, lisible par n'importe quelle
// douchette), puis marque, taille et titre. Une étiquette par page, au format choisi dans les réglages ; impression
// par la boîte de dialogue du navigateur (aucun navigateur n'imprime sans elle).

// Code 128 : largeurs barre/espace de chaque symbole (0 à 105), puis le symbole d'arrêt.
const C128 = (
  "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 " +
  "123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 " +
  "232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 " +
  "313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 " +
  "111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 " +
  "111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 " +
  "114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112"
).split(" ");

/** Code-barres Code 128 (jeu B : lettres, chiffres, ponctuation) en SVG, hauteur en unités du viewBox. */
export function code128(text, height = 40) {
  const chars = [...String(text)].filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) < 127);
  const values = [104, ...chars.map((c) => c.charCodeAt(0) - 32)];
  const check = values.reduce((sum, v, i) => sum + v * (i || 1), 0) % 103;
  const symbols = [...values, check, 106].map((v) => C128[v]);
  let x = 10; // zone de silence
  let bars = "";
  for (const s of symbols)
    [...s].forEach((w, i) => {
      if (i % 2 === 0) bars += `<rect x="${x}" y="0" width="${w}" height="${height}"/>`;
      x += Number(w);
    });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${x + 10} ${height}" preserveAspectRatio="none" shape-rendering="crispEdges">${bars}</svg>`;
}

// Formats courants : rouleaux d'imprimante thermique, Brother DK, DYMO.
export const LABEL_SIZES = {
  "50x30": { w: 50, h: 30, name: "50 × 30 mm (rouleau thermique standard)" },
  "40x30": { w: 40, h: 30, name: "40 × 30 mm" },
  "62x29": { w: 62, h: 29, name: "62 × 29 mm (Brother DK-11209)" },
  "57x32": { w: 57, h: 32, name: "57 × 32 mm (DYMO 11354)" },
  "100x50": { w: 100, h: 50, name: "100 × 50 mm" },
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * Imprime une étiquette par article : [{ sku, title, brand, size }]. Les articles sans référence sont ignorés.
 * @returns {number} nombre d'étiquettes envoyées à l'impression
 */
export function printSkuLabels(rows, sizeKey = "50x30") {
  const list = rows.filter((r) => String(r.sku || "").trim());
  if (!list.length) return 0;
  const { w, h } = LABEL_SIZES[sizeKey] || LABEL_SIZES["50x30"];
  const small = h < 35;
  const labels = list
    .map(
      (r) => `<section class="l">
        <div class="sku">${esc(r.sku)}</div>
        <div class="bc">${code128(r.sku)}</div>
        <div class="meta">${esc([r.brand, r.size].filter(Boolean).join(" · "))}</div>
        ${small ? "" : `<div class="t">${esc(r.title || "")}</div>`}
      </section>`,
    )
    .join("");
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>Étiquettes SKU</title><style>
    @page { size: ${w}mm ${h}mm; margin: 0; }
    * { box-sizing: border-box; margin: 0; }
    html, body { width: ${w}mm; }
    body { font-family: Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .l { width: ${w}mm; height: ${h}mm; padding: 1.5mm 2.5mm; display: flex; flex-direction: column; justify-content: space-between; overflow: hidden; page-break-after: always; break-after: page; }
    .l:last-child { page-break-after: auto; break-after: auto; }
    .sku { font-weight: 700; font-size: ${small ? 13 : 18}pt; line-height: 1; letter-spacing: .02em; text-align: center; white-space: nowrap; overflow: hidden; }
    .bc { flex: 1; min-height: 0; margin: 1mm 0; }
    .bc svg { width: 100%; height: 100%; display: block; fill: #000; }
    .meta { font-size: 7pt; line-height: 1.1; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .t { font-size: 7pt; line-height: 1.15; text-align: center; max-height: 2.3em; overflow: hidden; }
  </style></head><body>${labels}</body></html>`;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  frame.srcdoc = html;
  frame.onload = () => {
    frame.contentWindow.focus();
    frame.contentWindow.print();
    setTimeout(() => frame.remove(), 60000);
  };
  return list.length;
}
