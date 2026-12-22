import { h, zoomOf } from "./dom";

// Infobulle du widget, à la place de celle du navigateur (lente, et au style du système). Une seule pour tout
// le Shadow DOM : elle s'ouvre dès le survol, ou au focus clavier, sur tout élément créé avec « title ».

/** Écart entre l'élément et l'infobulle, flèche comprise. */
const GAP = 8;
const MARGIN = 8;
const LEAVE_MS = 120;

/** Texte tronqué à l'écran ? Une infobulle qui répète un texte déjà lisible en entier ne sert à rien. */
const useful = (el: HTMLElement, text: string) =>
  el.textContent?.trim() !== text.trim() || el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight + 1;

export function tooltips(root: ShadowRoot): () => void {
  const label = h("span", {});
  const arrow = h("i", {});
  // Masquée aux lecteurs d'écran : l'élément porte déjà ce texte (aria-label ou aria-description).
  const box = h("div", { class: "tooltip", "aria-hidden": "true", hidden: true }, label, arrow);
  let anchor: HTMLElement | null = null;
  /** Élément cliqué : l'infobulle ne revient pas tant que la souris y reste. */
  let muted: HTMLElement | null = null;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let placed = "";

  const place = () => {
    // En longueurs du widget : l'app peut avoir zoomé toute la page.
    const zoom = zoomOf(root.host);
    const rect = anchor!.getBoundingClientRect();
    const at = { left: rect.left / zoom, top: rect.top / zoom, bottom: rect.bottom / zoom, width: rect.width / zoom };
    const screenWidth = innerWidth / zoom;
    const key = [at.left, at.top, at.width, at.bottom, screenWidth, label.textContent].join();
    if (key === placed) return;
    placed = key;
    const width = box.offsetWidth;
    const height = box.offsetHeight;
    const center = at.left + at.width / 2;
    const below = at.top - height - GAP < MARGIN;
    const left = Math.max(MARGIN, Math.min(center - width / 2, screenWidth - width - MARGIN));
    const tip = Math.max(12, Math.min(center - left, width - 12));
    box.dataset.side = below ? "bottom" : "top";
    box.style.left = `${left}px`;
    box.style.top = `${below ? at.bottom + GAP : at.top - height - GAP}px`;
    box.style.setProperty("--st-tip", `${tip}px`);
  };

  /** L'élément peut bouger, changer de texte ou disparaître (panneau redessiné) : l'infobulle suit. */
  const follow = () => {
    const text = anchor?.dataset.tip;
    if (!text || !anchor!.isConnected || anchor!.closest("[hidden], [inert]")) return hide();
    if (label.textContent !== text) label.textContent = text;
    place();
    frame = requestAnimationFrame(follow);
  };

  function show(el: HTMLElement) {
    const text = el.dataset.tip;
    if (el === anchor || !text || !useful(el, text)) return;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    anchor = el;
    placed = "";
    label.textContent = text;
    root.append(box); // au-dessus de ce qui vient d'être ouvert
    box.hidden = false;
    box.classList.remove("leaving");
    follow();
  }

  function hide() {
    if (!anchor) return;
    anchor = null;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    box.classList.add("leaving");
    timer = setTimeout(() => (box.hidden = true), LEAVE_MS);
  }

  const near = (e: Event) => (e.target instanceof Element ? e.target.closest<HTMLElement>("[data-tip]") : null);
  /** Icône d'aide : elle n'a rien d'autre à faire au clic ou au toucher que de montrer son texte. */
  const isHelp = (el: HTMLElement | null) => !!el?.classList.contains("tip");

  const listeners: Record<string, (e: Event) => void> = {
    pointerover: (e) => {
      if ((e as PointerEvent).pointerType === "touch") return;
      const el = near(e);
      if (el !== muted) muted = null;
      if (el && !muted) show(el);
      else if (!el) hide();
    },
    pointerleave: () => {
      muted = null;
      hide();
    },
    pointerdown: (e) => {
      const el = near(e);
      if (isHelp(el)) return;
      muted = el;
      hide();
    },
    click: (e) => {
      const el = near(e);
      if (el && isHelp(el)) show(el);
    },
    focusin: (e) => {
      const el = near(e);
      if (el && (e.target as Element).matches(":focus-visible")) show(el);
    },
    focusout: hide,
    keydown: hide,
  };
  // La souris qui sort du widget ne passe par aucun de ses éléments : c'est l'hôte qui le sait.
  const targetOf = (type: string) => (type === "pointerleave" ? root.host : root);
  for (const [type, listener] of Object.entries(listeners)) targetOf(type).addEventListener(type, listener, { passive: true });
  return () => {
    for (const [type, listener] of Object.entries(listeners)) targetOf(type).removeEventListener(type, listener);
    cancelAnimationFrame(frame);
    clearTimeout(timer);
    box.remove();
  };
}
