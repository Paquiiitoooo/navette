import { bg, esc, eur, monthName, toggle } from "./bg.js";

// Mêmes couleurs de fil que le tableau de bord (ordre des comptes).
const DYES = ["#b5401f", "#3d4fb8", "#c28a00", "#2a8a78", "#8e3f8f", "#3b7dd8", "#6b7a2a"];

function state(a, paused) {
  if (a.unreachable) return ["bad", "Serveur injoignable"];
  if (a.status === "expired") return ["bad", "Session expirée"];
  if (paused || a.paused) return ["off", "En pause"];
  if (!a.automations.length) return ["off", "Aucune automatisation"];
  return ["", a.mode === "cloud" ? "En marche sur le serveur" : "En marche"];
}

async function render() {
  const s = await bg("status");
  document.getElementById("month").textContent = `En ${monthName()}`;
  const el = document.getElementById("content");
  el.innerHTML = s.accounts.length
    ? s.accounts
        .map((a, i) => {
          const [cls, label] = state(a, s.paused);
          return `<button class="pop-acc" data-acc="${a.id}"><span class="swatch" style="--c:${DYES[i % DYES.length]}"></span>
            <span style="min-width:0"><b>${esc(a.login)}</b><small><span class="dot ${cls}"></span>${label}</small></span>
            <span class="m">${eur(a.monthRevenue)}</span></button>`;
        })
        .join("")
    : `<div class="pop-empty">Aucune boutique pour l'instant. Ouvrez Navette pour connecter un compte Vinted.</div>`;
  el.querySelectorAll("[data-acc]").forEach(
    (b) =>
      (b.onclick = async () => {
        await bg("setActive", b.dataset.acc);
        openNavette();
      }),
  );
  const run = document.getElementById("run");
  run.innerHTML = toggle(`id="global-run" aria-label="Automatisations"`, !s.paused, s.paused ? "En pause" : "Actives");
  document.getElementById("global-run").onchange = async (e) => {
    await bg("setPaused", !e.target.checked);
    render();
  };
}

// Sur un onglet Vinted, Navette s'ouvre dans le panneau latéral de la page ; ailleurs, en pleine page.
async function openNavette() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const res = tab?.id ? await chrome.tabs.sendMessage(tab.id, { channel: "overlay", action: "open" }).catch(() => null) : null;
  if (!res?.ok) chrome.runtime.openOptionsPage();
  window.close();
}

document.getElementById("open").onclick = openNavette;
render();
