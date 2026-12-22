import { describe, expect, it, vi } from "vitest";
import { JPEG, makeCapture, makeReport, multipartFiles, PNG } from "./fixtures";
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
      authorize: () => true,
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

  it("lecture sans Origin : l'adresse publique de l'app, même derrière un proxy TLS", async () => {
    const origins: Array<string | null> = [];
    const relay = (origin?: string) =>
      createRelay({
        authorize: () => true,
        target: "http://hub.test/v1/reports",
        origin,
        fetch: async (_input, init) => {
          origins.push(new Headers(init?.headers).get("origin"));
          return Response.json({});
        },
      });
    const read = (referer?: string) => new Request("http://localhost:3000/snapticket/v1/reports?action=limits", { headers: referer ? { referer } : {} });
    await relay("https://app.test/")(read());
    await relay()(read("https://app.test/commandes?x=1"));
    await relay()(read());
    expect(origins).toEqual(["https://app.test", "https://app.test", "http://localhost:3000"]);
  });

  it("transmet l'IP établie par l'adaptateur, jamais un X-Forwarded-For du client, et le projet annoncé", async () => {
    let seen: { ip: string | null; forwarded: string | null; url: string } | undefined;
    const relay = createRelay({
      authorize: () => true,
      target: "https://hub.test/v1/reports",
      headers: { "CF-Access-Client-Id": "id" },
      fetch: async (input, init) => {
        const headers = new Headers(init?.headers);
        seen = { ip: headers.get("x-snapticket-client-ip"), forwarded: headers.get("x-forwarded-for"), url: String(input) };
        return Response.json({ id: "1" }, { status: 201 });
      },
    });
    const req = new Request("https://app.test/api/snapticket?project=demo", {
      method: "POST",
      body: "{}",
      headers: { "content-type": "application/json", "x-forwarded-for": "6.6.6.6", "x-snapticket-client-ip": "6.6.6.6" },
    });
    const res = await relay(attachClientIp(req, "198.51.100.7"));
    expect(res.status).toBe(201);
    expect(seen).toEqual({ ip: "198.51.100.7", forwarded: null, url: "https://hub.test/v1/reports?project=demo" });
  });

  it("transmet l'action, la clé du testeur, et « Mes retours » en GET", async () => {
    const seen: Array<{ method: string; url: string; key: string | null; origin: string | null; body: unknown }> = [];
    const relay = createRelay({
      authorize: () => true,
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

  it("authorize : obligatoire, et rien n'atteint le hub sans lui", async () => {
    // @ts-expect-error authorize manque
    expect(() => createRelay({ target: "https://hub.test/v1/reports" })).toThrow(/authorize/);
    const doFetch = vi.fn(async () => Response.json({}));
    const relay = createRelay({ target: "https://hub.test/v1/reports", authorize: async (req) => req.headers.has("cookie"), fetch: doFetch });
    const post = (headers = {}) => relay(new Request("https://app.test/snapticket/v1/reports?project=demo", { method: "POST", body: "{}", headers }));
    expect((await post()).status).toBe(401);
    expect((await relay(new Request("https://app.test/snapticket/v1/reports?project=demo&action=mine"))).status).toBe(401);
    expect(doFetch).not.toHaveBeenCalled();
    expect((await post({ cookie: "session=1" })).status).toBe(200);
  });

  it("transmet la dictée : moteur du hub en GET, langue du passage, attente demandée", async () => {
    const seen: Array<[string | undefined, string, string | null]> = [];
    const relay = createRelay({
      target: "http://hub.test/v1/reports",
      authorize: () => true,
      fetch: async (input, init) => {
        seen.push([init?.method, String(input), new Headers(init?.headers).get("x-snapticket-lang")]);
        return Response.json({ error: "Busy" }, { status: 503, headers: { "retry-after": "2" } });
      },
    });
    await relay(new Request("https://app.test/snapticket/v1/reports?project=demo&action=voice"));
    const url = "https://app.test/snapticket/v1/reports?project=demo&action=transcribe";
    const busy = await relay(new Request(url, { method: "POST", body: "RIFF", headers: { "content-type": "audio/wav", "x-snapticket-lang": "fr-FR" } }));
    expect(busy.headers.get("retry-after")).toBe("2");
    expect(seen).toEqual([
      ["GET", "http://hub.test/v1/reports?project=demo&action=voice", null],
      ["POST", "http://hub.test/v1/reports?project=demo&action=transcribe", "fr-FR"],
    ]);
  });

  it("refuse un GET qui n'est pas « Mes retours »", async () => {
    const relay = createRelay({ authorize: () => true, target: "https://hub.test/v1/reports", fetch: async () => new Response("{}") });
    expect((await relay(new Request("https://app.test/api/snapticket?project=demo"))).status).toBe(405);
    expect((await relay(new Request("https://app.test/api/snapticket?action=similar"))).status).toBe(405);
  });
});

describe("createRelay : plusieurs captures et renvoi", () => {
  it("transmet plusieurs parts screenshot telles quelles, dans l'ordre, et le numéro d'essai", async () => {
    let seen: { attempt: string | null; type: string | null; files: Array<[string, number]>; report: unknown } | undefined;
    expect(JPEG.byteLength).not.toBe(PNG.byteLength); // l'ordre se lit aux tailles
    const relay = createRelay({
      authorize: () => true,
      target: "https://hub.test/v1/reports",
      fetch: async (input, init) => {
        // Relu comme le ferait le hub : le corps relayé reste un multipart valide.
        const form = await new Request(String(input), { method: "POST", body: init!.body, headers: init!.headers, duplex: "half" } as RequestInit).formData();
        const headers = new Headers(init?.headers);
        seen = {
          attempt: headers.get("x-snapticket-attempt"),
          type: headers.get("content-type")?.split(";")[0] ?? null,
          files: form.getAll("screenshot").map((file) => [(file as File).name, (file as File).size]),
          report: JSON.parse(await (form.get("report") as File).text()),
        };
        return Response.json({ id: "1" }, { status: 201 });
      },
    });
    const report = makeReport({ captures: [makeCapture(), makeCapture({ hasImage: false }), makeCapture()] });
    const request = multipartFiles(report, [JPEG, PNG], { headers: { "x-snapticket-attempt": "2" } });
    expect((await relay(request)).status).toBe(201);
    expect(seen).toEqual({
      attempt: "2",
      type: "multipart/form-data",
      files: [
        ["s1.jpg", JPEG.byteLength],
        ["s2.jpg", PNG.byteLength],
      ],
      report,
    });
  });

  it("10 Mo par défaut : 5 captures d'environ 1,9 Mo passent, au-delà 413 sans appel au hub", async () => {
    let calls = 0;
    const relay = createRelay({
      authorize: () => true,
      target: "https://hub.test/v1/reports",
      fetch: async () => {
        calls++;
        return Response.json({ id: "1" }, { status: 201 });
      },
    });
    const send = (size: number) =>
      relay(new Request("https://app.test/api/snapticket", { method: "POST", body: chunked(size), duplex: "half" } as RequestInit));
    expect((await send(9_900_000)).status).toBe(201);
    expect((await send(10 * 1024 * 1024 + 1)).status).toBe(413);
    expect(calls).toBe(1);
  });
});
