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
