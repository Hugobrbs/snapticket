// =============================================================================
// Top layer : le widget reste au-dessus de ce que l'app pose sur sa page (fenêtre <dialog> modale, popover,
// plein écran), et utilisable dedans.
//
// - Navigateur qui connaît les popovers : l'hôte est un popover « manual », affiché dans le top layer. Quand un
//   autre élément y entre après lui, il est ré-affiché pour repasser en dernier (donc au-dessus).
// - Une <dialog> modale rend inerte tout ce qui n'est pas en elle, même au-dessus : l'hôte est déplacé DANS la
//   modale la plus haute (ou dans l'élément en plein écran), et revient sous <html> à sa fermeture.
// - Un clic dans le widget ferme les popovers « auto » de l'app (light dismiss du navigateur, que nos écouteurs
//   ne peuvent pas empêcher) : keep() les note avant le clic, restore() rouvre ceux qui ont été fermés.
// =============================================================================

export interface Layers {
  /** Éléments de l'app dans le top layer (modales, popovers ouverts, plein écran), du plus ancien au plus récent. */
  order(): Element[];
  /** Remet l'hôte à sa place (modale la plus haute, plein écran, sinon <html>) et au-dessus de tout. */
  sync(): void;
  /** Avant un clic dans le widget : note les popovers et fenêtres non modales ouverts de l'app. */
  keep(): void;
  /** Rouvre ce que ce clic a fermé (light dismiss), puis repasse l'hôte au-dessus. */
  restore(): void;
  /** Relâchement ou clic dans le widget : la réouverture reste possible encore un court instant, puis cesse. */
  release(): void;
  /** Un clic récent peut encore fermer un popover de l'app : la capture attend un tour avant de commencer. */
  holding(): boolean;
  destroy(): void;
}

/** Laisse le temps au pointerup (et au clic qui suit) de fermer, puis à restore() de rouvrir. */
const KEEP_AFTER_UP_MS = 600;

/** Éléments qui ne peuvent pas contenir l'hôte (contenu remplacé, champs). */
const NO_CHILDREN = /^(VIDEO|AUDIO|IMG|CANVAS|IFRAME|EMBED|OBJECT|INPUT|TEXTAREA|SELECT)$/;

/** matches() qui ne lève jamais : :modal et :popover-open sont inconnus des navigateurs anciens. */
export function matches(el: Element, selector: string): boolean {
  try {
    return el.matches(selector);
  } catch {
    return false;
  }
}

export const supportsPopover = () => typeof HTMLElement === "function" && typeof HTMLElement.prototype.showPopover === "function";

/** Hôte d'un widget Snapticket (le nôtre ou celui d'une autre copie de la librairie) ou élément qu'il contient. */
const isWidget = (el: Element) => el.closest("[data-snapticket]") !== null;

/** Dans le top layer : modale (:modal couvre aussi le plein écran), popover ouvert, élément en plein écran. */
const isOpenLayer = (el: Element) => el === document.fullscreenElement || matches(el, ":modal") || matches(el, ":popover-open");

/** Popover que le navigateur ferme sur un clic extérieur : auto (valeur vide comprise) ou hint. */
const isLightDismissed = (el: Element) => /^(|auto|hint)$/.test(el.getAttribute("popover") ?? "manual");

export function keepOnTop(host: HTMLElement, root: ShadowRoot): Layers {
  const popover = supportsPopover();
  if (popover) host.setAttribute("popover", "manual");
  /** Éléments du top layer de l'app, dans l'ordre où ils y sont entrés. */
  let known: Element[] = [];
  let raise = true;
  let queued = false;
  let destroyed = false;
  let parent: Element | null = null;
  let kept: Element[] = [];
  let keptUntil = 0;

  const bump = (el: Element) => {
    known = known.filter((item) => item !== el);
    known.push(el);
    raise = true;
  };

  /** Oublie ce qui est fermé, et ajoute ce qui est ouvert sans qu'on l'ait vu s'ouvrir (avant nous, ou manqué). */
  const scan = () => {
    known = known.filter((el) => el.isConnected && isOpenLayer(el));
    for (const el of Array.from(document.querySelectorAll("dialog[open], [popover]"))) {
      if (!known.includes(el) && !isWidget(el) && isOpenLayer(el)) bump(el);
    }
    const full = document.fullscreenElement;
    if (full && !known.includes(full) && !isWidget(full)) bump(full);
  };

  /** Conteneur de l'hôte : la dernière modale ouverte, ou le dernier élément en plein écran qui peut l'accueillir. */
  const container = (): Element => {
    for (let i = known.length - 1; i >= 0; i--) {
      const el = known[i]!;
      const modal = el.tagName === "DIALOG" && matches(el, ":modal");
      if (modal || (el === document.fullscreenElement && !NO_CHILDREN.test(el.tagName))) return el;
    }
    return document.documentElement;
  };

  const observer = typeof MutationObserver === "function" ? new MutationObserver(onMutations) : null;
  /** Dans une modale, on surveille aussi les retraits de nœuds : la modale (et nous avec) peut être supprimée. */
  const observe = (inside: boolean) => {
    if (!observer) return;
    observer.disconnect();
    observer.observe(document, { subtree: true, attributes: true, attributeFilter: ["open"], childList: inside });
    // Sous <html> : seul un retrait direct de l'hôte nous concerne.
    if (!inside) observer.observe(document.documentElement, { childList: true });
  };

  function onMutations(records: MutationRecord[]) {
    let dirty = host.parentNode !== parent;
    for (const record of records) {
      const el = record.target as Element;
      if (record.type !== "attributes" || el.tagName !== "DIALOG" || isWidget(el)) continue;
      // showModal() : la fenêtre vient d'entrer dans le top layer, après nous.
      if (el.hasAttribute("open")) bump(el);
      dirty = true;
    }
    if (dirty) schedule();
  }

  const sync = () => {
    queued = false;
    if (destroyed) return;
    const focus = saveFocus(root);
    try {
      scan();
      const target = container();
      if (host.parentNode !== target) {
        target.append(host);
        raise = true;
      }
      if (parent !== target) observe(target !== document.documentElement);
      parent = target;
      if (popover && (raise || !matches(host, ":popover-open"))) {
        // Ré-afficher place l'hôte en dernier dans le top layer, donc au-dessus de tout le reste.
        if (matches(host, ":popover-open")) host.hidePopover();
        host.showPopover();
      }
      raise = false;
    } catch {
      // Jamais d'erreur dans la page : l'hôte reste au moins affiché, avec son z-index.
    }
    focus?.();
  };

  const schedule = () => {
    if (queued || destroyed) return;
    queued = true;
    queueMicrotask(sync);
  };

  // toggle : popovers et <dialog> (navigateurs récents). Il ne bouillonne pas : écouté en capture sur document.
  const onToggle = (e: Event) => {
    const el = e.target;
    if (!(el instanceof Element) || isWidget(el)) return;
    if ((e as ToggleEvent).newState === "open") bump(el);
    else if (kept.includes(el)) restore();
    schedule();
  };
  const onFullscreen = () => {
    const full = document.fullscreenElement;
    if (full && !isWidget(full)) bump(full);
    schedule();
  };

  function restore() {
    if (!kept.length || performance.now() > keptUntil) return;
    let reopened = false;
    for (const el of kept) {
      if (!el.isConnected || el.hasAttribute("open") || isOpenLayer(el)) continue;
      try {
        if (el.tagName === "DIALOG") (el as HTMLDialogElement).show();
        else {
          // L'élément qui l'avait ouvert (popovertarget) reste sa source : ancrage et bascule suivante intacts.
          const source = el.id ? document.querySelector(`[popovertarget="${CSS.escape(el.id)}"]`) : null;
          (el as HTMLElement & { showPopover(options?: { source?: Element }): void }).showPopover(source ? { source } : undefined);
        }
        reopened = true;
      } catch {
        // Retiré du DOM entre-temps, ou refusé : tant pis.
      }
    }
    if (reopened) {
      raise = true;
      sync();
    }
  }

  /** Pointeur relâché : la fenêtre de réouverture se referme peu après (relâché dans la page, ou dans le widget). */
  const settle = () => {
    window.removeEventListener("pointerup", settle, true);
    window.removeEventListener("pointercancel", settle, true);
    if (keptUntil === Infinity) keptUntil = performance.now() + KEEP_AFTER_UP_MS;
  };

  document.addEventListener("toggle", onToggle, true);
  document.addEventListener("fullscreenchange", onFullscreen);
  sync();

  return {
    order: () => {
      scan();
      return known.slice();
    },
    sync,
    keep() {
      scan();
      // Popovers fermés au clic extérieur, et fenêtres non modales (closedby="any" les ferme aussi).
      kept = known.filter((el) => matches(el, ":popover-open") && isLightDismissed(el));
      for (const dialog of Array.from(document.querySelectorAll("dialog[open]"))) {
        if (!matches(dialog, ":modal") && !isWidget(dialog)) kept.push(dialog);
      }
      keptUntil = Infinity;
      window.addEventListener("pointerup", settle, true);
      window.addEventListener("pointercancel", settle, true);
    },
    restore,
    release() {
      settle();
      restore();
    },
    holding: () => kept.length > 0 && performance.now() <= keptUntil,
    destroy() {
      destroyed = true;
      observer?.disconnect();
      settle();
      kept = [];
      document.removeEventListener("toggle", onToggle, true);
      document.removeEventListener("fullscreenchange", onFullscreen);
    },
  };
}

/**
 * Déplacer ou ré-afficher l'hôte peut lui faire perdre le focus : on le rend à notre champ, avec la sélection
 * de texte, après coup.
 */
function saveFocus(root: ShadowRoot): (() => void) | null {
  const el = root.activeElement as HTMLElement | null;
  if (!el) return null;
  let range: [number, number, "forward" | "backward" | "none"] | null = null;
  try {
    const field = el as HTMLInputElement;
    if (typeof field.selectionStart === "number") {
      range = [field.selectionStart, field.selectionEnd ?? field.selectionStart, field.selectionDirection ?? "none"];
    }
  } catch {
    // Champ sans sélection (case à cocher, e-mail...).
  }
  return () => {
    if (root.activeElement === el || !el.isConnected) return;
    el.focus({ preventScroll: true });
    try {
      if (range) (el as HTMLInputElement).setSelectionRange(...range);
    } catch {
      // Idem.
    }
  };
}
