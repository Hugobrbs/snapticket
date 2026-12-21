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
import { captureScale, captureViewport, hideIfMasked, markLayers, stackLayers, undoWindowScroll } from "./capture";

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

describe("top layer dans la copie", () => {
  it("marque modales et popovers le temps de la copie, dans l'ordre, sans le widget", async () => {
    document.body.innerHTML = `<header style="position: sticky; z-index: 10">En-tête</header><dialog open id="d">Fenêtre</dialog><div popover id="p">Menu</div>`;
    const dialog = document.getElementById("d")!;
    const popover = document.getElementById("p")!;
    const widget = document.createElement("snapticket-widget");
    document.documentElement.append(widget);
    let marks: Array<string | null> = [];
    const { domToCanvas } = await import("modern-screenshot");
    const failing = async () => {
      marks = [dialog.getAttribute("data-snap-layer"), popover.getAttribute("data-snap-layer")];
      throw new Error("rendu impossible");
    };
    vi.mocked(domToCanvas).mockImplementationOnce(failing as unknown as typeof domToCanvas);
    await captureViewport({ exclude: widget, mask: "[data-snap-mask]", accent: "#000", layers: [dialog, widget, popover] });
    expect(marks).toEqual(["0", "1"]);
    // Retirées même si la copie échoue.
    expect(dialog.hasAttribute("data-snap-layer")).toBe(false);
    expect(popover.hasAttribute("data-snap-layer")).toBe(false);
    widget.remove();
  });

  it("remonte les copies à la racine, au-dessus de tout, avec le fond de la modale", () => {
    document.body.innerHTML = `<main style="transform: scale(1)"><dialog open id="d">Fenêtre</dialog><div popover id="p">Menu</div></main>`;
    const dialog = document.getElementById("d")!;
    const popover = document.getElementById("p")!;
    const exclude = document.createElement("div");
    const { layers, unmark } = markLayers([dialog, popover], exclude);
    const clone = document.documentElement.cloneNode(true) as HTMLElement;
    unmark();
    layers[0]!.backdrop = { color: "rgba(0, 0, 0, 0.5)", image: "none", opacity: "1" };
    layers[1]!.at = { top: 160, left: 40 };
    stackLayers(clone, layers);

    const [veil, dialogCopy, popoverCopy] = Array.from(clone.children).slice(-3) as HTMLElement[];
    expect(dialogCopy!.id).toBe("d");
    expect(popoverCopy!.id).toBe("p");
    expect(veil!.style.position).toBe("fixed");
    expect(veil!.style.backgroundColor).toBe("rgba(0, 0, 0, 0.5)");
    expect(dialogCopy!.style.position).toBe("fixed");
    expect(dialogCopy!.style.zIndex).toBe("2147483647");
    expect(popoverCopy!.hasAttribute("popover")).toBe(false); // sinon masqué par le navigateur dans la copie
    expect(popoverCopy!.style.top).toBe("160px");
    expect(popoverCopy!.style.left).toBe("40px");
    expect(clone.querySelector("[data-snap-layer]")).toBeNull();
    expect(dialog.hasAttribute("data-snap-layer")).toBe(false);
  });

  it("sans élément au-dessus : copie inchangée", () => {
    const clone = document.createElement("html");
    clone.append(document.createElement("body"));
    stackLayers(clone, []);
    expect(clone.children).toHaveLength(1);
  });
});
