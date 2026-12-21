import { maskedRects } from "./mask";
import type { Rect } from "./types";

export interface Screenshot {
  blob: Blob;
  /** URL blob: pour l'aperçu. À libérer avec URL.revokeObjectURL quand l'aperçu disparaît. */
  url: string;
  width: number;
  height: number;
}

export interface CaptureOptions {
  /** Élément exclu de la capture (l'hôte du widget). */
  exclude: Element;
  /** Sélecteur des zones masquées (voir buildMask). */
  mask: string;
  /** Sélection à encadrer, en coordonnées de la fenêtre. */
  highlight?: Rect;
  accent: string;
}

const MAX_SCALE = 2;
/** Plafond de pixels de l'image : un écran 5K ou ultra-large ne produit pas une capture de 20 Mpx. */
const MAX_PIXELS = 4_000_000;

type ModernScreenshot = typeof import("modern-screenshot");
let loader: Promise<ModernScreenshot> | null = null;

/** Charge le moteur de capture (import dynamique), une seule fois. Appelé dès l'ouverture du widget. */
export function preloadCapture(): Promise<ModernScreenshot> {
  if (!loader) {
    loader = import("modern-screenshot");
    loader.catch(() => {
      loader = null; // réseau coupé : on réessaiera à la prochaine capture
    });
  }
  return loader;
}

/** Échelle de rendu : densité de l'écran (2 au plus), réduite pour rester sous MAX_PIXELS. */
export function captureScale(width: number, height: number, devicePixelRatio: number): number {
  const area = Math.max(1, width * height);
  return Math.min(devicePixelRatio || 1, MAX_SCALE, Math.sqrt(MAX_PIXELS / area));
}

/**
 * Capture la partie visible de la page (DOM rendu en image par modern-screenshot),
 * masque les zones sensibles et encadre la sélection. Renvoie null si la capture échoue
 * (iframe cross-origin, CSP stricte, navigateur ancien…) : le rapport part sans image.
 */
export async function captureViewport(options: CaptureOptions): Promise<Screenshot | null> {
  // Les zones masquées sont mesurées tout de suite, avant le rendu (qui peut durer plusieurs secondes) :
  // la page ne défile plus (le widget bloque molette et toucher), les rectangles restent justes.
  const width = window.innerWidth;
  const height = window.innerHeight;
  const masks = maskedRects(options.mask, options.exclude);
  const scrollX = window.scrollX;
  const scrollY = window.scrollY;

  try {
    const { domToCanvas } = await preloadCapture();
    const scale = captureScale(width, height, window.devicePixelRatio);
    const root = document.documentElement;

    // Défilement de la fenêtre : marge négative sur la racine, pas transform (un transform ferait des
    // éléments position:fixed des enfants du document, hors de la fenêtre).
    // Panneaux internes qui défilent (contenu principal d'une SPA) : restoreScrollPosition les rend à
    // leur position actuelle. Il traite aussi l'élément qui fait défiler la fenêtre ; ce décalage-là, déjà
    // appliqué par la marge, est annulé dans onCloneNode (sinon le contenu serait décalé deux fois).
    const scroller = document.scrollingElement ?? root;
    const source = await domToCanvas(root, {
      width,
      height,
      scale,
      backgroundColor: pageBackground(),
      filter: (node) => node !== options.exclude,
      style: {
        marginTop: `${-scrollY}px`,
        marginLeft: `${-scrollX}px`,
      },
      features: { restoreScrollPosition: true },
      // Seconde couche de masquage : les zones sensibles sont invisibles dans la copie rendue.
      onCloneEachNode: (cloned) => hideIfMasked(cloned, options.mask),
      onCloneNode: (cloned) => {
        if (scrollX || scrollY) undoWindowScroll(cloned, scroller, options.exclude);
      },
      timeout: 10_000,
      // Polices et images : le cache HTTP du navigateur plutôt qu'un nouveau téléchargement.
      fetch: { requestInit: { cache: "force-cache" } },
    });

    // On peint masques et cadre directement sur le canvas rendu : pas de copie.
    const canvas = source;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    const ratio = canvas.width / width;

    ctx.fillStyle = "#6b7280";
    for (const rect of masks) {
      ctx.fillRect(rect.x * ratio, rect.y * ratio, rect.width * ratio, rect.height * ratio);
    }

    if (options.highlight) drawHighlight(ctx, options.highlight, ratio, options.accent, canvas);

    const blob = await toBlob(canvas);
    if (!blob) return null;
    // L'aperçu réutilise le JPEG déjà encodé (URL blob:) au lieu d'un second encodage en data URL.
    return { blob, url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height };
  } catch (error) {
    console.debug?.("[snapticket] capture impossible", error);
    return null;
  }
}

/**
 * Remet les enfants de l'élément qui fait défiler la fenêtre (html, ou body en mode quirks) à leur
 * transform d'origine dans la copie : restoreScrollPosition les a translatés du défilement de la fenêtre,
 * que la marge négative compense déjà.
 */
export function undoWindowScroll(clonedRoot: Node, scroller: Element, exclude: Element) {
  if (!(clonedRoot instanceof Element)) return;
  const target =
    scroller === document.documentElement
      ? clonedRoot
      : [...clonedRoot.children].find((child) => child.tagName === scroller.tagName);
  if (!target) return;
  const originals = [...scroller.children].filter(
    (child) => child !== exclude && child.tagName !== "STYLE" && child.tagName !== "SCRIPT",
  );
  const clones = [...target.children];
  for (let i = 0; i < clones.length && i < originals.length; i++) {
    const clone = clones[i] as HTMLElement;
    const original = originals[i]!;
    if (clone.tagName !== original.tagName || !clone.style) continue;
    const transform = getComputedStyle(original).transform;
    if (!transform || transform === "none") clone.style.removeProperty("transform");
    else clone.style.setProperty("transform", transform);
  }
}

/** Rend invisible, dans la copie, un élément qui correspond au masque (sélecteurs d'attributs surtout). */
export function hideIfMasked(cloned: Node, mask: string) {
  if (cloned.nodeType !== Node.ELEMENT_NODE) return;
  try {
    if ((cloned as Element).matches(mask)) {
      (cloned as HTMLElement).style?.setProperty("visibility", "hidden", "important");
    }
  } catch {
    // Sélecteur refusé : la couche peinte suffit.
  }
}

/** Assombrit le reste de l'image et entoure la sélection. */
function drawHighlight(ctx: CanvasRenderingContext2D, rect: Rect, ratio: number, accent: string, canvas: HTMLCanvasElement) {
  const x = rect.x * ratio;
  const y = rect.y * ratio;
  const w = rect.width * ratio;
  const h = rect.height * ratio;
  ctx.save();
  ctx.fillStyle = "rgba(15, 23, 42, 0.35)";
  ctx.beginPath();
  ctx.rect(0, 0, canvas.width, canvas.height);
  ctx.rect(x, y, w, h);
  ctx.fill("evenodd");
  // Contour bicolore, visible sur fond clair comme sur fond sombre : blanc à l'extérieur, couleur principale dedans.
  const line = Math.max(2, 3 * ratio);
  ctx.lineWidth = line * 2;
  ctx.strokeStyle = "#ffffff";
  ctx.strokeRect(x - line / 2, y - line / 2, w + line, h + line);
  ctx.lineWidth = line;
  ctx.strokeStyle = accent;
  ctx.strokeRect(x, y, w, h);
  ctx.restore();
}

function toBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
}

function pageBackground(): string {
  for (const el of [document.body, document.documentElement]) {
    if (!el) continue;
    const color = getComputedStyle(el).backgroundColor;
    if (color && color !== "transparent" && !/rgba\(.*,\s*0\)$/.test(color)) return color;
  }
  return "#ffffff";
}
