import { afterEach, describe, expect, it, vi } from "vitest";
import { BASE_MASK, buildMask, findMasked, isMasked } from "./mask";

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("masques", () => {
  it("masque par défaut mots de passe, cartes bancaires, codes à usage unique et [data-snap-mask]", () => {
    document.body.innerHTML = `
      <input type="password" /><input autocomplete="cc-number" /><input autocomplete="one-time-code" />
      <div data-snap-mask></div><input name="q" />`;
    const mask = buildMask();
    expect(BASE_MASK).toHaveLength(4);
    expect(findMasked(mask)).toHaveLength(4);
    expect(isMasked(document.querySelector('input[name="q"]')!, mask)).toBe(false);
  });

  it("ignore un sélecteur invalide fourni par l'app", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const mask = buildMask(["::nope((", ".secret"]);
    expect(mask).toContain(".secret");
    expect(mask).not.toContain("::nope");
    expect(console.warn).toHaveBeenCalledOnce();
  });

  it("trouve les zones masquées dans les shadow roots ouverts, sauf dans le widget", () => {
    const component = document.createElement("x-card");
    component.attachShadow({ mode: "open" }).innerHTML = `<input type="password" />`;
    const widget = document.createElement("snapticket-widget");
    widget.attachShadow({ mode: "open" }).innerHTML = `<input type="password" />`;
    document.body.append(component, widget);
    const found = findMasked(buildMask(), widget);
    expect(found).toHaveLength(1);
    expect(found[0]!.getRootNode()).toBe(component.shadowRoot);
  });
});
