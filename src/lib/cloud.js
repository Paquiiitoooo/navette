// Connexion au serveur Navette Cloud (voir server/). L'adresse et le jeton se règlent dans Réglages.
import { getSettings } from "./storage.js";

export async function cloudConfigured() {
  const { cloudUrl, cloudToken } = await getSettings();
  return !!(cloudUrl && cloudToken);
}

export async function cloudFetch(method, path, body) {
  const { cloudUrl, cloudToken } = await getSettings();
  if (!cloudUrl || !cloudToken) throw new Error("Le serveur cloud n'est pas configuré (Réglages).");
  let res;
  try {
    res = await fetch(`${cloudUrl.replace(/\/$/, "")}${path}`, {
      method,
      headers: { authorization: `Bearer ${cloudToken}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Le serveur cloud ne répond pas. Vérifiez son adresse et qu'il est bien démarré.");
  }
  if (res.status === 401) throw new Error("Le serveur cloud refuse le jeton : vérifiez-le dans Réglages.");
  const json = await res.json().catch(() => null);
  if (!json?.ok) {
    const err = new Error(json?.error || `Le serveur cloud a répondu ${res.status}`);
    err.status = json?.status;
    throw err;
  }
  return json.data;
}

export const cloudOp = (uid, op, args = []) => cloudFetch("POST", `/accounts/${uid}/ops/${op}`, { args });
