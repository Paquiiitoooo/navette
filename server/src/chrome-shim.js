// Le code partagé lit et écrit via chrome.storage.local. Sur le serveur, on fournit la même interface.
//
// Stockage : base SQLite (node:sqlite, intégré à Node 22.13 et plus). Chaque lecture et chaque écriture va
// directement en base : plusieurs copies du serveur (redémarrage sous Plesk, par exemple) voient toujours les
// mêmes données et ne s'écrasent pas. Au premier démarrage, l'ancien store.json (et ses brouillons) y est importé.
// Sans node:sqlite (Node trop ancien), repli sur le fichier JSON d'avant.
import fs from "node:fs";
import path from "node:path";

const DATA_DIR = process.env.DATA_DIR || "./data";
const FILE = path.join(DATA_DIR, "store.json");
const BLOB_DIR = path.join(DATA_DIR, "blobs");
fs.mkdirSync(DATA_DIR, { recursive: true });

const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const keyList = (keys) => (Array.isArray(keys) ? keys : typeof keys === "string" ? [keys] : Object.keys(keys));
const withDefaults = (keys, out) => {
  if (keys && typeof keys === "object" && !Array.isArray(keys)) for (const k of Object.keys(keys)) if (!(k in out)) out[k] = keys[k];
  return out;
};

async function openSqlite() {
  let DatabaseSync;
  try {
    // Le module affiche un avertissement « expérimental » au chargement : sans conséquence.
    ({ DatabaseSync } = await import("node:sqlite"));
  } catch {
    return null;
  }
  const db = new DatabaseSync(path.join(DATA_DIR, "navette.db"));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;");
  db.exec("CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
  const q = {
    get: db.prepare("SELECT v FROM kv WHERE k = ?"),
    all: db.prepare("SELECT k, v FROM kv"),
    put: db.prepare("INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v"),
    del: db.prepare("DELETE FROM kv WHERE k = ?"),
    count: db.prepare("SELECT COUNT(*) AS n FROM kv"),
  };
  const tx = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      fn();
      db.exec("COMMIT");
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };

  // Import unique des anciennes données.
  if (q.count.get().n === 0 && fs.existsSync(FILE)) {
    const old = JSON.parse(fs.readFileSync(FILE, "utf8"));
    const blobs = fs.existsSync(BLOB_DIR) ? fs.readdirSync(BLOB_DIR).filter((f) => f.endsWith(".json")) : [];
    tx(() => {
      for (const [k, v] of Object.entries(old)) q.put.run(k, JSON.stringify(v));
      for (const f of blobs) q.put.run(decodeURIComponent(f.slice(0, -5)), fs.readFileSync(path.join(BLOB_DIR, f), "utf8"));
    });
    fs.renameSync(FILE, `${FILE}.importe-${Date.now()}`);
    console.log(`Données importées dans SQLite : ${Object.keys(old).length} clés, ${blobs.length} brouillons.`);
  }

  return {
    kind: "sqlite",
    local: {
      async get(keys) {
        if (keys === null || keys === undefined) return Object.fromEntries(q.all.all().map((r) => [r.k, JSON.parse(r.v)]));
        const out = {};
        for (const k of keyList(keys)) {
          const row = q.get.get(k);
          if (row) out[k] = JSON.parse(row.v);
        }
        return withDefaults(keys, out);
      },
      async set(items) {
        tx(() => {
          for (const [k, v] of Object.entries(items)) {
            if (v === undefined) q.del.run(k);
            else q.put.run(k, JSON.stringify(v));
          }
        });
      },
      async remove(keys) {
        tx(() => {
          for (const k of Array.isArray(keys) ? keys : [keys]) q.del.run(k);
        });
      },
    },
    flush() {},
  };
}

function openJson() {
  let store = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : {};
  let timer = null;
  const write = () => {
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store));
    fs.renameSync(tmp, FILE);
  };
  const persist = () => {
    clearTimeout(timer);
    timer = setTimeout(write, 500);
  };
  // Brouillons volumineux de la file de publication : un fichier chacun.
  fs.mkdirSync(BLOB_DIR, { recursive: true });
  const isBlob = (k) => k.includes(":pubq:");
  const blobFile = (k) => path.join(BLOB_DIR, `${encodeURIComponent(k)}.json`);
  const readBlob = (k) => (fs.existsSync(blobFile(k)) ? JSON.parse(fs.readFileSync(blobFile(k), "utf8")) : undefined);
  const allBlobs = () =>
    Object.fromEntries(fs.readdirSync(BLOB_DIR).filter((f) => f.endsWith(".json")).map((f) => [decodeURIComponent(f.slice(0, -5)), readBlob(decodeURIComponent(f.slice(0, -5)))]));
  return {
    kind: "json",
    local: {
      async get(keys) {
        if (keys === null || keys === undefined) return { ...clone(store), ...allBlobs() };
        const out = {};
        for (const k of keyList(keys)) {
          const v = isBlob(k) ? readBlob(k) : clone(store[k]);
          if (v !== undefined) out[k] = v;
        }
        return withDefaults(keys, out);
      },
      async set(items) {
        for (const [k, v] of Object.entries(items)) {
          if (isBlob(k)) fs.writeFileSync(blobFile(k), JSON.stringify(v));
          else store[k] = clone(v);
        }
        persist();
      },
      async remove(keys) {
        for (const k of Array.isArray(keys) ? keys : [keys]) {
          if (isBlob(k)) fs.rmSync(blobFile(k), { force: true });
          else delete store[k];
        }
        persist();
      },
    },
    flush() {
      clearTimeout(timer);
      write();
    },
  };
}

const backend = (await openSqlite()) || openJson();
export const storageKind = backend.kind;
export const flush = () => backend.flush();

globalThis.chrome = { storage: { local: backend.local } };
