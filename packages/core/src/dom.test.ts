import { afterEach, describe, expect, it } from "vitest";
import { trapFocus } from "./dom";

describe("trapFocus", () => {
  afterEach(() => document.querySelector("div[data-host]")?.remove());

  /** Formulaire dans un shadow root, comme celui du widget. */
  function form() {
    const host = document.createElement("div");
    host.setAttribute("data-host", "");
    const root = host.attachShadow({ mode: "open" });
    const container = document.createElement("form");
    const title = document.createElement("input");
    const hidden = document.createElement("button");
    hidden.hidden = true;
    const radios = ["bug", "idea"].map((value) => {
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "type";
      radio.value = value;
      return radio;
    });
    const send = document.createElement("button");
    container.append(title, hidden, ...radios, send);
    root.append(container);
    document.body.append(host);
    return { root, container, title, radios, send };
  }
  const tab = (shiftKey = false) => new KeyboardEvent("keydown", { key: "Tab", shiftKey, cancelable: true });

  it("déplace le focus lui-même, en boucle, sans élément caché ni seconde radio du groupe", () => {
    const { root, container, title, radios, send } = form();
    title.focus();
    const e = tab();
    trapFocus(e, container, root);
    expect(e.defaultPrevented).toBe(true); // jamais laissé au navigateur : une app ne peut pas s'interposer
    expect(root.activeElement).toBe(radios[0]);
    trapFocus(tab(), container, root);
    expect(root.activeElement).toBe(send);
    trapFocus(tab(), container, root);
    expect(root.activeElement).toBe(title);
    trapFocus(tab(true), container, root);
    expect(root.activeElement).toBe(send);
  });

  it("radio cochée : c'est elle qui reçoit le focus ; focus hors du formulaire : le premier élément", () => {
    const { root, container, radios } = form();
    radios[1]!.checked = true;
    trapFocus(tab(), container, root);
    expect(root.activeElement).toBe(container.querySelector("input"));
    trapFocus(tab(), container, root);
    expect(root.activeElement).toBe(radios[1]);
  });
});
