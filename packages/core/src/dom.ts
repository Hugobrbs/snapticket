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
    } else if (name === "title") {
      setTip(el, String(value));
    } else {
      el.setAttribute(name, value === true ? "" : String(value));
    }
  }
  for (const child of children) {
    if (child !== null && child !== undefined && child !== false) el.append(child);
  }
  return el;
}

/** Infobulle du widget (tooltip.ts), et son texte pour les lecteurs d'écran s'il n'est pas déjà le nom de l'élément. */
export function setTip(el: HTMLElement, text: string) {
  el.dataset.tip = text;
  if (text === el.getAttribute("aria-label") || text === el.textContent) el.removeAttribute("aria-description");
  else el.setAttribute("aria-description", text);
}

export function clearTip(el: HTMLElement) {
  delete el.dataset.tip;
  el.removeAttribute("aria-description");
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
    // Longueur ramenée à 1 : une même animation CSS trace n'importe quelle icône.
    path.setAttribute("pathLength", "1");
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
  trash: "M3 6h18|M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2|M19 6l-1 14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1L5 6|M10 11v6|M14 11v6",
  // Œil barré : l'image ne part pas, la capture reste.
  eyeOff: "M10.6 5.1A10.4 10.4 0 0 1 12 5c5 0 9 4 10 7a13 13 0 0 1-1.7 2.9|M6.6 6.6A13.5 13.5 0 0 0 2 12c1 3 5 7 10 7a9.7 9.7 0 0 0 5.4-1.6|M9.9 9.9a3 3 0 0 0 4.2 4.2|M3 3l18 18",
  check: "M20 6 9 17l-5-5",
  user: "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2|M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z|M12 11v5|M12 8h.01",
  copies: "M9 9h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z|M3 15V5a2 2 0 0 1 2-2h10",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14z|M20 20l-4-4",
  send: "M12 19V5|M5 12l7-7 7 7",
  previous: "M15 18l-6-6 6-6",
  next: "M9 18l6-6-6-6",
  back: "M19 12H5|M12 19l-7-7 7-7",
  expand: "M6 9l6 6 6-6",
  // Liste cochée : le cahier de recette.
  checklist: "M11 6h10|M11 12h10|M11 18h10|M3 6l1.5 1.5L7.5 4.5|M3 12l1.5 1.5 3-3|M3 18l1.5 1.5 3-3",
  target: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z|M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  camera: "M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3z|M12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
};

/** Icônes des types de retour connus. Un type propre à l'app n'en a pas : son libellé suffit. */
export const TYPE_ICONS: Record<string, string> = {
  bug: "M8 9a4 4 0 0 1 8 0|M7 9h10v5a5 5 0 0 1-10 0z|M12 13v6|M9 5.5 7.5 3.5|M15 5.5l1.5-2|M7 13H3|M21 13h-4|M7.5 17 4.5 19.5|M16.5 17l3 2.5|M7 9.5 4.5 7.5|M17 9.5l2.5-2",
  improvement: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z|M19 16v4|M17 18h4|M5 17v2|M4 18h2",
  idea: "M9 18h6|M10 21h4|M12 3a6 6 0 0 0-3.6 10.8c.6.5 1 1.2 1.1 2h5c.1-.8.5-1.5 1.1-2A6 6 0 0 0 12 3z",
  question: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z|M9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.7.4-1.1.9-1.1 1.8|M12 16.5h.01",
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

/** La personne a demandé moins de mouvement. */
/** Touche d'une saisie assistée (japonais, chinois, accents composés) : elle valide un mot, pas le message. Safari ne le dit que par le code 229. */
export const inComposition = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

/** Zoom CSS posé par l'app (html { zoom }) : les places à l'écran le comptent, les longueurs CSS du widget non. */
export function zoomOf(el: Element): number {
  const known = (el as { currentCSSZoom?: number }).currentCSSZoom;
  if (known) return known;
  // Pas encore donné par tous les navigateurs (WebKit sous Linux) : le produit des zooms, jusqu'à la racine.
  let zoom = 1;
  for (let node: Element | null = el; node; node = node.parentElement ?? (node.getRootNode() as ShadowRoot).host ?? null) {
    zoom *= Number(getComputedStyle(node).getPropertyValue("zoom")) || 1;
  }
  return zoom;
}

export const stillness = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const REVEAL: KeyframeAnimationOptions = { duration: 320, easing: "cubic-bezier(0.4, 0, 0.2, 1)" };
/** Ouvertures et fermetures en cours, avec ce qu'elles visent. */
const revealing = new WeakMap<HTMLElement, { show: boolean; animation: Animation }>();

/**
 * Montre ou cache un bloc en ouvrant sa place peu à peu : ce qui suit glisse au lieu de sauter. L'espace entre
 * les blocs (gap du parent, en flex) s'ouvre avec lui.
 */
export function reveal(el: HTMLElement, show: boolean) {
  const current = revealing.get(el);
  if ((current ? current.show : !el.hidden) === show) return;
  const from = el.hidden ? 0 : el.offsetHeight;
  const faded = el.hidden ? 0 : Number(getComputedStyle(el).opacity) || 1;
  if (current) {
    current.animation.finished?.catch(() => {}); // annulée exprès : pas une erreur dans la console de l'app
    current.animation.cancel();
    revealing.delete(el);
  }
  if (typeof el.animate !== "function" || stillness() || !el.isConnected) {
    el.hidden = !show;
    return;
  }
  el.hidden = false;
  el.style.animation = "none"; // l'entrée de la feuille de style se jouerait en double
  const full = el.offsetHeight;
  const { paddingTop, paddingBottom } = getComputedStyle(el);
  const gap = Number.parseFloat(getComputedStyle(el.parentElement!).rowGap) || 0;
  const at = (height: number, opacity: number): Keyframe => {
    const part = full ? height / full : 1;
    const scaled = (value: string) => `${Number.parseFloat(value) * part || 0}px`;
    return { height: `${height}px`, marginTop: `${-gap * (1 - part)}px`, paddingTop: scaled(paddingTop), paddingBottom: scaled(paddingBottom), opacity };
  };
  el.style.overflow = "hidden";
  const animation = el.animate([at(from, faded), show ? at(full, 1) : at(0, 0)], REVEAL);
  revealing.set(el, { show, animation });
  animation.onfinish = () => {
    revealing.delete(el);
    el.style.overflow = "";
    el.hidden = !show;
  };
}

/** Change le contenu d'un bloc visible : sa hauteur suit en douceur. */
export function resize(el: HTMLElement, change: () => void) {
  const from = el.offsetHeight;
  change();
  if (el.hidden || revealing.has(el) || typeof el.animate !== "function" || stillness() || el.offsetHeight === from) return;
  el.animate([{ height: `${from}px`, overflow: "hidden" }, { height: `${el.offsetHeight}px`, overflow: "hidden" }], REVEAL);
}

const LEAVE_MS = 200;

/** Retire un élément après son animation de sortie (classe leaving), sauf si le mouvement est réduit. */
export function leave(el: HTMLElement, animate: boolean) {
  if (!animate || stillness() || !el.isConnected) {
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
