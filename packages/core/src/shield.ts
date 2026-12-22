// =============================================================================
// Bouclier d'évènements. Les bibliothèques de menus, modales et pièges à focus (focus-trap, Headless UI,
// Angular CDK, Floating UI, Radix...) écoutent en capture sur document ou window : elles voient nos clics et
// nos changements de focus (cible ramenée à l'hôte) avant tout stopPropagation de notre part, et ferment le
// menu que le testeur voulait signaler, ou reprennent le focus de nos champs.
//
// Les évènements discrets venus du widget sont donc arrêtés au tout premier point de passage (window, en
// capture), puis rejoués sur leur vraie cible par un clone NON COMPOSÉ : il ne sort pas du shadow root.
// L'original garde ses actions par défaut (saisie, focus, activation d'un bouton) ; une annulation du clone
// est reportée sur lui quand elle compte.
// =============================================================================

export interface ShieldHooks {
  /** Logique clavier du widget, avant tout le reste (comme son ancien écouteur sur window). true : consommé. */
  keydown(e: KeyboardEvent): boolean;
  /** Appui dans le widget, avant le clone. */
  pointerdown(target: EventTarget): void;
  /** Relâchement ou clic dans le widget, avant le clone. */
  release(): void;
}

const SHIELDED = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "touchstart",
  "touchend",
  "focusin",
  "focusout",
  // Headless UI et le CDK d'Angular reprennent le focus sur « focus », en capture.
  "focus",
  "blur",
  "keydown",
  "keyup",
];

/** Annulation du clone reportée sur l'original : touche (saisie, Tab, défilement) ou appui (focus, sélection). */
const CANCEL = new Set(["keydown", "keyup", "pointerdown", "mousedown"]);

/** Propriétés recopiées sur le clone, quand l'original les a. */
const PROPS = [
  "view",
  "detail",
  "screenX",
  "screenY",
  "clientX",
  "clientY",
  "ctrlKey",
  "shiftKey",
  "altKey",
  "metaKey",
  "button",
  "buttons",
  "relatedTarget",
  "pointerId",
  "width",
  "height",
  "pressure",
  "tangentialPressure",
  "tiltX",
  "tiltY",
  "twist",
  "pointerType",
  "isPrimary",
  "key",
  "code",
  "location",
  "repeat",
  "isComposing",
  "charCode",
  "keyCode",
  "which",
];

const clones = new WeakSet<Event>();

export function shieldEvents(host: HTMLElement, root: ShadowRoot, hooks: ShieldHooks): () => void {
  const listener = (e: Event) => {
    if (clones.has(e)) return;
    let path: EventTarget[];
    try {
      path = e.composedPath();
    } catch {
      return;
    }
    if (!path.includes(host)) return;
    const target = path[0]!;
    const type = e.type;
    let consumed = false;
    try {
      if (type === "keydown") {
        consumed = hooks.keydown(e as KeyboardEvent);
        // Échap dans le widget : jamais une demande de fermeture pour la <dialog> ou le popover de l'app.
        if ((e as KeyboardEvent).key === "Escape") e.preventDefault();
      } else if (type === "pointerdown") hooks.pointerdown(target);
      else if (type === "pointerup" || type === "click") hooks.release();
    } catch {
      // Jamais d'erreur dans la page.
    }
    e.stopImmediatePropagation();
    // Personne n'écoute touchstart et touchend dans le widget : pas de clone.
    if (consumed || type.startsWith("touch") || target === host || !(target instanceof Node) || !root.contains(target)) return;
    // Case ou bouton radio : on les suit par « change ». Un clone du clic, annulé, ferait croire à Firefox que
    // rien n'a changé, et « change » ne viendrait jamais.
    if (type === "click" && target instanceof HTMLInputElement && (target.type === "radio" || target.type === "checkbox")) return;
    const clone = cloneEvent(e, host);
    if (!clone) return;
    // Le clic d'origine active déjà le bouton, la case ou le lien : annulé d'avance, le clone ne le refait pas.
    if (type === "click") clone.preventDefault();
    target.dispatchEvent(clone);
    if (clone.defaultPrevented && CANCEL.has(type)) e.preventDefault();
  };
  for (const type of SHIELDED) {
    window.addEventListener(type, listener, { capture: true, passive: type.startsWith("touch") });
  }
  return () => {
    for (const type of SHIELDED) window.removeEventListener(type, listener, { capture: true });
  };
}

/** Copie de l'évènement, de même classe (PointerEvent, KeyboardEvent, FocusEvent...), qui ne sort pas du shadow root. */
export function cloneEvent(e: Event, host?: Element): Event | null {
  const init: Record<string, unknown> = { bubbles: e.bubbles, cancelable: e.cancelable, composed: false };
  for (const name of PROPS) {
    if (name in e) init[name] = (e as unknown as Record<string, unknown>)[name];
  }
  // Vu de window, une cible voisine dans le widget est ramenée à l'hôte : elle ne veut rien dire dedans.
  if (init.relatedTarget === host) init.relatedTarget = null;
  try {
    const clone = new (e.constructor as typeof Event)(e.type, init);
    clones.add(clone);
    return clone;
  } catch {
    return null;
  }
}
