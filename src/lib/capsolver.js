// Résolution des vérifications DataDome de Vinted par CapSolver.
// La clé est saisie par l'utilisateur (Réglages) et n'est envoyée qu'à api.capsolver.com.
import { getSettings } from "./storage.js";
import { sleep } from "./util.js";

const API = "https://api.capsolver.com";
const POLL_MS = 3000;
const MAX_WAIT_MS = 180000;

/** URL de la page de vérification demandée par DataDome, ou "". */
/** URL de la page de vérification demandée par DataDome, ou "". */
/** URL de la page de vérification demandée par DataDome, ou "". */
export function captchaUrlOf(error) {
  const parts = [
    typeof error === "string" ? error : "",
    typeof error?.url === "string" ? error.url : "",
    typeof error?.body?.url === "string" ? error.body.url : "",
    typeof error?.body === "string" ? error.body : "",
    typeof error?.message === "string" ? error.message : "",
  ];
  const raw = parts.join(" ").match(/https:\/\/geo\.captcha-delivery\.com\/(?:captcha|interstitial)\/?\?[^"\s\\]+/)?.[0] || "";
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.hostname !== "geo.captcha-delivery.com") return "";
    return u.pathname === "/captcha/" || u.pathname === "/interstitial/" ? u.href : "";
  } catch {
    return "";
  }
}

async function post(path, body) {
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok && !data.errorId) throw new Error(`CapSolver HTTP ${res.status}`);
  return data;
}

/**
 * Résout une vérification DataDome et renvoie la valeur du cookie `datadome`.
 * @param {{ captchaUrl: string, websiteUrl: string, userAgent: string, proxy?: string|null }} req
 */
export async function solveDataDome({ captchaUrl, websiteUrl, userAgent, proxy }) {
  const { capsolverKey } = await getSettings();
  if (!capsolverKey) throw new Error("clé CapSolver absente des réglages");

  // CapSolver attend le proxy au format positionnel hôte:port:identifiant:motdepasse, sans schéma.
  const proxyField = (() => {
    try {
      const u = new URL(proxy);
      return `${u.hostname}:${u.port}:${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`;
    } catch {
      return proxy;
    }
  })();

  const task = { type: "DataDomeSliderTask", websiteUrl, captchaUrl, userAgent };
  if (proxyField) task.proxy = proxyField;

  const created = await post("/createTask", { clientKey: capsolverKey, task });
  if (created.errorId) {
    throw new Error(`${created.errorCode || "erreur"} : ${created.errorDescription || ""}`.trim());
  }
  const taskId = created.taskId;
  if (!taskId) throw new Error("aucune tâche renvoyée");

  const deadline = Date.now() + MAX_WAIT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const r = await post("/getTaskResult", { clientKey: capsolverKey, taskId });
    if (r.errorId) throw new Error(`${r.errorCode || "erreur"} : ${r.errorDescription || ""}`.trim());
    if (r.status === "ready") {
      const value = String(r.solution?.cookie || "").match(/(?:^|;\s*)datadome=([^;]+)/)?.[1];
      if (!value) throw new Error("réponse sans cookie datadome");
      return value;
    }
  }
  throw new Error("délai dépassé");
}