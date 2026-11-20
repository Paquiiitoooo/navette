// Page /depot : envoi des photos depuis le téléphone. Ouverte en scannant le QR code de l'extension
// (le lien porte la clé de dépôt après #, jamais envoyée dans l'adresse au serveur).
export const DEPOT_PAGE = `<!doctype html>
<html lang="fr">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#ffffff">
<title>Navette · Dépôt de photos</title>
<style>
  :root { --bg:#eff1ee; --surface:#fff; --text:#1d2224; --text-2:#4b5357; --text-3:#7d8588; --line:#dcdfdb; --line-soft:#e9ebe8;
    --ink:#252b2e; --on-ink:#fff; --brand:#d2461d; --ok:#23774a; --bad:#b3261e; --focus:#2c5c78; --r:12px; }
  @media (prefers-color-scheme: dark) { :root { --bg:#141819; --surface:#1b2022; --text:#e5e9e7; --text-2:#aab3b2; --text-3:#7c8786;
    --line:#2d3537; --line-soft:#242b2d; --ink:#e5e9e7; --on-ink:#161a1b; --ok:#62c48d; --bad:#ff8073; --focus:#8cc1dc; } }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  body { margin: 0; background: var(--bg); color: var(--text); font: 400 16px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; padding-bottom: 110px; }
  header { position: sticky; top: 0; z-index: 5; display: flex; align-items: center; gap: 10px; padding: 12px 16px; background: var(--surface); border-bottom: 1px solid var(--line); }
  header b { font-size: 17px; }
  header span { margin-left: auto; color: var(--text-3); font-size: 14px; }
  main { padding: 16px; display: flex; flex-direction: column; gap: 14px; max-width: 640px; margin: 0 auto; }
  .seg { display: grid; grid-template-columns: 1fr 1fr; background: var(--line-soft); border-radius: 10px; padding: 3px; }
  .seg button { border: 0; background: none; padding: 9px 6px; border-radius: 8px; font: inherit; font-size: 14.5px; color: var(--text-2); }
  .seg button[aria-pressed="true"] { background: var(--surface); color: var(--text); font-weight: 600; box-shadow: 0 1px 2px rgba(0,0,0,.08); }
  .hint { margin: 0; color: var(--text-2); font-size: 14.5px; }
  .card { background: var(--surface); border: 1px solid var(--line); border-radius: var(--r); padding: 12px; display: flex; flex-direction: column; gap: 10px; }
  .card.current { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink); }
  .card-head { display: flex; align-items: center; gap: 10px; }
  .card-head b { white-space: nowrap; }
  .card-head input { flex: 1; min-width: 0; }
  input[type=text] { font: inherit; font-size: 16px; padding: 9px 11px; border: 1px solid var(--line); border-radius: 9px; background: var(--surface); color: var(--text); }
  input[type=text]:focus { outline: none; border-color: var(--focus); box-shadow: 0 0 0 3px rgba(44,92,120,.18); }
  .x { border: 0; background: none; color: var(--text-3); font-size: 22px; line-height: 1; padding: 4px 6px; }
  .thumbs { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
  .thumbs:empty { display: none; }
  .th { position: relative; }
  .th img { width: 100%; aspect-ratio: 3/4; object-fit: cover; border-radius: 8px; display: block; background: var(--line-soft); }
  .th.wait img { opacity: .55; }
  .th.err img { outline: 2px solid var(--bad); }
  .th .ok { position: absolute; left: 4px; bottom: 4px; width: 16px; height: 16px; border-radius: 50%; background: var(--ok); color: #fff; font-size: 11px; line-height: 16px; text-align: center; }
  .th button { position: absolute; top: 3px; right: 3px; width: 24px; height: 24px; border-radius: 50%; border: 0; background: rgba(0,0,0,.6); color: #fff; font-size: 15px; line-height: 24px; padding: 0; }
  .btn { display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; min-height: 48px; padding: 0 16px; border: 1px solid var(--line); border-radius: 11px;
    background: var(--surface); color: var(--text); font: inherit; font-weight: 600; }
  .btn.primary { background: var(--ink); border-color: var(--ink); color: var(--on-ink); }
  .btn.dashed { border-style: dashed; color: var(--text-2); }
  .btn:disabled { opacity: .45; }
  footer { position: fixed; left: 0; right: 0; bottom: 0; z-index: 5; padding: 12px 16px calc(12px + env(safe-area-inset-bottom)); background: var(--surface); border-top: 1px solid var(--line); }
  footer .inner { max-width: 640px; margin: 0 auto; display: flex; flex-direction: column; gap: 8px; }
  .bar { height: 6px; border-radius: 3px; background: var(--line-soft); overflow: hidden; }
  .bar i { display: block; height: 100%; width: 0; background: var(--ok); transition: width .2s; }
  .status { font-size: 14px; color: var(--text-2); text-align: center; }
  .status.bad { color: var(--bad); }
  .done { text-align: center; padding: 40px 10px; display: flex; flex-direction: column; gap: 14px; align-items: center; }
  .done .tick { width: 64px; height: 64px; border-radius: 50%; background: var(--ok); color: #fff; font-size: 34px; line-height: 64px; }
  .done h1 { margin: 0; font-size: 22px; }
  .done p { margin: 0; color: var(--text-2); }
  [hidden] { display: none !important; }
</style>
</head>
<body>
<header>
  <svg width="26" height="26" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" fill="#d2461d"/><path fill="#fff" d="M17 48V16h9l12 19V16h9v32h-9L26 29v19Z"/></svg>
  <b>Dépôt de photos</b><span id="count"></span>
</header>
<main id="main"></main>
<footer id="foot" hidden><div class="inner">
  <div class="bar" id="bar" hidden><i></i></div>
  <div class="status" id="status" role="status"></div>
  <button class="btn primary" id="send">Envoyer à Navette</button>
</div></footer>
<input type="file" id="file" accept="image/*" multiple hidden>
<script>
(() => {
  const KEY_STORE = "navette-depot-key";
  const m = location.hash.match(/k=([a-f0-9]{40})/);
  if (m) { try { localStorage.setItem(KEY_STORE, m[1]); } catch {} history.replaceState(null, "", location.pathname); }
  let key = m ? m[1] : null;
  try { key = key || localStorage.getItem(KEY_STORE); } catch {}

  const $ = (s) => document.querySelector(s);
  const main = $("#main");
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  if (!key) {
    main.innerHTML = '<div class="done"><h1>Lien incomplet</h1><p>Ouvrez cette page en scannant le QR code affiché dans Navette, rubrique « Créer des annonces ».</p></div>';
    return;
  }

  // État : mode "groups" (un article = un groupe de photos) ou "loose" (en vrac, l'IA regroupe).
  const S = { mode: "groups", articles: [{ sku: "", photos: [] }], current: 0, sending: false };
  let seq = 0;

  function render() {
    const groups = S.mode === "groups";
    main.innerHTML =
      '<div class="seg" role="group" aria-label="Mode"><button data-mode="groups" aria-pressed="' + groups + '">Par article</button>' +
      '<button data-mode="loose" aria-pressed="' + !groups + '">En vrac</button></div>' +
      '<p class="hint">' + (groups
        ? "Photographiez un article, puis touchez « Article suivant ». Le SKU est facultatif : sans SKU, Navette en donne un automatiquement."
        : "Ajoutez toutes vos photos d'un coup : l'IA les regroupera par article sur l'ordinateur.") + "</p>" +
      S.articles.map((a, i) =>
        '<section class="card ' + (groups && i === S.current ? "current" : "") + '" data-i="' + i + '">' +
        (groups ? '<div class="card-head"><b>Article ' + (i + 1) + '</b><input type="text" class="sku" placeholder="SKU (facultatif)" value="' + esc(a.sku) + '" autocapitalize="characters" autocomplete="off">' +
          (S.articles.length > 1 ? '<button class="x" data-del-article aria-label="Supprimer cet article">×</button>' : "") + "</div>" : "") +
        '<div class="thumbs">' + a.photos.map((p) => '<div class="th ' + (p.state === "sent" ? "" : p.state === "error" ? "err" : "wait") + '" data-th="' + p.id + '"><img src="' + (p.thumb || "") + '" alt="" decoding="async">' +
          (p.state === "sent" ? '<span class="ok" aria-label="Envoyée">✓</span>' : "") + '<button data-del="' + p.id + '" aria-label="Retirer cette photo">×</button></div>').join("") + "</div>" +
        '<button class="btn ' + (a.photos.length ? "" : "primary") + '" data-add>' + (a.photos.length ? "Ajouter des photos" : "📷 Prendre ou choisir des photos") + "</button></section>"
      ).join("") +
      (groups ? '<button class="btn dashed" id="next">＋ Article suivant</button>' : "");
    progress();

    main.querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => switchMode(b.dataset.mode)));
    main.querySelectorAll(".card").forEach((card) => {
      const i = Number(card.dataset.i);
      card.querySelector("[data-add]").onclick = () => { S.current = i; $("#file").click(); };
      const sku = card.querySelector(".sku");
      if (sku) { sku.oninput = () => (S.articles[i].sku = sku.value.trim()); sku.onfocus = () => (S.current = i); }
      const del = card.querySelector("[data-del-article]");
      if (del) del.onclick = () => {
        if (S.articles[i].photos.length && !confirm("Supprimer l'article " + (i + 1) + " et ses photos ?")) return;
        S.articles.splice(i, 1);
        S.current = Math.min(S.current, S.articles.length - 1);
        render();
      };
      card.querySelectorAll("[data-del]").forEach((b) => (b.onclick = () => {
        const a = S.articles[i];
        a.photos = a.photos.filter((p) => String(p.id) !== b.dataset.del);
        render();
        progress();
      }));
    });
    const next = $("#next");
    if (next) next.onclick = () => {
      const last = S.articles[S.articles.length - 1];
      if (last.photos.length) S.articles.push({ sku: "", photos: [] });
      S.current = S.articles.length - 1;
      render();
      $("#file").click();
    };
  }

  function switchMode(mode) {
    if (mode === S.mode) return;
    const all = S.articles.flatMap((a) => a.photos);
    S.mode = mode;
    S.articles = [{ sku: "", photos: all }];
    S.current = 0;
    render();
  }

  // Chaque photo est préparée (miniature + version 1600 px) puis envoyée dès qu'elle est choisie, en arrière-plan :
  // au moment de toucher « Envoyer », la plupart sont déjà sur le serveur. Article et SKU sont fixés à la fin.
  const PREP = 2; // photos décodées en même temps (mémoire du téléphone)
  const UP = 3; // envois en parallèle
  let batchP = null; // dépôt en cours sur le serveur
  const waitingPrep = [];
  const waitingUp = [];
  let prepping = 0;
  let uploading = 0;

  const allPhotos = () => S.articles.flatMap((a) => a.photos);
  const alive = (p) => allPhotos().includes(p);

  function progress() {
    const list = allPhotos();
    const n = list.length;
    const sent = list.filter((p) => p.state === "sent").length;
    const failed = list.filter((p) => p.state === "error").length;
    $("#count").textContent = n ? n + " photo" + (n > 1 ? "s" : "") : "";
    $("#foot").hidden = !n;
    if (!n) return;
    $("#bar").hidden = false;
    $("#bar i").style.width = Math.round((sent / n) * 100) + "%";
    if (S.sending) return;
    setStatus(sent === n ? "Toutes les photos sont prêtes (" + n + ")." : failed ? sent + " / " + n + " prêtes · " + failed + " en échec, nouvel essai à l'envoi" : "Préparation en arrière-plan : " + sent + " / " + n + " prêtes…", failed && sent + failed === n);
  }

  function paintThumb(p) {
    const el = main.querySelector('[data-th="' + p.id + '"]');
    if (!el) return;
    el.className = "th " + (p.state === "sent" ? "" : p.state === "error" ? "err" : "wait");
    const img = el.querySelector("img");
    if (p.thumb && img.getAttribute("src") !== p.thumb) img.src = p.thumb;
    if (p.state === "sent" && !el.querySelector(".ok")) img.insertAdjacentHTML("afterend", '<span class="ok" aria-label="Envoyée">✓</span>');
  }

  const toBlob = (c, q) => new Promise((r) => c.toBlob(r, "image/jpeg", q));

  async function prepare(p) {
    const bmp = await createImageBitmap(p.file, { imageOrientation: "from-image" });
    const draw = (max, q) => {
      const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      return toBlob(c, q);
    };
    try {
      p.thumb = URL.createObjectURL(await draw(240, 0.7));
      paintThumb(p);
      p.blob = await draw(1600, 0.88);
    } finally {
      bmp.close();
    }
  }

  async function upload(p) {
    if (!batchP) batchP = api("POST", "/depot/batches", { mode: S.mode }).catch((e) => { batchP = null; throw e; });
    const batch = await batchP;
    p.batch = batch.id;
    const q = "n=" + p.id + "&name=" + encodeURIComponent(p.file.name || "photo.jpg");
    for (let attempt = 1; ; attempt++) {
      try {
        const res = await fetch("/depot/batches/" + batch.id + "/raw?" + q, { method: "POST", headers: { authorization: "Bearer " + key, "content-type": "image/jpeg" }, body: p.blob });
        if (res.status === 401) throw new Error("Lien expiré ou invalide : rescannez le QR code dans Navette.");
        const json = await res.json().catch(() => null);
        if (!json || !json.ok) throw new Error((json && json.error) || "Le serveur a répondu " + res.status);
        return;
      } catch (e) {
        if (attempt >= 3) throw e;
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
  }

  function pump() {
    while (prepping < PREP && waitingPrep.length) {
      const p = waitingPrep.shift();
      if (!alive(p)) continue;
      prepping++;
      prepare(p)
        .then(() => { if (alive(p)) waitingUp.push(p); })
        .catch(() => { p.state = "error"; p.error = "Photo illisible"; paintThumb(p); })
        .finally(() => { prepping--; progress(); pump(); });
    }
    while (uploading < UP && waitingUp.length) {
      const p = waitingUp.shift();
      if (!alive(p)) continue;
      uploading++;
      upload(p)
        .then(() => { p.state = "sent"; p.blob = null; })
        .catch((e) => { p.state = "error"; p.error = e.message; })
        .finally(() => { uploading--; paintThumb(p); progress(); pump(); });
    }
    if (!prepping && !uploading && idle) { const f = idle; idle = null; f(); }
  }
  let idle = null;
  const whenIdle = () => new Promise((r) => { idle = r; pump(); });

  $("#file").onchange = (e) => {
    const files = [...e.target.files].filter((f) => f.type.startsWith("image/") || /[.](heic|heif|jpe?g|png|webp)$/i.test(f.name));
    const a = S.articles[S.current];
    for (const f of files) {
      const p = { id: ++seq, file: f, state: "wait", thumb: "" };
      a.photos.push(p);
      waitingPrep.push(p);
    }
    e.target.value = "";
    render();
    progress();
    pump();
    window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
  };

  async function api(method, path, body) {
    const res = await fetch(path, { method, headers: { authorization: "Bearer " + key, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 401) throw new Error("Lien expiré ou invalide : rescannez le QR code dans Navette.");
    const json = await res.json().catch(() => null);
    if (!json || !json.ok) throw new Error((json && json.error) || "Le serveur a répondu " + res.status);
    return json.data;
  }

  const setStatus = (t, bad) => { const s = $("#status"); s.textContent = t; s.className = "status" + (bad ? " bad" : ""); };

  $("#send").onclick = async () => {
    const list = [];
    S.articles.forEach((a, g) => a.photos.forEach((p) => list.push({ p, group: g, sku: S.mode === "groups" ? a.sku : "" })));
    if (!list.length || S.sending) return;
    S.sending = true;
    $("#send").disabled = true;
    try {
      // Les photos en échec repartent (préparation ou envoi selon l'étape où elles ont échoué).
      for (const { p } of list) if (p.state === "error") { p.state = "wait"; (p.blob ? waitingUp : waitingPrep).push(p); paintThumb(p); }
      const tick = setInterval(() => {
        const sent = list.filter((x) => x.p.state === "sent").length;
        setStatus("Envoi : " + sent + " / " + list.length + " photos…");
      }, 400);
      await whenIdle();
      clearInterval(tick);
      const failed = list.filter((x) => x.p.state !== "sent");
      if (failed.length) throw new Error(failed.length + " photo" + (failed.length > 1 ? "s" : "") + " non envoyée" + (failed.length > 1 ? "s" : "") + " (" + (failed[0].p.error || "erreur") + "). Touchez « Envoyer » pour réessayer, ou retirez-les.");
      const batch = await batchP;
      await api("POST", "/depot/batches/" + batch.id + "/done", { mode: S.mode, photos: list.map((x) => ({ n: x.p.id, group: x.group, sku: x.sku })) });
      allPhotos().forEach((p) => p.thumb && URL.revokeObjectURL(p.thumb));
      batchP = null;
      const sentArticles = S.articles;
      S.articles = [{ sku: "", photos: [] }];
      S.current = 0;
      $("#foot").hidden = true;
      $("#count").textContent = "";
      const n = S.mode === "groups" ? sentArticles.filter((a) => a.photos.length).length : null;
      main.innerHTML = '<div class="done"><div class="tick">✓</div><h1>Photos envoyées</h1><p>' + list.length + " photo" + (list.length > 1 ? "s" : "") +
        (n ? " pour " + n + " article" + (n > 1 ? "s" : "") : "") + ".</p><p>Sur l'ordinateur, ouvrez Navette, rubrique « Créer des annonces » : le dépôt vous y attend.</p>" +
        '<button class="btn primary" id="again">Nouveau dépôt</button></div>';
      $("#again").onclick = () => render();
    } catch (e) {
      setStatus(e.message, true);
    } finally {
      S.sending = false;
      $("#send").disabled = false;
    }
  };

  window.addEventListener("beforeunload", (e) => { if (S.sending || S.articles.some((a) => a.photos.length)) e.preventDefault(); });
  render();
})();
</script>
</body>
</html>`;
