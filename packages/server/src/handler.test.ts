import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SnapReport } from "@snapticket/core";
import { FIND_WINDOW_MS } from "./find";
import { JPEG, makeCapture, makeReport, multipart, multipartFiles, PNG, WEBP } from "./fixtures";
import { createSnapticketHandler, matchOrigin, maybeResend, sendAttempt, sniffImage, type HandlerOptions } from "./handler";
import { multica } from "./providers/multica";
import { attachClientIp, ipFromHeader, ipKey } from "./http";
import { memoryProvider } from "./providers/memory";
import type { Report } from "./schema";
import { memoryStore, type TicketStore } from "./store";
import type { FindByReportInput, Provider } from "./types";

// Le type du widget et celui du schéma serveur doivent rester compatibles.
const _compat: (r: SnapReport) => Report = (r) => r;
void _compat;

function setup(options: Partial<Parameters<typeof createSnapticketHandler>[0]> = {}) {
  const provider = memoryProvider({ baseUrl: "https://tickets.test" });
  const handler = createSnapticketHandler({
    provider,
    projects: { demo: { target: {} }, hub: { target: {}, origins: ["https://*.recette.test", "https://app.acme.test"] } },
    locale: "fr",
    ...options,
  });
  return { provider, handler };
}

describe("createSnapticketHandler", () => {
  it("crée un ticket à partir d'un rapport multipart avec capture", async () => {
    const { provider, handler } = setup();
    const res = await handler(multipart(makeReport(), JPEG, { origin: "https://recette.acme.test" }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "1", key: "SNAP-1", url: "https://tickets.test/tickets/1" });
    const ticket = provider.tickets[0]!;
    expect(ticket.title).toBe("[Bug] Le bouton Exporter déborde");
    expect(ticket.screenshot?.type).toBe("image/jpeg");
    expect(ticket.reporter).toMatchObject({ name: "Camille", verified: false });
    expect(ticket.markdown).toContain("src/pages/Profile.tsx:52");
  });

  it("accepte aussi du JSON sans capture", async () => {
    const { handler } = setup();
    const res = await handler(
      new Request("https://recette.acme.test/api/snapticket", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(makeReport({ selection: undefined })),
      }),
    );
    expect(res.status).toBe(201);
  });

  it("refuse un rapport invalide avec le détail des champs", async () => {
    const { handler } = setup();
    const res = await handler(multipart({ ...makeReport(), title: "", page: { url: "pas une url", title: "" } }));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(Object.keys(body.details)).toEqual(expect.arrayContaining(["title", "page"]));
  });

  it("refuse un projet inconnu, y compris les clés héritées d'Object", async () => {
    const { handler } = setup();
    expect((await handler(multipart(makeReport({ project: "inconnu" })))).status).toBe(404);
    expect((await handler(multipart(makeReport({ project: "constructor" })))).status).toBe(404);
  });

  it("projet sans origins : même origine uniquement", async () => {
    const { handler } = setup();
    expect((await handler(multipart(makeReport(), undefined, { origin: "https://evil.test" }))).status).toBe(403);
    expect((await handler(multipart(makeReport(), undefined, { origin: "https://recette.acme.test" }))).status).toBe(201);
  });

  it("mode hub : origines déclarées, en-têtes CORS et préflight", async () => {
    const { handler } = setup();
    const report = makeReport({ project: "hub", id: "11111111-1111-4111-8111-111111111111" });
    const ok = await handler(multipart(report, undefined, { origin: "https://client.recette.test" }));
    expect(ok.status).toBe(201);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://client.recette.test");

    const refused = await handler(multipart({ ...report, id: "22222222-2222-4222-8222-222222222222" }, undefined, { origin: "https://evil.test" }));
    expect(refused.status).toBe(403);

    const preflight = await handler(
      new Request("https://hub.test/v1/reports", { method: "OPTIONS", headers: { origin: "https://app.acme.test" } }),
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-methods")).toContain("POST");
  });

  it("idempotent : un renvoi du même rapport renvoie le même ticket", async () => {
    const { provider, handler } = setup();
    const first = await handler(multipart(makeReport()));
    const second = await handler(multipart(makeReport()));
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ key: "SNAP-1" });
    expect(provider.tickets).toHaveLength(1);
  });

  it("après un échec du fournisseur, le renvoi retente", async () => {
    const createTicket = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValueOnce({ id: "9" });
    const provider: Provider = { name: "flaky", createTicket };
    const handler = createSnapticketHandler({ provider, projects: { demo: { target: {} } }, onError: () => {} });
    expect((await handler(multipart(makeReport()))).status).toBe(502);
    expect((await handler(multipart(makeReport()))).status).toBe(201);
    expect(createTicket).toHaveBeenCalledTimes(2);
  });

  it("vérifie la capture par ses octets, pas par son type déclaré", async () => {
    const { handler } = setup();
    const fake = new TextEncoder().encode("<svg onload=alert(1)>");
    expect((await handler(multipart(makeReport(), fake))).status).toBe(400);
  });

  it("limite la taille de la requête et de la capture", async () => {
    const { handler } = setup({ maxScreenshotBytes: 5 });
    expect((await handler(multipart(makeReport(), JPEG))).status).toBe(413);
    const small = setup({ maxBodyBytes: 100 });
    expect((await small.handler(multipart(makeReport()))).status).toBe(413);
  });

  it("limite le débit par IP et par projet", async () => {
    const { handler } = setup({ rateLimit: { max: 1, windowMs: 60_000 } });
    const from = (ip: string, id: string) =>
      attachClientIp(multipart(makeReport({ id }), undefined, { project: "demo" }), ip);
    expect((await handler(from("10.0.0.1", "11111111-1111-4111-8111-111111111111"))).status).toBe(201);
    expect((await handler(from("10.0.0.1", "33333333-3333-4333-8333-333333333333"))).status).toBe(429);
    expect((await handler(from("10.0.0.2", "44444444-4444-4444-8444-444444444444"))).status).toBe(201);
  });

  it("un client ne contourne pas la limite en écrivant X-Forwarded-For ou X-Real-IP", async () => {
    const { handler } = setup({ rateLimit: { max: 1, windowMs: 60_000 } });
    const spoofed = (n: number) =>
      attachClientIp(
        multipart(makeReport({ id: `5555555${n}-5555-4555-8555-555555555555` }), undefined, {
          project: "demo",
          headers: { "x-forwarded-for": `1.2.3.${n}`, "x-real-ip": `1.2.3.${n}`, "cf-connecting-ip": `1.2.3.${n}` },
        }),
        "203.0.113.9",
      );
    expect((await handler(spoofed(1))).status).toBe(201);
    expect((await handler(spoofed(2))).status).toBe(429);
  });

  it("clientIp personnalisé : en-tête écrasé par la plateforme", async () => {
    const { handler } = setup({ rateLimit: { max: 1, windowMs: 60_000 }, clientIp: ipFromHeader("x-vercel-forwarded-for") });
    const req = (ip: string, id: string) =>
      multipart(makeReport({ id }), undefined, { project: "demo", headers: { "x-vercel-forwarded-for": ip } });
    expect((await handler(req("10.0.0.1", "66666666-6666-4666-8666-666666666661"))).status).toBe(201);
    expect((await handler(req("10.0.0.1", "66666666-6666-4666-8666-666666666662"))).status).toBe(429);
  });

  it("une IPv6 compte pour son /64", () => {
    expect(ipKey("2001:db8:1:2:aaaa::1")).toBe(ipKey("2001:db8:1:2:bbbb:cccc:dddd:eeee"));
    expect(ipKey("2001:db8:1:2::1")).not.toBe(ipKey("2001:db8:1:3::1"));
    expect(ipKey("::ffff:10.0.0.1")).toBe("10.0.0.1");
  });

  it("avec ?project=, projet, origine et débit sont refusés sans lire le corps", async () => {
    const { handler } = setup({ rateLimit: { max: 1, windowMs: 60_000 } });
    let read = false;
    const untouched = (init: { project: string; origin?: string }) => {
      // highWaterMark 0 : pull n'est appelé que si quelqu'un lit le corps.
      const body = new ReadableStream(
        {
          pull() {
            read = true;
            throw new Error("corps lu");
          },
        },
        { highWaterMark: 0 },
      );
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (init.origin) headers.origin = init.origin;
      return new Request(`https://recette.acme.test/api/snapticket?project=${init.project}`, {
        method: "POST",
        body,
        headers,
        duplex: "half",
      } as RequestInit);
    };
    expect((await handler(untouched({ project: "inconnu" }))).status).toBe(404);
    expect((await handler(untouched({ project: "constructor" }))).status).toBe(404);
    expect((await handler(untouched({ project: "hub", origin: "https://evil.test" }))).status).toBe(403);
    expect(read).toBe(false);
  });

  it("le projet annoncé doit être celui du rapport", async () => {
    const { handler } = setup();
    const res = await handler(multipart(makeReport({ project: "demo" }), undefined, { project: "hub", origin: "https://app.acme.test" }));
    expect(res.status).toBe(400);
  });

  it("au-delà de maxConcurrent, répond 503 sans lire le corps", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow: Provider = {
      name: "lent",
      async createTicket() {
        await gate;
        return { id: "1" };
      },
    };
    const handler = createSnapticketHandler({ provider: slow, projects: { demo: { target: {} } }, maxConcurrent: 1 });
    const first = handler(multipart(makeReport()));
    await new Promise((r) => setTimeout(r, 10));
    const second = await handler(multipart(makeReport({ id: "77777777-7777-4777-8777-777777777777" })));
    expect(second.status).toBe(503);
    release();
    expect((await first).status).toBe(201);
  });

  it("les erreurs gardent les en-têtes CORS en mode hub (le widget lit le statut)", async () => {
    const { handler } = setup({ maxBodyBytes: 100 });
    const res = await handler(multipart(makeReport({ project: "hub" }), undefined, { project: "hub", origin: "https://app.acme.test" }));
    expect(res.status).toBe(413);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.acme.test");
  });

  it('origine "*" : CORS sans credentials, et refusée avec identify', async () => {
    const provider = memoryProvider();
    const open = createSnapticketHandler({ provider, projects: { pub: { target: {}, origins: ["*"] } } });
    const res = await open(multipart(makeReport({ project: "pub" }), undefined, { origin: "https://nimporte.test" }));
    expect(res.status).toBe(201);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://nimporte.test");
    expect(res.headers.get("access-control-allow-credentials")).toBeNull();
    expect(() =>
      createSnapticketHandler({
        provider,
        projects: { pub: { target: {}, origins: ["*"] } },
        identify: () => null,
      }),
    ).toThrow(/incompatible/);
  });

  it("identité vérifiée : remplace l'auteur déclaré ; requireIdentity bloque sans identité", async () => {
    const { provider, handler } = setup({
      identify: (req) => (req.headers.get("x-user") ? { email: "vrai@acme.test", verified: true, via: "SSO" } : null),
      requireIdentity: true,
    });
    expect((await handler(multipart(makeReport()))).status).toBe(401);
    const res = await handler(multipart(makeReport(), undefined, { headers: { "x-user": "1" } }));
    expect(res.status).toBe(201);
    expect(provider.tickets[0]!.reporter).toEqual({ email: "vrai@acme.test", verified: true, via: "SSO" });
  });

  it("n'accepte que POST et OPTIONS, et GET pour ?action=mine seulement", async () => {
    const { handler } = setup();
    expect((await handler(new Request("https://x.test/", { method: "GET" }))).status).toBe(405);
    expect((await handler(new Request("https://x.test/?project=demo&action=similar", { method: "GET" }))).status).toBe(405);
    expect((await handler(new Request("https://x.test/?project=demo", { method: "PUT", body: "{}" }))).status).toBe(405);
  });
});

describe("matchOrigin", () => {
  it("gère les jokers de sous-domaine sans accepter le domaine nu ni un faux suffixe", () => {
    const allowed = ["https://*.recette.test"];
    expect(matchOrigin("https://a.recette.test", allowed)).toBe("exact");
    expect(matchOrigin("https://a.b.recette.test", allowed)).toBe("exact");
    expect(matchOrigin("https://x.test", ["*"])).toBe("any");
    expect(matchOrigin("https://recette.test", allowed)).toBe(false);
    expect(matchOrigin("https://evilrecette.test", allowed)).toBe(false);
    expect(matchOrigin("http://a.recette.test", allowed)).toBe(false);
  });
});

describe("sniffImage", () => {
  it("reconnaît PNG, JPEG et WebP", () => {
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(sniffImage(JPEG)).toBe("image/jpeg");
    expect(sniffImage(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniffImage(new TextEncoder().encode("GIF89a"))).toBeNull();
  });
});

describe("anti-doublon des renvois (dedupe)", () => {
  // Le widget date le rapport au clic ; un renvoi (file hors ligne) garde cette date et part plus tard.
  // Seule l'horloge (Date) est simulée : les vrais délais (findTimeoutMs) restent mesurables.
  const T0 = new Date("2026-12-21T10:00:00.000Z");
  const KEY = "K".repeat(42) + "k";
  const later = (ms: number) => vi.setSystemTime(new Date(T0.getTime() + ms));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  type Options = Partial<HandlerOptions<unknown>>;
  /** Une instance du serveur : sa propre mémoire, et son propre store sauf s'il est fourni. */
  const instance = (provider: Provider, options: Options = {}) =>
    createSnapticketHandler<unknown>({ provider, projects: { demo: { target: {} } }, locale: "fr", onError: () => {}, ...options });
  const report = () => makeReport({ createdAt: T0.toISOString() });
  const spyStore = (store: TicketStore = memoryStore()) => ({ ...store, byReport: vi.fn(store.byReport) });

  it("a. même instance : la mémoire répond avant le store et l'outil", async () => {
    const provider = memoryProvider({ baseUrl: "https://tickets.test" });
    const find = vi.spyOn(provider, "findByReport");
    const store = spyStore();
    const handler = instance(provider, { store });

    expect((await handler(multipart(report()))).status).toBe(201);
    expect(store.byReport).toHaveBeenCalledTimes(1); // premier envoi : store consulté (absent), pas l'outil (rapport frais)
    later(2 * 60_000);
    const again = await handler(multipart(report()));
    expect(again.status).toBe(200);
    expect(store.byReport).toHaveBeenCalledTimes(1);
    expect(find).not.toHaveBeenCalled();
    expect(provider.tickets).toHaveLength(1);
  });

  it("b. store partagé : une autre instance renvoie le ticket enregistré (200, mêmes champs), sans chercher ni recréer", async () => {
    const provider = memoryProvider({ baseUrl: "https://tickets.test" });
    const find = vi.spyOn(provider, "findByReport");
    const store = memoryStore();
    const a = instance(provider, { store });
    const b = instance(provider, { store });

    const created = await a(multipart(report()));
    expect(created.status).toBe(201);
    const body = await created.json();
    expect(body).toEqual({ id: "1", key: "SNAP-1", url: "https://tickets.test/tickets/1" });

    later(2 * 60_000);
    const resent = await b(multipart(report()));
    expect(resent.status).toBe(200);
    expect(await resent.json()).toEqual(body);
    expect(find).not.toHaveBeenCalled();
    expect(provider.tickets).toHaveLength(1);
  });

  it("c. stores séparés : l'autre instance retrouve le ticket dans l'outil (200) sans le donner à celui qui renvoie", async () => {
    const provider = memoryProvider({ baseUrl: "https://tickets.test" });
    const find = vi.spyOn(provider, "findByReport");
    const storeB = spyStore();
    const a = instance(provider);
    const b = instance(provider, { store: storeB });

    const body = await (await a(multipart(report()))).json();
    later(2 * 60_000);
    const resent = await b(multipart(report(), undefined, { headers: { "x-snapticket-key": KEY } }));
    expect(resent.status).toBe(200);
    expect(await resent.json()).toEqual(body);
    expect(provider.tickets).toHaveLength(1);

    // Ordre : store (absent) puis outil, avec la fenêtre de 7 jours et un signal d'abandon.
    expect(storeB.byReport.mock.invocationCallOrder[0]!).toBeLessThan(find.mock.invocationCallOrder[0]!);
    expect(find).toHaveBeenCalledTimes(1);
    const input = find.mock.calls[0]![0] as FindByReportInput<unknown>;
    expect(input).toMatchObject({ reportId: report().id, project: "demo", target: {} });
    expect(input.since!.getTime()).toBe(Date.now() - FIND_WINDOW_MS);
    expect(input.signal).toBeInstanceOf(AbortSignal);

    // Rien n'est enregistré : l'identifiant du rapport se lit dans le pied du ticket, n'importe quel lecteur
    // pourrait le renvoyer pour s'approprier le ticket (« Mes retours », valider, rouvrir, commenter).
    expect(await storeB.byReport("demo", report().id)).toBeUndefined();
    const mine = await b(new Request("https://recette.acme.test/api/snapticket?project=demo&action=mine", { headers: { "x-snapticket-key": KEY } }));
    expect((await mine.json()).tickets).toEqual([]);
    const validate = await b(
      new Request("https://recette.acme.test/api/snapticket?project=demo&action=validate", {
        method: "POST",
        headers: { "x-snapticket-key": KEY, "content-type": "application/json", origin: "https://recette.acme.test" },
        body: JSON.stringify({ ticketId: body.id }),
      }),
    );
    expect(validate.status).toBe(404);
    // Un renvoi sur une autre instance refait la recherche, et ne crée toujours rien.
    const c = instance(provider, { store: storeB });
    expect((await c(multipart(report()))).status).toBe(200);
    expect(find).toHaveBeenCalledTimes(2);
    expect(provider.tickets).toHaveLength(1);
  });

  it("c n'a lieu que pour un rapport qui ressemble à un renvoi : un envoi frais n'attend aucune recherche", async () => {
    const provider = memoryProvider();
    const find = vi.spyOn(provider, "findByReport");
    const handler = instance(provider);
    later(9_000);
    expect((await handler(multipart(report()))).status).toBe(201);
    expect(find).not.toHaveBeenCalled();

    const other = instance(provider);
    later(10_000);
    expect((await other(multipart(makeReport({ id: "22222222-2222-4222-8222-222222222222", createdAt: T0.toISOString() })))).status).toBe(201);
    expect(find).toHaveBeenCalledTimes(1);
  });

  it('dedupe "store" : jamais de recherche dans l\'outil ; "memory" : ni store ni outil', async () => {
    const provider = memoryProvider();
    const find = vi.spyOn(provider, "findByReport");
    const store = spyStore();
    await instance(provider, { store, dedupe: "store" })(multipart(report()));
    later(2 * 60_000);
    expect((await instance(provider, { store: memoryStore(), dedupe: "store" })(multipart(report()))).status).toBe(201);
    expect(find).not.toHaveBeenCalled();

    const calls = store.byReport.mock.calls.length;
    expect((await instance(provider, { store, dedupe: "memory" })(multipart(report()))).status).toBe(201);
    expect(store.byReport).toHaveBeenCalledTimes(calls);
    expect(find).not.toHaveBeenCalled();
    expect(provider.tickets).toHaveLength(3);
  });

  it("dedupe absent ou inconnu, findTimeoutMs invalide : refusés au démarrage", () => {
    const provider = memoryProvider();
    expect(() => instance(provider, { dedupe: "tout" as never })).toThrow(/dedupe/);
    expect(() => instance(provider, { findTimeoutMs: 0 })).toThrow(/findTimeoutMs/);
  });

  /** Fournisseur dont seule la recherche varie ; createTicket compte les créations. */
  function withFind(findByReport: Provider["findByReport"], options: Options = {}) {
    const createTicket = vi.fn(async () => ({ id: "9", key: "T-9" }));
    const onError = vi.fn();
    const handler = instance({ name: "outil", createTicket, findByReport }, { onError, ...options });
    return { createTicket, onError, handler };
  }

  it("c. erreur de la recherche : onError (action find), puis création (201)", async () => {
    const failure = new Error("search down");
    const { createTicket, onError, handler } = withFind(async () => {
      throw failure;
    });
    later(2 * 60_000);
    const res = await handler(multipart(report()));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: "9", key: "T-9" });
    expect(createTicket).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(failure, { project: "demo", reportId: report().id, action: "find" });
  });

  it("c. délai : au-delà de findTimeoutMs, la recherche est abandonnée (signal) et le ticket créé", async () => {
    let signal: AbortSignal | undefined;
    const { createTicket, onError, handler } = withFind(
      (input) =>
        new Promise(() => {
          signal = input.signal; // ne répond jamais, et ignore le signal : le handler tranche quand même
        }),
      { findTimeoutMs: 30 },
    );
    later(2 * 60_000);
    const started = performance.now();
    const res = await handler(multipart(report()));
    expect(res.status).toBe(201);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(signal?.aborted).toBe(true);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ name: "TimeoutError" }), expect.objectContaining({ action: "find" }));
    expect(createTicket).toHaveBeenCalledTimes(1);
  });

  it("c. réponse inattendue du fournisseur (sans identifiant) : ignorée, création", async () => {
    const { createTicket, onError, handler } = withFind(async () => ({ key: "X-1" }) as never);
    later(2 * 60_000);
    expect((await handler(multipart(report()))).status).toBe(201);
    expect(createTicket).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ action: "find" }));
  });

  it("c. ticket trouvé : 200 avec id, key et url seulement", async () => {
    const { createTicket, handler } = withFind(async () => ({ id: "7", key: "T-7", url: "https://outil.test/7", extra: "x" }) as never);
    later(2 * 60_000);
    const res = await handler(multipart(report()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "7", key: "T-7", url: "https://outil.test/7" });
    expect(createTicket).not.toHaveBeenCalled();
  });

  it("renvois simultanés sur une instance : une seule recherche et une seule création (201, puis 200)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const findByReport = vi.fn(async () => undefined);
    const createTicket = vi.fn(async () => {
      await gate;
      return { id: "1", key: "T-1" };
    });
    const handler = instance({ name: "lent", createTicket, findByReport });
    later(2 * 60_000);
    const first = handler(multipart(report()));
    const second = handler(multipart(report()));
    await new Promise((r) => setTimeout(r, 10));
    release();
    const statuses = (await Promise.all([first, second])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 201]);
    expect(findByReport).toHaveBeenCalledTimes(1);
    expect(createTicket).toHaveBeenCalledTimes(1);
  });

  it("panne du store en lecture : onError (action store), la création continue", async () => {
    const onError = vi.fn();
    const provider = memoryProvider();
    const store = { ...memoryStore(), byReport: vi.fn(async () => Promise.reject(new Error("redis down"))) };
    const handler = instance(provider, { store, onError, dedupe: "store" });
    expect((await handler(multipart(report()))).status).toBe(201);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), { project: "demo", reportId: report().id, action: "store" });
  });

  it("maybeResend : 10 s ou plus, ou date illisible", () => {
    const now = Date.parse("2026-12-21T10:00:10.000Z");
    expect(maybeResend("2026-12-21T10:00:00.000Z", now)).toBe(true);
    expect(maybeResend("2026-12-21T10:00:00.001Z", now)).toBe(false);
    expect(maybeResend("2026-12-21T10:05:00.000Z", now)).toBe(false); // horloge du navigateur en avance
    expect(maybeResend("2026-12-21T99:99", now)).toBe(true);
  });
});

describe("plusieurs captures", () => {
  const three = () => [makeCapture({ caption: "Bouton" }), makeCapture({ hasImage: false, caption: "Sans image" }), makeCapture({ kind: "page", url: "https://recette.acme.test/factures" })];

  it("images dans l'ordre des captures qui en ont une, numérotées et nommées par capture", async () => {
    const { provider, handler } = setup();
    const res = await handler(multipartFiles(makeReport({ captures: three() }), [JPEG, PNG]));
    expect(res.status).toBe(201);
    const ticket = provider.tickets[0]!;
    expect(ticket.screenshots!.map((s) => [s.type, s.capture, s.filename])).toEqual([
      ["image/jpeg", 1, "snapticket-3f8a2c1e.jpeg"],
      ["image/png", 3, "snapticket-3f8a2c1e-3.png"],
    ]);
    expect(ticket.screenshot).toBe(ticket.screenshots![0]); // compatibilité : la première image
    expect(ticket.markdown).toContain("![Capture 1](<https://tickets.test/tickets/1/screenshot>)");
    expect(ticket.markdown).toContain("![Capture 3](<https://tickets.test/tickets/1/screenshot/2>)");
    expect(ticket.markdown.split("#### Capture 2")[1]).toContain("_Sans image : retirée par le testeur, contexte gardé._");
  });

  it("captures fait foi : selection recalculée depuis la capture 1, celle envoyée est ignorée", async () => {
    const { provider, handler } = setup();
    const first = makeCapture({ kind: "area", element: undefined, area: { x: 5, y: 6, width: 70, height: 80 }, scroll: { x: 0, y: 0 } });
    expect((await handler(multipartFiles(makeReport({ captures: [first] }), [WEBP]))).status).toBe(201);
    expect(provider.tickets[0]!.report.selection).toEqual({ kind: "area", rect: { x: 5, y: 6, width: 70, height: 80 }, scroll: { x: 0, y: 0 } });
    expect(provider.tickets[0]!.screenshot?.type).toBe("image/webp");
  });

  it("le nombre de fichiers doit correspondre aux captures qui ont une image", async () => {
    const { provider, handler } = setup();
    const cases: Array<[unknown, Uint8Array[]]> = [
      [makeReport({ captures: three() }), [JPEG]], // 2 attendues, 1 reçue
      [makeReport({ captures: three() }), [JPEG, JPEG, JPEG]], // 2 attendues, 3 reçues
      [makeReport({ captures: [] }), [JPEG]], // aucune attendue
      [makeReport({ captures: [makeCapture({ hasImage: false })] }), [JPEG]],
      [makeReport(), [JPEG, JPEG]], // ancien format : une image au plus
    ];
    for (const [report, files] of cases) {
      const res = await handler(multipartFiles(report, files));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "Screenshots do not match captures" });
    }
    // JSON : aucune image possible, donc aucune capture avec image.
    const json = await handler(
      new Request("https://recette.acme.test/api/snapticket", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(makeReport({ captures: [makeCapture()] })),
      }),
    );
    expect(json.status).toBe(400);
    expect(provider.tickets).toHaveLength(0);
  });

  it("au plus maxScreenshots fichiers et captures (5 par défaut, réglable de 1 à 20)", async () => {
    const { handler } = setup();
    const six = makeReport({ captures: Array.from({ length: 6 }, () => makeCapture()) });
    const files = Array.from({ length: 6 }, () => JPEG);
    expect(await (await handler(multipartFiles(six, files))).json()).toEqual({ error: "Too many screenshots" });
    const noFiles = await handler(multipartFiles({ ...six, captures: six.captures!.map((c) => ({ ...c, hasImage: false })) }, []));
    expect(noFiles.status).toBe(400);
    expect(Object.keys((await noFiles.json()).details)).toEqual(["captures"]);

    const wide = setup({ maxScreenshots: 6 });
    expect((await wide.handler(multipartFiles(six, files))).status).toBe(201);
    expect(wide.provider.tickets[0]!.screenshots).toHaveLength(6);
    for (const bad of [0, 21, 2.5]) expect(() => setup({ maxScreenshots: bad })).toThrow(/maxScreenshots/);
  });

  it("chaque image est contrôlée : taille, puis type réel lu dans ses octets", async () => {
    const report = makeReport({ captures: [makeCapture(), makeCapture()] });
    const svg = new TextEncoder().encode("<svg onload=alert(1)>");
    expect((await setup().handler(multipartFiles(report, [JPEG, svg]))).status).toBe(400);
    const big = new Uint8Array(64);
    big.set(JPEG);
    expect((await setup({ maxScreenshotBytes: 32 }).handler(multipartFiles(report, [JPEG, big]))).status).toBe(413);
  });

  it("maxBodyBytes par défaut : 10 Mo, soit 5 captures d'environ 1,9 Mo", async () => {
    const image = (size: number) => {
      const data = new Uint8Array(size);
      data.set(JPEG);
      return data;
    };
    const report = makeReport({ captures: Array.from({ length: 5 }, () => makeCapture()) });
    const { provider, handler } = setup();
    expect((await handler(multipartFiles(report, Array.from({ length: 5 }, () => image(1_900_000))))).status).toBe(201);
    expect(provider.tickets[0]!.screenshots!.map((s) => s.data.byteLength)).toEqual(Array(5).fill(1_900_000));
    expect((await handler(multipartFiles({ ...report, id: "99999999-9999-4999-8999-999999999999" }, Array.from({ length: 5 }, () => image(2_200_000))))).status).toBe(413);
  });

  it("image refusée par l'outil : ticket créé (201), image signalée dans le ticket et dans onError", async () => {
    let uploads = 0;
    const calls: Array<{ path: string; body: unknown }> = [];
    const provider = multica({
      apiUrl: "https://api.multica.test",
      token: "mul_test",
      workspace: "acme",
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input)).pathname;
        calls.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
        if (path === "/api/upload-file") {
          return ++uploads === 2 ? new Response("quota", { status: 507 }) : Response.json({ id: `att-${uploads}`, markdown_url: `https://files/${uploads}.jpg` });
        }
        if (path === "/api/labels") return Response.json([]);
        return Response.json({ id: "iss-1", identifier: "ACME-1" }, { status: 201 });
      }) as typeof fetch,
    });
    const onError = vi.fn();
    const handler = createSnapticketHandler({ provider, projects: { demo: { target: {} } }, locale: "fr", onError });
    const res = await handler(multipartFiles(makeReport({ captures: [makeCapture(), makeCapture(), makeCapture()] }), [JPEG, JPEG, JPEG]));
    expect(res.status).toBe(201);
    const issue = calls.find((c) => c.path === "/api/issues")!.body as { description: string; attachment_ids: string[] };
    expect(issue.attachment_ids).toEqual(["att-1", "att-3"]);
    expect(issue.description.split("#### Capture 2")[1]).toContain("_Capture non jointe : Multica a refusé le fichier \\(HTTP 507\\)._");
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), { project: "demo", reportId: makeReport().id, action: "screenshot", capture: 2 });
  });
});

describe("dictée", () => {
  const dictation = { transcript: "Le total des factures est faux", lang: "fr-FR", engine: "local" as const, durationMs: 3000 };
  const BRIEF = "Remets la dictée en contexte et rédige le ticket.";

  it("dictée seule, sans capture ni fichier : 201, contexte de page gardé, libellé et consigne du projet", async () => {
    const { provider, handler } = setup({ projects: { demo: { target: {}, dictationBrief: `  ${BRIEF}  ` } } });
    const report = makeReport({ description: undefined, selection: undefined, dictation });
    const res = await handler(multipart(report));
    expect(res.status).toBe(201);
    const ticket = provider.tickets[0]!;
    expect(ticket.labels).toEqual(["dictée"]);
    expect(ticket.screenshots).toBeUndefined();
    expect(ticket.markdown.startsWith(`### Consigne pour l'agent\n\n${BRIEF}\n\n_Consigne de l'équipe`)).toBe(true);
    expect(ticket.markdown).toContain("> Le total des factures est faux");
    expect(ticket.markdown).not.toMatch(/^### (Capture|Cible)/m);
    expect(ticket.markdown).toContain("### Navigateur");

    // captures vide : pareil.
    const empty = await handler(multipart(makeReport({ id: "11111111-1111-4111-8111-111111111111", captures: [], dictation })));
    expect(empty.status).toBe(201);
  });

  it("sans dictée : ni consigne ni libellé, même si le projet en définit", async () => {
    const { provider, handler } = setup({ projects: { demo: { target: {}, dictationBrief: BRIEF, dictationLabel: "vocal" } } });
    expect((await handler(multipart(makeReport()))).status).toBe(201);
    expect(provider.tickets[0]!.labels).toBeUndefined();
    expect(provider.tickets[0]!.markdown.startsWith("> Retour de recette")).toBe(true);
  });

  it("libellé : « dictation » en anglais, personnalisé, ou désactivé par projet", async () => {
    const projects = { a: { target: {} }, b: { target: {}, dictationLabel: " vocal " }, c: { target: {}, dictationLabel: false as const } };
    const { provider, handler } = setup({ locale: "en", projects });
    for (const [i, project] of ["a", "b", "c"].entries()) {
      const id = `${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}-1111-4111-8111-111111111111`;
      expect((await handler(multipart(makeReport({ id, project, dictation })))).status).toBe(201);
    }
    expect(provider.tickets.map((t) => t.labels)).toEqual([["dictation"], ["vocal"], undefined]);
  });

  it("options de dictée invalides : refusées au démarrage", () => {
    for (const project of [{ dictationBrief: "  " }, { dictationBrief: "x".repeat(4001) }, { dictationLabel: "" }, { dictationLabel: 3 }]) {
      expect(() => setup({ projects: { demo: { target: {}, ...(project as object) } } })).toThrow(/projects\.demo\.dictation/);
    }
  });

  it("un repère vers une capture inexistante : 400", async () => {
    const { handler } = setup();
    const report = makeReport({ captures: [makeCapture()], dictation: { ...dictation, segments: [{ atMs: 0, text: "là", capture: 1 }] } });
    const res = await handler(multipartFiles(report, [JPEG]));
    expect(res.status).toBe(400);
    expect(Object.keys((await res.json()).details)).toEqual(["dictation"]);
  });
});

describe("indice de renvoi (X-Snapticket-Attempt)", () => {
  const T0 = new Date("2026-12-21T10:00:00.000Z");
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sendAttempt : entier de 1 à 50, toute autre valeur ignorée", () => {
    expect(sendAttempt("1")).toBe(1);
    expect(sendAttempt("2")).toBe(2);
    expect(sendAttempt(" 50 ")).toBe(50);
    for (const bad of [null, "", "0", "51", "99", "-1", "2.5", "2e1", "deux", "1,2", "007"]) expect(sendAttempt(bad)).toBeUndefined();
  });

  it("à 2 ou plus, un rapport récent est cherché dans l'outil ; à 1 ou invalide, non", async () => {
    const findByReport = vi.fn(async () => undefined);
    const createTicket = vi.fn(async () => ({ id: "9" }));
    const handler = createSnapticketHandler({ provider: { name: "outil", createTicket, findByReport }, projects: { demo: { target: {} } }, onError: () => {} });
    const send = (n: number, attempt?: string) =>
      handler(
        multipart(makeReport({ id: `${n}${n}${n}${n}${n}${n}${n}${n}-1111-4111-8111-111111111111`, createdAt: T0.toISOString() }), undefined, {
          ...(attempt !== undefined && { headers: { "x-snapticket-attempt": attempt } }),
        }),
      );
    for (const [n, attempt] of [[1, undefined], [2, "1"], [3, "abc"], [4, "51"]] as const) {
      expect((await send(n, attempt)).status).toBe(201);
    }
    expect(findByReport).not.toHaveBeenCalled();
    expect((await send(5, "2")).status).toBe(201);
    expect(findByReport).toHaveBeenCalledTimes(1);
    expect((await send(6, "50")).status).toBe(201);
    expect(findByReport).toHaveBeenCalledTimes(2);
  });

  it("ticket retrouvé grâce à l'indice : 200 sans création", async () => {
    const createTicket = vi.fn(async () => ({ id: "9" }));
    const handler = createSnapticketHandler({
      provider: { name: "outil", createTicket, findByReport: async () => ({ id: "7", key: "T-7" }) },
      projects: { demo: { target: {} } },
    });
    const res = await handler(multipart(makeReport({ createdAt: T0.toISOString() }), undefined, { headers: { "x-snapticket-attempt": "3" } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: "7", key: "T-7" });
    expect(createTicket).not.toHaveBeenCalled();
  });

  it("autorisé au préflight CORS", async () => {
    const { handler } = setup();
    const preflight = await handler(
      new Request("https://hub.test/v1/reports?project=hub", {
        method: "OPTIONS",
        headers: { origin: "https://app.acme.test", "access-control-request-headers": "content-type, x-snapticket-key, x-snapticket-attempt" },
      }),
    );
    expect(preflight.headers.get("access-control-allow-headers")!.split(", ")).toContain("x-snapticket-attempt");
  });
});
