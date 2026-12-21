import { styles } from "./annotate-styles";
import type { Screenshot } from "./capture";
import { applyStyles, h, icon, leave, trapFocus } from "./dom";
import type { AnnotationColor, AnnotationTool, Messages } from "./i18n";

// =============================================================================
// Éditeur d'annotations : flèche, rectangle, texte et flou (pixellisation) dessinés sur la capture,
// puis fusionnés dans un nouveau JPEG. Chargé à la demande (import dynamique) : le widget ne
// le télécharge que si le testeur clique sur « Annoter ».
// =============================================================================

export interface Point {
  x: number;
  y: number;
}

export type Shape =
  | { tool: "arrow" | "rect" | "blur"; color: AnnotationColor; from: Point; to: Point }
  | { tool: "text"; color: AnnotationColor; at: Point; text: string };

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
const FONT = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
/** En dessous (en pixels de l'image), un tracé est un clic involontaire. */
const MIN_SIZE = 6;

// -----------------------------------------------------------------------------
// Dessin (fonctions pures sur un contexte 2D : testables avec un faux contexte)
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
    ctx.font = `600 ${size.font}px ${FONT}`;
    ctx.textBaseline = "middle";
    ctx.lineWidth = Math.max(3, size.font / 6);
    ctx.strokeStyle = color.halo;
    ctx.strokeText(shape.text, shape.at.x, shape.at.y);
    ctx.fillStyle = color.value;
    ctx.fillText(shape.text, shape.at.x, shape.at.y);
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
  screenshot: Screenshot;
  t: Messages;
  /** Nonce CSP (balise <style> de repli). */
  nonce?: string;
}

export interface AnnotateSession {
  /** Nouvelle capture, ou null si le testeur annule ou ne dessine rien. */
  result: Promise<Screenshot | null>;
  cancel(): void;
}

export function annotate({ root, screenshot, t, nonce }: AnnotateOptions): AnnotateSession {
  applyStyles(root, styles, nonce);
  let finish!: (value: Screenshot | null) => void;
  let fail!: (error: unknown) => void;
  const result = new Promise<Screenshot | null>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });

  const shapes: Shape[] = [];
  let tool: AnnotationTool = "arrow";
  let color: AnnotationColor = "red";
  let draft: Shape | null = null;
  let base: CanvasImageSource | null = null;
  let frame = 0;
  let closed = false;
  let textInput: HTMLInputElement | null = null;

  const canvas = h("canvas", {
    class: "annot-canvas",
    width: screenshot.width,
    height: screenshot.height,
    role: "img",
    "aria-label": t.annotateCanvas,
  });
  const ctx = canvas.getContext("2d");
  const scratch = document.createElement("canvas");
  const frameEl = h("div", { class: "annot-frame" }, canvas);
  const stage = h("div", { class: "annot-stage" }, frameEl);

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
      h("span", { class: "annot-sep", "aria-hidden": "true" }),
      undoButton,
      h("span", { class: "annot-spacer" }),
      h("button", { class: "btn small ghost", type: "button", onclick: () => cancel() }, t.cancel),
      doneButton,
    ),
    stage,
  );

  const selectTool = (id: AnnotationTool) => {
    commitText();
    tool = id;
    toolButtons.forEach((button, i) => button.setAttribute("aria-pressed", String(TOOLS[i] === id)));
    canvas.dataset.tool = id;
  };
  const selectColor = (id: AnnotationColor) => {
    color = id;
    swatches.forEach((swatch, i) => swatch.setAttribute("aria-pressed", String(COLOR_IDS[i] === id)));
    if (textInput) paintInput(textInput);
  };
  const paintInput = (input: HTMLInputElement) => {
    input.style.color = COLORS[color].value;
    input.style.setProperty("--halo", COLORS[color].halo);
  };

  /** La capture tient dans l'espace disponible, sans déformation (jamais agrandie). */
  const fit = () => {
    const box = stage.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return;
    const scale = Math.min(box.width / canvas.width, box.height / canvas.height, 1);
    canvas.style.width = `${Math.floor(canvas.width * scale)}px`;
    canvas.style.height = `${Math.floor(canvas.height * scale)}px`;
    commitText(); // le champ texte était placé pour l'ancienne taille
  };
  canvas.dataset.tool = tool;

  const paint = () => {
    frame = 0;
    if (ctx && base) render(ctx, base, draft ? [...shapes, draft] : shapes, scratch);
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const changed = () => {
    undoButton.disabled = shapes.length === 0;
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

  // Texte : un champ posé sur la capture, validé par Entrée ou en cliquant ailleurs.
  const openText = (at: Point) => {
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
    Object.assign(input.style, {
      left: `${at.x * scale}px`,
      top: `${at.y * scale}px`,
      fontSize: `${Math.max(12, metrics(canvas.width).font * scale)}px`,
    });
    paintInput(input);
    input.addEventListener("blur", () => commitText());
    input.dataset.x = String(at.x);
    input.dataset.y = String(at.y);
    frameEl.append(input);
    textInput = input;
    input.focus({ preventScroll: true });
  };
  function commitText(keep = true) {
    const input = textInput;
    if (!input) return;
    textInput = null;
    const text = input.value.trim();
    input.remove();
    if (keep && text) {
      shapes.push({ tool: "text", color, at: { x: Number(input.dataset.x), y: Number(input.dataset.y) }, text });
      changed();
    }
  }

  let textStart: Point | null = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || !base) return;
    e.preventDefault();
    const point = toImage(e);
    const current = tool;
    commitText();
    if (current === "text") {
      textStart = point; // le champ s'ouvre au relâchement : le focus n'est pas repris par le geste
      return;
    }
    draft = { tool: current, color, from: point, to: point };
    canvas.setPointerCapture?.(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!draft || draft.tool === "text") return;
    draft.to = toImage(e);
    schedule();
  });
  canvas.addEventListener("pointerup", (e) => {
    if (textStart) {
      const at = textStart;
      textStart = null;
      openText(at);
      return;
    }
    if (!draft || draft.tool === "text") return;
    draft.to = toImage(e);
    const r = normalize(draft.from, draft.to);
    const long = draft.tool === "arrow" ? Math.hypot(r.width, r.height) >= MIN_SIZE : r.width >= MIN_SIZE && r.height >= MIN_SIZE;
    if (long) shapes.push(draft);
    draft = null;
    changed();
  });
  const abandon = () => {
    textStart = null;
    if (!draft) return;
    draft = null;
    changed();
  };
  canvas.addEventListener("pointercancel", abandon);
  canvas.addEventListener("lostpointercapture", () => {
    // Après pointerup, draft est déjà vide : seul un geste interrompu est abandonné.
    if (draft) abandon();
  });

  const undo = () => {
    if (textInput) {
      commitText(false);
      return;
    }
    if (shapes.pop()) changed();
  };

  // Le clavier reste dans l'éditeur : Échap annule (ou abandonne le texte en cours), Ctrl/Cmd+Z défait.
  for (const type of ["keydown", "keyup", "keypress"] as const) {
    container.addEventListener(type, (event) => {
      event.stopPropagation();
      if (type !== "keydown") return;
      const e = event as KeyboardEvent;
      if (textInput && e.target === textInput) {
        if (e.key === "Enter") {
          e.preventDefault();
          commitText();
          toolButtons[TOOLS.indexOf(tool)]?.focus({ preventScroll: true });
        } else if (e.key === "Escape") {
          e.preventDefault();
          commitText(false);
        }
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        cancel();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      } else if (e.key === "Tab") {
        trapFocus(e, container, root);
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
      cancel();
      return;
    }
    doneButton.disabled = true;
    draft = null;
    render(ctx, base, shapes, scratch);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
    if (closed) return; // annulé pendant l'encodage
    close();
    if (!blob) {
      fail(new Error("Encodage de l'image impossible"));
      return;
    }
    finish({ blob, url: URL.createObjectURL(blob), width: canvas.width, height: canvas.height });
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
