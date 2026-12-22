import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRelay, memoryProvider, type Provider } from "@snapticket/server";
import { createHub } from "./app";
import { loadConfig } from "./config";
import { isInternalAddress, publicOrigin } from "./internal";
import { createHubServer } from "./server";

const ORIGIN = "https://recette.example.com";
const PUBLIC = "203.0.113.9";
const load = (extra: object = {}, vars: Record<string, string> = {}) =>
  loadConfig({ ...vars, SNAPTICKET_CONFIG_JSON: JSON.stringify({ provider: "memory", projects: { app: { origins: [ORIGIN] } }, ...extra }) });

const report = {
  version: 1,
  id: "3f8a2c1e-7b4d-4e2a-9c1f-0a1b2c3d4e5f",
  project: "app",
  type: "bug",
  title: "Export vide",
  page: { url: `${ORIGIN}/export`, title: "Export" },
  environment: {
    viewport: { width: 1, height: 1 },
    screen: { width: 1, height: 1 },
    devicePixelRatio: 1,
    userAgent: "test",
    language: "fr",
    timezone: "Europe/Paris",
    colorScheme: "light",
  },
  createdAt: "2026-12-21T10:00:00.000Z",
};

let server: Server | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function start(config = load(), provider?: Provider<unknown>) {
  server = createHubServer(createHub(config, provider), config);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe("réseau interne", () => {
  it("reconnaît les adresses privées, locales et de VPN, et rien d'autre", () => {
    for (const ip of ["127.0.0.1", "::1", "10.2.3.4", "172.16.0.1", "172.31.255.1", "192.168.1.9", "100.64.0.7", "::ffff:10.0.0.1", "fd12::1", "fe80::1%en0", "10.0.0.1:4711", '"[fd12::1]:80"']) {
      expect(isInternalAddress(ip), ip).toBe(true);
    }
    for (const ip of [PUBLIC, "172.32.0.1", "172.15.0.1", "100.128.0.1", "11.0.0.1", "2001:db8::1", "::ffff:203.0.113.9", "[2001:db8::1]:443", "unknown", "", "10.0.0", "0x7f000001"]) {
      expect(isInternalAddress(ip), ip).toBe(false);
    }
  });

  it("refuse une adresse publique, directe ou notée par un proxy, où qu'elle soit dans la chaîne", () => {
    const peer = "10.0.0.2";
    expect(publicOrigin(PUBLIC, {})).toMatch(/adresse publique/);
    expect(publicOrigin(undefined, {})).not.toBeNull();
    for (const headers of [
      { "x-forwarded-for": PUBLIC },
      { "x-forwarded-for": `10.0.0.9, ${PUBLIC}` },
      { "x-forwarded-for": `${PUBLIC}, 10.0.0.9` },
      { "x-forwarded-for": "unknown" },
      { "x-real-ip": PUBLIC },
      { "cf-connecting-ip": "2001:db8::1" },
      { forwarded: `for=10.0.0.9, For="${PUBLIC}:4711";proto=https` },
    ]) {
      expect(publicOrigin(peer, headers), JSON.stringify(headers)).toMatch(/visiteur public/);
    }
    expect(publicOrigin(peer, { "x-forwarded-for": "192.168.1.4, 10.0.0.9", forwarded: "for=192.168.1.4;proto=https" })).toBeNull();
    expect(publicOrigin("::ffff:127.0.0.1", {})).toBeNull();
  });

  it("toutes les routes répondent en interne et refusent un visiteur d'Internet, averti une seule fois", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const url = await start();
    for (const path of ["/health", "/snapticket.js", "/snapticket.schema.json", "/tickets"]) {
      expect((await fetch(url + path)).status, path).toBe(200);
      const refused = await fetch(url + path, { headers: { "x-forwarded-for": PUBLIC } });
      expect(refused.status, path).toBe(403);
      expect(await refused.json()).toEqual({ error: "This hub only answers its internal network" });
    }
    const post = await fetch(`${url}/v1/reports?project=app`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": PUBLIC },
      body: JSON.stringify(report),
    });
    expect(post.status).toBe(403);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).not.toContain(PUBLIC);
  });

  it("trustProxy et ipHeader n'ouvrent pas le hub", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const url = await start(load({ trustProxy: true, ipHeader: "cf-connecting-ip" }));
    expect((await fetch(`${url}/health`, { headers: { "cf-connecting-ip": PUBLIC } })).status).toBe(403);
    expect((await fetch(`${url}/health`, { headers: { "x-forwarded-for": PUBLIC } })).status).toBe(403);
  });

  it("refuse de démarrer sur une adresse publique", () => {
    expect(() => load({}, { HOST: PUBLIC })).toThrow(/adresse publique/);
    for (const HOST of ["0.0.0.0", "::", "127.0.0.1", "10.0.0.4", "localhost"]) expect(() => load({}, { HOST })).not.toThrow();
  });
});

describe("par le back de l'app", () => {
  it("derrière un proxy générique, l'en-tête du relais écrit par le navigateur ne remet pas la limite à zéro", async () => {
    const url = await start(load({ trustProxy: true, rateLimit: { max: 1, windowMs: 60_000 } }), memoryProvider() as unknown as Provider<unknown>);
    const send = (n: number) =>
      fetch(`${url}/v1/reports?project=app`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: ORIGIN, "x-forwarded-for": "10.0.0.9", "x-snapticket-client-ip": `198.51.100.${n}` },
        body: JSON.stringify({ ...report, id: `3f8a2c1e-7b4d-4e2a-9c1f-0a1b2c3d4e6${n}` }),
      });
    expect((await send(1)).status).toBe(201);
    expect((await send(2)).status).toBe(429);
  });

  it("un testeur sur Internet passe par le relais : script, retour, et un débit compté par testeur", async () => {
    const hub = await start(load({ trustProxy: true, rateLimit: { max: 1, windowMs: 60_000 } }), memoryProvider() as unknown as Provider<unknown>);
    let ip = PUBLIC;
    const relay = createRelay({
      target: `${hub}/v1/reports`,
      authorize: (request) => request.headers.get("cookie") === "session=ok",
      clientIp: () => ip,
    });
    const send = (id: string, cookie = "session=ok") =>
      relay(
        new Request(`${ORIGIN}/snapticket/v1/reports?project=app`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: ORIGIN, cookie, "x-forwarded-for": PUBLIC },
          body: JSON.stringify({ ...report, id }),
        }),
      );

    const script = await relay(new Request(`${ORIGIN}/snapticket/snapticket.js`));
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toMatch(/javascript/);
    const cached = await relay(new Request(`${ORIGIN}/snapticket/snapticket.js`, { headers: { "if-none-match": script.headers.get("etag")! } }));
    expect(cached.status).toBe(304);

    expect((await send("3f8a2c1e-7b4d-4e2a-9c1f-0a1b2c3d4e50", "")).status).toBe(401);
    expect((await send("3f8a2c1e-7b4d-4e2a-9c1f-0a1b2c3d4e51")).status).toBe(201);
    expect((await send("3f8a2c1e-7b4d-4e2a-9c1f-0a1b2c3d4e52")).status).toBe(429);
    ip = "198.51.100.7"; // un autre testeur n'est pas bloqué par le premier
    expect((await send("3f8a2c1e-7b4d-4e2a-9c1f-0a1b2c3d4e53")).status).toBe(201);
  });
});
