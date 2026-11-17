// Calculs sur les frais, sans accès au stockage : partagés entre le service worker et le tableau de bord.

export const CATEGORIES = [
  ["stock", "Achat de stock"],
  ["packaging", "Emballages"],
  ["shipping", "Envois"],
  ["transport", "Transport"],
  ["tools", "Abonnements et outils"],
  ["social", "Cotisations et impôts"],
  ["other", "Autre"],
];

/**
 * Déplie les frais (mensuels compris) en occurrences datées, entre deux mois inclus ("AAAA-MM").
 * @returns {{ id: string, date: string, label: string, category: string, amount: number, monthly: boolean, source: string, until: string|null }[]}
 */
export function occurrences(expenses, fromMonth, toMonth) {
  const out = [];
  for (const e of expenses) {
    const start = e.date.slice(0, 7);
    if (!e.monthly) {
      if (start >= fromMonth && start <= toMonth) out.push(e);
      continue;
    }
    const last = [toMonth, e.until].filter(Boolean).sort()[0];
    // Jour plafonné à 28 : la date existe tous les mois.
    const day = String(Math.min(28, Number(e.date.slice(8, 10)) || 1)).padStart(2, "0");
    let [y, m] = (start > fromMonth ? start : fromMonth).split("-").map(Number);
    for (;;) {
      const ym = `${y}-${String(m).padStart(2, "0")}`;
      if (ym > last) break;
      out.push({ ...e, date: `${ym}-${day}` });
      if (++m > 12) (m = 1), y++;
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date));
}
