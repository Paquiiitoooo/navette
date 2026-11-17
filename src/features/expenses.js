// Frais généraux d'une boutique : tout ce qui n'est pas le coût d'un article vendu
// (emballages, envois, transport, abonnements, cotisations…), saisis à la main et rattachés à une activité.
// Un frais peut revenir chaque mois ; il est alors compté une fois par mois depuis sa date de départ.
import { getAcc, updateAcc } from "../lib/storage.js";
import { uuid } from "../lib/util.js";
import { CATEGORIES } from "../lib/expenses.js";

const KEY = "expenses";

export const listExpenses = (uid) => getAcc(uid, KEY, []);

export async function saveExpense(uid, e) {
  const clean = {
    id: e.id || uuid(),
    date: String(e.date || new Date().toISOString().slice(0, 10)).slice(0, 10),
    label: String(e.label || "").trim().slice(0, 120),
    category: CATEGORIES.some(([k]) => k === e.category) ? e.category : "other",
    amount: Math.round(Math.abs(Number(e.amount) || 0) * 100) / 100,
    monthly: Boolean(e.monthly),
    until: e.until || null,
    activity: e.activity ? String(e.activity) : null,
  };
  if (!clean.label) throw new Error("Donnez un libellé au frais.");
  if (!clean.amount) throw new Error("Indiquez un montant.");
  await updateAcc(uid, KEY, [], (list) => [...list.filter((x) => x.id !== clean.id), clean]);
  return clean;
}

export const deleteExpense = (uid, id) => updateAcc(uid, KEY, [], (list) => list.filter((x) => x.id !== id));

// Arrête un frais mensuel à la fin du mois en cours : les mois passés restent comptés.
export const stopExpense = (uid, id) =>
  updateAcc(uid, KEY, [], (list) => list.map((x) => (x.id === id ? { ...x, until: new Date().toISOString().slice(0, 7) } : x)));
