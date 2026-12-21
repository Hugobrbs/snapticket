import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./capture", async () => {
  const { fakeScreenshot } = await import("./test-utils");
  return { captureViewport: vi.fn(async () => fakeScreenshot()), preloadCapture: vi.fn() };
});

import {
  COLORS,
  dragHandle,
  handlesOf,
  hitTest,
  metrics,
  moveShape,
  nextTextSize,
  render,
  resizeText,
  textBox,
  type Shape,
  snapDirection,
} from "./annotate";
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
      if (prop === "strokeStyle" || prop === "fillStyle" || prop === "font") calls.push([`set:${String(prop)}`, value]);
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
    const undo = $<HTMLButtonElement>('.annot-bar button[aria-label="Annuler la dernière modification"]');
    expect(undo.disabled).toBe(true);

    draw(canvas, [10, 10], [60, 50]); // flèche
    expect(undo.disabled).toBe(false);
    $$<HTMLButtonElement>(".annot-tool")[1]!.click(); // rectangle
    $$<HTMLButtonElement>(".annot-swatch")[1]!.click(); // jaune
    expect($$(".annot-swatch")[1]!.getAttribute("aria-pressed")).toBe("true");
    draw(canvas, [70, 60], [72, 61]); // trop petit : clic involontaire
    draw(canvas, [70, 60], [95, 95]);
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

  it("rouvrir l'éditeur reprend l'image d'origine et les formes, jamais l'image déjà annotée", async () => {
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.mocked(URL.createObjectURL).mockReturnValueOnce("blob:annotee-1").mockReturnValueOnce("blob:origine").mockReturnValueOnce("blob:annotee-2");
    const canvas = await openEditor();
    draw(canvas, [10, 10], [60, 50]);
    button("Terminer")!.click();
    await vi.waitFor(() => expect($<HTMLImageElement>(".preview img").getAttribute("src")).toBe("blob:annotee-1"));

    // Deuxième ouverture : l'originale (nouvelle URL), la flèche déjà là et modifiable.
    vi.mocked(createImageBitmap).mockClear();
    button("Annoter")!.click();
    await vi.waitFor(() => expect(button("Terminer")!.disabled).toBe(false));
    const [source] = vi.mocked(createImageBitmap).mock.calls[0]! as unknown as [Blob];
    expect(new Uint8Array(await source.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
    const undo = $<HTMLButtonElement>('.annot-bar button[aria-label="Annuler la dernière modification"]');
    expect(undo.disabled).toBe(true); // l'historique repart de zéro, les formes sont là
    draw($<HTMLCanvasElement>(".annot-canvas"), [70, 60], [95, 95]);
    calls = [];
    button("Terminer")!.click();
    await vi.waitFor(() => expect($<HTMLImageElement>(".preview img").getAttribute("src")).toBe("blob:annotee-2"));
    // Une seule image dessinée (l'originale), puis deux flèches (liseré + couleur chacune).
    expect(calls.filter(([name]) => name === "drawImage")).toHaveLength(1);
    expect(calls.filter(([name]) => name === "stroke")).toHaveLength(4);
    expect(revoke).toHaveBeenCalledWith("blob:annotee-1");
    expect(revoke).toHaveBeenCalledWith("blob:origine"); // URL de session de l'originale, rendue

    const fetchMock = routed(() => Response.json({ id: "1" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    type($("input[name=title]"), "Deux flèches");
    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    expect((await reportOf(callsTo(fetchMock, null)[0]![1])).captures[0]).toMatchObject({ annotated: true, hasImage: true });
  });

  it("toutes les formes effacées à la reprise : retour à l'image d'origine, plus annotée", async () => {
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    vi.mocked(URL.createObjectURL).mockReturnValueOnce("blob:annotee-1").mockReturnValueOnce("blob:origine");
    const canvas = await openEditor();
    draw(canvas, [10, 10], [60, 50]);
    button("Terminer")!.click();
    await vi.waitFor(() => expect($<HTMLImageElement>(".preview img").getAttribute("src")).toBe("blob:annotee-1"));

    button("Annoter")!.click();
    await vi.waitFor(() => expect(button("Terminer")!.disabled).toBe(false));
    // La flèche reprise est sélectionnée d'un clic, puis supprimée.
    const again = $<HTMLCanvasElement>(".annot-canvas");
    again.dispatchEvent(pointer("pointerdown", 35, 30));
    again.dispatchEvent(pointer("pointerup", 35, 30));
    $(".annotator").dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    calls = [];
    button("Terminer")!.click();
    await vi.waitFor(() => expect($<HTMLImageElement>(".preview img").getAttribute("src")).toBe("blob:origine"));
    expect(calls.some(([name]) => name === "toBlob")).toBe(false); // rien à fusionner

    const fetchMock = routed(() => Response.json({ id: "1" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    type($("input[name=title]"), "Finalement non");
    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    const body = callsTo(fetchMock, null)[0]![1].body as FormData;
    expect(new Uint8Array(await (body.get("screenshot") as Blob).arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]));
    expect((await reportOf(callsTo(fetchMock, null)[0]![1])).captures[0].annotated).toBeUndefined();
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
    // La flèche tracée est sélectionnée : Échap la désélectionne d'abord, sans rien perdre.
    $(".annotator").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    expect($<HTMLButtonElement>('button[aria-label="Supprimer l\'annotation sélectionnée"]').disabled).toBe(true);
    expect(shadow().querySelector(".annotator:not(.leaving)")).not.toBeNull();
    $(".annotator").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    await wait(250);
    expect(shadow().querySelector(".annotator")).toBeNull();
    expect(shadow().querySelector(".dialog")).not.toBeNull();
    expect($<HTMLImageElement>(".preview img").getAttribute("src")).toBe("blob:test");
    expect(revoke).not.toHaveBeenCalled();
  });

  it("une annotation se sélectionne, se déplace, se réoriente par ses extrémités, puis se défait pas à pas", async () => {
    const canvas = await openEditor();
    const remove = $<HTMLButtonElement>('button[aria-label="Supprimer l\'annotation sélectionnée"]');
    expect(remove.disabled).toBe(true);
    expect($(".annot-hint").classList.contains("shown")).toBe(false);

    draw(canvas, [10, 10], [60, 50]);
    // Tout juste tracée, la flèche est sélectionnée : ses deux poignées sont dessinées, la corbeille s'active.
    expect(remove.disabled).toBe(false);
    expect($(".annot-hint").classList.contains("shown")).toBe(true);
    expect(calls.filter(([name]) => name === "arc")).toHaveLength(2);

    // Saisie par son trait (même avec un autre outil actif) et déplacée de (10, 10).
    $$<HTMLButtonElement>(".annot-tool")[1]!.click(); // rectangle : la sélection tombe
    expect(remove.disabled).toBe(true);
    draw(canvas, [35, 30], [45, 40]);
    // Extrémité tirée : la flèche change d'orientation.
    draw(canvas, [70, 60], [90, 20]);

    const finalCalls = async () => {
      calls = [];
      button("Terminer")!.click();
      await vi.waitFor(() => expect(calls.some(([name]) => name === "toBlob")).toBe(true));
      return calls;
    };
    const undo = $<HTMLButtonElement>('.annot-bar button[aria-label="Annuler la dernière modification"]');
    undo.click(); // défait l'orientation, pas le déplacement
    const rendered = await finalCalls();
    expect(rendered).toContainEqual(["moveTo", 20, 20]);
    expect(rendered).toContainEqual(["lineTo", 70, 60]);
    expect(rendered.some(([name]) => name === "rect")).toBe(false); // aucun rectangle n'a été tracé
    expect(rendered.some(([name]) => name === "arc")).toBe(false); // ni poignées dans l'image finale
  });

  it("extrémité tirée : la flèche pointe ailleurs ; Maj l'aligne par pas de 15°", async () => {
    const canvas = await openEditor();
    draw(canvas, [10, 10], [60, 50]);
    draw(canvas, [60, 50], [90, 20]);
    calls = [];
    button("Terminer")!.click();
    await vi.waitFor(() => expect(calls.some(([name]) => name === "toBlob")).toBe(true));
    expect(calls).toContainEqual(["moveTo", 10, 10]);
    expect(calls).toContainEqual(["lineTo", 90, 20]);

    const snapped = snapDirection({ x: 0, y: 0 }, { x: 100, y: 4 }, { width: 200, height: 200 });
    expect(snapped.y).toBe(0);
    expect(snapped.x).toBeCloseTo(Math.hypot(100, 4));
  });

  it("Suppr et la corbeille effacent la sélection ; les flèches du clavier la déplacent", async () => {
    const canvas = await openEditor();
    draw(canvas, [10, 10], [60, 50]);
    expect(shadow().activeElement).toBe(canvas); // le clavier agit sur la capture
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }));
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    calls = [];
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(calls).toContainEqual(["moveTo", 20, 11]);

    draw(canvas, [40, 31], [40, 31]); // clic sur le trait : sélection
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true }));
    expect($(".annot-hint").classList.contains("shown")).toBe(false);
    draw(canvas, [10, 80], [90, 80]);
    $<HTMLButtonElement>('button[aria-label="Supprimer l\'annotation sélectionnée"]').click();
    expect($(".annot-hint").classList.contains("shown")).toBe(false);

    // Défaire ramène la dernière flèche effacée.
    $(".annotator").dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    calls = [];
    button("Terminer")!.click();
    await vi.waitFor(() => expect(calls.some(([name]) => name === "toBlob")).toBe(true));
    expect(calls).toContainEqual(["moveTo", 10, 80]);
    expect(calls).not.toContainEqual(["moveTo", 20, 11]);
  });

  it("changer de couleur recolore l'annotation sélectionnée", async () => {
    const canvas = await openEditor();
    draw(canvas, [10, 10], [60, 50]);
    $$<HTMLButtonElement>(".annot-swatch")[2]!.click(); // bleu
    calls = [];
    button("Terminer")!.click();
    await vi.waitFor(() => expect(calls.some(([name]) => name === "toBlob")).toBe(true));
    expect(calls).toContainEqual(["set:strokeStyle", COLORS.blue.value]);
    expect(calls).not.toContainEqual(["set:strokeStyle", COLORS.red.value]);
  });

  it("texte : la poignée le fait pivoter ; un double-clic le modifie", async () => {
    const canvas = await openEditor();
    $$<HTMLButtonElement>(".annot-tool")[2]!.click();
    canvas.dispatchEvent(pointer("pointerdown", 30, 40));
    canvas.dispatchEvent(pointer("pointerup", 30, 40));
    const input = $<HTMLInputElement>(".annot-text");
    input.value = "Ici";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));

    // Sans mesure du texte (faux contexte) : 3 caractères × 16 px × 0,6 de large, centre en (44,4 ; 40).
    // La poignée de rotation est au-dessus ; tirée à droite du centre, le texte tourne d'un quart de tour.
    const rotate = [44.4, 40 - (16 * 1.3) / 2 - 28] as const;
    draw(canvas, [rotate[0], rotate[1]], [84.4, 40]);
    calls = [];
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); // désélectionne
    expect(calls).toContainEqual(["rotate", Math.PI / 2]);
    const fill = calls.find(([name]) => name === "fillText")!;
    expect(fill.slice(0, 2)).toEqual(["fillText", "Ici"]);
    expect(fill[2]).toBeCloseTo(-14.4);
    expect(fill[3]).toBe(0);

    // Double-clic sur le texte : son champ se rouvre, prérempli.
    draw(canvas, [44, 40], [44, 40]);
    draw(canvas, [44, 40], [44, 40]);
    const edit = $<HTMLInputElement>(".annot-text");
    expect(edit.value).toBe("Ici");
    edit.value = "Là";
    calls = [];
    edit.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(calls.find(([name]) => name === "fillText")?.[1]).toBe("Là");
    expect(calls).toContainEqual(["rotate", Math.PI / 2]); // l'orientation est gardée
  });

  it("texte : A− / A+ pendant la saisie sans fermer le champ, puis + et − sur le texte sélectionné", async () => {
    const canvas = await openEditor();
    const sizes = $(".annot-size");
    const larger = $<HTMLButtonElement>('button[aria-label="Agrandir le texte"]');
    const smaller = $<HTMLButtonElement>('button[aria-label="Réduire le texte"]');
    expect(sizes.hidden).toBe(true); // flèche : pas de taille de texte
    $$<HTMLButtonElement>(".annot-tool")[2]!.click();
    expect(sizes.hidden).toBe(false);

    canvas.dispatchEvent(pointer("pointerdown", 20, 40));
    canvas.dispatchEvent(pointer("pointerup", 20, 40));
    const input = $<HTMLInputElement>(".annot-text");
    input.value = "Gros";
    const down = new PointerEvent("pointerdown", { bubbles: true, cancelable: true });
    larger.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true); // le champ garde le focus
    larger.click();
    expect(shadow().querySelector(".annot-text")).toBe(input);
    expect(input.style.fontSize).toBe("20px"); // 16 × 1,25

    calls = [];
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(calls).toContainEqual(["set:font", expect.stringMatching(/^600 20px /)]);

    // Texte sélectionné : + l'agrandit encore, − le réduit ; chaque pas se défait.
    calls = [];
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
    expect(calls).toContainEqual(["set:font", expect.stringMatching(/^600 24px /)]); // cran suivant : 1,5
    smaller.click();
    smaller.click();
    calls = [];
    $(".annotator").dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true }));
    expect(calls).toContainEqual(["set:font", expect.stringMatching(/^600 20px /)]);

    // Le texte suivant reprend la dernière taille choisie.
    canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    canvas.dispatchEvent(pointer("pointerdown", 20, 85));
    canvas.dispatchEvent(pointer("pointerup", 20, 85));
    expect($<HTMLInputElement>(".annot-text").style.fontSize).toBe("16px");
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

  it("sélection : un rectangle se saisit par son bord, un flou par sa surface, une flèche par son trait", () => {
    const ctx = canvasOf(400, 300).getContext("2d")!;
    const shapes: Shape[] = [
      { tool: "rect", color: "red", from: { x: 100, y: 100 }, to: { x: 300, y: 200 } },
      { tool: "blur", color: "red", from: { x: 10, y: 10 }, to: { x: 60, y: 60 } },
      { tool: "arrow", color: "red", from: { x: 320, y: 20 }, to: { x: 380, y: 80 } },
    ];
    expect(hitTest(ctx, shapes, { x: 102, y: 150 }, 8)).toBe(0);
    expect(hitTest(ctx, shapes, { x: 200, y: 150 }, 8)).toBe(-1); // on peut encore dessiner dedans
    expect(hitTest(ctx, shapes, { x: 35, y: 35 }, 8)).toBe(1);
    expect(hitTest(ctx, shapes, { x: 352, y: 48 }, 8)).toBe(2);
    expect(hitTest(ctx, shapes, { x: 380, y: 20 }, 8)).toBe(-1);
  });

  it("déplacement borné à l'image ; coins et extrémités", () => {
    const ctx = canvasOf(400, 300).getContext("2d")!;
    const rect: Shape = { tool: "rect", color: "red", from: { x: 100, y: 100 }, to: { x: 300, y: 200 } };
    expect(moveShape(rect, 500, -500, 400, 300)).toMatchObject({ from: { x: 200, y: 0 }, to: { x: 400, y: 100 } });
    const [nw, , , se] = handlesOf(ctx, rect, 1);
    expect(dragHandle(ctx, rect, nw!, { x: 50, y: 60 }, false)).toMatchObject({ from: { x: 50, y: 60 }, to: { x: 300, y: 200 } });
    expect(dragHandle(ctx, rect, se!, { x: 350, y: 250 }, false)).toMatchObject({ from: { x: 100, y: 100 }, to: { x: 350, y: 250 } });
    const arrow: Shape = { tool: "arrow", color: "red", from: { x: 0, y: 0 }, to: { x: 100, y: 0 } };
    const [, tip] = handlesOf(ctx, arrow, 1);
    expect(dragHandle(ctx, arrow, tip!, { x: 0, y: 120 }, false)).toMatchObject({ from: { x: 0, y: 0 }, to: { x: 0, y: 120 } });
  });

  it("rotation : aimantée à l'horizontale, par pas de 15° avec Maj ; poignée gardée dans l'image", () => {
    const ctx = canvasOf(400, 300).getContext("2d")!;
    const text: Shape = { tool: "text", color: "red", at: { x: 100, y: 150 }, text: "Bouton" };
    const [handle] = handlesOf(ctx, text, 1);
    const box = { cx: 100 + 6 * 16 * 0.6 / 2, cy: 150 };
    const at = (deg: number) => ({ x: box.cx + 50 * Math.sin((deg * Math.PI) / 180), y: box.cy - 50 * Math.cos((deg * Math.PI) / 180) });
    expect((dragHandle(ctx, text, handle!, at(3), false) as { angle: number }).angle).toBe(0);
    expect((dragHandle(ctx, text, handle!, at(40), false) as { angle: number }).angle).toBeCloseTo((40 * Math.PI) / 180);
    expect((dragHandle(ctx, text, handle!, at(40), true) as { angle: number }).angle).toBeCloseTo((45 * Math.PI) / 180);
    // Texte collé en haut : la poignée passe dessous.
    const top: Shape = { tool: "text", color: "red", at: { x: 100, y: 5 }, text: "Haut" };
    expect(handlesOf(ctx, top, 1)[0]!.y).toBeGreaterThan(5);
  });

  it("taille du texte : la poignée d'angle suit le pointeur, le centre ne bouge pas, bornée", () => {
    const ctx = canvasOf(400, 300).getContext("2d")!;
    const text: Shape = { tool: "text", color: "red", at: { x: 100, y: 150 }, text: "Bouton", angle: Math.PI / 6 };
    const handles = handlesOf(ctx, text, 1);
    expect(handles.map((handle) => handle.id)).toEqual(["rotate", "scale"]);
    const box = textBox(ctx, text);
    const corner = handles[1]!;
    // Tirée deux fois plus loin du centre : texte deux fois plus grand, même centre.
    const far = { x: box.cx + 2 * (corner.x - box.cx), y: box.cy + 2 * (corner.y - box.cy) };
    const bigger = dragHandle(ctx, text, corner, far, false) as Extract<Shape, { tool: "text" }>;
    expect(bigger.size).toBe(2);
    expect(textBox(ctx, bigger).cx).toBeCloseTo(box.cx);
    expect(textBox(ctx, bigger).cy).toBeCloseTo(box.cy);
    expect(bigger.angle).toBe(Math.PI / 6);
    expect((dragHandle(ctx, text, corner, { x: box.cx, y: box.cy }, false) as { size: number }).size).toBe(0.5);
    expect(resizeText(ctx, text as Extract<Shape, { tool: "text" }>, 99).size).toBe(5);
    // Boutons : d'un cran à l'autre, y compris depuis une taille libre laissée par la poignée.
    expect(nextTextSize(1, 1)).toBe(1.25);
    expect(nextTextSize(1.8, 1)).toBe(2);
    expect(nextTextSize(1.8, -1)).toBe(1.5);
    expect(nextTextSize(5, 1)).toBe(5);
    expect(nextTextSize(0.5, -1)).toBe(0.5);
  });

  it("épaisseurs proportionnelles à l'image", () => {
    expect(metrics(400)).toEqual({ line: 3, font: 16, block: 12 });
    expect(metrics(2560).line).toBe(8);
  });
});
