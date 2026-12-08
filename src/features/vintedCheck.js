// Vérification anti-robot de Vinted (DataDome) : quand Vinted répond par un captcha au lieu d'accepter une annonce,
// Navette n'insiste pas et ne cherche pas à contourner la vérification. Publications et republications s'arrêtent,
// un bandeau explique quoi faire, et tout reprend quand le vendeur clique sur « Reprendre » (ou, au plus tôt,
// après une longue pause, pour un seul essai).
import { getAcc, setAcc, log, noteVintedCheck } from "../lib/storage.js";
import { captchaUrlOf } from "../lib/capsolver.js";

const KEY = "vintedCheck"; // { at, where } tant que la pause dure
const AUTO_RETRY = 6 * 3600000; // un seul nouvel essai automatique au bout de 6 heures

// Page de vérification demandée par DataDome. Seule cette adresse est gardée et proposée au vendeur.
export const captchaUrl = captchaUrlOf;

export const isCaptcha = (e) => e?.status === 403 && /captcha-delivery|datadome|captcha/i.test(`${e.message} ${typeof e.body === "string" ? e.body : JSON.stringify(e.body || "")}`);

export const MESSAGE =
  "Vinted a demandé une vérification anti-robot (captcha) au lieu d'accepter l'annonce. Navette a d'abord essayé de la résoudre avec CapSolver, puis s'est arrêtée pour ne pas aggraver le blocage.";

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
  // Deux vérifications rapprochées : toutes les automatisations repassent au rythme très prudent pendant 48 h.
  if (await noteVintedCheck()) await log(uid, where, "Vérifications Vinted répétées : rythme très prudent pendant 48 h (réversible dans Automatisations).", "warn");
}

/** Le vendeur a fait le nécessaire : publications et republications reprennent. */
export async function resume(uid) {
  await chrome.storage.local.remove(`acc:${uid}:${KEY}`);
  return true;
}

export const state = (uid) => getAcc(uid, KEY, null);