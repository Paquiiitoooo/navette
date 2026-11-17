// Sur les pages Vinted :
// - exécute les requêtes du compte connecté dans ce navigateur (voir lib/tab-bridge.js), avec les cookies du site ;
// - ajoute le bouton de pré-remplissage des templates ;
// - ajoute le panneau Navette sur le côté de la page (voir ui/overlay.js).
// Le script peut être injecté une seconde fois dans un onglet ouvert avant l'installation : on ne démarre qu'une fois.
import { injectTemplatePicker } from "./ui/form-filler.js";
import { injectOverlay } from "./ui/overlay.js";

async function rebuildBody(body) {
  if (!body?.form) return body?.raw ?? undefined;
  const form = new FormData();
  for (const [k, v] of body.form) {
    if (v && typeof v === "object" && v.dataUrl) form.append(k, await (await fetch(v.dataUrl)).blob(), v.name);
    else form.append(k, v);
  }
  return form;
}

function start() {
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.channel !== "tab-fetch") return false;
    if (msg.ping) {
      sendResponse({ ok: true });
      return false;
    }
    (async () => {
      const res = await fetch(msg.path, {
        method: msg.method,
        headers: msg.headers,
        body: await rebuildBody(msg.body),
        credentials: "include",
      });
      sendResponse({ status: res.status, text: await res.text() });
    })().catch((e) => sendResponse({ error: e.message }));
    return true;
  });
  injectTemplatePicker();
  if (window.top === window) injectOverlay();
}

if (!globalThis.__navette) {
  globalThis.__navette = true;
  start();
}
