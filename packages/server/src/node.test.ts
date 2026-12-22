import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { attachedClientIp } from "./http";
import { toNodeListener, type NodeListenerOptions } from "./node";

let server: Server | undefined;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

/** Démarre un serveur qui renvoie l'IP vue par le handler et les en-têtes transmis. */
async function start(options: NodeListenerOptions) {
  server = createServer(
    toNodeListener(
      async (request) =>
        Response.json({ ip: attachedClientIp(request), xff: request.headers.get("x-forwarded-for"), url: request.url }),
      options,
    ),
  );
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe("toNodeListener", () => {
  it("sans proxy de confiance : IP de la socket, en-têtes X-Forwarded-* ignorés", async () => {
    const url = await start({});
    const res = await fetch(`${url}/x`, { headers: { "x-forwarded-for": "6.6.6.6", "x-forwarded-proto": "https" } });
    const body = await res.json();
    expect(body.ip).toBe("127.0.0.1");
    expect(body.xff).toBeNull();
    expect(body.url).toMatch(/^http:\/\//);
  });

  it("trustProxy : l'entrée ajoutée par notre proxy (la plus à droite), pas celle écrite par le client", async () => {
    const url = await start({ trustProxy: true });
    const res = await fetch(`${url}/x`, { headers: { "x-forwarded-for": "6.6.6.6, 198.51.100.7" } });
    expect((await res.json()).ip).toBe("198.51.100.7");
  });

  it("trustProxy: 2 : deux proxys de confiance (CDN puis load balancer)", async () => {
    const url = await start({ trustProxy: 2 });
    const res = await fetch(`${url}/x`, { headers: { "x-forwarded-for": "6.6.6.6, 198.51.100.7, 10.0.0.2" } });
    expect((await res.json()).ip).toBe("198.51.100.7");
  });

  it("ipHeader : en-tête posé par la plateforme", async () => {
    const url = await start({ ipHeader: "cf-connecting-ip" });
    const res = await fetch(`${url}/x`, { headers: { "cf-connecting-ip": "198.51.100.8" } });
    expect((await res.json()).ip).toBe("198.51.100.8");
  });

  it("ipHeader : une valeur qui n'est pas une adresse est ignorée", async () => {
    const url = await start({ ipHeader: "x-snapticket-client-ip" });
    const res = await fetch(`${url}/x`, { headers: { "x-snapticket-client-ip": "n-importe-quoi-1" } });
    expect((await res.json()).ip).toBe("127.0.0.1");
  });

  it("un client ne peut pas poser l'IP attachée par un en-tête", async () => {
    const url = await start({});
    const res = await fetch(`${url}/x`, { headers: { "snapticket.clientIp": "6.6.6.6" } });
    expect((await res.json()).ip).toBe("127.0.0.1");
  });
});
