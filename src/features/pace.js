// Garde de rythme commune à toutes les mises en ligne (file de publication, « Publier maintenant », envoi en lot,
// republication en file ou à l'unité). Rien la nuit, des plafonds par jour et par heure, un écart minimum entre
// deux republications. Une mise en ligne refusée ici n'est pas une erreur : elle attend son tour (retryAt).
import { getAcc, updateAcc, getConfig, cautionPhase } from "../lib/storage.js";

const LOG = "paceLog"; // [{ t, kind: "publish" | "repost" }], 48 dernières heures
const HOUR = 3600000;

export const LIMITS = {
  // Plage horaire : celle de la file de publication (« entre … h et … h »), 9 h-21 h par défaut, modifiable.
  publish: { perDay: { warmup: 5, steady: 8 }, perHour: 3 },
  repost: { perDay: 12, gapMinutes: 120 },
};

/** Erreur « pas maintenant » : la mise en ligne reste en attente jusqu'à retryAt. */
export class PaceError extends Error {
  constructor(message, retryAt) {
    super(message);
    this.pace = true;
    this.retryAt = retryAt;
  }
}

// Heure locale (fuseau du vendeur) et instant du prochain passage à une heure donnée.
function local(timeZone) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("fr-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}
const minutesUntil = (from, toHour) => ((toHour * 60 - (from.hour * 60 + from.minute) + 1440) % 1440 || 1440);

const at = (t) => new Date(t).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

/** Lève une PaceError si une mise en ligne de ce type ne peut pas partir maintenant. */
export async function guard(uid, kind) {
  const { timeZone = "Europe/Paris", startHour = 9, endHour = 21 } = (await getConfig(uid)).publish;
  const now = Date.now();
  const l = local(timeZone);
  // Plage qui peut passer minuit (ex. 9 h-2 h) ; début = fin : toute la journée.
  const open = startHour === endHour || (endHour > startHour ? l.hour >= startHour && l.hour < endHour : l.hour >= startHour || l.hour < endHour);
  if (!open) {
    const retryAt = now + minutesUntil(l, startHour) * 60000;
    throw new PaceError(`Rien n'est mis en ligne entre ${endHour} h et ${startHour} h (plage réglable dans la file de publication) : reprise vers ${at(retryAt)}.`, retryAt);
  }
  const log = (await getAcc(uid, LOG, [])).filter((e) => now - e.t < 48 * HOUR);
  const today = log.filter((e) => e.kind === kind && local(timeZone).day === dayOf(e.t, timeZone));
  const nextDay = now + minutesUntil(l, startHour) * 60000;
  if (kind === "publish") {
    const { phase } = await cautionPhase();
    const perDay = LIMITS.publish.perDay[phase];
    if (today.length >= perDay) throw new PaceError(`Plafond du jour atteint (${perDay} annonces) : reprise demain vers ${at(nextDay)}.`, nextDay);
    const lastHour = log.filter((e) => e.kind === "publish" && now - e.t < HOUR).sort((a, b) => a.t - b.t);
    if (lastHour.length >= LIMITS.publish.perHour) {
      const retryAt = lastHour[0].t + HOUR + 60000;
      throw new PaceError(`Déjà ${LIMITS.publish.perHour} annonces cette heure-ci : la suivante vers ${at(retryAt)}.`, retryAt);
    }
  } else {
    if (today.length >= LIMITS.repost.perDay) throw new PaceError(`Plafond du jour atteint (${LIMITS.repost.perDay} republications) : reprise demain vers ${at(nextDay)}.`, nextDay);
    const last = log.filter((e) => e.kind === "repost").reduce((m, e) => Math.max(m, e.t), 0);
    if (last && now - last < LIMITS.repost.gapMinutes * 60000) {
      const retryAt = last + LIMITS.repost.gapMinutes * 60000;
      throw new PaceError(`Une republication toutes les 2 h au plus : la suivante vers ${at(retryAt)}.`, retryAt);
    }
  }
}

const dayOf = (t, timeZone) => new Intl.DateTimeFormat("fr-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));

/** À appeler après une mise en ligne réussie. */
export async function note(uid, kind) {
  const now = Date.now();
  await updateAcc(uid, LOG, [], (list) => [...list.filter((e) => now - e.t < 48 * HOUR), { t: now, kind }]);
}
