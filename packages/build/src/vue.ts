import { isAbsolute } from "node:path";
import { enabledByDefault, relativeSource, SOURCE_ATTRIBUTE } from "./transform";

// Transformation des templates Vue : ajoute data-snap-src="fichier:ligne" sur les éléments HTML
// des composants .vue (pas sur les composants, qui n'ont pas forcément un élément racine).
//
//   // vite.config.ts
//   import { snapticketVue } from "@snapticket/build";
//   vue({ template: { compilerOptions: { nodeTransforms: [snapticketVue({ enabled: process.env.SNAPTICKET === "1" })] } } })
//
// Typé sans dépendre de @vue/compiler-core : seules les quelques formes utilisées sont décrites.

const ELEMENT_NODE = 1;
const TEXT_NODE = 2;
const ATTRIBUTE_NODE = 6;
const PLAIN_ELEMENT = 0;

interface Position {
  line: number;
  column: number;
  offset: number;
}
interface SourceLocation {
  start: Position;
  end: Position;
  source: string;
}
interface VueNode {
  type: number;
  tagType?: number;
  loc: SourceLocation;
  props?: Array<{ type: number; name: string }>;
}
interface TransformContext {
  filename: string;
}

export interface SnapticketVueOptions {
  /** Défaut : actif hors production (NODE_ENV). Les chemins des fichiers sont visibles dans le DOM. */
  enabled?: boolean;
  /** Racine pour les chemins relatifs. Défaut : process.cwd(). */
  root?: string;
}

export function snapticketVue(options: SnapticketVueOptions = {}) {
  const root = options.root ?? process.cwd();
  const enabled = options.enabled ?? enabledByDefault();
  return (node: VueNode, context: TransformContext): void => {
    if (!enabled) return;
    if (node.type !== ELEMENT_NODE || node.tagType !== PLAIN_ELEMENT || !node.props) return;
    if (node.props.some((prop) => prop.type === ATTRIBUTE_NODE && prop.name === SOURCE_ATTRIBUTE)) return;
    const file = context.filename;
    if (!file || file.includes("node_modules")) return;

    const path = isAbsolute(file) ? relativeSource(root, file) : file.split("\\").join("/");
    if (!path) return;
    const value = `${path}:${node.loc.start.line}`;
    node.props.push({
      type: ATTRIBUTE_NODE,
      name: SOURCE_ATTRIBUTE,
      nameLoc: node.loc,
      value: { type: TEXT_NODE, content: value, loc: node.loc },
      loc: node.loc,
    } as { type: number; name: string });
  };
}
