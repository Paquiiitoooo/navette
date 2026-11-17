// Panneau Navette par-dessus les pages Vinted : un tiroir à droite qui charge le tableau de bord
// (dashboard.html?embed) dans une iframe de l'extension, qui garde ainsi l'accès complet aux API Chrome.
// Le tout vit dans un Shadow DOM : les styles de Vinted et ceux du panneau ne se mélangent pas.

import { applyShadowStyle } from "./shadow-style.js";

const MIN_W = 360;
const DEFAULT_W = 460;
const KEY = "overlay"; // { open, width } dans chrome.storage.local

const LOGO = `<svg viewBox="0 0 64 64" width="18" height="18" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#d2461d"/><path fill="#fff" d="M17 48V16h9l12 19V16h9v32h-9L26 29v19Z"/></svg>`;

const CSS = `
  :host { all: initial; }
  /* Bulle flottante en bas à droite, décollée des bords. */
  .handle { position: fixed; right: 24px; bottom: 24px; z-index: 2147483646;
    display: flex; align-items: center; justify-content: center; width: 52px; height: 52px; padding: 0;
    border: 1px solid #dcdfdb; border-radius: 50%; background: #fff; cursor: pointer;
    box-shadow: 0 1px 2px rgba(20, 28, 30, 0.08), 0 8px 24px rgba(20, 28, 30, 0.18); transition: transform 0.12s, box-shadow 0.12s; }
  .handle svg { width: 26px; height: 26px; }
  .handle:hover { transform: translateY(-2px); box-shadow: 0 2px 4px rgba(20, 28, 30, 0.08), 0 12px 30px rgba(20, 28, 30, 0.22); }
  .handle:active { transform: none; }
  .handle:focus-visible { outline: 2px solid #2c5c78; outline-offset: 3px; }
  .open .handle { display: none; }
  .drawer { position: fixed; top: 0; right: 0; bottom: 0; z-index: 2147483647; width: var(--w, ${DEFAULT_W}px);
    max-width: calc(100vw - 40px); background: #eff1ee; box-shadow: -1px 0 0 rgba(20, 28, 30, 0.08), -16px 0 40px rgba(20, 28, 30, 0.16);
    transform: translateX(100%); visibility: hidden; transition: transform 0.18s ease, visibility 0s linear 0.18s; }
  .open .drawer { transform: none; visibility: visible; transition: transform 0.18s ease; }
  iframe { display: block; width: 100%; height: 100%; border: 0; }
  .grip { position: absolute; top: 0; bottom: 0; left: -4px; width: 8px; cursor: ew-resize; }
  .grip::after { content: ""; position: absolute; top: 0; bottom: 0; left: 3px; width: 2px; background: transparent; transition: background 0.1s; }
  .grip:hover::after, .resizing .grip::after { background: #7d8588; }
  .resizing iframe { pointer-events: none; }
  .resizing .drawer { transition: none; }
  @media (prefers-reduced-motion: reduce) { .drawer, .open .drawer, .handle { transition: none; } }
  @media print { .handle, .drawer { display: none; } }
`;

export function injectOverlay() {
  const host = document.createElement("navette-overlay");
  const root = host.attachShadow({ mode: "closed" });
  applyShadowStyle(root, CSS);
  root.innerHTML = `<div class="wrap">
    <button class="handle" title="Ouvrir Navette (Alt+Maj+N)" aria-label="Ouvrir Navette">${LOGO}</button>
    <aside class="drawer" aria-label="Navette"><div class="grip" title="Glisser pour redimensionner"></div></aside></div>`;
  document.documentElement.append(host);

  const wrap = root.querySelector(".wrap");
  const drawer = root.querySelector(".drawer");
  const state = { open: false, width: DEFAULT_W };
  let frame = null;

  const save = () => chrome.storage.local.set({ [KEY]: { open: state.open, width: state.width } }).catch(() => {});
  const applyWidth = () => drawer.style.setProperty("--w", `${state.width}px`);

  function setOpen(open, persist = true) {
    const wasOpen = state.open;
    state.open = open;
    // L'iframe n'est créée qu'à la première ouverture : rien n'est chargé tant que le panneau reste fermé.
    if (open && !frame) {
      frame = document.createElement("iframe");
      frame.src = chrome.runtime.getURL("dashboard.html?embed=1");
      frame.title = "Navette";
      frame.allow = "clipboard-write";
      drawer.append(frame);
    } else if (open && !wasOpen) {
      // Le compte actif a pu changer depuis la dernière ouverture (popup, autre onglet) : on redessine.
      frame.contentWindow.postMessage({ navette: "overlay", action: "refresh" }, "*");
    }
    wrap.classList.toggle("open", open);
    if (open) frame.focus();
    if (persist) save();
  }

  root.querySelector(".handle").onclick = () => setOpen(true);

  // Messages du tableau de bord intégré (fermer le panneau). Seule notre iframe est écoutée.
  window.addEventListener("message", (e) => {
    if (!frame || e.source !== frame.contentWindow || e.data?.navette !== "overlay") return;
    if (e.data.action === "close") setOpen(false);
  });

  // Ouverture depuis la popup ou le raccourci clavier (relayé par le service worker).
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.channel !== "overlay") return false;
    setOpen(msg.action === "toggle" ? !state.open : msg.action === "open");
    sendResponse({ ok: true, open: state.open });
    return false;
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.open && !e.defaultPrevented) setOpen(false);
  });

  // Redimensionnement par le bord gauche du panneau.
  root.querySelector(".grip").addEventListener("pointerdown", (e) => {
    e.preventDefault();
    const grip = e.currentTarget;
    grip.setPointerCapture(e.pointerId);
    wrap.classList.add("resizing");
    const move = (ev) => {
      state.width = Math.round(Math.min(window.innerWidth - 40, Math.max(MIN_W, window.innerWidth - ev.clientX)));
      applyWidth();
    };
    const up = () => {
      wrap.classList.remove("resizing");
      grip.removeEventListener("pointermove", move);
      grip.removeEventListener("pointerup", up);
      save();
    };
    grip.addEventListener("pointermove", move);
    grip.addEventListener("pointerup", up);
  });

  chrome.storage.local.get(KEY).then((r) => {
    const s = r?.[KEY] || {};
    if (s.width >= MIN_W) state.width = s.width;
    applyWidth();
    if (s.open) setOpen(true, false);
  }).catch(() => applyWidth());
}
