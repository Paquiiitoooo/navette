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
    const total = S.articles.reduce((n, a) => n + a.photos.length, 0);
    $("#count").textContent = total ? total + " photo" + (total > 1 ? "s" : "") : "";
    $("#foot").hidden = !total;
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
        '<div class="thumbs">' + a.photos.map((p) => '<div class="th"><img src="' + p.url + '" alt=""><button data-del="' + p.id + '" aria-label="Retirer cette photo">×</button></div>').join("") + "</div>" +
        '<button class="btn ' + (a.photos.length ? "" : "primary") + '" data-add>' + (a.photos.length ? "Ajouter des photos" : "📷 Prendre ou choisir des photos") + "</button></section>"
      ).join("") +
      (groups ? '<button class="btn dashed" id="next">＋ Article suivant</button>' : "");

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

  $("#file").onchange = (e) => {
    const files = [...e.target.files].filter((f) => f.type.startsWith("image/"));
    const a = S.articles[S.current];
    for (const f of files) a.photos.push({ id: ++seq, file: f, url: URL.createObjectURL(f) });
    e.target.value = "";
    render();
    window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
  };

  // Photo réduite à 1600 px de côté, orientation du téléphone appliquée, en JPEG.
  async function toJpeg(file) {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return c.toDataURL("image/jpeg", 0.88).split(",")[1];
  }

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
    $("#bar").hidden = false;
    try {
      const batch = await api("POST", "/depot/batches", { mode: S.mode });
      for (let i = 0; i < list.length; i++) {
        setStatus("Envoi " + (i + 1) + " / " + list.length + "…");
        const { p, group, sku } = list[i];
        const data = await toJpeg(p.file);
        for (let attempt = 1; ; attempt++) {
          try { await api("POST", "/depot/batches/" + batch.id + "/photos", { data, group, sku, name: p.file.name, order: i }); break; }
          catch (e) { if (attempt >= 3) throw e; await new Promise((r) => setTimeout(r, 1500 * attempt)); }
        }
        $("#bar i").style.width = Math.round(((i + 1) / list.length) * 100) + "%";
      }
      await api("POST", "/depot/batches/" + batch.id + "/done");
      S.articles.flatMap((a) => a.photos).forEach((p) => URL.revokeObjectURL(p.url));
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
