import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepOnTop, type Layers } from "./layer";

// happy-dom ne connaît ni les popovers ni :modal : on les simule, état compris.
const shown = new Set<Element>();
const modal = new Set<Element>();
const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
const originalMatches = Element.prototype.matches;

let host: HTMLElement;
let root: ShadowRoot;
let layers: Layers | undefined;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const toggle = (el: Element, newState: "open" | "closed") =>
  el.dispatchEvent(Object.assign(new Event("toggle"), { newState, oldState: newState === "open" ? "closed" : "open" }));

beforeEach(() => {
  host = document.createElement("snapticket-widget");
  host.setAttribute("data-snapticket", "");
  root = host.attachShadow({ mode: "open" });
  document.documentElement.append(host);
});
afterEach(() => {
  layers?.destroy();
  layers = undefined;
  host.remove();
  document.body.innerHTML = "";
  shown.clear();
  modal.clear();
  delete proto.showPopover;
  delete proto.hidePopover;
  Element.prototype.matches = originalMatches;
  vi.restoreAllMocks();
});

function fakePopoverApi() {
  proto.showPopover = vi.fn(function (this: Element) {
    shown.add(this);
  });
  proto.hidePopover = vi.fn(function (this: Element) {
    shown.delete(this);
  });
  Element.prototype.matches = function (this: Element, selector: string) {
    if (selector === ":popover-open") return shown.has(this);
    if (selector === ":modal") return modal.has(this);
    return originalMatches.call(this, selector);
  } as typeof originalMatches;
}

describe("top layer", () => {
  it("sans API popover : rien ne change, l'hôte garde son z-index", () => {
    layers = keepOnTop(host, root);
    expect(host.hasAttribute("popover")).toBe(false);
    host.remove();
    layers.sync();
    expect(host.parentNode).toBe(document.documentElement);
  });

  it("popover « manual » affiché, ré-affiché quand un autre élément entre dans le top layer", async () => {
    fakePopoverApi();
    layers = keepOnTop(host, root);
    expect(host.getAttribute("popover")).toBe("manual");
    expect(shown.has(host)).toBe(true);
    const hide = vi.mocked(proto.hidePopover as () => void);
    hide.mockClear();

    document.body.innerHTML = `<div popover id="menu">Menu</div>`;
    const menu = document.getElementById("menu")!;
    shown.add(menu);
    toggle(menu, "open");
    await tick();
    expect(hide).toHaveBeenCalledTimes(1); // caché puis ré-affiché : de nouveau le dernier, donc au-dessus
    expect(shown.has(host)).toBe(true);
    expect(layers.order()).toEqual([menu]);
  });

  it("rend le focus et la sélection de notre champ après le ré-affichage", async () => {
    fakePopoverApi();
    const input = document.createElement("input");
    root.append(input);
    layers = keepOnTop(host, root);
    input.value = "Le total est faux";
    input.focus();
    input.setSelectionRange(3, 8);
    // Le navigateur rend le focus à la page en cachant le popover.
    vi.mocked(proto.hidePopover as () => void).mockImplementation(function (this: Element) {
      shown.delete(this);
      input.blur();
    });
    toggle(document.body, "open");
    await tick();
    expect(root.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([3, 8]);
  });

  it("modale native : l'hôte entre dans la plus haute, et revient sous <html> à sa fermeture", async () => {
    fakePopoverApi();
    layers = keepOnTop(host, root);
    document.body.innerHTML = `<dialog id="a">A</dialog><dialog id="b">B</dialog>`;
    const [a, b] = Array.from(document.querySelectorAll("dialog"));
    const showModal = (dialog: HTMLDialogElement) => {
      modal.add(dialog);
      dialog.setAttribute("open", "");
    };
    const close = (dialog: HTMLDialogElement) => {
      modal.delete(dialog);
      dialog.removeAttribute("open");
    };

    showModal(a!);
    await tick();
    expect(host.parentNode).toBe(a);
    showModal(b!); // fenêtres empilées : la dernière ouverte
    await tick();
    expect(host.parentNode).toBe(b);
    close(b!);
    await tick();
    expect(host.parentNode).toBe(a);
    close(a!);
    await tick();
    expect(host.parentNode).toBe(document.documentElement);
    expect(shown.has(host)).toBe(true);
  });

  it("rouvre le popover de l'app fermé par un clic dans le widget (light dismiss), pas après", async () => {
    fakePopoverApi();
    layers = keepOnTop(host, root);
    document.body.innerHTML = `<button popovertarget="menu">Menu</button><div popover id="menu">Archiver</div><div popover="manual" id="toast">Enregistré</div>`;
    const menu = document.getElementById("menu")!;
    const toast = document.getElementById("toast")!;
    shown.add(menu);
    shown.add(toast);
    const show = vi.mocked(proto.showPopover as (options?: { source?: Element }) => void);

    layers.keep();
    expect(layers.holding()).toBe(true);
    shown.delete(menu); // le navigateur le ferme au pointerup
    shown.delete(toast);
    toggle(menu, "closed");
    expect(shown.has(menu)).toBe(true);
    expect(show.mock.calls.find((_, i) => show.mock.contexts[i] === menu)![0]).toEqual({
      source: document.querySelector("[popovertarget]"),
    });
    expect(shown.has(toast)).toBe(false); // « manual » : fermé par l'app elle-même, on n'y touche pas

    // Le clic est fini : une fermeture, passé un court délai, vient de l'app.
    layers.release();
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 10_000);
    shown.delete(menu);
    toggle(menu, "closed");
    expect(shown.has(menu)).toBe(false);
    expect(layers.holding()).toBe(false);
  });
});
