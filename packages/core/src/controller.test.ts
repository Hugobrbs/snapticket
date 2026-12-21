import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./capture", () => ({ captureViewport: vi.fn(async () => null), preloadCapture: vi.fn() }));

import { createSnapticket, type SnapticketController } from "./index";

const hosts = () => document.querySelectorAll("snapticket-widget");
let controller: SnapticketController | null = null;

beforeEach(() => {
  // Jamais de vrai réseau : les actions (Mes retours, doublons) répondent « inconnue ».
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "inconnu" }, { status: 404 })));
});

afterEach(() => {
  controller?.destroy();
  controller = null;
  vi.unstubAllGlobals();
});

describe("createSnapticket", () => {
  it("ne remonte le widget que si une option structurante change", () => {
    controller = createSnapticket({ endpoint: "/api", project: "demo", onError: () => {} });
    const first = hosts()[0];

    controller.update({ endpoint: "/api", project: "demo", onError: () => {}, user: { name: "Ada" }, headers: () => ({}) });
    expect(hosts()[0]).toBe(first);

    controller.update({ endpoint: "/api", project: "demo", locale: "en" });
    expect(hosts()).toHaveLength(1);
    expect(hosts()[0]).not.toBe(first);
  });

  it("appelle toujours la dernière version des callbacks", async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: "1", key: "T-1", url: "https://t.test/1" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const first = vi.fn();
    const second = vi.fn();
    controller = createSnapticket({ endpoint: "/api", project: "demo", screenshot: false, onSubmitted: first });
    controller.update({ endpoint: "/api", project: "demo", screenshot: false, onSubmitted: second });

    controller.open("page");
    await vi.waitFor(() => expect(hosts()[0]!.shadowRoot!.querySelector("input[name=title]")).not.toBeNull());
    const root = hosts()[0]!.shadowRoot!;
    const title = root.querySelector<HTMLInputElement>("input[name=title]")!;
    title.value = "Bouton cassé";
    title.dispatchEvent(new Event("input"));
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));

    await vi.waitFor(() => expect(second).toHaveBeenCalledOnce());
    expect(first).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("attend la fermeture du formulaire pour remonter le widget (la saisie n'est pas perdue)", async () => {
    controller = createSnapticket({ endpoint: "/api", project: "demo", screenshot: false, locale: "fr" });
    const first = hosts()[0]!;
    controller.open("page");
    await vi.waitFor(() => expect(first.shadowRoot!.querySelector("input[name=title]")).not.toBeNull());
    const title = first.shadowRoot!.querySelector<HTMLInputElement>("input[name=title]")!;
    title.value = "Brouillon";
    title.dispatchEvent(new Event("input"));

    controller.update({ endpoint: "/api", project: "demo", screenshot: false, locale: "en" });
    expect(hosts()[0]).toBe(first);
    expect(first.shadowRoot!.querySelector<HTMLInputElement>("input[name=title]")!.value).toBe("Brouillon");

    controller.close();
    await Promise.resolve();
    expect(hosts()).toHaveLength(1);
    expect(hosts()[0]).not.toBe(first);
    expect(hosts()[0]!.shadowRoot!.querySelector("button.launcher")!.textContent).toContain("Feedback");
  });

  it("ne fait plus rien une fois détruit", () => {
    controller = createSnapticket({ endpoint: "/api", project: "demo" });
    controller.destroy();
    controller.update({ endpoint: "/api", project: "other" });
    expect(hosts()).toHaveLength(0);
  });
});
