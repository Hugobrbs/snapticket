import { readFile } from "node:fs/promises";
import { transform, type Plugin } from "esbuild";
import { defineConfig } from "tsup";

/** Minifie le CSS du widget (src/styles.ts, src/annotate-styles.ts, src/mine-styles.ts) au build : la source reste lisible, le paquet est léger. */
const minifyStyles: Plugin = {
  name: "snapticket-minify-styles",
  setup(build) {
    build.onLoad({ filter: /[\\/]([a-z]+-)?styles\.ts$/ }, async (args) => {
      const source = await readFile(args.path, "utf8");
      const match = source.match(/\/\* css \*\/ `([\s\S]*)`;/);
      if (!match) throw new Error(`${args.path} : bloc /* css */ \`...\` introuvable`);
      const { code } = await transform(match[1]!, { loader: "css", minify: true });
      return { contents: `export const styles = ${JSON.stringify(code.trim())};`, loader: "ts" };
    });
  },
};

export default defineConfig([
  {
    // Paquet npm : modern-screenshot reste une dépendance, chargée à la première capture.
    entry: { index: "src/index.ts" },
    format: ["esm", "cjs"],
    dts: true,
    sourcemap: true,
    clean: true,
    target: "es2020",
    esbuildPlugins: [minifyStyles],
  },
  {
    // Script autonome pour les projets sans bundler : <script src=".../snapticket.global.js">.
    entry: { snapticket: "src/global.ts" },
    format: ["iife"],
    globalName: "Snapticket",
    minify: true,
    sourcemap: true,
    clean: false,
    target: "es2020",
    noExternal: [/.*/],
    esbuildPlugins: [minifyStyles],
    outExtension: () => ({ js: ".global.js" }),
  },
]);
