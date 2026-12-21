import { describe, expect, it, vi } from "vitest";
import type { SnapReport } from "@snapticket/core";
import { JPEG, makeReport, multipart } from "./fixtures";
import { createSnapticketHandler, matchOrigin, sniffImage } from "./handler";
import { attachClientIp, ipFromHeader, ipKey } from "./http";
import { memoryProvider } from "./providers/memory";
import type { Report } from "./schema";
import type { Provider } from "./types";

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
