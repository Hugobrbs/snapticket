import { createElement } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";
import { renderToString } from "react-dom/server";
import { Snapticket, useSnapticket, type SnapticketHandle } from "./index";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const widgets = () => document.querySelectorAll("snapticket-widget");

describe("<Snapticket />", () => {
  it("monte le widget, le garde entre deux rendus et le retire au démontage", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => root.render(createElement(Snapticket, { endpoint: "/api/s", project: "demo", onError: () => {} })));
    const first = widgets()[0];
    expect(widgets()).toHaveLength(1);

    // Nouveau callback, mêmes options : pas de remontage.
    await act(async () => root.render(createElement(Snapticket, { endpoint: "/api/s", project: "demo", onError: () => {} })));
    expect(widgets()[0]).toBe(first);

    // Option structurante modifiée : remontage.
    await act(async () => root.render(createElement(Snapticket, { endpoint: "/api/s", project: "demo", locale: "en" })));
    expect(widgets()).toHaveLength(1);
    expect(widgets()[0]).not.toBe(first);

    await act(async () => root.render(createElement(Snapticket, { endpoint: "/api/s", project: "demo", enabled: false })));
    expect(widgets()).toHaveLength(0);

    await act(async () => root.unmount());
  });
});

describe("useSnapticket", () => {
  it("renvoie de quoi ouvrir le widget, et suit l'utilisateur sans remonter", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    let handle: SnapticketHandle | null = null;
    const App = ({ name }: { name: string }) => {
      handle = useSnapticket({ endpoint: "/api/s", project: "demo", user: { name }, screenshot: false });
      return null;
    };

    await act(async () => root.render(createElement(App, { name: "Ada" })));
    const first = widgets()[0];
    await act(async () => root.render(createElement(App, { name: "Grace" })));
    expect(widgets()[0]).toBe(first);

    await act(async () => handle!.open());
    expect(first!.shadowRoot!.querySelector(".overlay")).not.toBeNull();
    await act(async () => handle!.close());

    await act(async () => root.unmount());
    expect(widgets()).toHaveLength(0);
  });

  it("se rend côté serveur sans toucher au DOM", () => {
    expect(renderToString(createElement(Snapticket, { endpoint: "/api/s", project: "demo" }))).toBe("");
  });
});

