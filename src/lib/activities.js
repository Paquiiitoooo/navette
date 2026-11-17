// Rattachement d'une vente à une activité, sans accès au stockage (utilisé par le tableau de bord).
// Ordre : choix fait sur la vente, puis activité de l'annonce vendue (par id, sinon par titre), puis activité par défaut.

export function activityResolver(activities, costs, itemMeta) {
  const valid = new Set(activities.list.map((a) => a.id));
  const ok = (id) => (id && valid.has(id) ? id : null);
  const byTitle = new Map();
  for (const m of Object.values(itemMeta)) if (m?.title && m.activity) byTitle.set(m.title, m.activity);
  return {
    sale: (o) =>
      ok(costs[o.tid]?.activity) ||
      ok(o.itemId && itemMeta[o.itemId]?.activity) ||
      ok(byTitle.get(o.title)) ||
      activities.default,
    item: (id) => ok(itemMeta[id]?.activity) || activities.default,
    expense: (e) => ok(e.activity) || activities.default,
  };
}
