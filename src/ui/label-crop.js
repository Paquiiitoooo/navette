// Étiquettes pour imprimante thermique (Munbyn, Zebra…) : les bordereaux de Vinted sont des pages A4 avec des
// instructions et l'étiquette dans un cadre. On repère ce cadre et on ne garde que lui, en vectoriel (codes-barres
// nets), tourné et agrandi sur une page 10 × 15 cm.
import * as pdfjs from "pdfjs-dist";
import * as pdfWorker from "pdfjs-dist/build/pdf.worker.mjs";
import { PDFDocument } from "pdf-lib";

// pdf.js tourne dans la page elle-même (pas de worker séparé à charger, compatible avec l'extension et la version web).
globalThis.pdfjsWorker = pdfWorker;

const LABEL_W = 283.46; // 10 cm en points
const LABEL_H = 425.2; // 15 cm
const MARGIN = 6; // marge autour du cadre détecté, en points

/**
 * Repère le cadre de l'étiquette sur une page rendue : le plus grand rectangle formé de longs traits horizontaux
 * et verticaux. Renvoie { x0, y0, x1, y1 } en pixels, ou null si la page n'a pas de cadre.
 */
export function findFrame(img, W, H) {
  const dark = (x, y) => {
    const i = (y * W + x) * 4;
    return img[i + 3] > 100 && img[i] * 0.3 + img[i + 1] * 0.59 + img[i + 2] * 0.11 < 200; // traits gris clairs compris (cadre InPost)
  };
  // Traits horizontaux : plus longue suite de pixels sombres de chaque ligne.
  const hLines = [];
  for (let y = 0; y < H; y++) {
    let best = [0, 0];
    for (let x = 0, start = -1; x <= W; x++) {
      if (x < W && dark(x, y)) {
        if (start < 0) start = x;
      } else if (start >= 0) {
        if (x - start > best[1] - best[0]) best = [start, x];
        start = -1;
      }
    }
    if (best[1] - best[0] >= W * 0.25) hLines.push({ y, x0: best[0], x1: best[1] });
  }
  const isVertical = (x, y0, y1) => {
    let hits = 0;
    for (let y = y0; y <= y1; y++) if (dark(x, y) || (x > 0 && dark(x - 1, y)) || (x < W - 1 && dark(x + 1, y))) hits++;
    return hits >= (y1 - y0 + 1) * 0.9;
  };
  // Paires de traits de même largeur, reliées par deux traits verticaux à leurs extrémités : un cadre.
  let best = null;
  const tol = W * 0.015;
  for (let i = 0; i < hLines.length; i++) {
    for (let j = hLines.length - 1; j > i; j--) {
      const a = hLines[i];
      const b = hLines[j];
      const h = b.y - a.y;
      if (h < H * 0.1) break;
      if (Math.abs(a.x0 - b.x0) > tol || Math.abs(a.x1 - b.x1) > tol) continue;
      const x0 = Math.min(a.x0, b.x0);
      const x1 = Math.max(a.x1, b.x1) - 1;
      const area = (x1 - x0) * h;
      if (best && area <= best.area) continue;
      if (!isVertical(x0, a.y, b.y) || !isVertical(x1, a.y, b.y)) continue;
      best = { x0, y0: a.y, x1, y1: b.y, area };
    }
  }
  // Un cadre qui couvre presque toute la page n'isole rien d'utile.
  if (!best || best.area > W * H * 0.85) return null;
  return best;
}

async function framesOf(bytes) {
  const doc = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false, disableFontFace: true, useSystemFonts: false }).promise;
  const out = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 1100 / Math.max(base.width, base.height) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // intent « print » : rendu sans requestAnimationFrame, qui est suspendu quand l'onglet est en arrière-plan.
    await page.render({ canvasContext: ctx, viewport, intent: "print" }).promise;
    const f = findFrame(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
    if (!f) {
      out.push(null);
      continue;
    }
    // Pixels → coordonnées PDF (gère les pages tournées).
    const [ax, ay] = viewport.convertToPdfPoint(f.x0, f.y0);
    const [bx, by] = viewport.convertToPdfPoint(f.x1, f.y1);
    out.push({ left: Math.min(ax, bx) - MARGIN, right: Math.max(ax, bx) + MARGIN, bottom: Math.min(ay, by) - MARGIN, top: Math.max(ay, by) + MARGIN });
  }
  await doc.destroy();
  return out;
}

/**
 * Assemble des bordereaux en un PDF 10 × 15 cm, une étiquette par page.
 * @param {Uint8Array[]} files
 * @returns {Promise<{ pdf: Uint8Array, cropped: number, whole: number }>}
 */
export async function thermalLabels(files) {
  const out = await PDFDocument.create();
  let cropped = 0;
  let whole = 0;
  for (const bytes of files) {
    const src = await PDFDocument.load(bytes);
    let frames = [];
    try {
      frames = await framesOf(bytes);
    } catch {
      frames = []; // lecture impossible : page entière
    }
    const anyFrame = frames.some(Boolean);
    for (const [i, page] of src.getPages().entries()) {
      const box = frames[i];
      // Une page sans cadre dans un bordereau qui en a un (page d'instructions) n'est pas imprimée.
      if (!box && anyFrame) continue;
      const ep = box ? await out.embedPage(page, box) : (await out.embedPdf(src, [i]))[0];
      if (box) cropped++;
      else whole++;
      const landscape = ep.width > ep.height;
      const pageOut = out.addPage([LABEL_W, LABEL_H]);
      const m = 4;
      const scale = landscape ? Math.min((LABEL_H - m * 2) / ep.width, (LABEL_W - m * 2) / ep.height) : Math.min((LABEL_W - m * 2) / ep.width, (LABEL_H - m * 2) / ep.height);
      const w = ep.width * scale;
      const h = ep.height * scale;
      if (landscape) pageOut.drawPage(ep, { x: (LABEL_W + h) / 2, y: (LABEL_H - w) / 2, width: w, height: h, rotate: { type: "degrees", angle: 90 } });
      else pageOut.drawPage(ep, { x: (LABEL_W - w) / 2, y: (LABEL_H - h) / 2, width: w, height: h });
    }
  }
  return { pdf: await out.save(), cropped, whole };
}
