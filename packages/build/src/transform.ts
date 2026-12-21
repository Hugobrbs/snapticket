import { transformAsync, types as t, type PluginObj } from "@babel/core";
import path from "node:path";

/** Doit rester identique à SOURCE_ATTRIBUTE dans @snapticket/core. */
export const SOURCE_ATTRIBUTE = "data-snap-src";

// Seules les balises HTML et SVG connues reçoivent l'attribut : d'autres moteurs JSX en minuscules
// (React Three Fiber : <mesh>, <group>…) liraient "data-snap-src" comme un chemin data.snap.src et planteraient.
const TAGS = new Set(
  (
    "a abbr address area article aside audio b bdi bdo blockquote body br button canvas caption cite code col colgroup " +
    "data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 " +
    "header hgroup hr i iframe img input ins kbd label legend li main map mark menu meter nav noscript object ol optgroup " +
    "option output p picture pre progress q rp rt ruby s samp search section select slot small source span strong sub " +
    "summary sup table tbody td template textarea tfoot th thead time tr track u ul var video wbr " +
    "svg circle clipPath defs ellipse g image line linearGradient mask path pattern polygon polyline radialGradient rect " +
    "stop symbol text textPath tspan use foreignObject"
  ).split(" "),
);

/** Balise HTML ou SVG native, susceptible de recevoir l'attribut. */
export function isNativeTag(name: string): boolean {
  return TAGS.has(name) || /^[a-z][a-z0-9]*-[a-z0-9-]*$/.test(name); // éléments personnalisés (web components)
}

/** Défaut des plugins : actif hors production. Un build de recette passe enabled: true. */
export function enabledByDefault(): boolean {
  return process.env.NODE_ENV !== "production";
}

/** Chemin relatif à la racine, ou null pour un fichier hors du projet (lien symbolique, dépendance). */
export function relativeSource(root: string, file: string): string | null {
  const rel = path.relative(root, file);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/");
}

/**
 * Plugin Babel : ajoute data-snap-src="chemin/relatif.tsx:ligne" sur chaque élément HTML natif du JSX.
 * Les composants (Majuscule) sont ignorés : rien ne garantit qu'ils transmettent la prop au DOM.
 */
export function snapticketBabelPlugin(root: string): PluginObj {
  return {
    name: "snapticket-source",
    visitor: {
      JSXOpeningElement(p, state) {
        const name = p.node.name;
        if (!t.isJSXIdentifier(name) || !isNativeTag(name.name)) return;
        const line = p.node.loc?.start.line;
        if (!line) return;
        const exists = p.node.attributes.some((a) => t.isJSXAttribute(a) && a.name.name === SOURCE_ATTRIBUTE);
        if (exists) return;
        const file = relativeSource(root, state.filename ?? "");
        if (!file) return;
        p.node.attributes.push(t.jsxAttribute(t.jsxIdentifier(SOURCE_ATTRIBUTE), t.stringLiteral(`${file}:${line}`)));
      },
    },
  };
}

/** Fichiers JSX hors dépendances ; un .js n'est analysé que s'il semble contenir du JSX. */
export function shouldTransform(file: string, code?: string): boolean {
  if (/[\\/]node_modules[\\/]/.test(file)) return false;
  if (/\.[jt]sx$/.test(file)) return true;
  return /\.m?js$/.test(file) && code !== undefined && /<[a-z][\w-]*[\s/>]|<\//.test(code);
}

export async function addSourceAttributes(code: string, filename: string, root: string) {
  const result = await transformAsync(code, {
    filename,
    babelrc: false,
    configFile: false,
    retainLines: true,
    sourceMaps: true,
    parserOpts: { plugins: /\.m?jsx?$/.test(filename) ? ["jsx"] : ["jsx", "typescript"] },
    plugins: [snapticketBabelPlugin(root)],
  });
  return result?.code ? { code: result.code, map: result.map ?? null } : null;
}
