import { clip, LIMITS } from "./limits";
import { isMasked } from "./mask";
import type { ElementInfo } from "./types";

/** Attribut posé au build par @snapticket/build : "chemin/fichier.tsx:ligne". */
export const SOURCE_ATTRIBUTE = "data-snap-src";

const TEST_ID_ATTRIBUTES = ["data-testid", "data-test-id", "data-test", "data-cy", "data-qa"];
const MAX_DEPTH = 8;
const MAX_TEXT = 160;

/**
 * Décrit l'élément ciblé pour le ticket. `mask` : sélecteur des zones sensibles ; un élément masqué
 * (ou dans une zone masquée) n'envoie aucun texte, et le texte d'un conteneur saute ses zones masquées.
 */
export function describeElement(el: Element, mask?: string): ElementInfo {
  const info: ElementInfo = {
    selector: clip(cssSelector(el), LIMITS.selector),
    // Nom de balise accepté par le serveur (pas de préfixe d'espace de noms « svg:rect »).
    tag: el.tagName.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 60),
  };
  const masked = mask ? isMasked(el, mask) : false;
  const text = masked ? undefined : visibleText(el, mask);
  if (text) info.text = text;
  const source = el.closest(`[${SOURCE_ATTRIBUTE}]`)?.getAttribute(SOURCE_ATTRIBUTE);
  if (source) info.source = clip(source, LIMITS.source);
  const testId = firstAttribute(el, TEST_ID_ATTRIBUTES);
  if (testId) info.testId = clip(testId, LIMITS.testId);
  const role = el.getAttribute("role");
  if (role) info.role = clip(role, LIMITS.role);
  const ariaLabel = masked ? null : el.getAttribute("aria-label");
  if (ariaLabel) info.ariaLabel = clip(ariaLabel, LIMITS.ariaLabel);
  return info;
}

/**
 * Sélecteur CSS court et unique dans le document.
 * On remonte l'arbre segment par segment et on s'arrête dès que le sélecteur ne désigne que l'élément.
 */
export function cssSelector(el: Element): string {
  const doc = el.ownerDocument;
  const parts: string[] = [];
  let node: Element | null = el;

  while (node && parts.length < MAX_DEPTH) {
    parts.unshift(anchorSegment(node, doc) ?? segment(node));
    const selector = parts.join(" > ");
    if (matchesOnly(selector, el, doc)) return selector;
    if (!node.parentElement || node.parentElement === doc.documentElement) break;
    node = node.parentElement;
  }
  return parts.join(" > ");
}

/** Segment qui identifie un élément à lui seul : id unique ou attribut de test unique. */
function anchorSegment(el: Element, doc: Document): string | null {
  if (el.id && !looksGenerated(el.id)) {
    const sel = `#${escapeIdent(el.id)}`;
    if (count(sel, doc) === 1) return sel;
  }
  for (const attr of TEST_ID_ATTRIBUTES) {
    const value = el.getAttribute(attr);
    if (value) {
      const sel = `[${attr}="${escapeString(value)}"]`;
      if (count(sel, doc) === 1) return sel;
    }
  }
  return null;
}

function segment(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const classes = Array.from(el.classList)
    .filter((c) => !looksGenerated(c))
    .slice(0, 2)
    .map((c) => `.${escapeIdent(c)}`)
    .join("");
  const parent = el.parentElement;
  if (!parent) return tag + classes;
  const sameTag = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
  if (sameTag.length === 1) return tag + classes;
  return `${tag}${classes}:nth-of-type(${sameTag.indexOf(el) + 1})`;
}

/** Classes et id produits par les outils CSS-in-JS ou les frameworks : instables d'un build à l'autre. */
function looksGenerated(value: string): boolean {
  return (
    value.length > 40 ||
    /^(css|sc|jsx|emotion|svelte|astro|ng|_)[-_]/i.test(value) ||
    /(?=[a-z]*\d)(?=\d*[a-z])[a-z\d]{5,}/i.test(value) || // hash mêlant lettres et chiffres
    /^:r[0-9a-z]+:$/.test(value) || // useId de React
    /\d{3,}/.test(value)
  );
}

function matchesOnly(selector: string, el: Element, doc: Document): boolean {
  try {
    const found = doc.querySelectorAll(selector);
    return found.length === 1 && found[0] === el;
  } catch {
    return false;
  }
}

function count(selector: string, doc: Document): number {
  try {
    return doc.querySelectorAll(selector).length;
  } catch {
    return 0;
  }
}

/** Texte de l'élément (le placeholder pour un champ : jamais sa valeur), lu nœud par nœud. */
function visibleText(el: Element, mask?: string): string | undefined {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    const placeholder = "placeholder" in el ? el.placeholder.replace(/\s+/g, " ").trim() : "";
    return placeholder ? clip(placeholder, MAX_TEXT) : undefined;
  }
  return leadingText(el, MAX_TEXT, mask) || undefined;
}

function firstAttribute(el: Element, names: string[]): string | undefined {
  for (const name of names) {
    const value = el.getAttribute(name);
    if (value) return value;
  }
  return undefined;
}

function escapeIdent(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/([^a-zA-Z0-9_-])/g, "\\$1").replace(/^(\d)/, "\\3$1 ");
}

function escapeString(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

const HOVER_TEXT = 48;

/**
 * Libellé affiché au survol, appelé à chaque changement d'élément sous le pointeur : ni sélecteur
 * (requêtes DOM), ni innerText (calcul de mise en page), et le texte est lu nœud par nœud jusqu'à
 * la longueur utile, même sur un conteneur qui englobe toute la page.
 */
export function hoverLabel(el: Element): string {
  const source = el.closest(`[${SOURCE_ATTRIBUTE}]`)?.getAttribute(SOURCE_ATTRIBUTE);
  if (source) return source;
  const tag = el.tagName.toLowerCase();
  const text = el.getAttribute("aria-label") ?? leadingText(el, HOVER_TEXT);
  if (text) return `${tag} « ${text} »`;
  if (el.id) return `${tag}#${el.id}`;
  const firstClass = el.classList[0];
  return firstClass ? `${tag}.${firstClass}` : tag;
}

// Contenus jamais lus comme texte : code, styles, modèles, et la valeur initiale d'un textarea.
const NO_TEXT = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "TEXTAREA", "SELECT"]);

/**
 * Début du texte d'un élément, sans calcul de mise en page (pas d'innerText) : on s'arrête dès
 * que la longueur utile est atteinte, même sur un conteneur qui englobe toute la page.
 * Avec `mask`, les sous-arbres masqués sont sautés.
 */
export function leadingText(el: Element, max: number, mask?: string): string {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (node.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
      const element = node as Element;
      if (NO_TEXT.has(element.tagName)) return NodeFilter.FILTER_REJECT;
      if (mask && element.matches?.(mask)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_SKIP;
    },
  });
  let text = "";
  let block: Element | null = null;
  for (let node = walker.nextNode(); node && text.length <= max; node = walker.nextNode()) {
    // Deux blocs distincts (« CA réalisé » puis « 322 416 € ») : un espace, comme à l'écran.
    const container = blockOf(node);
    if (block && container !== block) text += " ";
    block = container;
    text += node.nodeValue ?? "";
    text = text.replace(/\s+/g, " ");
  }
  return clip(text.trim(), max);
}

const INLINE = new Set([
  "A", "ABBR", "B", "BDI", "BDO", "CITE", "CODE", "DATA", "DFN", "EM", "I", "KBD", "LABEL", "MARK",
  "Q", "S", "SAMP", "SMALL", "SPAN", "STRONG", "SUB", "SUP", "TIME", "U", "VAR",
]);

/** Premier ancêtre qui n'est pas une balise de texte en ligne. */
function blockOf(node: Node): Element | null {
  let parent = node.parentElement;
  while (parent && INLINE.has(parent.tagName)) parent = parent.parentElement;
  return parent;
}


// -----------------------------------------------------------------------------
// Libellés courts des étapes de reproduction : jamais une valeur saisie, jamais le texte d'une zone masquée.
// -----------------------------------------------------------------------------

const STEP_TEXT = 60;
const BUTTON_INPUTS = new Set(["button", "submit", "reset", "image"]);

const squash = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, " ").trim();

/** Nom de balise lisible ; pour un champ qui n'est pas du texte, son type (checkbox, radio, date…). */
function kindOf(el: Element): string {
  const tag = el.tagName.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  if (el instanceof HTMLInputElement && !["text", "search", "email", "tel", "url", "number", "password", ""].includes(el.type)) {
    return el.type;
  }
  return tag;
}

/** Repli sans texte : id stable, attribut de test, ou première classe stable. */
function fallbackName(el: Element, kind: string): string {
  if (el.id && !looksGenerated(el.id)) return `${kind}#${el.id.slice(0, 60)}`;
  const testId = firstAttribute(el, TEST_ID_ATTRIBUTES);
  if (testId) return `${kind}[${testId.slice(0, 60)}]`;
  const stable = Array.from(el.classList).find((c) => !looksGenerated(c));
  return stable ? `${kind}.${stable.slice(0, 60)}` : kind;
}

const named = (kind: string, text: string) => `${kind} « ${clip(text, STEP_TEXT)} »`;

/** Libellé court d'un élément cliqué : "button « Exporter »", "a « Factures »", sinon "div#panneau". */
export function shortLabel(el: Element, mask?: string): string {
  const kind = kindOf(el);
  if (mask && isMasked(el, mask)) return kind;
  const value = el instanceof HTMLInputElement && BUTTON_INPUTS.has(el.type) ? el.getAttribute("value") : null;
  const text =
    squash(el.getAttribute("aria-label")) ||
    squash(value) ||
    leadingText(el, STEP_TEXT, mask) ||
    squash(el.getAttribute("title")) ||
    squash(el.getAttribute("alt"));
  return text ? named(kind, text) : fallbackName(el, kind);
}

/** Libellé d'un champ : son label, aria-label, placeholder ou name. Jamais sa valeur. */
export function fieldLabel(el: Element, mask?: string): string {
  const kind = kindOf(el);
  if (mask && isMasked(el, mask)) {
    // Champ masqué (mot de passe, IBAN…) : ses propres attributs peuvent porter la donnée, on les ignore.
    // Un libellé extérieur et non masqué (« Mot de passe ») reste utile et ne dit rien de la valeur.
    const outside = labelledBy(el, mask) || labelText(el, mask);
    return outside ? named(kind, outside) : kind;
  }
  const text =
    squash(el.getAttribute("aria-label")) ||
    labelledBy(el, mask) ||
    labelText(el, mask) ||
    squash(el.getAttribute("placeholder")) ||
    squash(el.getAttribute("name"));
  return text ? named(kind, text) : fallbackName(el, kind);
}

function labelledBy(el: Element, mask?: string): string {
  const ids = el.getAttribute("aria-labelledby");
  if (!ids) return "";
  const root = el.getRootNode() as Document | ShadowRoot;
  return squash(
    ids
      .split(/\s+/)
      .map((id) => {
        const target = root.getElementById?.(id);
        return target && !(mask && isMasked(target, mask)) ? leadingText(target, STEP_TEXT, mask) : "";
      })
      .join(" "),
  );
}

function labelText(el: Element, mask?: string): string {
  const labels = (el as HTMLInputElement).labels;
  const label = labels?.[0] ?? el.closest("label");
  if (!label || (mask && isMasked(label, mask))) return "";
  return leadingText(label, STEP_TEXT, mask);
}
