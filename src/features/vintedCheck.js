// Vérification anti-robot de Vinted (DataDome) : quand Vinted répond par un captcha au lieu d'accepter une annonce,
// Navette n'insiste pas et ne cherche pas à contourner la vérification. Publications et republications s'arrêtent,
// un bandeau explique quoi faire, et tout reprend quand le vendeur clique sur « Reprendre » (ou, au plus tôt,
// après une longue pause, pour un seul essai).
import { getAcc, setAcc, log } from "../lib/storage.js";

const KEY = "vintedCheck"; // { at, where } tant que la pause dure
const AUTO_RETRY = 6 * 3600000; // un seul nouvel essai automatique au bout de 6 heures

export const isCaptcha = (e) => e?.status === 403 && /captcha-delivery|datadome|captcha/i.test(`${e.message} ${typeof e.body === "string" ? e.body : JSON.stringify(e.body || "")}`);

// Page de vérification que Vinted a demandée (hébergée par DataDome). Seule cette adresse est gardée et proposée :
// le vendeur l'ouvre et fait lui-même la vérification ; elle vaut ensuite pour tout vinted.fr dans son navigateur.
export function captchaUrl(e) {
  const raw = (e?.body && typeof e.body === "object" ? e.body.url : "") || `${e?.message || ""}`.match(/https:\/\/geo\.captcha-delivery\.com\/captcha\/\?[^"\s]+/)?.[0] || "";
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.hostname === "geo.captcha-delivery.com" ? u.href : "";
  } catch {
    return "";
  }
}

export const MESSAGE =
  "Vinted a demandé une vérification anti-robot (captcha) au lieu d'accepter l'annonce. Navette s'est arrêtée pour ne pas aggraver le blocage.";

/** Pause en cours ({ at, where }) ou null. Une pause de plus de 6 heures laisse passer un seul essai. */
export async function blocked(uid) {
  const st = await getAcc(uid, KEY, null);
  if (!st) return null;
  if (Date.now() - st.at > AUTO_RETRY && !st.retried) {
    await setAcc(uid, KEY, { ...st, retried: true });
    return null;
  }
  return st;
}

/** À appeler quand Vinted a répondu par une vérification : met en pause publications et republications. */
export async function block(uid, where, error) {
  const prev = await getAcc(uid, KEY, null);
  await setAcc(uid, KEY, { at: Date.now(), where, retried: false, url: captchaUrl(error) || prev?.url || "" });
  if (!prev || prev.retried) await log(uid, where, `${MESSAGE} Ouvrez Vinted dans votre navigateur, puis cliquez sur « Reprendre » dans Navette.`, "warn");
}

/** Le vendeur a fait le nécessaire : publications et republications reprennent. */
export async function resume(uid) {
  await chrome.storage.local.remove(`acc:${uid}:${KEY}`);
  return true;
}

export const state = (uid) => getAcc(uid, KEY, null);
