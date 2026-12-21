import { describe, expect, it, vi } from "vitest";

// Ordre des opérations : les zones masquées sont mesurées avant le rendu (qui peut durer).
const calls: string[] = [];
const fillRect = vi.fn();
let renderOptions: Record<string, unknown> = {};

vi.mock("./mask", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./mask")>()),
  maskedRects: vi.fn(() => {
    calls.push("mesure");
    return [{ x: 10, y: 20, width: 30, height: 40 }];
  }),
}));

vi.mock("modern-screenshot", () => ({
  domToCanvas: vi.fn(async (_root: Element, options: Record<string, unknown>) => {
    calls.push("rendu");
    renderOptions = options;
    return {
      width: window.innerWidth,
      height: window.innerHeight,
      getContext: () => ({
        fillRect,
        save() {},
        restore() {},
        beginPath() {},
        rect() {},
        fill() {},
        strokeRect() {},
      }),
      toBlob: (done: (blob: Blob) => void) => done(new Blob(["x"], { type: "image/jpeg" })),
    };
  }),
}));

import { buildMask } from "./mask";
import { captureScale, captureViewport, hideIfMasked, undoWindowScroll } from "./capture";

describe("captureViewport", () => {
  it("mesure les masques avant le rendu, puis les peint aux positions mesurées", async () => {
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:shot");
    const exclude = document.createElement("div");
    const shot = await captureViewport({ exclude, mask: buildMask(), accent: "#000" });
    expect(shot?.url).toBe("blob:shot");
    expect(calls).toEqual(["mesure", "rendu"]);
    expect(fillRect).toHaveBeenCalledWith(10, 20, 30, 40);
    expect((renderOptions.filter as (n: Node) => boolean)(exclude)).toBe(false);
    expect(renderOptions.scale).toBeLessThanOrEqual(2);
  });

  it("rend invisibles les zones masquées dans la copie", () => {
    const mask = buildMask();
    const password = document.createElement("input");
    password.type = "password";
    const other = document.createElement("input");
    hideIfMasked(password, mask);
    hideIfMasked(other, mask);
    hideIfMasked(document.createTextNode("texte"), mask);
    expect(password.style.getPropertyValue("visibility")).toBe("hidden");
    expect(other.style.getPropertyValue("visibility")).toBe("");
  });
});

describe("captureScale", () => {
  it("garde la densité de l'écran, 2 au plus", () => {
    expect(captureScale(1280, 720, 2)).toBe(2);
    expect(captureScale(1280, 720, 3)).toBe(2);
    expect(captureScale(1280, 720, 1)).toBe(1);
  });

  it("plafonne l'image à 4 Mpx sur un très grand écran", () => {
    const scale = captureScale(5120, 2880, 2);
    expect(scale).toBeLessThan(1);
    expect(5120 * scale * 2880 * scale).toBeLessThanOrEqual(4_000_001);
  });
});

describe("défilement", () => {
  it("rend les panneaux internes à leur position, sans décaler deux fois la fenêtre", async () => {
    await captureViewport({ exclude: document.createElement("div"), mask: "[data-snap-mask]", accent: "#000" });
    expect(renderOptions.features).toMatchObject({ restoreScrollPosition: true });
    expect(typeof renderOptions.onCloneNode).toBe("function");
  });

  it("annule dans la copie la translation ajoutée aux enfants de la racine", () => {
    const host = document.createElement("snapticket-widget");
    document.documentElement.append(host);
    const clone = document.documentElement.cloneNode(true) as HTMLElement;
    clone.querySelector("snapticket-widget")?.remove();
    const body = [...clone.children].find((c) => c.tagName === "BODY") as HTMLElement;
    body.style.transform = "matrix(1, 0, 0, 1, 0, -800)";
    undoWindowScroll(clone, document.documentElement, host);
    expect(body.style.transform).toBe("");
    host.remove();
  });
});
