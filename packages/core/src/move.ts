import { h, zoomOf } from "./dom";

// =============================================================================
// Déplacement à la souris, au doigt ou au clavier d'un élément du widget : boutons, recette, dictée.
//
// La position est un écart (--st-mx, --st-my) avec le coin d'origine : la feuille de style l'applique. L'écart
// demandé est gardé tel quel, et borné à l'affichage : une fenêtre rétrécie puis agrandie le retrouve.
// Déplacer ne change jamais la taille. Avec l'option resize, elle change en étirant un bord : --st-w et --st-h.
// =============================================================================

const STORAGE_KEY = "snapticket:moved";
/** En deçà, c'est un clic qui tremble, pas un déplacement. */
const THRESHOLD_PX = 5;
const MARGIN_PX = 8;
const KEY_STEP_PX = 24;

interface Offset {
  x: number;
  y: number;
  /** Taille choisie. Absente : celle de la feuille de style. */
  w?: number;
  h?: number;
}

/** Bords et coins à étirer. Pas celui du haut : on y saisit l'en-tête pour déplacer, et les deux se confondraient. */
const EDGES = ["s", "e", "w", "se", "sw"] as const;

export interface MoveOptions {
  /** L'élément déplacé. */
  element: HTMLElement;
  /** Nom de la position mémorisée. */
  name: string;
  /** Zone qui se laisse saisir, relue à chaque appui (son contenu peut être redessiné). Défaut : tout l'élément. */
  handle?: string;
  /** Un appui sur ces éléments ne déplace rien. */
  ignore?: string;
  /** Les bords s'étirent, sans descendre sous cette taille. */
  resize?: { width: number; height: number };
  /** false : l'élément reste à sa place (bandeau plein écran sur mobile). */
  enabled?: () => boolean;
}

function readOffset(name: string): Offset {
  try {
    const { x, y, w, h } = JSON.parse(localStorage.getItem(`${STORAGE_KEY}:${name}`) ?? "{}") as Partial<Offset>;
    const size = (value: unknown) => (Number.isFinite(value) && (value as number) > 0 ? (value as number) : undefined);
    return { x: Number.isFinite(x) ? x! : 0, y: Number.isFinite(y) ? y! : 0, w: size(w), h: size(h) };
  } catch {
    return { x: 0, y: 0 };
  }
}

function saveOffset(name: string, { x, y, w, h }: Offset) {
  try {
    const place = { x: Math.round(x), y: Math.round(y), ...(w && { w: Math.round(w) }), ...(h && { h: Math.round(h) }) };
    if (x || y || w || h) localStorage.setItem(`${STORAGE_KEY}:${name}`, JSON.stringify(place));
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

  /** Écran en longueurs du widget : l'app peut avoir zoomé toute la page (html { zoom }). */
  const view = () => {
    const zoom = zoomOf(element);
    // Largeur de la fenêtre sans sa barre de défilement ; scrollingElement la donne aussi sans <!DOCTYPE>.
    const page = document.scrollingElement ?? document.documentElement;
    return { zoom, width: page.clientWidth / zoom, height: innerHeight / zoom };
  };

  const setSize = (name: string, value: number | undefined) =>
    value ? element.style.setProperty(name, `${Math.round(value)}px`) : element.style.removeProperty(name);

  const apply = () => {
    if (!element.offsetWidth || o.enabled?.() === false) return; // caché : replacé dès qu'il réapparaît (ResizeObserver)
    if (o.resize) {
      setSize("--st-w", wanted.w);
      setSize("--st-h", wanted.h);
    }
    const width = element.offsetWidth;
    // offsetLeft et offsetTop ignorent les translations : c'est la place d'origine, même pendant une animation.
    const left = element.offsetLeft;
    const top = element.offsetTop;
    const viewWidth = view().width;
    shown = {
      w: wanted.w,
      h: wanted.h,
      x: clamp(wanted.x, MARGIN_PX - left, viewWidth - MARGIN_PX - width - left),
      y: clamp(wanted.y, MARGIN_PX - top, view().height - MARGIN_PX - element.offsetHeight - top),
    };
    // À sa place d'origine, l'élément y reste, même si la marge de l'app est plus petite que la nôtre.
    if (!wanted.x && !wanted.w) shown.x = 0;
    if (!wanted.y && !wanted.h) shown.y = 0;
    element.style.setProperty("--st-mx", `${shown.x}px`);
    element.style.setProperty("--st-my", `${shown.y}px`);
  };

  const moveTo = (next: Offset, save: boolean) => {
    wanted = next;
    apply();
    if (!save) return;
    // Lâché contre un bord : on retient la place visible, pas le point hors de l'écran.
    wanted = shown;
    saveOffset(o.name, wanted);
  };

  /** Place et taille à l'écran, au moment où un bord est saisi. */
  const box = () => {
    const left = element.offsetLeft + shown.x;
    const top = element.offsetTop + shown.y;
    return { left, top, right: left + element.offsetWidth, bottom: top + element.offsetHeight };
  };
  /** Étire un bord (« e », « sw »…) : le bord opposé ne bouge pas. */
  const pull = (edge: string, from: ReturnType<typeof box>, x: number, y: number, save: boolean) => {
    const min = o.resize!;
    const viewWidth = view().width;
    const { top } = from;
    let { left, right, bottom } = from;
    if (edge.includes("e")) right = clamp(right + x, left + min.width, viewWidth - MARGIN_PX);
    if (edge.includes("w")) left = clamp(left + x, MARGIN_PX, right - min.width);
    if (edge.includes("s")) bottom = clamp(bottom + y, top + min.height, view().height - MARGIN_PX);
    const next: Offset = {
      ...wanted,
      ...(/[ew]/.test(edge) && { w: right - left }),
      ...(edge.includes("s") && { h: bottom - top }),
    };
    // Selon le bord où il est ancré, changer sa largeur déplace sa place d'origine : relue une fois la taille posée.
    setSize("--st-w", next.w);
    next.x = left - element.offsetLeft;
    moveTo(next, save);
  };

  let stopDrag: (() => void) | null = null;
  /** Le clic produit par le relâchement est encore attendu. */
  let release: (() => void) | null = null;

  const onDown = (e: PointerEvent) => {
    release?.(); // un nouvel appui : son clic est voulu, même juste après un déplacement
    const target = e.target as Element;
    if (stopDrag || e.button !== 0 || !e.isPrimary || o.enabled?.() === false) return;
    const edge = target.closest<HTMLElement>(".edge")?.dataset.edge;
    if (!edge && ((o.handle && !target.closest(o.handle)) || (o.ignore && target.closest(o.ignore)))) return;
    const start = { x: e.clientX, y: e.clientY };
    let from = shown;
    let sides = box();
    let dragging = false;

    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== e.pointerId) return;
      if (!event.buttons) return end(); // relâché hors de la fenêtre, sans que la page l'apprenne
      const { zoom } = view();
      const x = (event.clientX - start.x) / zoom;
      const y = (event.clientY - start.y) / zoom;
      if (!dragging) {
        if (Math.hypot(x, y) < THRESHOLD_PX) return;
        dragging = true;
        from = shown;
        sides = box();
        element.classList.add(edge ? "resizing" : "moving");
        // Seulement maintenant : capturé dès l'appui, le pointeur priverait les boutons de leur clic.
        element.setPointerCapture?.(e.pointerId);
      }
      event.preventDefault();
      if (edge) pull(edge, sides, x, y, false);
      else moveTo({ ...wanted, x: from.x + x, y: from.y + y }, false);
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
      element.classList.remove("moving", "resizing");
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
    const [x, y] = [step[0]! * KEY_STEP_PX, step[1]! * KEY_STEP_PX];
    // Maj : le panneau grandit ou rétrécit par le bord qui a de la place, collé ou non au bord droit de l'écran.
    if (e.shiftKey && o.resize) {
      const sides = box();
      const free = sides.left > view().width - sides.right ? "w" : "e";
      if (x) pull(free, sides, free === "w" ? -x : x, 0, true);
      else pull("s", sides, 0, y, true);
    } else moveTo({ ...wanted, x: shown.x + x, y: shown.y + y }, true);
  };
  const onDouble = (e: Event) => {
    if (isGrip(e)) moveTo({ x: 0, y: 0 }, true);
    else if ((e.target as Element).closest?.(".edge")) moveTo({ x: wanted.x, y: wanted.y }, true); // taille d'origine
  };

  const edges = o.resize ? EDGES.map((edge) => h("i", { class: `edge edge-${edge}`, "data-edge": edge, "aria-hidden": "true" })) : [];
  element.append(...edges);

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
    for (const edge of edges) edge.remove();
    observer?.disconnect();
    window.removeEventListener("resize", apply);
    element.removeEventListener("pointerdown", onDown);
    element.removeEventListener("keydown", onKey);
    element.removeEventListener("dblclick", onDouble);
  };
}
