// =============================================================================
// @snapticket/build
// =============================================================================
//
// vite.config.ts :
//   import { snapticketSource } from "@snapticket/build";
//   plugins: [snapticketSource({ enabled: process.env.SNAPTICKET === "1" }), react()]
//
// Vue (templates .vue) : vue({ template: { compilerOptions: { nodeTransforms: [snapticketVue()] } } })
// Babel : plugins: [snapticketBabelPlugin(process.cwd())]
// webpack / Turbopack : @snapticket/build/loader

import { addSourceAttributes, enabledByDefault, shouldTransform } from "./transform";

export { snapticketBabelPlugin, addSourceAttributes, isNativeTag, SOURCE_ATTRIBUTE } from "./transform";
export { snapticketVue, type SnapticketVueOptions } from "./vue";

export interface SnapticketSourceOptions {
  /**
   * Défaut : actif hors production (NODE_ENV). Les chemins des fichiers sont visibles dans le DOM :
   * activez-le sur un build de recette (enabled: process.env.SNAPTICKET === "1"), jamais en prod.
   */
  enabled?: boolean;
  /** Racine pour les chemins relatifs. Défaut : la racine Vite. */
  root?: string;
}

/** Plugin Vite (et Rollup). Typé sans dépendre de Vite. */
export function snapticketSource(options: SnapticketSourceOptions = {}) {
  let root = options.root ?? process.cwd();
  let enabled = options.enabled ?? enabledByDefault();
  return {
    name: "snapticket-source",
    enforce: "pre" as const,
    configResolved(config: { root: string; isProduction?: boolean }) {
      if (!options.root) root = config.root;
      if (options.enabled === undefined && config.isProduction !== undefined) enabled = !config.isProduction;
    },
    async transform(code: string, id: string) {
      if (!enabled) return null;
      const file = id.split("?")[0] ?? id;
      if (!shouldTransform(file, code)) return null;
      return addSourceAttributes(code, file, root);
    },
  };
}
