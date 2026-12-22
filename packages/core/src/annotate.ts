import { styles } from "./annotate-styles";
import type { Screenshot } from "./capture";
import { applyStyles, h, icon, leave, trapFocus } from "./dom";
import type { AnnotationColor, AnnotationTool, Messages } from "./i18n";

// =============================================================================
// Éditeur d'annotations : flèche, rectangle, texte et flou (pixellisation) dessinés sur la capture,
// puis fusionnés dans un nouveau JPEG. Chargé à la demande (import dynamique) : le widget ne
// le télécharge que si le testeur clique sur « Annoter ».
//
// Chaque annotation reste modifiable jusqu'à « Terminer » : un clic la sélectionne (quel que soit
// l'outil), un glisser la déplace, ses poignées l'orientent (extrémités d'une flèche, rotation d'un
// texte) ou la redimensionnent (coins d'un rectangle ou d'un flou), Suppr l'efface. Et après : le
// widget garde l'image d'origine et les formes, qu'une nouvelle ouverture reprend telles quelles.
// =============================================================================

export interface Point {
  x: number;
  y: number;
}

export type Shape =
  | { tool: "arrow" | "rect" | "blur"; color: AnnotationColor; from: Point; to: Point }
  | {
      tool: "text";
      color: AnnotationColor;
      /** Début du texte, au milieu de la hauteur de ligne (texte horizontal). */
      at: Point;
      text: string;
      /** Rotation autour du centre du texte, en radians. */
      angle?: number;
      /** Taille, en multiple de la taille par défaut (proportionnelle à l'image). Défaut : 1. */
      size?: number;
    };

type TextShape = Extract<Shape, { tool: "text" }>;

export type HandleId = "from" | "to" | "nw" | "ne" | "sw" | "se" | "rotate" | "scale";

export interface Handle extends Point {
  id: HandleId;
  /** Poignée de rotation : direction où elle est posée, dans le repère du texte (au-dessus : -π/2). */
  base?: number;
}

/** Couleurs franches, chacune avec un liseré contrasté : lisibles sur un fond clair comme sur un fond sombre. */
export const COLORS: Record<AnnotationColor, { value: string; halo: string }> = {
  red: { value: "#e11d48", halo: "#ffffff" },
  yellow: { value: "#facc15", halo: "#111111" },
  blue: { value: "#2563eb", halo: "#ffffff" },
  black: { value: "#111111", halo: "#ffffff" },
};

const TOOLS: AnnotationTool[] = ["arrow", "rect", "text", "blur"];
const COLOR_IDS = Object.keys(COLORS) as AnnotationColor[];
const TOOL_ICONS: Record<AnnotationTool, string> = {
  arrow: "M5 19 19 5|M10 5h9v9",
  rect: "M4 5h16v14H4z",
  text: "M5 7V5h14v2|M12 5v14|M9 19h6",
  blur: "M4 4h5v5H4z|M15 4h5v5h-5z|M9.5 9.5h5v5h-5z|M4 15h5v5H4z|M15 15h5v5h-5z",
};
const UNDO_ICON = "M9 14 4 9l5-5|M4 9h10.5a5.5 5.5 0 0 1 0 11H11";
const TEXT_SMALLER_ICON = "M3 19 7.5 8h1L13 19|M4.8 15h6.4|M16 13h6";
const TEXT_LARGER_ICON = "M3 19 7.5 8h1L13 19|M4.8 15h6.4|M16 13h6|M19 10v6";
const DELETE_ICON = "M4 7h16|M10 11v6|M14 11v6|M6 7l1 13h10l1-13|M9 7V4h6v3";
const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
/** En dessous (en pixels de l'image), un tracé est un clic involontaire. */
const MIN_SIZE = 6;
/** Hauteur d'une ligne de texte, en multiple de la taille de police. */
const TEXT_LINE = 1.3;
/** Tailles de la sélection, en pixels de l'écran (converties en pixels de l'image au dessin). */
const HANDLE_RADIUS = 6;
const ROTATE_GAP = 24;
const SELECT_PAD = 4;
/** Au-delà, un double appui n'en est plus un. */
const DOUBLE_TAP_MS = 400;
const MAX_HISTORY = 100;
const SNAP = Math.PI / 12; // 15°
/** Tailles de texte permises ; les boutons A− / A+ (et les touches − / +) passent d'un cran à l'autre. */
export const TEXT_SIZE = { min: 0.5, max: 5, steps: [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 5] };

/** Cran suivant (+1) ou précédent (-1) : depuis une taille libre (poignée), le plus proche dans ce sens. */
export function nextTextSize(size: number, direction: 1 | -1): number {
  const steps = TEXT_SIZE.steps;
  const found = direction > 0 ? steps.find((step) => step > size + 0.01) : [...steps].reverse().find((step) => step < size - 0.01);
  return found ?? (direction > 0 ? TEXT_SIZE.max : TEXT_SIZE.min);
}

const CURSORS: Record<HandleId, string> = {
  from: "grab",
  to: "grab",
  rotate: "grab",
  scale: "nwse-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
};

// -----------------------------------------------------------------------------
// Géométrie et dessin (fonctions pures sur un contexte 2D : testables avec un faux contexte)
// -----------------------------------------------------------------------------

/** Épaisseur du trait, taille du texte et des blocs de flou : proportionnelles à la largeur de l'image. */
export const metrics = (width: number) => ({
  line: Math.max(3, Math.round(width / 320)),
  font: Math.max(16, Math.round(width / 45)),
  block: Math.max(12, Math.round(width / 60)),
});

export function normalize(from: Point, to: Point) {
  return {
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    width: Math.abs(to.x - from.x),
    height: Math.abs(to.y - from.y),
  };
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const cloneShape = (shape: Shape): Shape =>
  shape.tool === "text" ? { ...shape, at: { ...shape.at } } : { ...shape, from: { ...shape.from }, to: { ...shape.to } };

/** Rectangle et flou rangés coin haut-gauche → coin bas-droit : leurs poignées gardent le même nom. */
function canonical(shape: Shape): Shape {
  if (shape.tool !== "rect" && shape.tool !== "blur") return shape;
  const r = normalize(shape.from, shape.to);
  return { ...shape, from: { x: r.x, y: r.y }, to: { x: r.x + r.width, y: r.y + r.height } };
}

function largeEnough(shape: Shape): boolean {
  if (shape.tool === "text") return true;
  const r = normalize(shape.from, shape.to);
  return shape.tool === "arrow" ? Math.hypot(r.width, r.height) >= MIN_SIZE : r.width >= MIN_SIZE && r.height >= MIN_SIZE;
}

function textWidth(ctx: CanvasRenderingContext2D, text: string, font: number): number {
  ctx.save();
  ctx.font = `600 ${font}px ${FONT}`;
  const width = ctx.measureText(text)?.width;
  ctx.restore();
  return typeof width === "number" && width > 0 ? width : text.length * font * 0.6;
}

/** Taille de police d'un texte, en pixels de l'image. */
const fontSize = (ctx: CanvasRenderingContext2D, shape: TextShape) => metrics(ctx.canvas.width).font * (shape.size ?? 1);

export const clampTextSize = (size: number) =>
  Math.round(Math.min(TEXT_SIZE.max, Math.max(TEXT_SIZE.min, size)) * 100) / 100;

/** Cadre d'un texte : centre, taille (texte horizontal) et rotation. */
export function textBox(ctx: CanvasRenderingContext2D, shape: TextShape) {
  const font = fontSize(ctx, shape);
  const width = textWidth(ctx, shape.text, font);
  return { cx: shape.at.x + width / 2, cy: shape.at.y, width, height: font * TEXT_LINE, angle: shape.angle ?? 0 };
}

/** Texte agrandi ou réduit autour de son centre : il ne se décale pas, même tourné. */
export function resizeText(ctx: CanvasRenderingContext2D, shape: TextShape, size: number): TextShape {
  const box = textBox(ctx, shape);
  const next: TextShape = { ...shape, at: { ...shape.at }, size: clampTextSize(size) };
  next.at = { x: box.cx - textBox(ctx, next).width / 2, y: box.cy };
  return next;
}

/** Point exprimé dans le repère du texte (origine au centre, axes tournés avec lui). */
function toLocal(p: Point, box: ReturnType<typeof textBox>): Point {
  const dx = p.x - box.cx;
  const dy = p.y - box.cy;
  const cos = Math.cos(box.angle);
  const sin = Math.sin(box.angle);
  return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / length, 0, 1) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/**
 * Annotation sous le point (la plus haute d'abord), ou -1. Un rectangle se saisit par son bord, pour qu'on
 * puisse encore dessiner à l'intérieur ; une flèche par son trait ; un texte ou un flou par toute sa surface.
 */
export function hitTest(ctx: CanvasRenderingContext2D, shapes: Shape[], p: Point, tolerance: number): number {
  const line = metrics(ctx.canvas.width).line;
  for (let i = shapes.length - 1; i >= 0; i--) {
    const shape = shapes[i]!;
    if (shape.tool === "text") {
      const box = textBox(ctx, shape);
      const local = toLocal(p, box);
      if (Math.abs(local.x) <= box.width / 2 + tolerance && Math.abs(local.y) <= box.height / 2 + tolerance) return i;
    } else if (shape.tool === "arrow") {
      if (distanceToSegment(p, shape.from, shape.to) <= tolerance + line) return i;
    } else {
      const r = normalize(shape.from, shape.to);
      const inside = (margin: number) =>
        p.x >= r.x - margin && p.x <= r.x + r.width + margin && p.y >= r.y - margin && p.y <= r.y + r.height + margin;
      const reach = tolerance + line;
      if (shape.tool === "blur" ? inside(tolerance) : inside(reach) && !inside(-reach)) return i;
    }
  }
  return -1;
}

/** Poignées d'une annotation sélectionnée. k : pixels de l'image par pixel de l'écran. */
export function handlesOf(ctx: CanvasRenderingContext2D, shape: Shape, k: number): Handle[] {
  if (shape.tool === "arrow") return [{ id: "from", ...shape.from }, { id: "to", ...shape.to }];
  if (shape.tool === "text") {
    const box = textBox(ctx, shape);
    const { width, height } = ctx.canvas;
    const gap = (SELECT_PAD + ROTATE_GAP) * k;
    // Au-dessus du texte, sinon du côté où la poignée reste dans l'image (texte collé à un bord).
    const sides = [
      { base: -Math.PI / 2, distance: box.height / 2 + gap },
      { base: Math.PI / 2, distance: box.height / 2 + gap },
      { base: 0, distance: box.width / 2 + gap },
      { base: Math.PI, distance: box.width / 2 + gap },
    ];
    const inside = (h: Point) => h.x >= 0 && h.x <= width && h.y >= 0 && h.y <= height;
    const handles = sides.map(({ base, distance }) => {
      const a = box.angle + base;
      return { id: "rotate" as const, base, x: box.cx + distance * Math.cos(a), y: box.cy + distance * Math.sin(a) };
    });
    // Taille : un coin du cadre (bas-droite d'abord), tiré vers l'extérieur ou vers le centre.
    const pad = SELECT_PAD * k;
    const cos = Math.cos(box.angle);
    const sin = Math.sin(box.angle);
    const corners = [
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ].map(([sx, sy]) => {
      const lx = sx! * (box.width / 2 + pad);
      const ly = sy! * (box.height / 2 + pad);
      return { id: "scale" as const, x: box.cx + lx * cos - ly * sin, y: box.cy + lx * sin + ly * cos };
    });
    return [handles.find(inside) ?? handles[0]!, corners.find(inside) ?? corners[0]!];
  }
  const r = normalize(shape.from, shape.to);
  const right = r.x + r.width;
  const bottom = r.y + r.height;
  return [
    { id: "nw", x: r.x, y: r.y },
    { id: "ne", x: right, y: r.y },
    { id: "sw", x: r.x, y: bottom },
    { id: "se", x: right, y: bottom },
  ];
}

/** Poignée sous le point (la plus proche), si l'annotation est sélectionnée. */
export function handleAt(
  ctx: CanvasRenderingContext2D,
  shape: Shape,
  p: Point,
  k: number,
  tolerance: number,
): Handle | undefined {
  const reach = Math.max((HANDLE_RADIUS + 2) * k, tolerance);
  let best: Handle | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const handle of handlesOf(ctx, shape, k)) {
    const distance = Math.hypot(p.x - handle.x, p.y - handle.y);
    if (distance <= reach && distance < bestDistance) {
      best = handle;
      bestDistance = distance;
    }
  }
  return best;
}

/** Angle ramené dans ]-π, π] ; par pas de 15° avec Maj, sinon aimanté à l'horizontale. */
function snapAngle(angle: number, snap: boolean): number {
  let a = Math.atan2(Math.sin(angle), Math.cos(angle));
  if (snap) a = Math.round(a / SNAP) * SNAP;
  else if (Math.abs(a) < 0.08) a = 0;
  return Object.is(a, -0) ? 0 : a;
}

/** Point dans une direction multiple de 15° depuis l'origine (Maj pendant le tracé d'une flèche). */
export function snapDirection(origin: Point, p: Point, bounds: { width: number; height: number }): Point {
  const length = Math.hypot(p.x - origin.x, p.y - origin.y);
  const a = Math.round(Math.atan2(p.y - origin.y, p.x - origin.x) / SNAP) * SNAP;
  return {
    x: clamp(origin.x + length * Math.cos(a), 0, bounds.width),
    y: clamp(origin.y + length * Math.sin(a), 0, bounds.height),
  };
}

/** Annotation déplacée, sans sortir de l'image. */
export function moveShape(shape: Shape, dx: number, dy: number, width: number, height: number): Shape {
  if (shape.tool === "text") {
    return { ...shape, at: { x: clamp(shape.at.x + dx, 0, width), y: clamp(shape.at.y + dy, 0, height) } };
  }
  const r = normalize(shape.from, shape.to);
  const x = clamp(dx, -r.x, width - r.x - r.width);
  const y = clamp(dy, -r.y, height - r.y - r.height);
  return {
    ...shape,
    from: { x: shape.from.x + x, y: shape.from.y + y },
    to: { x: shape.to.x + x, y: shape.to.y + y },
  };
}

/** Annotation après le glisser d'une de ses poignées (calculée depuis son état au début du geste). */
export function dragHandle(
  ctx: CanvasRenderingContext2D,
  origin: Shape,
  handle: Handle,
  p: Point,
  snap: boolean,
): Shape {
  if (origin.tool === "text") {
    if (handle.id === "scale") {
      // Rapport des distances au centre : le coin suit le pointeur, quelle que soit la rotation.
      const box = textBox(ctx, origin);
      const start = Math.hypot(handle.x - box.cx, handle.y - box.cy) || 1;
      return resizeText(ctx, origin, (origin.size ?? 1) * (Math.hypot(p.x - box.cx, p.y - box.cy) / start));
    }
    if (handle.id !== "rotate") return origin;
    const box = textBox(ctx, origin);
    const angle = Math.atan2(p.y - box.cy, p.x - box.cx) - (handle.base ?? -Math.PI / 2);
    return { ...origin, at: { ...origin.at }, angle: snapAngle(angle, snap) };
  }
  if (origin.tool === "arrow") {
    if (handle.id !== "from" && handle.id !== "to") return origin;
    const fixed = handle.id === "from" ? origin.to : origin.from;
    const point = snap ? snapDirection(fixed, p, ctx.canvas) : { ...p };
    return handle.id === "from" ? { ...origin, from: point, to: { ...fixed } } : { ...origin, from: { ...fixed }, to: point };
  }
  if (handle.id !== "nw" && handle.id !== "ne" && handle.id !== "sw" && handle.id !== "se") return origin;
  const r = normalize(origin.from, origin.to);
  const west = handle.id === "nw" || handle.id === "sw";
  const north = handle.id === "nw" || handle.id === "ne";
  return {
    ...origin,
    from: { x: west ? p.x : r.x, y: north ? p.y : r.y },
    to: { x: west ? r.x + r.width : p.x, y: north ? r.y + r.height : p.y },
  };
}

/** Image de départ, puis chaque annotation dans l'ordre : un flou cache aussi ce qui a été dessiné avant lui. */
export function render(
  ctx: CanvasRenderingContext2D,
  base: CanvasImageSource,
  shapes: Shape[],
  scratch: HTMLCanvasElement,
) {
  const { width, height } = ctx.canvas;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(base, 0, 0, width, height);
  for (const shape of shapes) drawShape(ctx, shape, scratch);
}

function drawShape(ctx: CanvasRenderingContext2D, shape: Shape, scratch: HTMLCanvasElement) {
  const size = metrics(ctx.canvas.width);
  const color = COLORS[shape.color];
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  if (shape.tool === "text") {
    const font = fontSize(ctx, shape);
    ctx.font = `600 ${font}px ${FONT}`;
    ctx.textBaseline = "middle";
    ctx.lineWidth = Math.max(2, font / 6);
    let x = shape.at.x;
    let y = shape.at.y;
    if (shape.angle) {
      const box = textBox(ctx, shape);
      ctx.translate(box.cx, box.cy);
      ctx.rotate(shape.angle);
      x = -box.width / 2;
      y = 0;
    }
    ctx.strokeStyle = color.halo;
    ctx.strokeText(shape.text, x, y);
    ctx.fillStyle = color.value;
    ctx.fillText(shape.text, x, y);
  } else if (shape.tool === "blur") {
    pixelate(ctx, normalize(shape.from, shape.to), size.block, scratch);
  } else {
    ctx.beginPath();
    if (shape.tool === "rect") {
      const r = normalize(shape.from, shape.to);
      ctx.rect(r.x, r.y, r.width, r.height);
    } else {
      arrowPath(ctx, shape.from, shape.to, size.line);
    }
    // Liseré d'abord, couleur par-dessus : le trait reste visible quel que soit le fond.
    ctx.strokeStyle = color.halo;
    ctx.lineWidth = size.line + Math.max(2, Math.round(size.line * 0.8));
    ctx.stroke();
    ctx.strokeStyle = color.value;
    ctx.lineWidth = size.line;
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * Cadre pointillé et poignées de l'annotation sélectionnée. Dessinés seulement à l'écran : l'image finale
 * est rendue sans eux. Liseré blanc sous la couleur d'accent : visibles sur n'importe quelle capture.
 */
export function drawSelection(ctx: CanvasRenderingContext2D, shape: Shape, k: number, accent: string) {
  const pad = SELECT_PAD * k;
  const outline = () => {
    ctx.setLineDash([]);
    ctx.lineWidth = 3 * k;
    ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
    ctx.stroke();
    ctx.setLineDash([6 * k, 4 * k]);
    ctx.lineWidth = 1.5 * k;
    ctx.strokeStyle = accent;
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const handles = handlesOf(ctx, shape, k);
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  if (shape.tool === "text") {
    const box = textBox(ctx, shape);
    ctx.save();
    ctx.translate(box.cx, box.cy);
    ctx.rotate(box.angle);
    ctx.beginPath();
    ctx.rect(-box.width / 2 - pad, -box.height / 2 - pad, box.width + 2 * pad, box.height + 2 * pad);
    outline();
    ctx.restore();
    // Tige entre le cadre et la poignée de rotation.
    const rotate = handles[0]!;
    const base = rotate.base ?? -Math.PI / 2;
    const edge = (Math.abs(Math.cos(base)) > 0.5 ? box.width : box.height) / 2 + pad;
    const a = box.angle + base;
    ctx.beginPath();
    ctx.moveTo(box.cx + edge * Math.cos(a), box.cy + edge * Math.sin(a));
    ctx.lineTo(rotate.x, rotate.y);
    outline();
  } else if (shape.tool !== "arrow") {
    const r = normalize(shape.from, shape.to);
    ctx.beginPath();
    ctx.rect(r.x - pad, r.y - pad, r.width + 2 * pad, r.height + 2 * pad);
    outline();
  }
  for (const handle of handles) {
    const rotate = handle.id === "rotate";
    ctx.beginPath();
    if (handle.id === "scale") {
      // Carrée : on la distingue au premier coup d'œil de la poignée de rotation (ronde).
      const r = HANDLE_RADIUS * k;
      ctx.rect(handle.x - r, handle.y - r, 2 * r, 2 * r);
    } else ctx.arc(handle.x, handle.y, HANDLE_RADIUS * k, 0, Math.PI * 2);
    ctx.fillStyle = rotate ? accent : "#ffffff";
    ctx.fill();
    ctx.lineWidth = 2 * k;
    ctx.strokeStyle = rotate ? "#ffffff" : accent;
    ctx.stroke();
  }
  ctx.restore();
}

function arrowPath(ctx: CanvasRenderingContext2D, from: Point, to: Point, line: number) {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const head = Math.min(Math.max(line * 4.5, 14), length * 0.6);
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  for (const side of [-1, 1]) {
    ctx.moveTo(to.x, to.y);
    ctx.lineTo(to.x - head * Math.cos(angle + side * 0.5), to.y - head * Math.sin(angle + side * 0.5));
  }
}

/** Pixellisation : la zone est réduite à quelques pixels puis agrandie sans lissage. Irréversible dans l'image finale. */
function pixelate(
  ctx: CanvasRenderingContext2D,
  r: { x: number; y: number; width: number; height: number },
  block: number,
  scratch: HTMLCanvasElement,
) {
  const x = Math.max(0, Math.floor(r.x));
  const y = Math.max(0, Math.floor(r.y));
  const w = Math.min(ctx.canvas.width - x, Math.ceil(r.width));
  const h = Math.min(ctx.canvas.height - y, Math.ceil(r.height));
  if (w < 1 || h < 1) return;
  const sw = Math.max(1, Math.ceil(w / block));
  const sh = Math.max(1, Math.ceil(h / block));
  scratch.width = sw;
  scratch.height = sh;
  const small = scratch.getContext("2d");
  if (!small) return;
  small.drawImage(ctx.canvas, x, y, w, h, 0, 0, sw, sh);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(scratch, 0, 0, sw, sh, x, y, w, h);
}

// -----------------------------------------------------------------------------
// Éditeur
// -----------------------------------------------------------------------------

export interface AnnotateOptions {
  root: ShadowRoot;
  /** Image d'origine, jamais une image déjà annotée : les formes sont redessinées dessus. */
  screenshot: Screenshot;
  /** Formes d'une session précédente, de nouveau modifiables. */
  shapes?: Shape[];
  t: Messages;
  /** Nonce CSP (balise <style> de repli). */
  nonce?: string;
}

/** Image annotée, et les formes qui la composent (pour y revenir). */
export type Annotated = Screenshot & { shapes: Shape[] };

export interface AnnotateSession {
  /**
   * Image annotée, ou null si le testeur annule ou ne dessine rien. Formes toutes effacées d'une image déjà
   * annotée : shapes est vide, l'image d'origine suffit.
   */
  result: Promise<Annotated | null>;
  cancel(): void;
}

/** Geste en cours sur la capture : tracé d'une nouvelle annotation, déplacement, ou poignée tirée. */
type Gesture =
  | { kind: "draw" }
  | { kind: "move"; index: number; start: Point; origin: Shape; moved: boolean }
  | { kind: "handle"; index: number; handle: Handle; origin: Shape; moved: boolean };

const NUDGE: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

export function annotate({ root, screenshot, t, nonce, shapes: initial = [] }: AnnotateOptions): AnnotateSession {
  applyStyles(root, styles, nonce);
  let finish!: (value: Annotated | null) => void;
  let fail!: (error: unknown) => void;
  const result = new Promise<Annotated | null>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });

  const shapes: Shape[] = initial.map(cloneShape);
  /** États précédents, pour « Annuler » : un tracé, un déplacement, une suppression… */
  const history: Shape[][] = [];
  let tool: AnnotationTool = "arrow";
  let color: AnnotationColor = "red";
  let draft: Shape | null = null;
  let gesture: Gesture | null = null;
  let selected: number | null = null;
  /** Texte en cours de modification : masqué du rendu tant que son champ est ouvert. */
  let editing: number | null = null;
  let lastTap: { index: number; at: number } | null = null;
  let base: CanvasImageSource | null = null;
  let frame = 0;
  let closed = false;
  let accent = "";
  let textInput: HTMLInputElement | null = null;
  /** Taille des prochains textes (et du champ ouvert) : la dernière choisie. */
  let textSize = 1;

  const canvas = h("canvas", {
    class: "annot-canvas",
    width: screenshot.width,
    height: screenshot.height,
    role: "img",
    tabindex: "-1",
    "aria-label": t.annotateCanvas,
    "aria-describedby": "st-annot-hint",
  });
  const ctx = canvas.getContext("2d");
  const scratch = document.createElement("canvas");
  const frameEl = h("div", { class: "annot-frame" }, canvas);
  const stage = h("div", { class: "annot-stage" }, frameEl);
  const hint = h("p", { class: "annot-hint", id: "st-annot-hint", "aria-hidden": "true" }, t.annotateHint);

  const toolButtons = TOOLS.map((id) =>
    h(
      "button",
      {
        class: "annot-tool",
        type: "button",
        "aria-pressed": String(id === tool),
        "aria-label": t.tools[id],
        title: t.tools[id],
        onclick: () => selectTool(id),
      },
      icon(TOOL_ICONS[id]),
      h("span", {}, t.tools[id]),
    ),
  );
  const swatches = COLOR_IDS.map((id) => {
    const swatch = h("button", {
      class: "annot-swatch",
      type: "button",
      "aria-pressed": String(id === color),
      "aria-label": t.colors[id],
      title: t.colors[id],
      onclick: () => selectColor(id),
    });
    swatch.style.setProperty("--swatch", COLORS[id].value);
    return swatch;
  });
  const undoButton = h(
    "button",
    { class: "icon-btn", type: "button", "aria-label": t.undo, title: t.undo, disabled: true, onclick: () => undo() },
    icon(UNDO_ICON),
  );
  const deleteButton = h(
    "button",
    {
      class: "icon-btn danger",
      type: "button",
      "aria-label": t.deleteShape,
      title: t.deleteShape,
      disabled: true,
      onclick: () => removeSelected(),
    },
    icon(DELETE_ICON),
  );
  // A− / A+ : pointerdown sans action par défaut, pour ne pas fermer le champ texte en cours de saisie.
  const sizeButton = (label: string, path: string, direction: 1 | -1) =>
    h(
      "button",
      {
        class: "icon-btn",
        type: "button",
        "aria-label": label,
        title: label,
        onpointerdown: (e: PointerEvent) => e.preventDefault(),
        onclick: () => scaleText(direction),
      },
      icon(path),
    );
  const smallerButton = sizeButton(t.textSmaller, TEXT_SMALLER_ICON, -1);
  const largerButton = sizeButton(t.textLarger, TEXT_LARGER_ICON, 1);
  const sizeGroup = h("div", { class: "annot-group annot-size", hidden: true }, smallerButton, largerButton);
  const doneButton = h("button", { class: "btn small primary", type: "button", disabled: true, onclick: () => void done() }, t.done);

  const container = h(
    "div",
    { class: "annotator", role: "dialog", "aria-modal": "true", "aria-label": t.annotateTitle },
    h(
      "div",
      { class: "annot-bar", role: "toolbar", "aria-label": t.annotateTitle },
      h("div", { class: "annot-group" }, ...toolButtons),
      h("span", { class: "annot-sep", "aria-hidden": "true" }),
      h("div", { class: "annot-group", role: "group", "aria-label": t.color }, ...swatches),
      sizeGroup,
      h("span", { class: "annot-sep", "aria-hidden": "true" }),
      undoButton,
      deleteButton,
      h("span", { class: "annot-spacer" }),
      h("button", { class: "btn small ghost", type: "button", onclick: () => cancel() }, t.cancel),
      doneButton,
    ),
    stage,
    hint,
  );

  // ---------------------------------------------------------------------------
  // État : historique, sélection, couleur
  // ---------------------------------------------------------------------------

  const checkpoint = () => {
    history.push(shapes.map(cloneShape));
    if (history.length > MAX_HISTORY) history.shift();
  };

  const showColor = (id: AnnotationColor) => {
    color = id;
    swatches.forEach((swatch, i) => swatch.setAttribute("aria-pressed", String(COLOR_IDS[i] === id)));
    if (textInput) paintInput(textInput);
  };

  /** Taille en jeu : celle du texte sélectionné, sinon celle des prochains textes. */
  const currentTextSize = () => {
    const shape = selected !== null ? shapes[selected] : undefined;
    return shape?.tool === "text" ? (shape.size ?? 1) : textSize;
  };

  /** A− / A+ : visibles avec l'outil texte, un texte sélectionné ou en cours de saisie. */
  const showTextControls = () => {
    const shape = selected !== null ? shapes[selected] : undefined;
    sizeGroup.hidden = !(tool === "text" || textInput || shape?.tool === "text");
    const size = currentTextSize();
    smallerButton.disabled = size <= TEXT_SIZE.min;
    largerButton.disabled = size >= TEXT_SIZE.max;
  };

  /** Sélectionne une annotation (ou aucune) ; la palette affiche sa couleur. */
  const select = (index: number | null) => {
    selected = index === null || !shapes[index] ? null : index;
    if (selected !== null) {
      shapes[selected] = canonical(shapes[selected]!);
      showColor(shapes[selected]!.color);
      const shape = shapes[selected]!;
      if (shape.tool === "text") textSize = shape.size ?? 1;
    }
    deleteButton.disabled = selected === null;
    showTextControls();
  };

  const selectTool = (id: AnnotationTool) => {
    commitText();
    tool = id;
    toolButtons.forEach((button, i) => button.setAttribute("aria-pressed", String(TOOLS[i] === id)));
    canvas.dataset.tool = id;
    if (selected !== null) {
      select(null);
      changed();
    }
    showTextControls();
  };

  /** Agrandit ou réduit le texte en cours de saisie, sinon le texte sélectionné ; retenu pour les suivants. */
  function scaleText(direction: 1 | -1) {
    const size = nextTextSize(currentTextSize(), direction);
    textSize = size;
    if (textInput) {
      sizeInput(textInput);
      textInput.focus({ preventScroll: true });
    } else {
      const shape = selected !== null ? shapes[selected] : undefined;
      if (shape?.tool === "text" && ctx && (shape.size ?? 1) !== size) {
        checkpoint();
        shapes[selected!] = resizeText(ctx, shape, size);
        changed();
      }
    }
    showTextControls();
  }

  /** Nouvelle couleur : pour les prochains tracés, et pour l'annotation sélectionnée. */
  const selectColor = (id: AnnotationColor) => {
    const shape = selected !== null ? shapes[selected] : undefined;
    if (shape && shape.color !== id) {
      checkpoint();
      shapes[selected!] = { ...cloneShape(shape), color: id };
      changed();
    }
    showColor(id);
  };

  const paintInput = (input: HTMLInputElement) => {
    input.style.color = COLORS[color].value;
    input.style.setProperty("--halo", COLORS[color].halo);
  };
  const sizeInput = (input: HTMLInputElement) => {
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width && canvas.width ? rect.width / canvas.width : 1;
    input.style.fontSize = `${Math.max(10, metrics(canvas.width).font * textSize * scale)}px`;
  };

  /** La capture tient dans l'espace disponible, sans déformation (jamais agrandie). */
  const fit = () => {
    const box = stage.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    const scale = Math.min(box.width / canvas.width, box.height / canvas.height, 1);
    canvas.style.width = `${Math.floor(canvas.width * scale)}px`;
    canvas.style.height = `${Math.floor(canvas.height * scale)}px`;
    commitText(); // le champ texte était placé pour l'ancienne taille
    schedule(); // poignées redessinées à la nouvelle échelle
  };
  canvas.dataset.tool = tool;

  /** Pixels de l'image par pixel de l'écran : les poignées gardent la même taille à l'écran. */
  const pixelRatio = () => {
    const rect = canvas.getBoundingClientRect();
    return rect.width ? canvas.width / rect.width : 1;
  };

  const accentColor = () => {
    if (!accent) accent = getComputedStyle(container).getPropertyValue("--st-accent").trim() || "#339be3";
    return accent;
  };

  const paint = () => {
    frame = 0;
    if (!ctx || !base) return;
    const visible = editing === null ? shapes : shapes.filter((_, i) => i !== editing);
    render(ctx, base, draft ? [...visible, draft] : visible, scratch);
    const shape = selected !== null && selected !== editing ? shapes[selected] : undefined;
    if (shape) drawSelection(ctx, shape, pixelRatio(), accentColor());
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const changed = () => {
    undoButton.disabled = history.length === 0;
    deleteButton.disabled = selected === null;
    hint.classList.toggle("shown", shapes.length > 0);
    hint.setAttribute("aria-hidden", String(shapes.length === 0));
    cancelAnimationFrame(frame);
    paint();
  };

  /** Position dans l'image (pixels de la capture), à partir d'un point de l'écran. */
  const toImage = (e: { clientX: number; clientY: number }): Point => {
    const rect = canvas.getBoundingClientRect();
    const sx = rect.width ? canvas.width / rect.width : 1;
    const sy = rect.height ? canvas.height / rect.height : 1;
    return {
      x: Math.min(canvas.width, Math.max(0, (e.clientX - rect.left) * sx)),
      y: Math.min(canvas.height, Math.max(0, (e.clientY - rect.top) * sy)),
    };
  };

  // ---------------------------------------------------------------------------
  // Texte : un champ posé sur la capture, validé par Entrée ou en cliquant ailleurs
  // ---------------------------------------------------------------------------

  const openText = (at: Point, value = "") => {
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width && canvas.width ? rect.width / canvas.width : 1;
    const input = h("input", {
      class: "annot-text",
      type: "text",
      maxlength: 120,
      autocomplete: "off",
      placeholder: t.textPlaceholder,
      "aria-label": t.tools.text,
    });
    input.value = value;
    Object.assign(input.style, { left: `${at.x * scale}px`, top: `${at.y * scale}px` });
    sizeInput(input);
    paintInput(input);
    input.addEventListener("blur", () => commitText());
    input.dataset.x = String(at.x);
    input.dataset.y = String(at.y);
    frameEl.append(input);
    textInput = input;
    showTextControls();
    input.focus({ preventScroll: true });
    if (value) input.select();
  };

  /** Rouvre le champ d'un texte déjà posé (double-clic, ou Entrée quand il est sélectionné). */
  const editText = (index: number) => {
    const shape = shapes[index];
    if (!shape || shape.tool !== "text") return;
    select(null);
    editing = index;
    showColor(shape.color);
    textSize = shape.size ?? 1;
    changed();
    openText(shape.at, shape.text);
  };

  function commitText(keep = true) {
    const input = textInput;
    if (!input) return;
    textInput = null;
    const text = input.value.trim();
    input.remove();
    const index = editing;
    editing = null;
    const edited = index !== null ? shapes[index] : undefined;
    if (edited?.tool === "text") {
      if (keep && (text !== edited.text || color !== edited.color || textSize !== (edited.size ?? 1))) {
        checkpoint();
        if (text) shapes[index!] = { ...edited, at: { ...edited.at }, text, color, size: textSize };
        else shapes.splice(index!, 1);
      }
      select(keep && text ? index : null);
      changed();
      return;
    }
    if (keep && text) {
      checkpoint();
      const at = { x: Number(input.dataset.x), y: Number(input.dataset.y) };
      shapes.push({ tool: "text", color, at, text, ...(textSize !== 1 && { size: textSize }) });
      select(shapes.length - 1);
      changed();
    } else showTextControls();
  }

  // ---------------------------------------------------------------------------
  // Pointeur : sélectionner, déplacer, tirer une poignée, ou tracer
  // ---------------------------------------------------------------------------

  let textStart: Point | null = null;
  const tolerance = (pointerType: string) => (pointerType === "touch" ? 16 : 8) * pixelRatio();

  /** Curseur au survol : poignée, annotation déplaçable, ou outil courant. */
  const hover = (point: Point, pointerType: string) => {
    if (!ctx) return;
    const k = pixelRatio();
    const shape = selected !== null ? shapes[selected] : undefined;
    const handle = shape ? handleAt(ctx, shape, point, k, tolerance(pointerType)) : undefined;
    if (handle) canvas.style.cursor = CURSORS[handle.id];
    else canvas.style.cursor = hitTest(ctx, shapes, point, tolerance(pointerType)) === -1 ? "" : "move";
  };

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !base || !ctx) return;
    e.preventDefault();
    const point = toImage(e);
    commitText();
    // Le clavier (Suppr, flèches, Échap) agit ensuite sur la sélection.
    canvas.focus({ preventScroll: true });
    const reach = tolerance(e.pointerType);
    const k = pixelRatio();

    const current = selected !== null ? shapes[selected] : undefined;
    const handle = current ? handleAt(ctx, current, point, k, reach) : undefined;
    if (current && handle) {
      gesture = { kind: "handle", index: selected!, handle, origin: cloneShape(current), moved: false };
      canvas.style.cursor = handle.id === "rotate" || handle.id === "from" || handle.id === "to" ? "grabbing" : CURSORS[handle.id];
      canvas.setPointerCapture?.(e.pointerId);
      return;
    }

    const index = hitTest(ctx, shapes, point, reach);
    if (index !== -1) {
      const tap = lastTap;
      lastTap = null;
      if (shapes[index]!.tool === "text" && tap?.index === index && Date.now() - tap.at < DOUBLE_TAP_MS) {
        editText(index);
        return;
      }
      select(index);
      changed();
      gesture = { kind: "move", index, start: point, origin: cloneShape(shapes[index]!), moved: false };
      canvas.style.cursor = "move";
      canvas.setPointerCapture?.(e.pointerId);
      return;
    }

    if (selected !== null) {
      select(null);
      changed();
    }
    if (tool === "text") {
      textStart = point; // le champ s'ouvre au relâchement : le focus n'est pas repris par le geste
      return;
    }
    draft = { tool, color, from: point, to: point };
    gesture = { kind: "draw" };
    canvas.setPointerCapture?.(e.pointerId);
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!base || !ctx) return;
    const point = toImage(e);
    if (!gesture) {
      hover(point, e.pointerType);
      return;
    }
    if (gesture.kind === "draw") {
      if (!draft || draft.tool === "text") return;
      draft.to = e.shiftKey && draft.tool === "arrow" ? snapDirection(draft.from, point, canvas) : point;
    } else if (gesture.kind === "move") {
      const dx = point.x - gesture.start.x;
      const dy = point.y - gesture.start.y;
      if (!gesture.moved) {
        // Un léger tremblement au clic ne déplace rien (et n'encombre pas l'historique).
        if (Math.hypot(dx, dy) < 3 * pixelRatio()) return;
        checkpoint();
        gesture.moved = true;
      }
      shapes[gesture.index] = moveShape(gesture.origin, dx, dy, canvas.width, canvas.height);
    } else {
      if (!gesture.moved) {
        checkpoint();
        gesture.moved = true;
      }
      shapes[gesture.index] = dragHandle(ctx, gesture.origin, gesture.handle, point, e.shiftKey);
    }
    schedule();
  });

  canvas.addEventListener("pointerup", (e) => {
    if (textStart) {
      const at = textStart;
      textStart = null;
      openText(at);
      return;
    }
    const current = gesture;
    gesture = null;
    if (!current) return;
    if (current.kind === "draw") {
      const shape = draft;
      draft = null;
      if (shape && shape.tool !== "text") {
        const point = toImage(e);
        shape.to = e.shiftKey && shape.tool === "arrow" ? snapDirection(shape.from, point, canvas) : point;
        if (largeEnough(shape)) {
          checkpoint();
          shapes.push(canonical(shape));
          // Sélectionnée tout de suite : ses poignées montrent qu'elle reste modifiable.
          select(shapes.length - 1);
        }
      }
    } else if (current.kind === "handle" && current.moved) {
      const shape = shapes[current.index]!;
      if (largeEnough(shape)) shapes[current.index] = canonical(shape);
      else {
        // Réduite à presque rien : on revient à l'état d'avant le geste.
        shapes[current.index] = current.origin;
        history.pop();
      }
    } else if (current.kind === "move" && !current.moved && shapes[current.index]?.tool === "text") {
      lastTap = { index: current.index, at: Date.now() };
    }
    changed();
    hover(toImage(e), e.pointerType);
  });

  /** Geste interrompu (appel système, perte de la capture du pointeur) : rien n'est gardé. */
  const abandon = () => {
    textStart = null;
    const current = gesture;
    gesture = null;
    if (!current) return;
    if (current.kind === "draw") draft = null;
    else if (current.moved) {
      shapes[current.index] = current.origin;
      history.pop();
    }
    changed();
  };
  canvas.addEventListener("pointercancel", abandon);
  canvas.addEventListener("lostpointercapture", () => {
    // Après pointerup, le geste est déjà terminé : seul un geste interrompu est abandonné.
    if (gesture) abandon();
  });

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  const undo = () => {
    if (textInput) {
      commitText(false);
      return;
    }
    const previous = history.pop();
    if (!previous) return;
    shapes.splice(0, shapes.length, ...previous);
    select(null);
    changed();
  };

  function removeSelected() {
    if (selected === null) return;
    checkpoint();
    shapes.splice(selected, 1);
    select(null);
    changed();
  }

  // Le clavier reste dans l'éditeur. Échap désélectionne, puis annule ; Suppr efface la sélection, les flèches
  // la déplacent (Maj : par 10), Entrée modifie un texte sélectionné ; Ctrl/Cmd+Z défait.
  for (const type of ["keydown", "keyup", "keypress"] as const) {
    container.addEventListener(type, (event) => {
      event.stopPropagation();
      if (type !== "keydown") return;
      const e = event as KeyboardEvent;
      if (textInput && e.target === textInput) {
        if (e.key === "Enter") {
          e.preventDefault();
          commitText();
          canvas.focus({ preventScroll: true });
        } else if (e.key === "Escape") {
          e.preventDefault();
          commitText(false);
          canvas.focus({ preventScroll: true });
        }
        return;
      }
      const shape = selected !== null ? shapes[selected] : undefined;
      if (e.key === "Escape") {
        e.preventDefault();
        if (shape) {
          select(null);
          changed();
        } else cancel();
      } else if ((e.key === "Delete" || e.key === "Backspace") && shape) {
        e.preventDefault();
        removeSelected();
      } else if (NUDGE[e.key] && shape) {
        e.preventDefault();
        const [x, y] = NUDGE[e.key]!;
        const step = (e.shiftKey ? 10 : 1) * pixelRatio();
        if (!e.repeat) checkpoint();
        shapes[selected!] = moveShape(shape, x * step, y * step, canvas.width, canvas.height);
        changed();
      } else if ((e.key === "+" || e.key === "=" || e.key === "-" || e.key === "−") && shape?.tool === "text" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        scaleText(e.key === "-" || e.key === "−" ? -1 : 1);
      } else if (e.key === "Enter" && shape?.tool === "text" && e.target === canvas) {
        e.preventDefault();
        editText(selected!);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      } else if (e.key === "Tab") {
        if (root.activeElement === canvas) {
          // La capture n'est pas dans l'ordre de tabulation : on repart de la barre d'outils.
          e.preventDefault();
          const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>(".annot-bar button:not([disabled])"));
          (e.shiftKey ? buttons[buttons.length - 1] : buttons[0])?.focus({ preventScroll: true });
        } else trapFocus(e, container, root);
      }
    });
  }

  const close = () => {
    closed = true;
    cancelAnimationFrame(frame);
    window.removeEventListener("resize", fit);
    if (base && "close" in base && typeof base.close === "function") base.close();
    leave(container, true);
  };

  function cancel() {
    if (closed) return;
    close();
    finish(null);
  }

  async function done() {
    if (closed || !ctx || !base) return;
    commitText();
    if (shapes.length === 0) {
      // Rien de dessiné : rien ne change. Tout effacé d'une image annotée : retour à l'image d'origine.
      if (!initial.length) cancel();
      else {
        close();
        finish({ ...screenshot, shapes: [] });
      }
      return;
    }
    doneButton.disabled = true;
    draft = null;
    gesture = null;
    // Rendu final sans le cadre de sélection.
    render(ctx, base, shapes, scratch);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (closed) return; // annulé pendant l'encodage
    close();
    if (!blob) {
      fail(new Error("Encodage de l'image impossible"));
      return;
    }
    finish({ blob, url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height, shapes: shapes.map(cloneShape) });
  }

  root.append(container);
  fit();
  window.addEventListener("resize", fit);
  toolButtons[0]!.focus({ preventScroll: true });

  if (!ctx) {
    close();
    fail(new Error("Canvas 2D indisponible"));
  } else {
    loadImage(screenshot).then(
      (image) => {
        if (closed) return;
        base = image;
        doneButton.disabled = false;
        paint();
      },
      (error: unknown) => {
        if (closed) return;
        close();
        fail(error);
      },
    );
  }

  return { result, cancel };
}

/**
 * Image de départ. createImageBitmap lit le Blob directement : ni la CSP (img-src blob:) ni une URL déjà
 * libérée ne peuvent l'empêcher. Sinon, une balise image sur l'URL blob:.
 */
async function loadImage(screenshot: Screenshot): Promise<CanvasImageSource> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(screenshot.blob);
    } catch {
      // Navigateur ancien ou format refusé : balise image.
    }
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Capture illisible"));
    img.src = screenshot.url;
  });
}
