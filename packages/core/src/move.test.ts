// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { grip, movable, type MoveOptions } from "./move";

let element: HTMLElement;
let stop: (() => void) | undefined;
const clicked = vi.fn();
/** Place d'origine : en bas à droite d'une fenêtre de 1000 x 600. */
const BOX = { offsetLeft: 780, offsetTop: 540, offsetWidth: 200, offsetHeight: 40 };

const event = (type: string, x: number, y: number, target: EventTarget = element.lastElementChild!) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1 }));
const drag = (from: [number, number], to: [number, number]) => {
  event("pointerdown", ...from);
  event("pointermove", ...to);
  event("pointerup", ...to);
  (element.lastElementChild as HTMLElement).click();
};
const offset = () => [element.style.getPropertyValue("--st-mx"), element.style.getPropertyValue("--st-my")];
const start = (options: Partial<MoveOptions> = {}) => {
  stop?.();
  stop = movable({ element, name: "demo:dock", ...options });
};

beforeEach(() => {
  vi.stubGlobal("innerHeight", 600);
  localStorage.clear();
  clicked.mockClear();
  const button = document.createElement("button");
  button.addEventListener("click", clicked);
  element = document.createElement("div");
  element.append(grip("Déplacer", "Glissez"), button);
  for (const [name, value] of Object.entries(BOX)) Object.defineProperty(element, name, { value, configurable: true });
  Object.defineProperty(document.documentElement, "clientWidth", { value: 1000, configurable: true });
  document.body.replaceChildren(element);
});
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.unstubAllGlobals();
});

describe("déplacement", () => {
  it("glisser déplace, retient la place, et n'active pas le bouton saisi", () => {
    start();
    drag([800, 560], [500, 300]);
    expect(offset()).toEqual(["-300px", "-260px"]);
    expect(clicked).not.toHaveBeenCalled();
    expect(element.classList.contains("moving")).toBe(false);
    start(); // page suivante
    expect(offset()).toEqual(["-300px", "-260px"]);
  });

  it("relâché hors de la fenêtre : lâché dès le retour de la souris, et le clic suivant compte", () => {
    start();
    event("pointerdown", 800, 560);
    event("pointermove", 500, 300);
    element.lastElementChild!.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 100, clientY: 100, pointerId: 1, buttons: 0 }));
    expect(element.classList.contains("moving")).toBe(false);
    expect(offset()).toEqual(["-300px", "-260px"]);
    event("pointerdown", 500, 300);
    event("pointerup", 500, 300);
    (element.lastElementChild as HTMLElement).click();
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("un clic qui tremble reste un clic", () => {
    start();
    drag([800, 560], [803, 561]);
    expect(offset()).toEqual(["0px", "0px"]);
    expect(clicked).toHaveBeenCalledTimes(1);
  });

  it("reste à l'écran, et retrouve sa place quand la fenêtre s'agrandit", () => {
    start();
    drag([800, 560], [-900, -900]);
    expect(offset()).toEqual(["-772px", "-532px"]); // 8 px du bord
    drag([0, 0], [300, 200]);
    const before = offset();
    vi.stubGlobal("innerHeight", 200);
    window.dispatchEvent(new Event("resize"));
    expect(offset()).not.toEqual(before);
    vi.stubGlobal("innerHeight", 600);
    window.dispatchEvent(new Event("resize"));
    expect(offset()).toEqual(before);
  });

  it("poignée : flèches du clavier, double-clic pour revenir", () => {
    start();
    const handle = element.querySelector(".grip")!;
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }));
    expect(offset()).toEqual(["-24px", "-24px"]);
    element.lastElementChild!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    expect(offset()).toEqual(["-24px", "-24px"]);
    handle.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(offset()).toEqual(["0px", "0px"]);
    expect(localStorage.length).toBe(0);
  });

  it("zone de saisie, exceptions, écran étroit et position illisible", () => {
    localStorage.setItem("snapticket:moved:demo:dock", "{oups");
    start({ handle: "header" });
    drag([800, 560], [500, 300]);
    start({ ignore: "button" });
    drag([800, 560], [500, 300]);
    start({ enabled: () => false });
    drag([800, 560], [500, 300]);
    expect(offset()).toEqual(["0px", "0px"]);
  });
});
