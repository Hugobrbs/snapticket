import { defineConfig } from "tsup";

export default defineConfig([
  {
    entry: { index: "src/index.ts" },
    format: ["esm", "cjs"],
    dts: true,
    clean: true,
    target: "node22",
    external: ["@babel/core"],
  },
  {
    // webpack et Turbopack attendent module.exports = fonction du loader.
    entry: { loader: "src/loader.ts" },
    format: ["cjs"],
    clean: false,
    target: "node22",
    external: ["@babel/core"],
    footer: { js: "module.exports = Object.assign(module.exports.default, module.exports);" },
  },
]);
