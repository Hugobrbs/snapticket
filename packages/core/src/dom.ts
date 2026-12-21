// Petit utilitaire de création de DOM : jamais d'innerHTML avec des données (pas d'injection possible).

type Child = Node | string | null | undefined | false;
type Attrs = Record<string, string | number | boolean | undefined | ((event: never) => void)>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === false) continue;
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
};

/** Garde le focus clavier (Tab, Maj+Tab) dans une fenêtre modale du widget. */
export function trapFocus(e: KeyboardEvent, container: HTMLElement, root: ShadowRoot) {
  const focusable = Array.from(
    container.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), textarea, a[href]"),
  ).filter(
    (el) =>
      !el.closest("[hidden]") &&
      (el.tagName !== "INPUT" || (el as HTMLInputElement).type !== "radio" || (el as HTMLInputElement).checked),
  );
  if (focusable.length === 0) return;
  const first = focusable[0]!;
  const last = focusable[focusable.length - 1]!;
  const active = root.activeElement;
  if (e.shiftKey && active === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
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
