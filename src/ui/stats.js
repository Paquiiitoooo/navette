// Onglet « Analyse » : chiffres de chaque annonce, ce que le stock peut rapporter, courbes des vues et favoris
// (relevés quotidiens notés à chaque synchronisation), comparaisons par type, marque et prix, annonces à revoir.
import { bg, esc, eur, $, $$ } from "./bg.js";
import { coverPhoto } from "../lib/util.js";

const DAY = 86400000;
const DAY_KEY = (t) => new Date(t).toISOString().slice(0, 10);

// Type de vêtement deviné d'après le titre. L'ordre compte : « veste polaire » est une polaire.
const TYPES = [
  ["Polaire", /polaire|fleece|sherpa/i],
  ["Sweat, hoodie", /sweat|hoodie|capuche|crewneck/i],
  ["Pull, maille", /pull|maille|tricot|cardigan|gilet|col roul/i],
  ["T-shirt, polo", /t-?shirt|\btee\b|polo|débardeur|maillot/i],
  ["Chemise", /chemise/i],
  ["Veste, manteau", /veste|blouson|bomber|coupe-?vent|anorak|parka|doudoune|manteau|trench|survêtement/i],
  ["Jean, pantalon", /\bjeans?\b|pantalon|chino|cargo|jogging|jogger/i],
  ["Short", /short|bermuda/i],
  ["Chaussures", /basket|chaussure|sneaker|boots|bottes|mocassin/i],
  ["Accessoire", /casquette|bonnet|sac\b|ceinture|écharpe|gants|lunettes/i],
];
const typeOf = (title = "") => TYPES.find(([, re]) => re.test(title))?.[0] || "Autre";

const BANDS = [
  [0, 10, "Moins de 10 €"],
  [10, 15, "10 à 15 €"],
  [15, 20, "15 à 20 €"],
  [20, 30, "20 à 30 €"],
  [30, Infinity, "30 € et plus"],
];
const bandOf = (p) => BANDS.find(([a, b]) => p >= a && p < b)?.[2] || "";

const pct = (x, digits = 1) => (Number.isFinite(x) ? `${(x * 100).toFixed(digits).replace(".", ",")} %` : "—");
const num = (x, digits = 0) => (Number.isFinite(x) ? x.toLocaleString("fr-FR", { maximumFractionDigits: digits, minimumFractionDigits: digits }) : "—");
const median = (xs) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};

// ---------------- Calculs ----------------

function analyse({ items, meta, history, orders, costs }) {
  const now = Date.now();
  const price = (it) => Number(it.price?.amount ?? it.price ?? 0);
  const posted = (it) =>
    meta[it.id]?.postedAt || ((it.photo || it.photos?.[0])?.high_resolution?.timestamp ? (it.photo || it.photos[0]).high_resolution.timestamp * 1000 : meta[it.id]?.firstSeen || now);

  // Relevés quotidiens, du plus ancien au plus récent.
  const days = Object.keys(history || {}).sort();
  const snapAt = (daysAgo) => {
    const target = DAY_KEY(now - daysAgo * DAY);
    const d = [...days].reverse().find((k) => k <= target);
    return d ? history[d] : null;
  };
  const snap7 = snapAt(7);

  const rows = items.map((it) => {
    const views = Number(it.view_count) || 0;
    const favs = Number(it.favourite_count) || 0;
    const at = posted(it);
    const age = Math.max(0.25, (now - at) / DAY);
    let views7 = null;
    let favs7 = null;
    if (snap7) {
      const prev = snap7.i?.[it.id];
      if (prev) [views7, favs7] = [Math.max(0, views - prev[0]), Math.max(0, favs - prev[1])];
      else if (at > snap7.t) [views7, favs7] = [views, favs]; // mise en ligne depuis le relevé
    }
    return {
      id: String(it.id),
      title: it.title || "",
      url: it.url || "",
      photo: coverPhoto(it),
      brand: it.brand_title || "Sans marque",
      size: it.size_title || "",
      type: typeOf(it.title),
      price: price(it),
      band: bandOf(price(it)),
      reserved: !!it.is_reserved,
      age,
      views,
      favs,
      vpd: views / age,
      rate: views ? favs / views : NaN,
      views7,
      favs7,
      reposts: meta[it.id]?.repostCount || 0,
    };
  });

  // Gains par jour d'après deux relevés consécutifs (une annonce absente la veille compte depuis sa mise en ligne).
  const daily = [];
  for (let k = 1; k < days.length; k++) {
    const prev = history[days[k - 1]].i || {};
    const cur = history[days[k]].i || {};
    let v = 0;
    let f = 0;
    for (const [id, [cv, cf]] of Object.entries(cur)) {
      const p = prev[id];
      v += p ? Math.max(0, cv - p[0]) : cv;
      f += p ? Math.max(0, cf - p[1]) : cf;
    }
    daily.push({ day: days[k], views: v, favs: f });
  }

  // Ventes : rythme, remise réelle par rapport au prix de mise en ligne, part des coûts.
  const sold = (orders?.sold || []).map((o) => ({ ...o, t: new Date(o.date).getTime(), type: typeOf(o.title) })).filter((o) => Number.isFinite(o.t));
  const since = (d) => sold.filter((o) => o.t >= now - d * DAY);
  const last30 = since(30);
  const last56 = since(56);
  const perWeek = last56.length / 8;
  const ratios = sold.map((o) => o.amount / (meta[o.itemId]?.originalPrice || NaN)).filter((r) => Number.isFinite(r) && r > 0.2 && r <= 1.2);
  const priceRatio = ratios.length >= 3 ? ratios.reduce((a, b) => a + b, 0) / ratios.length : null;
  const withCost = sold.filter((o) => Number(costs[o.tid]?.cost) > 0);
  const costShare = withCost.length >= 3 ? withCost.reduce((a, o) => a + Number(costs[o.tid].cost) + (Number(costs[o.tid].extra) || 0), 0) / withCost.reduce((a, o) => a + o.amount, 0) : null;
  const avgSale = sold.length ? sold.reduce((a, o) => a + o.amount, 0) / sold.length : NaN;
  const sellDays = sold.map((o) => (meta[o.itemId]?.firstSeen ? (o.t - meta[o.itemId].firstSeen) / DAY : NaN)).filter((d) => d >= 0 && d < 365);

  // Ventes par semaine (12 dernières), du plus ancien au plus récent.
  const weekStart = (t) => {
    const d = new Date(t);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return d.getTime();
  };
  const thisWeek = weekStart(now);
  const weeks = Array.from({ length: 12 }, (_, k) => {
    const start = thisWeek - (11 - k) * 7 * DAY;
    const list = sold.filter((o) => o.t >= start && o.t < start + 7 * DAY);
    return { start, count: list.length, amount: list.reduce((a, o) => a + o.amount, 0) };
  });

  const active = rows.filter((r) => !r.reserved);
  const stock = active.reduce((a, r) => a + r.price, 0);
  const totalViews = rows.reduce((a, r) => a + r.views, 0);
  const totalFavs = rows.reduce((a, r) => a + r.favs, 0);
  const has7 = !!snap7;

  // Comparaisons par groupe : annonces en ligne et ventes rattachées au même groupe.
  const brands = [...new Set(rows.map((r) => r.brand).filter((b) => b !== "Sans marque"))];
  const brandOfSale = (title = "") => brands.find((b) => title.toLowerCase().includes(b.toLowerCase())) || null;
  const group = (key, saleKey) => {
    const m = new Map();
    for (const r of rows) {
      const g = m.get(r[key]) || { name: r[key], n: 0, views: 0, favs: 0, vpd: 0, sold: 0, revenue: 0 };
      g.n++;
      g.views += r.views;
      g.favs += r.favs;
      g.vpd += r.vpd;
      m.set(r[key], g);
    }
    if (saleKey)
      for (const o of sold) {
        const k = saleKey(o);
        if (!k) continue;
        const g = m.get(k) || { name: k, n: 0, views: 0, favs: 0, vpd: 0, sold: 0, revenue: 0 };
        g.sold++;
        g.revenue += o.amount;
        m.set(k, g);
      }
    return [...m.values()].map((g) => ({ ...g, avgViews: g.n ? g.views / g.n : NaN, avgFavs: g.n ? g.favs / g.n : NaN, rate: g.views ? g.favs / g.views : NaN }));
  };

  return {
    rows,
    daily,
    weeks,
    has7,
    days,
    kpi: {
      active: active.length,
      reserved: rows.length - active.length,
      stock,
      totalViews,
      totalFavs,
      views7: has7 ? rows.reduce((a, r) => a + (r.views7 || 0), 0) : null,
      favs7: has7 ? rows.reduce((a, r) => a + (r.favs7 || 0), 0) : null,
      rate: totalViews ? totalFavs / totalViews : NaN,
      medianAge: median(active.map((r) => r.age)),
      sales30: last30.length,
      revenue30: last30.reduce((a, o) => a + o.amount, 0),
      perWeek,
      avgSale,
      sellDays: median(sellDays),
      sellDaysN: sellDays.length,
      dead: active.filter((r) => r.age >= 7 && !r.favs).length,
    },
    money: {
      stock,
      priceRatio,
      realistic: priceRatio ? stock * priceRatio : null,
      costShare,
      profit: priceRatio && costShare != null ? stock * priceRatio * (1 - costShare) : null,
      weeksToClear: perWeek > 0 ? active.length / perWeek : null,
      next30: perWeek > 0 && Number.isFinite(avgSale) ? perWeek * (30 / 7) * avgSale : null,
      ratiosN: ratios.length,
      costN: withCost.length,
    },
    byType: group("type", (o) => o.type),
    byBrand: group("brand", (o) => brandOfSale(o.title)),
    byBand: group("band", null).sort((a, b) => BANDS.findIndex((x) => x[2] === a.name) - BANDS.findIndex((x) => x[2] === b.name)),
  };
}

// Constats en une phrase, seulement quand les chiffres le permettent (au moins 3 annonces par groupe).
function insights(a) {
  const out = [];
  const solid = (list) => list.filter((g) => g.n >= 3 && g.views >= 30 && Number.isFinite(g.rate));
  const types = solid(a.byType).sort((x, y) => y.rate - x.rate);
  if (types.length >= 2) {
    const [best, worst] = [types[0], types[types.length - 1]];
    if (best.rate > worst.rate * 1.4)
      out.push(`<b>${esc(best.name)}</b> plaît le plus : ${pct(best.rate)} des vues finissent en favori, contre ${pct(worst.rate)} pour <b>${esc(worst.name)}</b>.`);
  }
  const brands = solid(a.byBrand).sort((x, y) => y.rate - x.rate);
  if (brands.length >= 2) out.push(`Marque la plus aimée : <b>${esc(brands[0].name)}</b> (${pct(brands[0].rate)} de favoris par vue, ${brands[0].n} annonces).`);
  const bands = solid(a.byBand).sort((x, y) => y.avgViews - x.avgViews);
  if (bands.length >= 2) out.push(`Les annonces à <b>${esc(bands[0].name.toLowerCase())}</b> sont les plus regardées (${num(bands[0].avgViews)} vues en moyenne).`);
  const k = a.kpi;
  if (k.active && k.dead / k.active >= 0.3)
    out.push(`<b>${k.dead} annonces sur ${k.active}</b> n'ont aucun favori après une semaine en ligne : revoyez d'abord leur photo principale et leur prix, puis republiez-les.`);
  if (a.money.priceRatio && a.money.priceRatio < 0.95) out.push(`Vos ventes se font en moyenne à <b>${pct(a.money.priceRatio, 0)}</b> du prix de mise en ligne (offres et négociations comprises).`);
  if (k.sellDaysN >= 3) out.push(`Une annonce met en moyenne <b>${num(k.sellDays)} jours</b> à se vendre (médiane sur ${k.sellDaysN} ventes).`);
  return out;
}

// ---------------- Graphiques ----------------

// Barres verticales d'une seule série, avec infobulle au survol et au focus clavier.
function barChart(data, { label, empty }) {
  if (!data.length || data.every((d) => !d.value)) return `<div class="empty small">${esc(empty)}</div>`;
  const W = 420;
  const H = 200;
  const pad = { t: 10, r: 8, b: 24, l: 36 };
  const max = Math.max(...data.map((d) => d.value));
  const step = Math.pow(10, Math.floor(Math.log10(max || 1)));
  const top = Math.ceil(max / step) * step || 1;
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const bw = iw / data.length;
  const y = (v) => pad.t + ih - (v / top) * ih;
  const ticks = [0, top / 2, top];
  const every = Math.ceil(data.length / 8);
  return `<div class="st-chart" role="img" aria-label="${esc(label)}">
    <svg viewBox="0 0 ${W} ${H}" aria-hidden="true">
      ${ticks.map((t) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}" class="st-grid"/><text x="${pad.l - 6}" y="${y(t) + 4}" class="st-tick" text-anchor="end">${num(t)}</text>`).join("")}
      ${data
        .map((d, i) => {
          const h = Math.max(d.value ? 2 : 0, (d.value / top) * ih);
          const x = pad.l + i * bw + 1;
          const w = Math.max(1, bw - 2);
          const r = Math.min(4, w / 2, h);
          const x2 = x + w;
          const yb = pad.t + ih;
          const yt = yb - h;
          const path = h ? `M${x},${yb} V${yt + r} Q${x},${yt} ${x + r},${yt} H${x2 - r} Q${x2},${yt} ${x2},${yt + r} V${yb} Z` : "";
          return `<g class="st-bar" data-tip="${esc(d.tip)}" tabindex="0"><rect x="${pad.l + i * bw}" y="${pad.t}" width="${bw}" height="${ih}" class="st-hit"/>${path ? `<path d="${path}"/>` : ""}</g>
            ${(data.length - 1 - i) % every === 0 ? `<text x="${pad.l + i * bw + bw / 2}" y="${H - 6}" class="st-tick" text-anchor="middle">${esc(d.label)}</text>` : ""}`;
        })
        .join("")}
    </svg><div class="st-tip" hidden></div></div>`;
}

function bindTips(root) {
  for (const chart of $$(".st-chart", root)) {
    const tip = $(".st-tip", chart);
    const show = (g, x, yy) => {
      tip.textContent = g.dataset.tip;
      tip.hidden = false;
      const box = chart.getBoundingClientRect();
      const half = tip.offsetWidth / 2;
      tip.style.left = `${Math.min(Math.max(half, x - box.left), box.width - half)}px`;
      tip.style.top = `${Math.max(0, yy - box.top - 8)}px`;
      $$(".st-bar", chart).forEach((b) => b.classList.toggle("on", b === g));
    };
    const hide = () => {
      tip.hidden = true;
      $$(".st-bar", chart).forEach((b) => b.classList.remove("on"));
    };
    for (const g of $$(".st-bar", chart)) {
      g.onmousemove = (e) => show(g, e.clientX, e.clientY);
      g.onfocus = () => {
        const r = g.getBoundingClientRect();
        show(g, r.left + r.width / 2, r.top + 20);
      };
      g.onblur = hide;
    }
    chart.onmouseleave = hide;
  }
}

// ---------------- Vue ----------------

const shortDay = (k) => new Date(`${k}T12:00:00`).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });

function groupTable(list, { title, help, withSales, keepOrder }) {
  const rows = list.filter((g) => g.n || g.sold);
  if (!keepOrder) rows.sort((a, b) => b.n - a.n || b.sold - a.sold);
  const maxRate = Math.max(0.0001, ...rows.map((g) => (Number.isFinite(g.rate) ? g.rate : 0)));
  return `<section class="panel section st-group"><div class="st-ghead"><h3>${esc(title)}</h3><p class="muted small">${help}</p></div>
    <div class="table-wrap"><table><thead><tr><th></th><th class="num">En ligne</th><th class="num">Vues moy.</th><th class="num">Favoris moy.</th><th>Favoris par vue</th>${withSales ? `<th class="num" title="Ventes de tout l'historique rattachées à ce groupe d'après le titre">Vendus</th><th class="num">Encaissé</th>` : ""}</tr></thead>
    <tbody>${rows
      .map(
        (g) => `<tr><td>${esc(g.name)}</td><td class="num">${g.n}</td><td class="num">${num(g.avgViews)}</td><td class="num">${num(g.avgFavs, 1)}</td>
        <td><span class="st-meter"><i style="width:${Number.isFinite(g.rate) ? Math.round((g.rate / maxRate) * 100) : 0}%"></i></span> <span class="small">${pct(g.rate)}</span></td>
        ${withSales ? `<td class="num">${g.sold || "—"}</td><td class="num money">${g.revenue ? eur(g.revenue) : "—"}</td>` : ""}</tr>`,
      )
      .join("")}</tbody></table></div></section>`;
}

function itemList(list, empty, extra) {
  if (!list.length) return `<p class="muted small">${empty}</p>`;
  return `<ul class="st-list">${list
    .map(
      (r) => `<li>${r.photo ? `<img class="thumb" src="${esc(r.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer"/>` : `<span class="thumb"></span>`}
      <div><a href="${esc(r.url)}" target="_blank" class="title">${esc(r.title)}</a><div class="muted small">${extra(r)}</div></div></li>`,
    )
    .join("")}</ul>`;
}

const COLS = [
  ["title", "Annonce"],
  ["type", "Type"],
  ["price", "Prix", true],
  ["age", "En ligne", true],
  ["views", "Vues", true],
  ["vpd", "Vues / jour", true],
  ["views7", "Vues 7 j", true],
  ["favs", "Favoris", true],
  ["rate", "Favoris / vue", true],
  ["reposts", "Republiée", true],
];

export async function statsView(root) {
  root.innerHTML = `<div class="page-head"><div><h1>Analyse</h1><p class="lede" style="margin:0">Chargement des chiffres…</p></div></div>`;
  const [items, meta, history, orders, costs] = await Promise.all([
    bg("items", false),
    bg("getData", "itemMeta", {}),
    bg("getData", "statsHistory", {}),
    bg("getData", "orders", { sold: [] }),
    bg("getData", "costs", {}),
  ]);
  const a = analyse({ items: items || [], meta: meta || {}, history: history || {}, orders: orders || {}, costs: costs || {} });
  const k = a.kpi;
  const m = a.money;
  const tips = insights(a);
  const since = a.days.length ? new Date(`${a.days[0]}T12:00:00`).toLocaleDateString("fr-FR", { day: "numeric", month: "long" }) : null;

  const views30 = a.daily.slice(-30).map((d) => ({ label: shortDay(d.day), value: d.views, tip: `${shortDay(d.day)} : ${num(d.views)} vues` }));
  const favs30 = a.daily.slice(-30).map((d) => ({ label: shortDay(d.day), value: d.favs, tip: `${shortDay(d.day)} : ${num(d.favs)} favoris` }));
  const weeks = a.weeks.map((w) => ({
    label: new Date(w.start).toLocaleDateString("fr-FR", { day: "numeric", month: "short" }),
    value: w.count,
    tip: `Semaine du ${new Date(w.start).toLocaleDateString("fr-FR", { day: "numeric", month: "long" })} : ${w.count} vente${w.count > 1 ? "s" : ""}, ${eur(w.amount)}`,
  }));
  const noHistory = "Les courbes se remplissent jour après jour : Navette note les vues et favoris de chaque annonce à chaque synchronisation (toutes les 30 minutes). Revenez demain.";

  const active = a.rows.filter((r) => !r.reserved);
  const medViews = median(active.map((r) => r.views));
  const dead = active.filter((r) => r.age >= 7 && !r.favs).sort((x, y) => y.age - x.age).slice(0, 8);
  const seenNoFav = active.filter((r) => !r.favs && r.views >= Math.max(15, medViews * 1.5)).sort((x, y) => y.views - x.views).slice(0, 6);
  const best = active.filter((r) => r.views >= 10).sort((x, y) => y.rate - x.rate || y.favs - x.favs).slice(0, 6);

  root.innerHTML = `<div class="page-head"><div><h1>Analyse</h1>
      <p class="lede" style="margin:0">Les chiffres de chaque annonce, ce que votre stock peut rapporter et ce qui marche le mieux.${since ? ` Historique depuis le ${since}.` : ""}</p></div></div>

    <div class="figures">
      <div><div class="l">Annonces en ligne</div><div class="v">${k.active}</div>${k.reserved ? `<div class="muted small">+ ${k.reserved} réservée${k.reserved > 1 ? "s" : ""}</div>` : ""}</div>
      <div><div class="l">Vues (total actuel)</div><div class="v">${num(k.totalViews)}</div>${k.views7 != null ? `<div class="muted small">+ ${num(k.views7)} sur 7 jours</div>` : ""}</div>
      <div><div class="l">Favoris (total actuel)</div><div class="v">${num(k.totalFavs)}</div>${k.favs7 != null ? `<div class="muted small">+ ${num(k.favs7)} sur 7 jours</div>` : ""}</div>
      <div><div class="l">Favoris par vue</div><div class="v">${pct(k.rate)}</div><div class="muted small">sur toutes les annonces</div></div>
      <div><div class="l">Ventes sur 30 jours</div><div class="v">${k.sales30}</div><div class="muted small">${eur(k.revenue30)} encaissés</div></div>
      <div><div class="l">Sans favori après 7 jours</div><div class="v">${k.dead}</div><div class="muted small">sur ${k.active} en ligne</div></div>
    </div>

    <section class="section"><div class="section-head"><div><h2>Ce que votre stock peut rapporter</h2>
      <p>Sur Vinted, c'est l'acheteur qui paie les frais de protection : vous encaissez le prix de vente. Les estimations s'appuient sur vos ventes passées.</p></div></div>
      <div class="figures">
        <div><div class="l">Si tout part au prix affiché</div><div class="v">${eur(m.stock)}</div><div class="muted small">${k.active} annonces en ligne</div></div>
        <div><div class="l">Estimation réaliste</div><div class="v">${m.realistic != null ? eur(m.realistic) : "—"}</div><div class="muted small">${m.priceRatio ? `ventes à ${pct(m.priceRatio, 0)} du prix, en moyenne (${m.ratiosN} ventes)` : "il faut au moins 3 ventes suivies par Navette"}</div></div>
        <div><div class="l">Bénéfice estimé</div><div class="v">${m.profit != null ? eur(m.profit) : "—"}</div><div class="muted small">${m.costShare != null ? `coûts d'achat : ${pct(m.costShare, 0)} du prix (${m.costN} ventes)` : `renseignez le coût d'achat de 3 ventes dans <a href="#finance">Finances</a>`}</div></div>
        <div><div class="l">Encaissement probable sur 30 jours</div><div class="v">${m.next30 != null ? eur(m.next30) : "—"}</div><div class="muted small">${k.perWeek ? `au rythme de ${num(k.perWeek, 1)} vente${k.perWeek >= 2 ? "s" : ""} par semaine` : "aucune vente ces 8 dernières semaines"}</div></div>
        <div><div class="l">Temps pour tout écouler</div><div class="v">${m.weeksToClear != null ? `${num(m.weeksToClear)} sem.` : "—"}</div><div class="muted small">au rythme des 8 dernières semaines, sans nouvelle annonce</div></div>
      </div></section>

    ${tips.length ? `<section class="section"><div class="section-head"><h2>Ce que disent vos chiffres</h2></div><div class="panel pad"><ul class="st-insights">${tips.map((t) => `<li>${t}</li>`).join("")}</ul></div></section>` : ""}

    <section class="section"><div class="section-head"><div><h2>Évolution</h2><p>Vues et favoris gagnés chaque jour, toutes annonces confondues, et ventes par semaine.</p></div></div>
      <div class="st-charts">
        <div class="panel pad"><h3>Vues par jour</h3>${barChart(views30, { label: "Vues gagnées par jour", empty: noHistory })}</div>
        <div class="panel pad"><h3>Favoris par jour</h3>${barChart(favs30, { label: "Favoris gagnés par jour", empty: noHistory })}</div>
        <div class="panel pad"><h3>Ventes par semaine</h3>${barChart(weeks, { label: "Ventes par semaine", empty: "Aucune vente sur les 12 dernières semaines." })}</div>
      </div></section>

    <section class="section"><div class="section-head"><div><h2>Ce qui marche le mieux</h2><p>Le type est deviné d'après le titre. « Favoris par vue » mesure l'envie que donne l'annonce, à nombre de vues égal.</p></div></div>
      ${groupTable(a.byType, { title: "Par type de vêtement", help: "Annonces en ligne et ventes passées.", withSales: true })}
      ${groupTable(a.byBrand, { title: "Par marque", help: "Ventes rattachées quand la marque figure dans le titre.", withSales: true })}
      ${groupTable(a.byBand, { title: "Par prix", help: "Annonces en ligne.", withSales: false, keepOrder: true })}
    </section>

    <section class="section"><div class="section-head"><h2>Annonces à regarder de près</h2></div>
      <div class="st-cols">
        <div class="panel pad"><h3>Aucun favori après 7 jours</h3><p class="muted small">À revoir : photo principale, prix, puis republication.</p>
          ${itemList(dead, "Aucune, bravo.", (r) => `${num(r.age)} jours en ligne · ${num(r.views)} vues · ${eur(r.price)}`)}</div>
        <div class="panel pad"><h3>Beaucoup vues, jamais aimées</h3><p class="muted small">On clique mais on ne garde pas : souvent le prix, la taille ou une photo qui déçoit.</p>
          ${itemList(seenNoFav, "Aucune pour l'instant.", (r) => `${num(r.views)} vues · 0 favori · ${eur(r.price)}`)}</div>
        <div class="panel pad"><h3>Vos meilleures annonces</h3><p class="muted small">Le plus de favoris par vue : à imiter pour les suivantes.</p>
          ${itemList(best, "Pas encore assez de vues.", (r) => `${pct(r.rate)} favoris par vue · ${r.favs} favoris · ${eur(r.price)}`)}</div>
      </div></section>

    <section class="section"><div class="section-head"><div><h2>Toutes les annonces</h2><p>Cliquez sur un en-tête pour trier.</p></div>
      <input id="st-filter" type="search" placeholder="Filtrer (titre, marque, type)" aria-label="Filtrer les annonces" style="min-width:240px"/></div>
      <div class="panel"><div class="table-wrap"><table class="st-table"><thead><tr><th></th>${COLS.map(([key, l, n]) => `<th class="${n ? "num" : ""}"><button class="st-sort" data-k="${key}">${l}</button></th>`).join("")}</tr></thead><tbody id="st-body"></tbody></table></div></div></section>`;

  // Tableau triable et filtrable.
  let sortKey = "vpd";
  let dir = -1;
  const draw = () => {
    const q = $("#st-filter").value.trim().toLowerCase();
    const list = a.rows
      .filter((r) => !q || `${r.title} ${r.brand} ${r.type}`.toLowerCase().includes(q))
      .sort((x, y) => {
        const [p, s] = [x[sortKey], y[sortKey]];
        if (typeof p === "string") return dir * p.localeCompare(s, "fr");
        return dir * ((Number.isFinite(p) ? p : -Infinity) - (Number.isFinite(s) ? s : -Infinity));
      });
    $("#st-body").innerHTML =
      list
        .slice(0, 500)
        .map(
          (r) => `<tr><td>${r.photo ? `<img class="thumb" src="${esc(r.photo)}" alt="" loading="lazy" referrerpolicy="no-referrer"/>` : `<span class="thumb"></span>`}</td>
          <td><a class="title" href="${esc(r.url)}" target="_blank">${esc(r.title)}</a><div class="muted small">${esc([r.brand, r.size].filter(Boolean).join(", "))}${r.reserved ? ", réservée" : ""}</div></td>
          <td class="small">${esc(r.type)}</td><td class="num money">${eur(r.price)}</td><td class="num">${num(r.age)} j</td>
          <td class="num">${num(r.views)}</td><td class="num">${num(r.vpd, 1)}</td><td class="num">${r.views7 == null ? "—" : num(r.views7)}</td>
          <td class="num">${r.favs}</td><td class="num">${pct(r.rate)}</td><td class="num">${r.reposts ? `${r.reposts} fois` : "—"}</td></tr>`,
        )
        .join("") || `<tr><td colspan="${COLS.length + 1}"><div class="empty">Aucune annonce ne correspond.</div></td></tr>`;
    for (const b of $$(".st-sort", root)) b.setAttribute("aria-sort", b.dataset.k === sortKey ? (dir > 0 ? "ascending" : "descending") : "none");
  };
  for (const b of $$(".st-sort", root))
    b.onclick = () => {
      dir = sortKey === b.dataset.k ? -dir : typeof a.rows[0]?.[b.dataset.k] === "string" ? 1 : -1;
      sortKey = b.dataset.k;
      draw();
    };
  $("#st-filter").oninput = draw;
  draw();
  bindTips(root);
}
