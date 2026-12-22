import { h } from "./dom";

// =============================================================================
// Déplacement à la souris, au doigt ou au clavier d'un élément du widget : boutons, recette, dictée.
//
// La position est un écart (--st-mx, --st-my) avec le coin d'origine : la feuille de style l'applique. L'écart
// demandé est gardé tel quel, et borné à l'affichage : une fenêtre rétrécie puis agrandie le retrouve.
// =============================================================================

const STORAGE_KEY = "snapticket:moved";
/** En deçà, c'est un clic qui tremble, pas un déplacement. */
const THRESHOLD_PX = 5;
const MARGIN_PX = 8;
const KEY_STEP_PX = 24;

interface Offset {
  x: number;
  y: number;
}

export interface MoveOptions {
  /** L'élément déplacé. */
  element: HTMLElement;
  /** Nom de la position mémorisée. */
  name: string;
  /** Zone qui se laisse saisir, relue à chaque appui (son contenu peut être redessiné). Défaut : tout l'élément. */
  handle?: string;
  /** Un appui sur ces éléments ne déplace rien. */
  ignore?: string;
  /** Hauteur à garder à l'écran. Défaut : celle de l'élément. */
  height?: () => number;
  /** L'élément suit --st-my par sa propriété top (sa hauteur change), et non par une translation. */
  byTop?: boolean;
  /** false : l'élément reste à sa place (bandeau plein écran sur mobile). */
  enabled?: () => boolean;
  onMoved?: (top: number) => void;
}

function readOffset(name: string): Offset {
  try {
    const { x, y } = JSON.parse(localStorage.getItem(`${STORAGE_KEY}:${name}`) ?? "{}") as Partial<Offset>;
    return { x: Number.isFinite(x) ? x! : 0, y: Number.isFinite(y) ? y! : 0 };
  } catch {
    return { x: 0, y: 0 };
  }
}

function saveOffset(name: string, { x, y }: Offset) {
  try {
    if (x || y) localStorage.setItem(`${STORAGE_KEY}:${name}`, JSON.stringify({ x: Math.round(x), y: Math.round(y) }));
    else localStorage.removeItem(`${STORAGE_KEY}:${name}`);
  } catch {
    // Stockage refusé : la position vaut pour cette page.
  }
}

/** Poignée : se glisse, se déplace aux flèches, et un double-clic remet l'élément à sa place. */
export const grip = (label: string, hint: string) => h("button", { class: "grip", type: "button", "aria-label": label, title: hint });

/** Rend l'élément déplaçable. Renvoie le nettoyage. */
export function movable(o: MoveOptions): () => void {
  const { element } = o;
  let wanted = readOffset(o.name);
  let shown: Offset = { x: 0, y: 0 };

  const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

  const apply = () => {
    const width = element.offsetWidth;
    if (!width || o.enabled?.() === false) return; // caché : replacé dès qu'il réapparaît (ResizeObserver)
    // offsetLeft et offsetTop ignorent les translations : c'est la place d'origine, même pendant une animation.
    const left = element.offsetLeft;
    const top = element.offsetTop - (o.byTop ? shown.y : 0);
    const viewWidth = document.documentElement.clientWidth;
    shown = {
      x: clamp(wanted.x, MARGIN_PX - left, viewWidth - MARGIN_PX - width - left),
      y: clamp(wanted.y, MARGIN_PX - top, innerHeight - MARGIN_PX - (o.height?.() ?? element.offsetHeight) - top),
    };
    // À sa place d'origine, l'élément y reste, même si la marge de l'app est plus petite que la nôtre.
    if (!wanted.x) shown.x = 0;
    if (!wanted.y) shown.y = 0;
    element.style.setProperty("--st-mx", `${shown.x}px`);
    element.style.setProperty("--st-my", `${shown.y}px`);
    o.onMoved?.(top + shown.y);
  };

  const moveTo = (next: Offset, save: boolean) => {
    wanted = next;
    apply();
    if (!save) return;
    // Lâché contre un bord : on retient la place visible, pas le point hors de l'écran.
    wanted = shown;
    saveOffset(o.name, wanted);
  };

  let stopDrag: (() => void) | null = null;
  /** Le clic produit par le relâchement est encore attendu. */
  let release: (() => void) | null = null;

  const onDown = (e: PointerEvent) => {
    release?.(); // un nouvel appui : son clic est voulu, même juste après un déplacement
    const target = e.target as Element;
    if (stopDrag || e.button !== 0 || !e.isPrimary || o.enabled?.() === false) return;
    if ((o.handle && !target.closest(o.handle)) || (o.ignore && target.closest(o.ignore))) return;
    const start = { x: e.clientX, y: e.clientY };
    let from = shown;
    let dragging = false;

    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== e.pointerId) return;
      if (!event.buttons) return end(); // relâché hors de la fenêtre, sans que la page l'apprenne
      const x = event.clientX - start.x;
      const y = event.clientY - start.y;
      if (!dragging) {
        if (Math.hypot(x, y) < THRESHOLD_PX) return;
        dragging = true;
        from = shown;
        element.classList.add("moving");
        // Seulement maintenant : capturé dès l'appui, le pointeur priverait les boutons de leur clic.
        element.setPointerCapture?.(e.pointerId);
      }
      event.preventDefault();
      moveTo({ x: from.x + x, y: from.y + y }, false);
    };
    const end = () => {
      stopDrag?.();
      if (!dragging) return;
      moveTo(shown, true);
      // Le relâchement produit un clic : il ne doit pas ouvrir le bouton qu'on vient de déplacer.
      const swallow = (event: Event) => {
        event.preventDefault();
        event.stopImmediatePropagation();
        release?.();
      };
      const timer = setTimeout(() => release?.(), 50);
      release = () => {
        release = null;
        clearTimeout(timer);
        element.removeEventListener("click", swallow, { capture: true });
      };
      element.addEventListener("click", swallow, { capture: true });
    };
    const onEnd = (event: PointerEvent) => event.pointerId === e.pointerId && end();
    stopDrag = () => {
      stopDrag = null;
      element.classList.remove("moving");
      // Relâché hors de la fenêtre : le navigateur (Firefox) la garderait, et le clic suivant raterait son bouton.
      if (element.hasPointerCapture?.(e.pointerId)) element.releasePointerCapture(e.pointerId);
      for (const target of [root, window]) {
        target.removeEventListener("pointermove", onMove as EventListener, true);
        target.removeEventListener("pointerup", onEnd as EventListener, true);
        target.removeEventListener("pointercancel", onEnd as EventListener, true);
      }
    };
    // Dans le widget, le bouclier (shield.ts) ne laisse passer que jusqu'à la racine. Dehors, il faut window :
    // le pointeur peut sortir de l'élément avant que le déplacement ne commence.
    const root = element.getRootNode();
    for (const target of [root, window]) {
      target.addEventListener("pointermove", onMove as EventListener, true);
      target.addEventListener("pointerup", onEnd as EventListener, true);
      target.addEventListener("pointercancel", onEnd as EventListener, true);
    }
  };

  const isGrip = (e: Event) => !!(e.target as Element).closest?.(".grip");
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!step || !isGrip(e)) return;
    e.preventDefault();
    e.stopPropagation();
    moveTo({ x: shown.x + step[0]! * KEY_STEP_PX, y: shown.y + step[1]! * KEY_STEP_PX }, true);
  };
  const onDouble = (e: Event) => isGrip(e) && moveTo({ x: 0, y: 0 }, true);

  element.addEventListener("pointerdown", onDown);
  element.addEventListener("keydown", onKey);
  element.addEventListener("dblclick", onDouble);
  window.addEventListener("resize", apply);
  // Réapparition, panneau réduit ou déplié, compteur qui s'élargit : l'élément reste entier à l'écran.
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(apply) : null;
  observer?.observe(element);
  apply();

  return () => {
    stopDrag?.();
    release?.();
    observer?.disconnect();
    window.removeEventListener("resize", apply);
    element.removeEventListener("pointerdown", onDown);
    element.removeEventListener("keydown", onKey);
    element.removeEventListener("dblclick", onDouble);
  };
}
