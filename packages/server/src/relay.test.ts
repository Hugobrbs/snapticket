import { describe, expect, it } from "vitest";
import { attachClientIp } from "./http";
import { createRelay } from "./relay";

function chunked(size: number) {
  let sent = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= size) return controller.close();
      const chunk = new Uint8Array(Math.min(64 * 1024, size - sent));
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
}

describe("createRelay", () => {
  it("borne le corps même sans Content-Length (envoi par morceaux)", async () => {
    let called = false;
    const relay = createRelay({
      target: "https://hub.test/v1/reports",
      maxBodyBytes: 1000,
      fetch: async () => {
        called = true;
        return new Response("{}");
      },
    });
    const req = new Request("https://app.test/api/snapticket", {
      method: "POST",
      body: chunked(10_000),
      duplex: "half",
    } as RequestInit);
    expect((await relay(req)).status).toBe(413);
    expect(called).toBe(false);
  });

  it("transmet l'IP établie par l'adaptateur, jamais un X-Forwarded-For du client, et le projet annoncé", async () => {
    let seen: { ip: string | null; url: string } | undefined;
    const relay = createRelay({
      target: "https://hub.test/v1/reports",
      headers: { "CF-Access-Client-Id": "id" },
      fetch: async (input, init) => {
        seen = { ip: new Headers(init?.headers).get("x-forwarded-for"), url: String(input) };
        return Response.json({ id: "1" }, { status: 201 });
      },
    });
    const req = new Request("https://app.test/api/snapticket?project=demo", {
      method: "POST",
      body: "{}",
      headers: { "content-type": "application/json", "x-forwarded-for": "6.6.6.6" },
    });
    const res = await relay(attachClientIp(req, "198.51.100.7"));
    expect(res.status).toBe(201);
    expect(seen).toEqual({ ip: "198.51.100.7", url: "https://hub.test/v1/reports?project=demo" });
  });

  it("transmet l'action, la clé du testeur, et « Mes retours » en GET", async () => {
    const seen: Array<{ method: string; url: string; key: string | null; origin: string | null; body: unknown }> = [];
    const relay = createRelay({
      target: "https://hub.test/v1/reports",
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        seen.push({
          method: init?.method ?? "GET",
          url: String(input),
          key: headers.get("x-snapticket-key"),
          origin: headers.get("origin"),
          body: init?.body,
        });
        return Response.json({ tickets: [] });
      },
    });
    const key = "k".repeat(43);
    const get = await relay(new Request("https://app.test/api/snapticket?project=demo&action=mine", { headers: { "x-snapticket-key": key } }));
    expect(get.status).toBe(200);
    expect(seen[0]).toEqual({
      method: "GET",
      url: "https://hub.test/v1/reports?project=demo&action=mine",
      key,
      origin: "https://app.test", // GET de même origine : sans Origin, le relais donne la sienne
      body: undefined,
    });

    await relay(
      new Request("https://app.test/api/snapticket?project=demo&action=validate", {
        method: "POST",
        body: '{"ticketId":"1"}',
        headers: { "content-type": "application/json", "x-snapticket-key": key, origin: "https://app.test" },
      }),
    );
    expect(seen[1]).toMatchObject({ method: "POST", url: "https://hub.test/v1/reports?project=demo&action=validate", key });
  });

  it("refuse un GET qui n'est pas « Mes retours »", async () => {
    const relay = createRelay({ target: "https://hub.test/v1/reports", fetch: async () => new Response("{}") });
    expect((await relay(new Request("https://app.test/api/snapticket?project=demo"))).status).toBe(405);
    expect((await relay(new Request("https://app.test/api/snapticket?action=similar"))).status).toBe(405);
  });
});
