// Petit utilitaire de création de DOM : jamais d'innerHTML avec des données (pas d'injection possible).

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | null | undefined | ((event: never) => void)>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (typeof value === "function") {
      el.addEventListener(name.slice(2).toLowerCase(), value as EventListener);
    } else if (name === "class") {
      el.className = String(value);
    } else {
      el.setAttribute(name, value === true ? "" : String(value));
    }
  }
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) el.append(child);
  }
  return el;
}

/** Icône SVG à partir d'un tracé statique (constantes du code, jamais de données). */
export function icon(paths: string): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths.split("|")) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

export const ICONS = {
  // Bulle avec un plus : « signaler ».
  report: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z|M12 7v6|M9 10h6",
  close: "M18 6 6 18|M6 6l12 12",
  pen: "M12 20h9|M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z",
  list: "M9 6h11|M9 12h11|M9 18h11|M4 6h.01|M4 12h.01|M4 18h.01",
  // Chronomètre : « capture différée ».
  timer: "M10 2h4|M12 14l3-3|M12 22a8 8 0 1 0 0-16 8 8 0 0 0 0 16z",
  mic: "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z|M19 10v2a7 7 0 0 1-14 0v-2|M12 19v3",
  plus: "M12 5v14|M5 12h14",
  minimize: "M5 12h14",
  // Image : vignette d'une capture sans image.
  image: "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z|M21 15l-5-5L5 21|M9 10a1 1 0 1 0 0-2 1 1 0 0 0 0 2z",
  camera: "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z|M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
};

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

const isRadio = (el: Element): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === "radio";

/**
 * Garde le focus clavier (Tab, Maj+Tab) dans une fenêtre modale du widget. Le focus avance par nous à chaque
 * Tab, pas seulement aux bords : l'action par défaut du navigateur ne compte plus (piège à focus de la page,
 * widget déplacé dans une <dialog> modale de l'app...).
 */
export function trapFocus(e: KeyboardEvent, container: HTMLElement, root: ShadowRoot) {
  const all = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE));
  // Un groupe de boutons radio ne compte qu'une fois : la case cochée, sinon la première du groupe.
  const focusable = all.filter((el) => {
    if (el.closest("[hidden], [inert]") || el.tabIndex < 0) return false;
    if (!isRadio(el) || el.checked) return true;
    const group = all.filter((other) => isRadio(other) && other.name === el.name);
    return group[0] === el && !group.some((other) => (other as HTMLInputElement).checked);
  });
  e.preventDefault();
  const count = focusable.length;
  if (!count) return;
  const step = e.shiftKey ? -1 : 1;
  const active = root.activeElement;
  let next = active ? focusable.indexOf(active as HTMLElement) : -1;
  if (next >= 0) next += step;
  else if (active && container.contains(active)) {
    // Élément hors de la liste (titre focalisé, radio non cochée) : sa place dans l'ordre du document.
    const before = focusable.filter((el) => active.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING).length;
    next = e.shiftKey ? before - 1 : before;
  } else next = e.shiftKey ? -1 : 0;
  // Un élément peut refuser le focus (masqué par la feuille de style) : on essaie le suivant.
  for (let tries = 0; tries < count; tries++, next += step) {
    const el = focusable[((next % count) + count) % count]!;
    el.focus();
    if (root.activeElement === el) return;
  }
}

/** closest() qui traverse les frontières des shadow roots ouverts (composants web, Ionic, Lit...). */
export function closestDeep(el: Element, selector: string): Element | null {
  for (let node: Element | null = el; node; ) {
    const found = node.closest(selector);
    if (found) return found;
    // Un shadow root est un fragment (type 11) ; la racine d'un arbre détaché peut être un <a>, qui a aussi un « host ».
    const root = node.getRootNode() as ShadowRoot;
    node = root.nodeType === 11 ? (root.host ?? null) : null;
  }
  return null;
}

const LEAVE_MS = 200;

/** Retire un élément après son animation de sortie (classe leaving), sauf si le mouvement est réduit. */
export function leave(el: HTMLElement, animate: boolean) {
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!animate || reduced || !el.isConnected) {
    el.remove();
    return;
  }
  el.classList.add("leaving");
  el.inert = true;
  setTimeout(() => el.remove(), LEAVE_MS);
}

const styled = new WeakMap<ShadowRoot, Set<string>>();

/**
 * Ajoute une feuille de style au Shadow DOM du widget (une seule fois par feuille). Une feuille construite
 * (adoptedStyleSheets) n'est pas concernée par la CSP style-src : le widget reste stylé sur une page sans
 * 'unsafe-inline'. Sinon, une balise <style> avec le nonce de la page.
 */
export function applyStyles(root: ShadowRoot, css: string, nonce?: string) {
  const done = styled.get(root) ?? new Set<string>();
  if (done.has(css)) return;
  done.add(css);
  styled.set(root, done);
  try {
    if ("adoptedStyleSheets" in root && typeof CSSStyleSheet === "function" && "replaceSync" in CSSStyleSheet.prototype) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
      return;
    }
  } catch {
    // Feuilles construites indisponibles : balise <style>.
  }
  const style = h("style", {}, css);
  if (nonce) style.setAttribute("nonce", nonce);
  root.append(style);
}

/** Nonce CSP de la page, lu sur un script qui en porte un (la propriété reste lisible, l'attribut est masqué). */
export function pageNonce(): string | undefined {
  const script = document.querySelector<HTMLScriptElement>("script[nonce]");
  return script?.nonce || script?.getAttribute("nonce") || undefined;
}
