// Diagnostic de l'API Vinted : à coller dans la console DevTools (F12) d'un onglet vinted.fr connecté.
// Ne fait que des lectures (GET). Le rapport ne contient que la STRUCTURE des réponses
// (noms de champs et types), pas les valeurs, et il est copié dans le presse-papiers.
(async () => {
  const shape = (v, d = 0) => {
    if (Array.isArray(v)) return v.length ? [shape(v[0], d + 1)] : [];
    if (v && typeof v === "object") {
      if (d > 4) return "{…}";
      const o = {};
      for (const k of Object.keys(v).slice(0, 60)) o[k] = shape(v[k], d + 1);
      return o;
    }
    return v === null ? "null" : typeof v;
  };
  const mask = (s) => String(s ?? "").replace(/\d+/g, "N").replace(/[?&](\w+)=[^&]*/g, (m, k) => `${m[0]}${k}=…`);

  const html = document.documentElement.innerHTML;
  const csrf =
    document.querySelector('meta[name="csrf-token"]')?.content ||
    html.match(/CSRF_TOKEN\\?":\\?"([^"\\]+)/)?.[1] ||
    null;
  const headers = { Accept: "application/json" };
  if (csrf) headers["X-CSRF-Token"] = csrf;
  const anon = document.cookie.match(/(?:^|; )anon_id=([^;]*)/)?.[1];
  if (anon) headers["X-Anon-Id"] = decodeURIComponent(anon);

  const get = async (path) => {
    try {
      const r = await fetch(`/api/v2${path}`, { credentials: "include", headers });
      let j = null;
      try { j = await r.json(); } catch {}
      return { status: r.status, j };
    } catch (e) {
      return { status: "fetch-error " + e.message, j: null };
    }
  };

  const R = {
    host: location.host,
    csrf_meta: !!document.querySelector('meta[name="csrf-token"]'),
    csrf_found: !!csrf,
    cookie_v_uid: /(?:^|; )v_uid=/.test(document.cookie),
    cookie_anon_id: !!anon,
  };

  const me = await get("/users/current");
  R.currentUser = { status: me.status, shape: me.j && Object.keys(me.j.user || me.j) };
  const uid = me.j?.user?.id || document.cookie.match(/(?:^|; )v_uid=(\d+)/)?.[1];
  R.uid_found = !!uid;

  const w = await get(`/wardrobe/${uid}/items?page=1&per_page=5&order=relevance`);
  R.wardrobe = { status: w.status, top: w.j && Object.keys(w.j), item: shape(w.j?.items?.[0]) };

  const firstItem = w.j?.items?.[0]?.id;
  if (firstItem) {
    const iu = await get(`/item_upload/items/${firstItem}`);
    R.itemUpload = { status: iu.status, top: iu.j && Object.keys(iu.j), item: shape(iu.j?.item) };
  }

  const n = await get("/notifications?page=1&per_page=50");
  const notifs = n.j?.notifications || [];
  R.notifications = {
    status: n.status,
    top: n.j && Object.keys(n.j),
    count: notifs.length,
    entry_types: [...new Set(notifs.map((x) => x.entry_type))],
    shape: shape(notifs[0]),
    // Une entrée par type : format du lien (chiffres masqués) et présence de mots "favori".
    samples: Object.values(
      Object.fromEntries(
        notifs.map((x) => [
          x.entry_type,
          {
            entry_type: x.entry_type,
            link: mask(x.link),
            looks_like_favourite: /favori|favourite|favorite/i.test(`${x.body} ${x.title}`),
            has_user_id: x.user_id != null,
            has_subject_id: x.subject_id != null,
          },
        ]),
      ),
    ),
  };

  const ib = await get("/inbox?page=1&per_page=5");
  const convs = ib.j?.conversations || [];
  R.inbox = { status: ib.status, top: ib.j && Object.keys(ib.j), conv: shape(convs[0]) };
  if (convs[0]) {
    const c = await get(`/conversations/${convs[0].id}`);
    const msgs = c.j?.conversation?.messages || [];
    const byType = {};
    for (const m of msgs) byType[m.entity_type] ??= shape(m);
    R.conversation = {
      status: c.status,
      convKeys: c.j?.conversation && Object.keys(c.j.conversation),
      transaction: shape(c.j?.conversation?.transaction),
      messageTypes: byType,
    };
  }

  for (const type of ["sold", "purchased"]) {
    const o = await get(`/my_orders?type=${type}&status=all&page=1&per_page=5`);
    R[`orders_${type}`] = { status: o.status, top: o.j && Object.keys(o.j), order: shape(o.j?.my_orders?.[0]) };
    const tid = o.j?.my_orders?.[0]?.transaction_id;
    if (type === "sold" && tid) {
      const t = await get(`/transactions/${tid}`);
      R.transaction = { status: t.status, shape: shape(t.j?.transaction) };
      const sid = t.j?.transaction?.shipment?.id;
      if (sid) {
        const l = await get(`/shipments/${sid}/label_url`);
        R.labelUrl = { status: l.status, top: l.j && Object.keys(l.j) };
      }
    }
  }

  const out = JSON.stringify(R, null, 1);
  try {
    copy(out);
    console.log("✅ Rapport copié dans le presse-papiers. Collez-le dans la conversation.");
  } catch {
    console.log(out);
  }
  return R;
})();
