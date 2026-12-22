import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cloneEvent, shieldEvents } from "./shield";

let host: HTMLElement;
let root: ShadowRoot;
let button: HTMLButtonElement;
let input: HTMLInputElement;
let stop: () => void;
const hooks = { keydown: vi.fn(() => false), pointerdown: vi.fn(), release: vi.fn() };
const cleanups: Array<() => void> = [];

/** Écouteur de la page, retiré après le test. */
function listen(target: EventTarget, type: string, listener: (e: Event) => void, capture = true) {
  target.addEventListener(type, listener, capture);
  cleanups.push(() => target.removeEventListener(type, listener, capture));
}

beforeEach(() => {
  host = document.createElement("snapticket-widget");
  host.setAttribute("data-snapticket", "");
  root = host.attachShadow({ mode: "open" });
  button = document.createElement("button");
  input = document.createElement("input");
  root.append(button, input);
  document.documentElement.append(host);
  stop = shieldEvents(host, root, hooks);
});
afterEach(() => {
  stop();
  cleanups.splice(0).forEach((cleanup) => cleanup());
  host.remove();
  vi.clearAllMocks();
});

describe("bouclier d'évènements", () => {
  it("la page ne voit rien venir du widget ; le widget reçoit un clone non composé, de même classe", () => {
    const page = vi.fn();
    listen(document, "pointerdown", page);
    listen(window, "focusin", page, false);
    const inside = vi.fn((e: Event) => e);
    button.addEventListener("pointerdown", inside);
    root.addEventListener("pointerdown", inside);
    const original = new PointerEvent("pointerdown", { bubbles: true, composed: true, cancelable: true, clientX: 12, pointerId: 3 });
    button.dispatchEvent(original);
    button.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));

    expect(page).not.toHaveBeenCalled();
    expect(inside).toHaveBeenCalledTimes(2); // sur le bouton, puis remonté jusqu'au shadow root
    const clone = inside.mock.results[0]!.value as PointerEvent;
    expect(clone).not.toBe(original);
    expect(clone).toBeInstanceOf(PointerEvent);
    expect(clone.composed).toBe(false);
    expect(clone.clientX).toBe(12);
    expect(clone.pointerId).toBe(3);
    expect(hooks.pointerdown).toHaveBeenCalledWith(button);
  });

  it("l'annulation du clone est reportée sur l'original (touches, appui), jamais l'inverse pour un clic", () => {
    input.addEventListener("keydown", (e) => e.preventDefault());
    const key = new KeyboardEvent("keydown", { key: "Delete", bubbles: true, composed: true, cancelable: true });
    input.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);

    button.addEventListener("mousedown", (e) => e.preventDefault());
    const down = new MouseEvent("mousedown", { bubbles: true, composed: true, cancelable: true });
    button.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);

    const free = new KeyboardEvent("keyup", { key: "a", bubbles: true, composed: true, cancelable: true });
    input.dispatchEvent(free);
    expect(free.defaultPrevented).toBe(false);
  });

  it("un clic n'active qu'une fois : le clone part annulé d'avance", () => {
    const onClick = vi.fn((e: Event) => e.defaultPrevented);
    button.addEventListener("click", onClick);
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    root.append(checkbox);
    const seen = vi.fn();
    const changed = vi.fn();
    checkbox.addEventListener("click", seen);
    checkbox.addEventListener("change", changed);
    checkbox.click(); // clic natif : son action par défaut coche la case
    expect(seen).not.toHaveBeenCalled(); // pas de clone : sous Firefox, il supprimerait « change »
    expect(changed).toHaveBeenCalledTimes(1);
    button.click();
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.results[0]!.value).toBe(true); // le clone est annulé…
    expect(checkbox.checked).toBe(true); // … et l'original a fait son effet, une seule fois
  });

  it("Échap dans le widget : pas de demande de fermeture pour la page ; touche consommée : pas de clone", () => {
    const inside = vi.fn();
    input.addEventListener("keydown", inside);
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true });
    input.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(hooks.keydown).toHaveBeenCalledWith(escape);
    expect(inside).toHaveBeenCalledTimes(1);

    hooks.keydown.mockReturnValueOnce(true);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "S", altKey: true, bubbles: true, composed: true }));
    expect(inside).toHaveBeenCalledTimes(1);
  });

  it("laisse passer ce qui vient de la page ; le toucher du widget est arrêté sans clone", () => {
    const page = vi.fn();
    listen(document, "click", page);
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.click();
    expect(page).toHaveBeenCalledTimes(1);

    // Toucher venu du widget : arrêté pour la page, sans clone (personne ne l'écoute dans le widget). Le
    // défilement et les évènements souris qui en découlent ne dépendent pas de sa propagation.
    const touch = vi.fn();
    button.addEventListener("touchstart", touch);
    listen(document, "touchstart", page);
    button.dispatchEvent(new Event("touchstart", { bubbles: true, composed: true }));
    expect(touch).not.toHaveBeenCalled();
    expect(page).toHaveBeenCalledTimes(1);
    outside.remove();
  });

  it("une fois retiré, ne filtre plus rien", () => {
    stop();
    const page = vi.fn();
    listen(document, "click", page);
    button.click();
    expect(page).toHaveBeenCalledTimes(1);
    stop = () => {};
  });
});

describe("cloneEvent", () => {
  it("relatedTarget ramené à l'hôte : sans objet dans le widget", () => {
    const clone = cloneEvent(new FocusEvent("focusout", { relatedTarget: host, bubbles: true }), host) as FocusEvent;
    expect(clone.relatedTarget).toBeNull();
    expect(clone.bubbles).toBe(true);
    expect(clone.composed).toBe(false);
  });
});
