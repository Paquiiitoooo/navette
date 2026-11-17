import globals from "globals";

// Analyse statique : variables non définies, code mort, erreurs courantes.
export default [
  { ignores: ["dist/**", "server/dist/**", "node_modules/**"] },
  {
    files: ["src/**/*.js", "server/src/**/*.js", "build.mjs", "server/build.mjs"],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: "module",
      globals: { ...globals.browser, ...globals.webextensions, ...globals.serviceworker, ...globals.node },
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": ["warn", { args: "none" }],
      "no-unreachable": "error",
      "no-dupe-keys": "error",
      "no-self-assign": "error",
      "no-constant-condition": "warn",
    },
  },
];
