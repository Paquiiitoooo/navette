// Requêtes du compte connecté dans le navigateur : elles partent d'un onglet Vinted (content script),
// avec les cookies du navigateur, exactement comme celles du site. Une seule session existe alors pour
// ce compte : pas de copie qui se désynchronise, pas de requête "étrangère" qui rendrait la session suspecte.
import { getSettings } from "./storage.js";
import { sleep } from "./util.js";

let workerTabId = null;

async function findTab(domain) {
  if (workerTabId !== null) {
    try {
      const tab = await chrome.tabs.get(workerTabId);
      if (tab.url?.includes(domain)) return tab;
    } catch {
      workerTabId = null;
    }
  }
  const tabs = await chrome.tabs.query({ url: `https://${domain}/*` });
  return tabs.find((t) => t.status === "complete") || tabs[0] || null;
}

async function ensureTab(domain) {
  let tab = await findTab(domain);
  if (!tab) {
    const { keepTabPinned } = await getSettings();
    tab = await chrome.tabs.create({ url: `https://${domain}/`, active: false, pinned: keepTabPinned });
  }
  workerTabId = tab.id;
  for (let i = 0; i < 30; i++) {
    try {
      if ((await chrome.tabs.sendMessage(tab.id, { channel: "tab-fetch", ping: true }))?.ok) return tab.id;
    } catch {
      // Onglet ouvert avant l'installation ou la mise à jour de Navette : le script n'y est pas, on l'injecte.
      if (i === 2 && tab.status === "complete") {
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
      }
    }
    await sleep(400);
    if (i === 10) tab = (await chrome.tabs.get(tab.id).catch(() => null)) || tab;
  }
  throw new Error("L'onglet Vinted ne répond pas. Rechargez la page Vinted puis réessayez.");
}

// Les FormData (envoi de photos) ne passent pas par la messagerie : on les sérialise.
async function serializeBody(body) {
  if (body instanceof FormData) {
    const entries = [];
    for (const [k, v] of body.entries()) {
      if (v instanceof Blob) {
        const buf = new Uint8Array(await v.arrayBuffer());
        let bin = "";
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        entries.push([k, { dataUrl: `data:${v.type || "image/jpeg"};base64,${btoa(bin)}`, name: v.name || "photo.jpg" }]);
      } else entries.push([k, v]);
    }
    return { form: entries };
  }
  return { raw: body ?? null };
}

/** fetch() exécuté dans un onglet Vinted ; renvoie un objet compatible avec Response (status, ok, text). */
export async function tabFetch(domain, path, init = {}) {
  const tabId = await ensureTab(domain);
  const res = await chrome.tabs.sendMessage(tabId, {
    channel: "tab-fetch",
    path,
    method: init.method || "GET",
    headers: init.headers || {},
    body: await serializeBody(init.body),
  });
  if (!res) throw new Error("Pas de réponse de l'onglet Vinted.");
  if (res.error) throw new Error(res.error);
  return { status: res.status, ok: res.status >= 200 && res.status < 300, text: async () => res.text };
}
