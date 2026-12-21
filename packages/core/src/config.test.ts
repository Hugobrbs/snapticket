import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./capture", () => ({
  captureViewport: vi.fn(async () => ({
    blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" }),
    url: "blob:test",
    width: 100,
    height: 100,
  })),
  preloadCapture: vi.fn(),
}));

import schema from "../snapticket.schema.json";
import { FILE_OPTIONS, mergeOptions, readConfig } from "./config";
import { init } from "./init";
import { autoInit } from "./script";
import { $, flush, reportOf, shadow, submitForm, type } from "./test-utils";
import type { SnapticketInstance } from "./types";

// snapticket.config.json : lu par data-config sur l'origine de la page seulement, fusionné avec les data-*
// (qui l'emportent) ; target part tel quel dans chaque rapport.

const CONFIG = {
  $schema: "https://snapticket.example.com/snapticket.schema.json",
  project: "mon-app",
  locale: "en",
  accentColor: "#45277F",
  maxCaptures: 3,
  dictation: { lang: "fr-FR", cloud: true },
  types: [{ id: "bug", severity: true }, { id: "idea" }],
  target: { projectId: "2b7c4c1e-8d3f-4a6b-9f10-5e2d7a1c9b40", routing: { bug: { status: "todo" }, idea: { status: "backlog" } } },
};

let instance: SnapticketInstance | null | undefined;
let errors: ReturnType<typeof spyConsole>;
let warnings: ReturnType<typeof spyConsole>;

const spyConsole = (level: "error" | "warn") => vi.spyOn(console, level).mockImplementation(() => {});

/** fetch simulé : le fichier de config à /snapticket.config.json, les rapports ailleurs (201). */
function serve(config: () => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = new URL(String(input), location.href);
    if (url.pathname === "/snapticket.config.json") return config();
    return Response.json({ id: "1", key: "APP-1" }, { status: 201 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Envois de rapport (ni le fichier de config, ni les actions ?action=…). */
const sent = (fetchMock: ReturnType<typeof serve>) =>
  fetchMock.mock.calls.filter(([input]) => {
    const url = new URL(String(input), location.href);
    return url.pathname === "/api/snapticket" && !url.searchParams.has("action");
  }) as Array<[RequestInfo | URL, RequestInit]>;

function script(attributes: Record<string, string>): HTMLScriptElement {
  const element = document.createElement("script");
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

beforeEach(() => {
  document.body.innerHTML = "<main><h1>App</h1></main>";
  localStorage.clear();
  errors = spyConsole("error");
  warnings = spyConsole("warn");
});
afterEach(() => {
  instance?.destroy();
  instance = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("data-config", () => {
  it("lit le fichier de la même origine, les data-* l'emportent, target part dans le rapport", async () => {
    const fetchMock = serve(() => Response.json(CONFIG));
    instance = await autoInit(
      script({ "data-endpoint": "/api/snapticket", "data-config": "/snapticket.config.json", "data-locale": "fr", "data-dictation-lang": "en-US" }),
    );
    expect(instance).not.toBeNull();
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ mode: "same-origin", credentials: "same-origin" });
    // data-locale="fr" l'emporte sur "en" du fichier.
    expect($("button.launcher").textContent).toContain("Signaler");
    expect(errors).not.toHaveBeenCalled();
    expect(warnings).not.toHaveBeenCalled(); // $schema ignoré sans bruit

    instance!.open("page");
    await flush();
    type($("input[name=title]"), "Export cassé");
    type($("input[name=name]"), "Camille");
    submitForm();
    await vi.waitFor(() => expect(sent(fetchMock)).toHaveLength(1));
    const [url, request] = sent(fetchMock)[0]!;
    expect(String(url)).toContain("project=mon-app");
    const report = await reportOf(request);
    expect(report.project).toBe("mon-app");
    expect(report.target).toEqual(CONFIG.target);
    expect(report).not.toHaveProperty("$schema");
  });

  it("refuse un fichier d'une autre origine, sans le télécharger", async () => {
    const fetchMock = serve(() => Response.json(CONFIG));
    instance = await autoInit(
      script({ "data-endpoint": "/api/snapticket", "data-config": "https://evil.example.com/snapticket.config.json" }),
    );
    expect(instance).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector("snapticket-widget")).toBeNull();
    expect(String(errors.mock.calls[0]![0])).toMatch(/evil\.example\.com n'est pas l'origine de la page.*Widget non chargé/);
  });

  it("erreur réseau, HTTP ou JSON invalide : message clair, pas de widget, aucune exception", async () => {
    const failures: Array<[() => Response | Promise<Response>, RegExp]> = [
      [() => Promise.reject(new TypeError("Failed to fetch")), /Failed to fetch/],
      [() => new Response("Not found", { status: 404 }), /HTTP 404/],
      [() => new Response("{ project: 'mon-app', }", { headers: { "content-type": "application/json" } }), /JSON invalide/],
      [() => Response.json(["mon-app"]), /objet JSON est attendu/],
      [() => Response.json({ ...CONFIG, maxCaptures: "5" }), /valeur invalide pour « maxCaptures »/],
      [() => Response.json({ locale: "fr" }), /endpoint et project sont obligatoires/],
    ];
    for (const [response, message] of failures) {
      errors.mockClear();
      serve(response);
      const result = await autoInit(script({ "data-endpoint": "/api/snapticket", "data-config": "/snapticket.config.json" }));
      expect(result).toBeNull();
      expect(document.querySelector("snapticket-widget")).toBeNull();
      expect(errors).toHaveBeenCalledTimes(1);
      expect(String(errors.mock.calls[0]![0])).toMatch(message);
      expect(String(errors.mock.calls[0]![0])).toContain("« /snapticket.config.json »");
    }
  });

  it("data-config sans data-endpoint : rien n'est monté, l'erreur le dit", async () => {
    const fetchMock = serve(() => Response.json(CONFIG));
    expect(await autoInit(script({ "data-config": "/snapticket.config.json" }))).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(String(errors.mock.calls[0]![0])).toContain("data-endpoint");
  });

  it("sans data-config : data-endpoint et data-project, comme avant, monté sans attendre", async () => {
    const fetchMock = serve(() => Response.json(CONFIG));
    const pending = autoInit(script({ "data-endpoint": "/api/snapticket", "data-project": "demo" }));
    expect(document.querySelector("snapticket-widget")).not.toBeNull();
    instance = await pending;
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("contenu du fichier", () => {
  it("ignore $schema, signale et ignore ce qui reste dans le code de l'app ou est inconnu", () => {
    const options = readConfig({ $schema: "x", project: "a", endpoint: "https://evil.test", user: { name: "x" }, nonce: "n", couleur: "red" });
    expect(options).toEqual({ project: "a" });
    expect(warnings.mock.calls.map((call) => String(call[0]))).toEqual([
      "[snapticket] config : « endpoint » ignorée (elle reste dans le code de l'app)",
      "[snapticket] config : « user » ignorée (elle reste dans le code de l'app)",
      "[snapticket] config : « nonce » ignorée (elle reste dans le code de l'app)",
      "[snapticket] config : « couleur » ignorée (option inconnue)",
    ]);
    expect(() => readConfig({ target: ["x"] })).toThrow(/target/);
    expect(() => readConfig({ dictation: true })).toThrow(/dictation/);
    expect(() => readConfig({ types: [{ label: "Bug" }] })).toThrow(/types/);
    expect(readConfig({ dictation: false, hotkey: false })).toEqual({ dictation: false, hotkey: false });
  });

  it("une clé « __proto__ » est ignorée, sans toucher aux prototypes", () => {
    const options = readConfig(JSON.parse(`{"__proto__":{"endpoint":"https://evil.test"},"project":"a"}`)) as Record<string, unknown>;
    expect(options).toEqual({ project: "a" });
    expect(options.endpoint).toBeUndefined();
  });

  it("data-* l'emportent ; dictation et offset fusionnés champ par champ", () => {
    expect(
      mergeOptions({ project: "a", locale: "en", dictation: { cloud: true, lang: "fr-FR" }, offset: { x: 10, y: 10 } }, {
        locale: "fr",
        dictation: { lang: "en-US" },
        offset: { y: 40 },
      }),
    ).toEqual({ project: "a", locale: "fr", dictation: { cloud: true, lang: "en-US" }, offset: { x: 10, y: 40 } });
    expect(mergeOptions({ dictation: { lang: "fr-FR" } }, { dictation: false })).toEqual({ dictation: false });
  });

  it("snapticket.schema.json décrit exactement les clés lues par le widget", () => {
    const described = Object.keys(schema.properties).filter((key) => key !== "$schema");
    expect(described.sort()).toEqual(Object.keys(FILE_OPTIONS).sort());
    expect(schema.additionalProperties).toBe(false);
  });
});

describe("option target", () => {
  it("part telle quelle dans le rapport, copiée à l'init", async () => {
    const fetchMock = serve(() => Response.json({}));
    const target = { routing: { bug: { status: "todo", labels: ["recette"] } } };
    instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr", target });
    target.routing.bug.status = "done"; // modifiée après l'init : sans effet
    instance.open("page");
    await flush();
    type($("input[name=title]"), "Titre");
    type($("input[name=name]"), "Camille");
    submitForm();
    await vi.waitFor(() => expect(sent(fetchMock)).toHaveLength(1));
    expect((await reportOf(sent(fetchMock)[0]![1])).target).toEqual({ routing: { bug: { status: "todo", labels: ["recette"] } } });
  });

  it("une valeur qui n'est pas un objet JSON est ignorée, avec un avertissement", async () => {
    const fetchMock = serve(() => Response.json({}));
    instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr", target: ["bug"] as never });
    expect(String(warnings.mock.calls[0]![0])).toContain("target ignoré");
    instance.open("page");
    await flush();
    type($("input[name=title]"), "Titre");
    type($("input[name=name]"), "Camille");
    submitForm();
    await vi.waitFor(() => expect(sent(fetchMock)).toHaveLength(1));
    expect(await reportOf(sent(fetchMock)[0]![1])).not.toHaveProperty("target");
    expect(shadow()).toBeTruthy();
  });
});
