// Activités d'une boutique : séparer par exemple les ventes personnelles des ventes professionnelles
// (ou d'une association, d'un dépôt-vente…). Chaque annonce, vente et frais est rattaché à une activité ;
// sans choix explicite, c'est l'activité par défaut.
import { getAcc, setAcc, updateAcc } from "../lib/storage.js";
import { uuid } from "../lib/util.js";

const DEFAULT = {
  list: [
    { id: "perso", name: "Personnel" },
    { id: "pro", name: "Professionnel" },
  ],
  default: "perso",
};

export const getActivities = (uid) => getAcc(uid, "activities", DEFAULT);

export async function saveActivity(uid, { id, name }) {
  const clean = String(name || "").trim().slice(0, 40);
  if (!clean) throw new Error("Donnez un nom à l'activité.");
  return updateAcc(uid, "activities", DEFAULT, (a) => {
    const list = a.list.filter((x) => x.id !== id);
    const entry = { id: id || uuid(), name: clean };
    const at = a.list.findIndex((x) => x.id === id);
    list.splice(at >= 0 ? at : list.length, 0, entry);
    return { ...a, list };
  });
}

export async function deleteActivity(uid, id) {
  const a = await getActivities(uid);
  if (a.list.length <= 1) throw new Error("Gardez au moins une activité.");
  const list = a.list.filter((x) => x.id !== id);
  // Ce qui était rattaché à l'activité supprimée retombe sur l'activité par défaut.
  return setAcc(uid, "activities", { list, default: a.default === id ? list[0].id : a.default });
}

export const setDefaultActivity = (uid, id) => updateAcc(uid, "activities", DEFAULT, (a) => ({ ...a, default: id }));

// Rattache des annonces à une activité (stocké avec les métadonnées de l'annonce, suivies lors des republications).
export const setItemsActivity = (uid, ids, activity) =>
  updateAcc(uid, "itemMeta", {}, (meta) => {
    for (const id of ids) meta[id] = { ...(meta[id] || {}), activity };
    return meta;
  });
