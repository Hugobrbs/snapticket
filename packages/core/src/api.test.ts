import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  actionUrl,
  addComment,
  ApiError,
  findSimilar,
  generateKey,
  isUnsupported,
  listMine,
  reopenTicket,
  testerKey,
  type ApiContext,
} from "./api";
import { header, jsonBody } from "./test-utils";

const ctx = (headers?: HeadersInit): ApiContext => ({
  endpoint: "/api/snapticket",
  project: "demo",
  headers: async () => headers,
  credentials: "include",
});

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("clé du testeur", () => {
  it("32 octets aléatoires en base64url (43 caractères)", () => {
    const spy = vi.spyOn(crypto, "getRandomValues");
    const key = generateKey()!;
    expect(spy).toHaveBeenCalledWith(expect.any(Uint8Array));
    expect((spy.mock.calls[0]![0] as Uint8Array).length).toBe(32);
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateKey()).not.toBe(key);
  });

  it("gardée dans localStorage (snapticket:key) et réutilisée ; une valeur invalide est remplacée", () => {
    const key = testerKey()!;
    expect(localStorage.getItem("snapticket:key")).toBe(key);
    expect(testerKey()).toBe(key);
    localStorage.setItem("snapticket:key", "<script>");
    const replaced = testerKey()!;
    expect(replaced).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(localStorage.getItem("snapticket:key")).toBe(replaced);
  });

  it("sans stockage, une clé de session stable", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("refusé");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("refusé");
    });
    const key = testerKey();
    expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(testerKey()).toBe(key);
  });
});

describe("actions", () => {
  it("passent par l'endpoint du widget avec ?project= et &action=", () => {
    expect(actionUrl("/api/snapticket", "demo", "mine")).toBe(`${location.origin}/api/snapticket?project=demo&action=mine`);
    expect(actionUrl("https://hub.test/v1?x=1", "a b", "similar")).toBe("https://hub.test/v1?x=1&project=a+b&action=similar");
  });

  it("mêmes en-têtes et credentials que l'envoi, clé du testeur pour mine / comment / validate / reopen", async () => {
    const fetchMock = vi.fn(async () => Response.json({ tickets: [], matches: [], ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await listMine(ctx({ Authorization: "Bearer t" }));
    await findSimilar(ctx({ Authorization: "Bearer t" }), { type: "bug", page: { url: "https://app.test/" } });
    await reopenTicket(ctx(), "42", "  toujours cassé  ");
    const [mine, similar, reopen] = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(mine![1]).toMatchObject({ method: "GET", credentials: "include" });
    expect(header(mine![1], "authorization")).toBe("Bearer t");
    expect(header(mine![1], "x-snapticket-key")).toBe(localStorage.getItem("snapticket:key"));
    expect(similar![1].method).toBe("POST");
    expect(header(similar![1], "content-type")).toBe("application/json");
    expect(header(similar![1], "x-snapticket-key")).toBeNull(); // pas utile pour chercher des doublons
    expect(jsonBody(reopen![1])).toEqual({ ticketId: "42", message: "toujours cassé" });
  });

  it("revalide les réponses : statut inconnu, liens non http, entrées invalides", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          tickets: [
            { id: "1", key: "APP-1", title: "  Export\ncassé ", status: "to_validate", url: "https://t.test/1", type: "bug", statusLabel: "In review", createdAt: "2026-12-01T10:00:00Z" },
            { id: "2", title: "Lien piégé", status: "hacked", url: "javascript:alert(1)" },
            { id: 3, title: "id numérique" },
            { id: "4" },
          ],
        }),
      ),
    );
    const tickets = await listMine(ctx());
    expect(tickets).toHaveLength(2);
    expect(tickets[0]).toMatchObject({ id: "1", key: "APP-1", title: "Export cassé", status: "to_validate", url: "https://t.test/1", statusLabel: "In review" });
    expect(tickets[1]).toMatchObject({ id: "2", status: "unknown" });
    expect(tickets[1]!.url).toBeUndefined();
  });

  it("404, 405 et 501 : action inconnue du serveur ; autre forme de réponse : erreur", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "inconnue" }, { status: 501 })));
    const error = await listMine(ctx()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(isUnsupported(error)).toBe(true);
    expect(isUnsupported(new ApiError("x", 500))).toBe(false);

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ nope: true })));
    await expect(findSimilar(ctx(), { type: "bug", page: { url: "https://app.test/" } })).rejects.toBeInstanceOf(ApiError);
  });

  it("comment : renvoie l'URL du ticket seulement si elle est http(s)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: true, url: "data:text/html,x" }, { status: 201 })));
    expect(await addComment(ctx(), { ticketId: "1", message: "m" })).toEqual({});
  });
});
