// Le compilateur JIT lie les déclarations partielles d'@angular/platform-browser, comme dans un test Angular.
import "@angular/compiler";
import { PLATFORM_ID, inject, provideZonelessChangeDetection, signal, type ApplicationRef } from "@angular/core";
import { createApplication } from "@angular/platform-browser";
import { afterEach, describe, expect, it } from "vitest";
import { SNAPTICKET, provideSnapticket } from "./index";

const widgets = () => document.querySelectorAll("snapticket-widget");
let app: ApplicationRef | null = null;

afterEach(() => {
  app?.destroy();
  app = null;
});

describe("provideSnapticket", () => {
  it("monte le widget au démarrage et le retire à la destruction de l'application", async () => {
    app = await createApplication({
      providers: [provideZonelessChangeDetection(), provideSnapticket({ endpoint: "/api/s", project: "demo" })],
    });
    expect(widgets()).toHaveLength(1);

    const handle = app.injector.get(SNAPTICKET);
    handle.open();
    expect(widgets()[0]!.shadowRoot!.querySelector(".overlay")).not.toBeNull();
    handle.close();

    app.destroy();
    app = null;
    expect(widgets()).toHaveLength(0);
  });

  it("suit les signals lus par les options, dans un contexte d'injection", async () => {
    const user = signal("Ada");
    const locale = signal<"fr" | "en">("fr");
    app = await createApplication({
      providers: [
        provideZonelessChangeDetection(),
        provideSnapticket(() => ({
          endpoint: "/api/s",
          project: inject(PLATFORM_ID) === "browser" ? "demo" : "?",
          user: { name: user() },
          locale: locale(),
        })),
      ],
    });
    const first = widgets()[0];
    expect(first).toBeDefined();

    user.set("Grace");
    await app.whenStable();
    expect(widgets()[0]).toBe(first);

    locale.set("en");
    await app.whenStable();
    expect(widgets()).toHaveLength(1);
    expect(widgets()[0]).not.toBe(first);
  });

  it("ne monte rien côté serveur", async () => {
    app = await createApplication({
      providers: [
        provideZonelessChangeDetection(),
        { provide: PLATFORM_ID, useValue: "server" },
        provideSnapticket({ endpoint: "/api/s", project: "demo" }),
      ],
    });
    expect(widgets()).toHaveLength(0);
    expect(() => app!.injector.get(SNAPTICKET).open()).not.toThrow();
  });
});
