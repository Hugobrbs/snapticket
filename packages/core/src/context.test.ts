import { afterEach, describe, expect, it, vi } from "vitest";
import { redactText, redactUrl, startRecorder, type Recorder } from "./context";

describe("redactUrl", () => {
  it("masque les paramètres sensibles et garde les autres", () => {
    const out = redactUrl("https://app.test/cb?code=XYZ&state=1&access_token=abc&page=2");
    expect(out).toContain("page=2");
    expect(out).toContain("state=1");
    expect(out).not.toContain("XYZ");
    expect(out).not.toContain("abc");
  });

  it("retire les identifiants de l'URL et les jetons dans le fragment", () => {
    const out = redactUrl("https://user:pass@app.test/#access_token=abc");
    expect(out).not.toContain("user:pass");
    expect(out).not.toContain("abc");
  });
});

describe("redactUrl : chemin et fragment", () => {
  const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJl";

  it("remplace les segments qui ressemblent à des jetons, garde UUID et slugs", () => {
    const out = redactUrl(
      `https://app.test/reset/${jwt}/a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7/0123456789abcdef0123456789abcdef/` +
        "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e/un-article-avec-un-titre-assez-long",
    );
    expect(out).not.toContain(jwt);
    expect(out).not.toContain("a1B2c3D4");
    expect(out).not.toContain("0123456789abcdef");
    expect(out.match(/:redacted/g)).toHaveLength(3);
    expect(out).toContain("3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e");
    expect(out).toContain("un-article-avec-un-titre-assez-long");
  });

  it("masque les paramètres du fragment (OAuth implicite, routeur par fragment) et garde les autres", () => {
    expect(redactUrl("https://app.test/#access_token=abc&state=1")).toBe("https://app.test/#access_token=[redacted]&state=1");
    expect(redactUrl("https://app.test/#/callback?code=XYZ123&tab=2")).toBe(
      "https://app.test/#/callback?code=[redacted]&tab=2",
    );
    expect(redactUrl("https://app.test/#/orders/42")).toBe("https://app.test/#/orders/42");
  });

  it("ne réencode pas les autres paramètres", () => {
    expect(redactUrl("https://app.test/s?q=a%20b&id_token=x")).toBe("https://app.test/s?q=a%20b&id_token=[redacted]");
  });
});

describe("redactText", () => {
  it("masque JWT, en-têtes d'autorisation et valeurs sensibles", () => {
    const out = redactText(
      'Authorization: Bearer abcdefghijklmnop12 token=supersecret {"password":"hunter2"} eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig https://api.test/x?api_key=k3y',
    );
    for (const secret of ["abcdefghijklmnop12", "supersecret", "hunter2", "eyJhbGciOiJIUzI1NiJ9", "k3y"]) {
      expect(out).not.toContain(secret);
    }
    expect(out).toContain("Authorization: Bearer [redacted]");
    expect(redactText("token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig")).toBe("token=[redacted]");
  });

  it("garde un code HTTP", () => {
    expect(redactText("status code: 500")).toBe("status code: 500");
  });
});

describe("startRecorder", () => {
  let recorder: Recorder | undefined;
  afterEach(() => recorder?.stop());

  it("enregistre console.error et console.warn sans bloquer la console d'origine", () => {
    const original = vi.spyOn(console, "error").mockImplementation(() => {});
    recorder = startRecorder({ console: true, network: false, ignoreUrl: "/api/snapticket" });
    console.error(new Error("boom"));
    console.warn("attention", { a: 1 });
    const entries = recorder.console();
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ level: "error" });
    expect(entries[0]!.message).toContain("boom");
    expect(entries[1]!.message).toBe('attention {"a":1}');
    expect(original).toHaveBeenCalled();
    recorder.stop();
    original.mockRestore();
  });

  it("enregistre les requêtes fetch en échec, masque l'URL et ignore l'endpoint Snapticket", async () => {
    const fake = vi.fn(async (input: RequestInfo | URL) =>
      String(input).endsWith("/api/ok") ? new Response("ok") : new Response("ko", { status: 503 }),
    );
    window.fetch = fake as typeof fetch;
    recorder = startRecorder({ console: false, network: true, ignoreUrl: "/api/snapticket" });
    await window.fetch("/api/ok");
    await window.fetch("/api/orders?token=secret");
    await window.fetch("/api/snapticket");
    const entries = recorder.network();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ method: "GET", status: 503 });
    expect(entries[0]!.url).not.toContain("secret");
  });

  it("borne la sérialisation et masque les secrets des messages console", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    recorder = startRecorder({ console: true, network: false, ignoreUrl: "/x" });
    const big: Record<string, unknown> = {};
    for (let i = 0; i < 5000; i++) big[`key${i}`] = { nested: { deeper: { deepest: "x".repeat(100) } } };
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    console.error("échec", big, circular, "token=abc123secret");
    const [entry] = recorder.console();
    expect(entry!.message.length).toBeLessThanOrEqual(1000);
    expect(entry!.message).toContain("…");
    expect(entry!.message).not.toContain("abc123secret");
    recorder.stop();
    spy.mockRestore();
  });

  it("n'interfère jamais avec fetch : entrée exotique, comptabilité en échec, abandon", async () => {
    const fake = vi.fn(async (input: unknown) => {
      if (String((input as { href?: string })?.href ?? input).includes("abort")) {
        throw new DOMException("aborted", "AbortError");
      }
      return new Response("ko", { status: 500 });
    });
    window.fetch = fake as unknown as typeof fetch;
    recorder = startRecorder({ console: false, network: true, ignoreUrl: "/api/snapticket" });

    // Objet convertible en chaîne (pas une string, ni URL, ni Request).
    const res = await window.fetch({ toString: () => "/api/objet" } as unknown as string);
    expect(res.status).toBe(500);
    // URL dont la lecture lève une erreur : la requête aboutit quand même.
    const hostile = {
      get url(): string {
        throw new Error("piège");
      },
    };
    await expect(window.fetch(hostile as unknown as Request)).resolves.toBeInstanceOf(Response);
    // Abandon volontaire : pas une panne.
    await expect(window.fetch("/api/abort")).rejects.toThrow("aborted");

    const entries = recorder.network();
    expect(entries.map((e) => e.url)).toEqual([`${location.origin}/api/objet`]);
  });

  it("ne compte rien pendant une pause (téléchargements de la capture)", async () => {
    window.fetch = vi.fn(async () => new Response("ko", { status: 404 })) as typeof fetch;
    recorder = startRecorder({ console: false, network: true, ignoreUrl: "/x" });
    const resume = recorder.pause();
    await window.fetch("/font.woff2");
    resume();
    await window.fetch("/api/a");
    expect(recorder.network().map((e) => e.url)).toEqual([`${location.origin}/api/a`]);
  });

  it("XHR : une entrée par envoi même réutilisé, rien pour un abandon", () => {
    class FakeXHR extends EventTarget {
      status = 0;
      open(_method: string, _url: string) {}
      send() {}
      finish(status: number) {
        this.status = status;
        this.dispatchEvent(new Event("loadend"));
      }
      abort() {
        this.dispatchEvent(new Event("abort"));
        this.dispatchEvent(new Event("loadend"));
      }
    }
    vi.stubGlobal("XMLHttpRequest", FakeXHR);
    recorder = startRecorder({ console: false, network: true, ignoreUrl: "/x" });
    const xhr = new FakeXHR();
    xhr.open("GET", "/api/one");
    xhr.send();
    xhr.finish(500);
    xhr.open("POST", "/api/two");
    xhr.send();
    xhr.finish(502);
    xhr.open("GET", "/api/three");
    xhr.send();
    xhr.abort();
    expect(recorder.network().map((e) => `${e.method} ${e.status}`)).toEqual(["GET 500", "POST 502"]);
    recorder.stop();
    vi.unstubAllGlobals();
  });

  it("à l'arrêt, ne débranche pas un outil installé après lui (Sentry, Datadog...)", async () => {
    const base = vi.fn(async () => new Response("ko", { status: 500 }));
    window.fetch = base as typeof fetch;
    const r = startRecorder({ console: false, network: true, ignoreUrl: "/x" });
    const ours = window.fetch;
    const later = vi.fn((input: RequestInfo | URL, init?: RequestInit) => ours(input, init));
    window.fetch = later as typeof fetch;
    r.stop();
    expect(window.fetch).toBe(later);
    await window.fetch("/api/a");
    expect(base).toHaveBeenCalled();
    expect(r.network()).toHaveLength(0); // notre crochet est devenu transparent
  });

  it("restaure console et fetch à l'arrêt", () => {
    const fetchBefore = window.fetch;
    const errorBefore = console.error;
    const r = startRecorder({ console: true, network: true, ignoreUrl: "/x" });
    expect(window.fetch).not.toBe(fetchBefore);
    r.stop();
    expect(window.fetch).toBe(fetchBefore);
    expect(console.error).toBe(errorBefore);
  });
});

describe("startRecorder : étapes de reproduction", () => {
  let recorder: Recorder | undefined;
  afterEach(() => {
    recorder?.stop();
    recorder = undefined;
    document.body.innerHTML = "";
  });

  const start = (extra: Partial<Parameters<typeof startRecorder>[0]> = {}) =>
    (recorder = startRecorder({ console: false, network: false, steps: true, ignoreUrl: "/x", keyLabels: { Enter: "Entrée", Escape: "Échap" }, ...extra }));
  const labels = () => recorder!.steps().map((step) => `${step.type} ${step.label}`);
  const click = (el: Element) => el.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));

  it("note la page de départ, les clics (libellé court) et le chemin courant", () => {
    document.body.innerHTML = `<button id="export"><svg></svg><span>Exporter</span></button><a href="/f">Factures</a>`;
    document.querySelector("a")!.addEventListener("click", (e) => e.preventDefault());
    const path = location.pathname;
    start();
    click(document.querySelector("svg")!); // l'icône dans le bouton : c'est le bouton qui compte
    click(document.querySelector("a")!);
    const steps = recorder!.steps();
    expect(steps[0]).toMatchObject({ type: "navigate", label: path });
    expect(labels().slice(1)).toEqual(["click button « Exporter »", "click a « Factures »"]);
    expect(steps[1]!.path).toBe(path);
    expect(steps[1]!.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("un champ : son libellé, jamais sa valeur ; une seule étape pour toute une saisie", () => {
    document.body.innerHTML = `
      <label for="nom">Nom</label><input id="nom" />
      <input name="ville" placeholder="Ville" />
      <select aria-label="Pays"><option>France</option><option>Belgique</option></select>
      <label><input type="checkbox" /> Accepter les CGU</label>`;
    start();
    const nom = document.querySelector<HTMLInputElement>("#nom")!;
    for (const value of ["J", "Je", "Jean Secret"]) {
      nom.value = value;
      nom.dispatchEvent(new Event("input", { bubbles: true }));
    }
    nom.dispatchEvent(new Event("change", { bubbles: true })); // perte du focus : rien de plus
    const ville = document.querySelector<HTMLInputElement>("[name=ville]")!;
    ville.value = "Lille";
    ville.dispatchEvent(new Event("input", { bubbles: true }));
    const pays = document.querySelector("select")!;
    pays.selectedIndex = 1;
    pays.dispatchEvent(new Event("change", { bubbles: true }));
    // Clic sur le libellé : le navigateur coche la case (clic sur le champ, puis change). Une seule étape.
    click(document.querySelector("label:has(input)")!);

    expect(labels().slice(1)).toEqual([
      "input input « Nom »",
      "input input « Ville »",
      "change select « Pays »",
      "change checkbox « Accepter les CGU »",
    ]);
    const all = JSON.stringify(recorder!.steps());
    for (const value of ["Jean", "Lille", "Belgique"]) expect(all).not.toContain(value);
  });

  it("n'écrit jamais le texte d'une zone masquée", () => {
    document.body.innerHTML = `<div data-snap-mask><button>IBAN FR76 1234</button></div><input type="password" aria-label="Mot de passe" />`;
    start({ mask: "[data-snap-mask],input[type=\"password\"]" });
    click(document.querySelector("button")!);
    const password = document.querySelector("input")!;
    password.dispatchEvent(new Event("input", { bubbles: true }));
    expect(labels().slice(1)).toEqual(["click button", "input input"]);
    expect(JSON.stringify(recorder!.steps())).not.toContain("FR76");
  });

  it("envois de formulaire, Entrée et Échap, sans les retours à la ligne", () => {
    document.body.innerHTML = `<form aria-label="Connexion"><input name="login" /><textarea name="note"></textarea></form>`;
    start();
    const login = document.querySelector("input")!;
    login.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    document.querySelector("textarea")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
    document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(labels().slice(1)).toEqual(["key Entrée · input « login »", "key Échap", "submit form « Connexion »"]);
  });

  it("navigations : pushState, replaceState (si l'URL change), popstate, hashchange ; chemin masqué", () => {
    start();
    const before = location.href;
    history.pushState({}, "", "/factures?page=2");
    history.replaceState({ scroll: 10 }, "", "/factures?page=2"); // même URL : ignoré
    history.replaceState({}, "", "/reset?token=secret");
    location.hash = "#/onglet";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    const navigations = recorder!.steps().filter((step) => step.type === "navigate");
    expect(navigations.map((step) => step.label).slice(1)).toEqual([
      "/factures?page=2",
      "/reset?token=[redacted]",
      "/reset?token=[redacted]#/onglet",
    ]);
    expect(navigations[1]!.path).toBeUndefined();
    history.replaceState({}, "", before);
  });

  it("ignore tout ce qui vient du widget", () => {
    const host = document.createElement("snapticket-widget");
    const root = host.attachShadow({ mode: "open" });
    const inner = document.createElement("button");
    inner.textContent = "Envoyer";
    root.append(inner);
    document.documentElement.append(host);
    start({ exclude: host });
    inner.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    inner.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    expect(labels()).toHaveLength(1); // la page de départ seulement
    host.remove();
  });

  it("garde les 30 dernières étapes, bornées, et restaure l'historique à l'arrêt", () => {
    const push = history.pushState;
    document.body.innerHTML = `<button aria-label="${"x".repeat(300)}">a</button>`;
    start();
    expect(history.pushState).not.toBe(push);
    for (let i = 0; i < 40; i++) click(document.querySelector("button")!);
    const steps = recorder!.steps();
    expect(steps).toHaveLength(30);
    expect(steps.every((step) => step.type === "click")).toBe(true);
    expect(steps[0]!.label.length).toBeLessThanOrEqual(200);
    recorder!.stop();
    expect(history.pushState).toBe(push);
    click(document.querySelector("button")!);
    expect(recorder!.steps()).toHaveLength(30);
  });

  it("désactivé par défaut : aucun écouteur, aucune enveloppe", () => {
    const push = history.pushState;
    recorder = startRecorder({ console: false, network: false, ignoreUrl: "/x" });
    expect(history.pushState).toBe(push);
    document.body.innerHTML = `<button>a</button>`;
    click(document.querySelector("button")!);
    expect(recorder.steps()).toEqual([]);
  });
});
