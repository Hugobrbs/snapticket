// =============================================================================
// Loader webpack / Turbopack
// =============================================================================
//
// next.config.ts (Turbopack) :
//   turbopack: { rules: { "*.tsx": { loaders: ["@snapticket/build/loader"] } } }
//
// webpack :
//   { test: /\.[jt]sx$/, exclude: /node_modules/, enforce: "pre", use: "@snapticket/build/loader" }
//
// À activer seulement sur les builds de recette : les attributs exposent les chemins des fichiers.

import { addSourceAttributes, enabledByDefault, shouldTransform } from "./transform";

interface LoaderContext {
  resourcePath: string;
  rootContext?: string;
  getOptions?(): { enabled?: boolean } | undefined;
  async(): (err: Error | null, code?: string, map?: unknown) => void;
}

/** Options : { enabled } (défaut : actif hors production). */
export default function snapticketLoader(this: LoaderContext, source: string) {
  const done = this.async();
  const enabled = this.getOptions?.()?.enabled ?? enabledByDefault();
  if (!enabled || !shouldTransform(this.resourcePath, source)) {
    done(null, source);
    return;
  }
  addSourceAttributes(source, this.resourcePath, this.rootContext ?? process.cwd()).then(
    (result) => done(null, result?.code ?? source, result?.map ?? undefined),
    (error: Error) => done(error),
  );
}
