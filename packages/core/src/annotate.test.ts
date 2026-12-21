import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./capture", async () => {
  const { fakeScreenshot } = await import("./test-utils");
  return { captureViewport: vi.fn(async () => fakeScreenshot()), preloadCapture: vi.fn() };
});

import { metrics, render, type Shape } from "./annotate";
import { init } from "./index";
import { $, $$, button, callsTo, flush, reportOf, routed, shadow, submitForm, type, wait } from "./test-utils";
import type { SnapticketInstance } from "./types";

// happy-dom ne dessine pas : un faux contexte 2D note les appels.
type Call = [string, ...unknown[]];
let calls: Call[] = [];

function fakeContext(canvas: HTMLCanvasElement) {
  const state: Record<string | symbol, unknown> = { canvas };
  return new Proxy(state, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return (...args: unknown[]) => {
        calls.push([String(prop), ...args]);
      };
    },
    set(target, prop, value) {
      target[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

const pointer = (type: string, x: number, y: number) =>
  new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true, cancelable: true });

let instance: SnapticketInstance | undefined;

beforeEach(() => {
  calls = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return fakeContext(this) as never;
  });
  HTMLCanvasElement.prototype.toBlob = function (done: BlobCallback, type?: string) {
    calls.push(["toBlob", type]);
    done(new Blob(["annotée"], { type: "image/jpeg" }));
  };
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 100, height: 100, close: vi.fn() })));
  vi.stubGlobal("fetch", routed(() => Response.json({ id: "1" }, { status: 201 })));
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:annotee");
});
afterEach(() => {
  instance?.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function openEditor() {
  instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr" });
  instance.open("page");
  await flush();
  button("Annoter")!.click();
  await vi.waitFor(() => expect(shadow().querySelector(".annotator")).not.toBeNull());
  // Image de départ chargée : « Terminer » s'active.
  await vi.waitFor(() => expect(button("Terminer")!.disabled).toBe(false));
  return $<HTMLCanvasElement>(".annot-canvas");
}

function draw(canvas: HTMLCanvasElement, from: [number, number], to: [number, number]) {
  canvas.dispatchEvent(pointer("pointerdown", ...from));
  canvas.dispatchEvent(pointer("pointermove", ...to));
  canvas.dispatchEvent(pointer("pointerup", ...to));
}

describe("annotations", () => {
  it("« Annoter » ouvre l'éditeur plein écran : outils, couleurs, annuler, Terminer", async () => {
    const canvas = await openEditor();
    const editor = $(".annotator");
    expect(editor.getAttribute("role")).toBe("dialog");
    expect(editor.getAttribute("aria-modal")).toBe("true");
    expect($$(".annot-tool").map((b) => b.getAttribute("aria-label"))).toEqual(["Flèche", "Rectangle", "Texte", "Flou"]);
    expect($$(".annot-swatch")).toHaveLength(4);
    expect(canvas.width).toBe(100);
    expect(canvas.getAttribute("aria-label")).toContain("Capture");
    // Le formulaire derrière ne prend plus le focus.
    expect($<HTMLElement>(".backdrop").inert).toBe(true);
    expect(shadow().activeElement).toBe($$(".annot-tool")[0]);
  });

  it("dessine, annule, puis fusionne dans un nouveau JPEG ; l'ancienne URL est libérée", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const canvas = await openEditor();
    const undo = $<HTMLButtonElement>('.annot-bar button[aria-label="Annuler la dernière annotation"]');
    expect(undo.disabled).toBe(true);

    draw(canvas, [10, 10], [60, 50]); // flèche
    expect(undo.disabled).toBe(false);
    $$<HTMLButtonElement>(".annot-tool")[1]!.click(); // rectangle
    $$<HTMLButtonElement>(".annot-swatch")[1]!.click(); // jaune
    expect($$(".annot-swatch")[1]!.getAttribute("aria-pressed")).toBe("true");
    draw(canvas, [20, 20], [22, 21]); // trop petit : clic involontaire
    draw(canvas, [20, 20], [80, 70]);
    undo.click();
    calls = [];
    button("Terminer")!.click();
    await vi.waitFor(() => expect(shadow().querySelector(".annotator.leaving, .annotator")?.classList.contains("leaving")).toBe(true));

    // Rendu final : image de départ + la flèche seulement (le rectangle a été annulé), encodé en JPEG.
    expect(calls.filter(([name]) => name === "drawImage")).toHaveLength(1);
    expect(calls.filter(([name]) => name === "stroke")).toHaveLength(2); // liseré + couleur
    expect(calls.some(([name]) => name === "rect")).toBe(false);
    expect(calls.find(([name]) => name === "toBlob")).toEqual(["toBlob", "image/jpeg"]);

    await vi.waitFor(() => expect($<HTMLImageElement>(".preview img").getAttribute("src")).toBe("blob:annotee"));
    expect(revoke).toHaveBeenCalledWith("blob:test");
    // Le focus revient sur « Annoter ».
    expect(shadow().activeElement?.textContent).toBe("Annoter");
    expect($<HTMLElement>(".backdrop").inert).toBe(false);

    // C'est la capture annotée qui part avec le rapport.
    const fetchMock = routed(() => Response.json({ id: "1" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    type($("input[name=title]"), "Bouton mal placé");
    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    const body = callsTo(fetchMock, null)[0]![1].body as FormData;
    expect(await (body.get("screenshot") as Blob).text()).toBe("annotée");
    expect((await reportOf(callsTo(fetchMock, null)[0]![1])).title).toBe("Bouton mal placé");
  });

  it("texte : un champ posé sur la capture, validé par Entrée ; Ctrl+Z défait", async () => {
    const canvas = await openEditor();
    $$<HTMLButtonElement>(".annot-tool")[2]!.click();
    canvas.dispatchEvent(pointer("pointerdown", 30, 40));
    canvas.dispatchEvent(pointer("pointerup", 30, 40));
    const input = $<HTMLInputElement>(".annot-text");
    expect(shadow().activeElement).toBe(input);
    input.value = "Ici";
    calls = [];
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(shadow().querySelector(".annot-text")).toBeNull();
    const fill = calls.find(([name]) => name === "fillText");
    expect(fill).toEqual(["fillText", "Ici", 30, 40]);

    calls = [];
    $(".annotator").dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    expect(calls.some(([name]) => name === "fillText")).toBe(false);
  });

  it("Échap ferme l'éditeur sans toucher au formulaire ni à la capture", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    const canvas = await openEditor();
    draw(canvas, [10, 10], [60, 50]);
    $(".annotator").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    await wait(250);
    expect(shadow().querySelector(".annotator")).toBeNull();
    expect(shadow().querySelector(".dialog")).not.toBeNull();
    expect($<HTMLImageElement>(".preview img").getAttribute("src")).toBe("blob:test");
    expect(revoke).not.toHaveBeenCalled();
  });

  it("fermer le widget ferme aussi l'éditeur", async () => {
    await openEditor();
    instance!.close();
    await wait(250);
    expect(shadow().querySelector(".annotator")).toBeNull();
    expect(shadow().querySelector(".dialog")).toBeNull();
  });
});

describe("render", () => {
  const canvasOf = (width: number, height: number) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  };

  it("flou : la zone est réduite puis agrandie sans lissage (pixellisation)", () => {
    const canvas = canvasOf(1200, 800);
    const ctx = canvas.getContext("2d")!;
    const scratch = canvasOf(1, 1);
    const shapes: Shape[] = [{ tool: "blur", color: "red", from: { x: 300, y: 200 }, to: { x: 100, y: 100 } }];
    render(ctx, {} as CanvasImageSource, shapes, scratch);
    const block = metrics(1200).block;
    expect(scratch.width).toBe(Math.ceil(200 / block));
    expect(scratch.height).toBe(Math.ceil(100 / block));
    const draws = calls.filter(([name]) => name === "drawImage");
    // Image de départ, réduction (dans le canvas de travail), agrandissement.
    expect(draws).toHaveLength(3);
    expect(draws[2]!.slice(1)).toEqual([scratch, 0, 0, scratch.width, scratch.height, 100, 100, 200, 100]);
    expect(ctx.imageSmoothingEnabled).toBe(false);
  });

  it("épaisseurs proportionnelles à l'image", () => {
    expect(metrics(400)).toEqual({ line: 3, font: 16, block: 12 });
    expect(metrics(2560).line).toBe(8);
  });
});
