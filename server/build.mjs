// Construit le serveur en un seul fichier. Le code partagé (src/) importe lib/session.js, qui dépend
// des API Chrome : on le remplace ici par la version serveur.
import * as esbuild from "esbuild";
import path from "node:path";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";

const nodeSession = path.resolve("server/src/session-node.js");

// ---------- Version web du tableau de bord ----------
// Le même code que l'extension (src/ui/dashboard.js), qui détecte qu'il tourne hors extension et parle au serveur.
// Tout est intégré dans server.mjs : un seul fichier à déposer sur le serveur.
const web = await esbuild.build({
  entryPoints: ["src/ui/dashboard.js"],
  bundle: true,
  format: "esm",
  target: "chrome120",
  minify: true,
  write: false,
  loader: { ".svg": "text" },
  logLevel: "warning",
});
const fontFile = (subset) => `node_modules/@fontsource-variable/hanken-grotesk/files/hanken-grotesk-${subset}-wght-normal.woff2`;
const assets = {
  "dashboard.html": ["text/html; charset=utf-8", readFileSync("static/dashboard.html")],
  "dashboard.css": ["text/css; charset=utf-8", Buffer.concat([readFileSync("static/dashboard.css"), readFileSync("server/src/web.css")])],
  "dashboard.js": ["text/javascript; charset=utf-8", Buffer.from(web.outputFiles[0].contents)],
  "logo.svg": ["image/svg+xml", readFileSync("static/logo.svg")],
  "fonts/hanken-latin.woff2": ["font/woff2", readFileSync(fontFile("latin"))],
  "fonts/hanken-latin-ext.woff2": ["font/woff2", readFileSync(fontFile("latin-ext"))],
};
for (const n of [16, 32, 48, 128]) assets[`icons/${n}.png`] = ["image/png", readFileSync(`static/icons/${n}.png`)];
mkdirSync("server/.gen", { recursive: true });
writeFileSync(
  "server/.gen/web-assets.js",
  `// Généré par server/build.mjs : ne pas modifier.
export const WEB_ASSETS = {
${Object.entries(assets)
    .map(([p, [type, buf]]) => `  ${JSON.stringify(p)}: [${JSON.stringify(type)}, ${JSON.stringify(buf.toString("base64"))}],`)
    .join("\n")}
};
`,
);

await esbuild.build({
  entryPoints: ["server/src/index.js"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  outfile: "server/dist/server.mjs",
  // Version affichée par /health : le commit déployé (GitHub Actions), sinon la date de compilation.
  define: { __NAVETTE_BUILD__: JSON.stringify(process.env.GITHUB_SHA?.slice(0, 7) || new Date().toISOString()) },
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  plugins: [
    {
      name: "session-node",
      setup(build) {
        build.onResolve({ filter: /^\.\/session\.js$/ }, (args) =>
          args.importer.endsWith(path.join("src", "lib", "vinted.js")) ? { path: nodeSession } : undefined,
        );
      },
    },
  ],
  logLevel: "info",
});

// Fichier de démarrage pour Plesk (Phusion Passenger), qui charge les applications en CommonJS.
writeFileSync(
  "server/dist/app.cjs",
  `// Démarrage sous Plesk : indiquer ce fichier comme « Application Startup File ».
import("./server.mjs");
`,
);
