import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// La capture DOM → image n'a pas de sens dans happy-dom : on la simule.
const fakeScreenshot = (url = "blob:test") => ({
  blob: new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0])], { type: "image/jpeg" }),
  url,
  width: 100,
  height: 100,
});
vi.mock("./capture", () => ({
  captureViewport: vi.fn(async () => fakeScreenshot()),
  preloadCapture: vi.fn(),
}));

import { captureViewport, preloadCapture } from "./capture";
import { init } from "./index";
import { captureDelay, elementName, parseHotkey } from "./widget";
import type { SnapticketInstance } from "./types";

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const shadow = () => document.querySelector("snapticket-widget")!.shadowRoot!;
const $ = <T extends Element>(selector: string) => shadow().querySelector<T>(selector)!;

let instance: SnapticketInstance | undefined;

beforeEach(() => {
  document.body.innerHTML = `<main><h1>App</h1></main>`;
  localStorage.clear();
  // Jamais de vrai réseau : un serveur qui crée le ticket et ne connaît pas les actions.
  vi.stubGlobal("fetch", routed(() => Response.json({ id: "1" }, { status: 201 })));
});
afterEach(() => {
  instance?.destroy();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

type FetchHandler = (url: string, init: RequestInit) => Promise<Response> | Response;

/**
 * fetch simulé : les envois de rapport vont à `report`, les actions (?action=similar, mine…) à `actions`
 * (défaut : 404, comme un serveur qui ne les connaît pas).
 */
function routed(report: FetchHandler, actions: FetchHandler = () => Response.json({ error: "inconnu" }, { status: 404 })) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    return url.includes("action=") ? actions(url, init ?? {}) : report(url, init ?? {});
  });
}

/** Appels d'envoi de rapport seulement. */
const reportCalls = (mock: { mock: { calls: unknown[][] } }) =>
  mock.mock.calls.filter(([url]) => !String(url).includes("action=")) as Array<[string, RequestInit]>;

describe("widget", () => {
  it("monte un bouton dans un Shadow DOM", () => {
    instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr" });
    expect($("button.launcher").textContent).toContain("Signaler");
    expect(document.querySelectorAll("snapticket-widget")).toHaveLength(1);
  });

  it("utilise le thème clair par défaut, le sombre sur demande", () => {
    init({ endpoint: "/api/snapticket", project: "demo" });
    expect(document.querySelector("snapticket-widget")?.getAttribute("data-theme")).toBe("light");
    instance = init({ endpoint: "/api/snapticket", project: "demo", theme: "auto" });
    expect(document.querySelector("snapticket-widget")?.getAttribute("data-theme")).toBe("auto");
  });

  it("applique l'écart aux bords demandé", () => {
    instance = init({ endpoint: "/api/snapticket", project: "demo", offset: { x: 100 } });
    const host = document.querySelector<HTMLElement>("snapticket-widget")!;
    expect(host.style.getPropertyValue("--st-x")).toBe("100px");
    expect(host.style.getPropertyValue("--st-y")).toBe("");
  });

  it("un second init remplace le premier", () => {
    init({ endpoint: "/a", project: "demo" });
    instance = init({ endpoint: "/b", project: "demo" });
    expect(document.querySelectorAll("snapticket-widget")).toHaveLength(1);
  });

  it("exige endpoint et project", () => {
    expect(() => init({ endpoint: "", project: "demo" })).toThrow();
  });

  it("refuse l'envoi sans titre", async () => {
    instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr" });
    instance.open("page");
    await flush();
    $<HTMLFormElement>("form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect($(".error").textContent).toBe("Le titre est obligatoire.");
  });

  it("formulaire : icône des types connus, texte seul pour un type maison, aide à la rédaction selon le type", async () => {
    instance = init({ endpoint: "/x", project: "demo", locale: "fr", types: [{ id: "bug", severity: true }, { id: "idea" }, { id: "constructor", label: "Maison" }] });
    instance.open("page");
    await flush();
    const radio = (id: string) => $<HTMLInputElement>(`input[name="type"][value="${id}"]`);
    expect(radio("bug").closest("label")!.querySelector("svg")).not.toBeNull();
    expect(radio("constructor").closest("label")!.querySelector("svg")).toBeNull();
    const description = $<HTMLTextAreaElement>("textarea[name=description]");
    const initial = description.placeholder;
    expect(initial).not.toBe("");
    for (const [id, placeholder] of [["idea", "À quoi ça servirait, et pour qui"], ["constructor", initial], ["bug", initial]] as const) {
      radio(id).checked = true;
      radio(id).dispatchEvent(new Event("change"));
      expect(description.placeholder).toBe(placeholder);
    }
    // L'erreur reste visible : dans le pied, hors de la zone qui défile.
    expect($(".error").closest(".actions")).not.toBeNull();
  });

  it("envoie un rapport complet en multipart et affiche le ticket créé", async () => {
    const fetchMock = routed(() =>
      Response.json({ id: "1", key: "APP-42", url: "https://multica.test/ws/issues/1" }, { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onSubmitted = vi.fn();

    instance = init({
      endpoint: "/api/snapticket",
      project: "demo",
      env: "recette",
      release: "abc123",
      locale: "fr",
      metadata: () => ({ tenant: "acme" }),
      onSubmitted,
    });
    instance.open("page");
    await flush();

    // Type « Idée », titre, description, nom du testeur.
    const idea = shadow().querySelector<HTMLInputElement>('input[name="type"][value="idea"]')!;
    idea.checked = true;
    idea.dispatchEvent(new Event("change"));
    type($("input[name=title]"), "Ajouter un export CSV");
    type($("textarea[name=description]"), "Pour la paie.");
    type($("input[name=name]"), "Camille");

    $<HTMLFormElement>("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalled());

    const [url, request] = reportCalls(fetchMock)[0]!;
    // Le projet voyage dans l'URL : le serveur le contrôle avant de lire le corps.
    expect(url).toBe(`${location.origin}/api/snapticket?project=demo`);
    const body = request!.body as FormData;
    const report = JSON.parse(await (body.get("report") as Blob).text());
    expect(report).toMatchObject({
      version: 1,
      project: "demo",
      type: "idea",
      title: "Ajouter un export CSV",
      description: "Pour la paie.",
      reporter: { name: "Camille" },
      selection: { kind: "page" },
      environment: { env: "recette", release: "abc123" },
      metadata: { tenant: "acme" },
    });
    expect(report.severity).toBeUndefined();
    expect(body.get("screenshot")).toBeInstanceOf(Blob);

    expect($(".toast").textContent).toContain("Ticket APP-42 créé");
    expect($<HTMLAnchorElement>(".toast a").href).toBe("https://multica.test/ws/issues/1");
    expect(JSON.parse(localStorage.getItem("snapticket:reporter")!)).toEqual({ name: "Camille" });
  });

  it("garde la saisie et réutilise le même id après un échec", async () => {
    const responses = [Response.json({ error: "down" }, { status: 502 }), Response.json({ id: "1" }, { status: 201 })];
    const fetchMock = routed(() => responses.shift()!);
    vi.stubGlobal("fetch", fetchMock);
    const onError = vi.fn();
    instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr", onError, user: { email: "qa@acme.test" } });
    instance.open("page");
    await flush();
    type($("input[name=title]"), "Bouton cassé");
    $<HTMLFormElement>("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    expect($(".error").textContent).toContain("(502)");
    expect($<HTMLInputElement>("input[name=title]").value).toBe("Bouton cassé");
    // Utilisateur connu : pas de champs nom / e-mail.
    expect(shadow().querySelector("input[name=email]")).toBeNull();

    $<HTMLFormElement>("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(reportCalls(fetchMock)).toHaveLength(2));
    const ids = await Promise.all(
      reportCalls(fetchMock).map(async ([, init]) => JSON.parse(await ((init.body as FormData).get("report") as Blob).text()).id),
    );
    expect(ids[0]).toBe(ids[1]);
  });

  it("beforeSend peut annuler l'envoi", async () => {
    const fetchMock = routed(() => Response.json({ id: "1" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    instance = init({ endpoint: "/x", project: "demo", beforeSend: () => false });
    instance.open("page");
    await flush();
    type($("input[name=title]"), "Test");
    $<HTMLFormElement>("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(reportCalls(fetchMock)).toHaveLength(0);
  });

  it("Échap ferme le formulaire", async () => {
    instance = init({ endpoint: "/x", project: "demo" });
    instance.open("page");
    await flush();
    $(".dialog").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    // Animation de sortie : la fenêtre ne réagit plus, puis disparaît.
    expect(shadow().querySelector(".backdrop")?.classList.contains("leaving")).toBe(true);
    expect($<HTMLButtonElement>("button.launcher").hidden).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(shadow().querySelector(".dialog")).toBeNull();
  });

  it("la gravité n'est proposée que pour les bugs", async () => {
    instance = init({ endpoint: "/x", project: "demo" });
    instance.open("page");
    await flush();
    const severity = shadow().querySelector('input[name="severity"]')!.closest("fieldset")!;
    expect(severity.hidden).toBe(false);
    const question = shadow().querySelector<HTMLInputElement>('input[name="type"][value="question"]')!;
    question.checked = true;
    question.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(severity.hidden).toBe(true)); // après sa fermeture animée
  });
});

/** Promesse résolue de l'extérieur. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

async function openWithTitle(options: Parameters<typeof init>[0], title = "Titre") {
  instance = init(options);
  instance.open("page");
  await flush();
  type($("input[name=title]"), title);
  return instance;
}

const submitForm = () => $<HTMLFormElement>("form").dispatchEvent(new Event("submit", { cancelable: true }));

describe("widget : robustesse", () => {
  it("s'accroche à <html> : un routeur qui remplace le body ne l'emporte pas", () => {
    instance = init({ endpoint: "/x", project: "demo" });
    const host = document.querySelector("snapticket-widget")!;
    expect(host.parentElement).toBe(document.documentElement);
    document.body.replaceWith(document.createElement("body"));
    expect(host.isConnected).toBe(true);
    // Retiré quand même (par un outil de la page) : open() le remet en place.
    host.remove();
    instance.open();
    expect(host.isConnected).toBe(true);
  });

  it("précharge le moteur de capture dès l'ouverture", () => {
    vi.mocked(preloadCapture).mockClear();
    instance = init({ endpoint: "/x", project: "demo" });
    instance.open();
    expect(preloadCapture).toHaveBeenCalledOnce();
  });

  it("styles en feuille construite (CSP sans 'unsafe-inline'), sinon <style> avec le nonce", () => {
    instance = init({ endpoint: "/x", project: "demo" });
    expect(shadow().adoptedStyleSheets).toHaveLength(1);
    expect(shadow().querySelector("style")).toBeNull();
    instance.destroy();

    vi.stubGlobal("CSSStyleSheet", undefined);
    instance = init({ endpoint: "/x", project: "demo", nonce: "n0nce" });
    expect(shadow().querySelector("style")?.getAttribute("nonce")).toBe("n0nce");
    vi.unstubAllGlobals();
  });

  it("n'expose pas ses événements aux modales de la page (clic « à l'extérieur », focus)", () => {
    instance = init({ endpoint: "/x", project: "demo" });
    const outside = vi.fn();
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    $("button.launcher").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, composed: true }));
    $("button.launcher").dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    expect(outside).not.toHaveBeenCalled();
    document.removeEventListener("pointerdown", outside);
    document.removeEventListener("focusin", outside);
  });

  it("le raccourci est ignoré pendant une saisie, dans la page comme dans le formulaire", async () => {
    document.body.innerHTML = `<input id="search" />`;
    instance = init({ endpoint: "/x", project: "demo" });
    const hotkey = { code: "KeyS", key: "S", altKey: true, shiftKey: true, bubbles: true, composed: true };
    document.querySelector("#search")!.dispatchEvent(new KeyboardEvent("keydown", hotkey));
    expect(shadow().querySelector(".overlay")).toBeNull();

    document.body.dispatchEvent(new KeyboardEvent("keydown", hotkey));
    expect(shadow().querySelector(".overlay")).not.toBeNull();
    instance.close();

    instance.open("page");
    await flush();
    $("input[name=title]").dispatchEvent(new KeyboardEvent("keydown", hotkey));
    expect(shadow().querySelector(".dialog")).not.toBeNull();
  });

  it("ignore un testeur mémorisé invalide", async () => {
    localStorage.setItem("snapticket:reporter", "null");
    instance = init({ endpoint: "/x", project: "demo" });
    instance.open("page");
    await flush();
    expect($<HTMLInputElement>("input[name=name]").value).toBe("");
    instance.close();
    await new Promise((resolve) => setTimeout(resolve, 250)); // animation de sortie

    localStorage.setItem("snapticket:reporter", JSON.stringify({ name: 42, email: "qa@acme.test" }));
    instance.open("page");
    await flush();
    expect($<HTMLInputElement>("input[name=name]").value).toBe("");
    expect($<HTMLInputElement>("input[name=email]").value).toBe("qa@acme.test");
  });

  it("un montage raté ne laisse aucun crochet dans la page", () => {
    const fetchBefore = window.fetch;
    const errorBefore = console.error;
    const append = vi.spyOn(document.documentElement, "append").mockImplementation(() => {
      throw new Error("refusé");
    });
    expect(() => init({ endpoint: "/x", project: "demo" })).toThrow("refusé");
    append.mockRestore();
    expect(window.fetch).toBe(fetchBefore);
    expect(console.error).toBe(errorBefore);
  });
});

describe("widget : sélection", () => {
  const pointer = (type: string, x: number, y: number) =>
    new PointerEvent(type, { clientX: x, clientY: y, button: 0, pointerId: 1, bubbles: true, cancelable: true });

  it("place le cadre par transform et oublie un geste annulé (pointercancel)", async () => {
    instance = init({ endpoint: "/x", project: "demo" });
    instance.open();
    const overlay = $("[data-testid=snapticket-overlay]");
    overlay.dispatchEvent(pointer("pointerdown", 10, 20));
    overlay.dispatchEvent(pointer("pointermove", 110, 90));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const box = $<HTMLElement>(".box");
    expect(box.style.transform).toBe("translate(10px, 20px)");
    expect(box.style.left).toBe("");

    overlay.dispatchEvent(pointer("pointercancel", 110, 90));
    expect(box.hidden).toBe(true);
    // Le relâchement suivant ne vaut pas sélection : le point de départ est oublié.
    overlay.dispatchEvent(pointer("pointerup", 200, 200));
    await flush();
    expect(shadow().querySelector(".overlay")).not.toBeNull();
    expect(captureViewport).not.toHaveBeenCalled();
  });

  it("bloque le défilement pendant la capture, et une capture annulée est jetée", async () => {
    const pending = deferred<ReturnType<typeof fakeScreenshot> | null>();
    vi.mocked(captureViewport).mockReturnValueOnce(pending.promise);
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    instance = init({ endpoint: "/x", project: "demo" });
    instance.open("page");
    await flush();

    const wheel = new WheelEvent("wheel", { cancelable: true, bubbles: true });
    $(".shield").dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);

    instance.close();
    expect(shadow().querySelector(".shield")).toBeNull();
    pending.resolve(fakeScreenshot("blob:stale"));
    await flush();
    expect(revoke).toHaveBeenCalledWith("blob:stale");
    expect(shadow().querySelector(".dialog")).toBeNull();
  });

  it("une capture dépassée par une nouvelle n'écrase pas la sélection courante", async () => {
    const slow = deferred<ReturnType<typeof fakeScreenshot> | null>();
    vi.mocked(captureViewport).mockReturnValueOnce(slow.promise);
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    instance = init({ endpoint: "/x", project: "demo" });
    instance.open("page");
    await flush();
    instance.close();
    instance.open("page"); // seconde capture : résolue tout de suite (mock par défaut)
    await flush();
    slow.resolve(fakeScreenshot("blob:old"));
    await flush();
    expect(shadow().querySelectorAll(".dialog")).toHaveLength(1);
    expect($<HTMLImageElement>(".preview img").getAttribute("src")).toBe("blob:test");
  });
});

describe("widget : envoi", () => {
  it("Échap n'annule pas un envoi en cours ; fermer l'interrompt sans erreur", async () => {
    let signal: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => {
        signal = init.signal ?? undefined;
        return new Promise(() => {});
      }),
    );
    const onError = vi.fn();
    await openWithTitle({ endpoint: "/x", project: "demo", onError });
    submitForm();
    await flush();
    $(".dialog").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(shadow().querySelector(".backdrop")?.classList.contains("leaving")).toBe(false);

    instance!.close();
    expect(signal?.aborted).toBe(true);
    await flush();
    expect(onError).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("une réponse arrivée après fermeture n'efface pas le nouveau brouillon", async () => {
    const response = deferred<Response>();
    vi.stubGlobal("fetch", vi.fn(() => response.promise));
    const onSubmitted = vi.fn();
    await openWithTitle({ endpoint: "/x", project: "demo", onSubmitted }, "Premier");
    submitForm();
    await flush();
    instance!.close();
    await new Promise((resolve) => setTimeout(resolve, 250));

    instance!.open("page");
    await flush();
    type($("input[name=title]"), "Second");
    response.resolve(Response.json({ id: "1" }, { status: 201 }));
    await flush();
    await flush();
    expect(onSubmitted).not.toHaveBeenCalled();
    expect($<HTMLInputElement>("input[name=title]").value).toBe("Second");
    vi.unstubAllGlobals();
  });

  it("beforeSend qui répond false après la fermeture ne bloque pas le widget", async () => {
    const decision = deferred<false>();
    vi.stubGlobal("fetch", vi.fn());
    await openWithTitle({ endpoint: "/x", project: "demo", beforeSend: () => decision.promise });
    submitForm();
    await flush();
    instance!.close();
    decision.resolve(false);
    await flush();
    instance!.open("page");
    await flush();
    expect(shadow().querySelector(".dialog")).not.toBeNull();
    vi.unstubAllGlobals();
  });

  it("borne le rapport aux limites du serveur", async () => {
    const fetchMock = routed(() => Response.json({ id: "1" }, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const metadata = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`k${i}`, "v".repeat(2000)]));
    await openWithTitle(
      {
        endpoint: "/x",
        project: "demo",
        types: [{ id: "bug" }, { id: "pas valide !" }],
        metadata: () => ({ ...metadata, objet: { a: 1 } as never }),
      },
      "t".repeat(300),
    );
    expect(shadow().querySelectorAll('input[name="type"]')).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("pas valide !"));
    type($("textarea[name=description]"), "d".repeat(6000));
    submitForm();
    await vi.waitFor(() => expect(reportCalls(fetchMock)).toHaveLength(1));
    const report = JSON.parse(await ((reportCalls(fetchMock)[0]![1].body as FormData).get("report") as Blob).text());
    expect(report.title).toHaveLength(200);
    expect(report.description).toHaveLength(5000);
    expect(Object.keys(report.metadata)).toHaveLength(50);
    expect(report.metadata.k0).toHaveLength(1000);
    expect(report.metadata.objet).toBeUndefined();
    vi.unstubAllGlobals();
  });
});

describe("parseHotkey", () => {
  const event = (init: KeyboardEventInit) => new KeyboardEvent("keydown", init);

  it("compare sur e.code, indépendamment de la disposition du clavier", () => {
    const match = parseHotkey("alt+shift+s");
    expect(match(event({ code: "KeyS", key: "Í", altKey: true, shiftKey: true }))).toBe(true);
    expect(match(event({ code: "KeyS", key: "s", altKey: true }))).toBe(false);
    expect(match(event({ code: "KeyS", key: "s", altKey: true, shiftKey: true, ctrlKey: true }))).toBe(false);
  });
});

describe("elementName", () => {
  const long = "div:nth-of-type(2) > section.flex.flex-col > div.flex.flex-col:nth-of-type(1) > div.flex.min-w-0";

  it("préfère le fichier source, puis le texte, plutôt qu'un long sélecteur", () => {
    expect(elementName({ selector: long, tag: "div", source: "src/App.vue:12" })).toBe("src/App.vue:12");
    expect(elementName({ selector: long, tag: "a", text: "Les nouveautés  en vidéo" })).toBe("a « Les nouveautés en vidéo »");
    expect(elementName({ selector: long, tag: "div" })).toBe("div.flex.min-w-0");
  });

  it("tronque les textes longs", () => {
    expect(elementName({ selector: "p", tag: "p", text: "x".repeat(80) })).toBe(`p « ${"x".repeat(47)}… »`);
  });

  it("dernier maillon, y compris derrière une frontière de shadow root", () => {
    expect(elementName({ selector: "main > order-card >>> button.save", tag: "button" })).toBe("button.save");
  });
});

describe("capture différée", () => {
  afterEach(() => vi.useRealTimers());

  const countdown = () => shadow().querySelector<HTMLElement>(".countdown");

  it("décompte discret, puis capture de la page telle quelle et formulaire « capture différée »", async () => {
    vi.useFakeTimers();
    instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr" });
    instance.open();
    const later = Array.from(shadow().querySelectorAll<HTMLButtonElement>(".hint button")).find((b) => b.textContent === "Dans 3 s")!;
    expect(later).toBeDefined();
    later.click();

    // Barre et calque de sélection partis ; le décompte ne prend ni le pointeur ni le focus.
    expect(shadow().querySelector(".hint")).toBeNull();
    expect(shadow().querySelector(".overlay")).toBeNull();
    expect(countdown()!.getAttribute("role")).toBe("status");
    expect(countdown()!.getAttribute("aria-live")).toBe("polite");
    expect(countdown()!.textContent).toContain("Capture dans 3 s");
    vi.advanceTimersByTime(1000);
    expect(countdown()!.textContent).toContain("Capture dans 2 s");
    expect(captureViewport).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2000);
    expect(countdown()).toBeNull();
    await vi.runAllTimersAsync();
    vi.useRealTimers();

    await vi.waitFor(() => expect($(".dialog")).toBeTruthy());
    // Toute la fenêtre, sans zone surlignée.
    expect(vi.mocked(captureViewport).mock.calls.at(-1)![0].highlight).toBeUndefined();
    // Pas de calque bloquant pendant la capture différée : il ferait perdre le survol.
    expect(shadow().querySelector(".shield")).toBeNull();
    expect($(".preview-meta").textContent).toContain("Page entière · capture différée");
  });

  it("Échap annule le décompte ; open(\"delayed\") le lance directement, avec le délai choisi", async () => {
    vi.useFakeTimers();
    instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "en", captureDelay: 5 });
    instance.open("delayed");
    expect(countdown()!.textContent).toContain("Capturing in 5 s");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(countdown()).toBeNull();
    vi.advanceTimersByTime(10_000);
    expect(captureViewport).not.toHaveBeenCalled();
    expect($<HTMLButtonElement>("button.launcher").hidden).toBe(false);
  });

  it("délai borné entre 1 et 10 s, 3 par défaut", () => {
    expect(captureDelay(undefined)).toBe(3);
    expect(captureDelay(0)).toBe(1);
    expect(captureDelay(42)).toBe(10);
    expect(captureDelay("4")).toBe(4);
    expect(captureDelay("abc")).toBe(3);
  });
});

