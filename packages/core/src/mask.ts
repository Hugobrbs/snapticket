import { closestDeep } from "./dom";
import type { Rect } from "./types";

// Zones sensibles : jamais visibles sur la capture, et leur texte n'est jamais envoyé.

export const BASE_MASK = [
  'input[type="password"]',
  'input[autocomplete^="cc-"]',
  '[autocomplete="one-time-code"]',
  "[data-snap-mask]",
];

/** Sélecteur unique des zones masquées. Les sélecteurs invalides fournis par l'app sont ignorés (avec un avertissement). */
export function buildMask(extra: string[] = []): string {
  const valid = extra.filter((selector) => {
    try {
      document.createDocumentFragment().querySelector(selector);
      return true;
    } catch {
      console.warn(`[snapticket] sélecteur de masque invalide ignoré : ${selector}`);
      return false;
    }
  });
  return [...BASE_MASK, ...valid].join(",");
}

/** L'élément ou l'un de ses ancêtres est masqué, y compris l'hôte d'un shadow root qui le contient. */
export function isMasked(el: Element, mask: string): boolean {
  try {
    return closestDeep(el, mask) !== null;
  } catch {
    return false;
  }
}

/** Éléments masqués du document et des shadow roots ouverts, hors de l'élément exclu (le widget). */
export function findMasked(mask: string, exclude?: Element): Element[] {
  const found: Element[] = [];
  const visit = (root: Document | ShadowRoot) => {
    for (const el of Array.from(root.querySelectorAll(mask))) {
      if (!exclude?.contains(el)) found.push(el);
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const shadow = (node as Element).shadowRoot;
      if (shadow && node !== exclude) visit(shadow);
    }
  };
  try {
    visit(document);
  } catch {
    // Sélecteur refusé par le navigateur : on garde ce qui a été trouvé.
  }
  return found;
}

/** Rectangles visibles des zones masquées, en coordonnées de la fenêtre. */
export function maskedRects(mask: string, exclude?: Element): Rect[] {
  return findMasked(mask, exclude)
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0)
    .map((r) => ({ x: r.left, y: r.top, width: r.width, height: r.height }));
}
