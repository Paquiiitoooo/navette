import * as esbuild from "esbuild";
import { cpSync, mkdirSync, rmSync } from "node:fs";

const watch = process.argv.includes("--watch");

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist", { recursive: true });
cpSync("static", "dist", { recursive: true });
// Police de l'interface (Hanken Grotesk, OFL), embarquée : aucune requête réseau.
mkdirSync("dist/fonts", { recursive: true });
for (const subset of ["latin", "latin-ext"]) {
  cpSync(`node_modules/@fontsource-variable/hanken-grotesk/files/hanken-grotesk-${subset}-wght-normal.woff2`, `dist/fonts/hanken-${subset}.woff2`);
}

const options = {
  entryPoints: {
    background: "src/background.js",
    content: "src/content.js",
    dashboard: "src/ui/dashboard.js",
    popup: "src/ui/popup.js",
  },
  bundle: true,
  format: "esm",
  target: "chrome120",
  outdir: "dist",
  sourcemap: watch ? "inline" : false,
  loader: { ".svg": "text" },
  logLevel: "info",
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
