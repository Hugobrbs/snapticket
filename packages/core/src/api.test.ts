import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  actionUrl,
  ApiError,
  readLimit,
  searchTickets,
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
    expect(actionUrl("https://hub.test/v1?x=1", "a b", "search")).toBe("https://hub.test/v1?x=1&project=a+b&action=search");
  });

  it("mêmes en-têtes et credentials que l'envoi, clé du testeur pour mine / validate / reopen", async () => {
    const fetchMock = vi.fn(async () => Response.json({ tickets: [], matches: [], ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await listMine(ctx({ Authorization: "Bearer t" }));
    await searchTickets(ctx({ Authorization: "Bearer t" }), " 78 ", { projectId: "p" });
    await reopenTicket(ctx(), "42", "  toujours cassé  ");
    const [mine, search, reopen] = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
    expect(mine![1]).toMatchObject({ method: "GET", credentials: "include" });
    expect(header(mine![1], "authorization")).toBe("Bearer t");
    expect(header(mine![1], "x-snapticket-key")).toBe(localStorage.getItem("snapticket:key"));
    expect(search![1].method).toBe("POST");
    expect(header(search![1], "content-type")).toBe("application/json");
    expect(header(search![1], "x-snapticket-key")).toBeNull(); // pas utile pour chercher
    expect(jsonBody(search![1])).toEqual({ query: "78", target: { projectId: "p" } });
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
    await expect(searchTickets(ctx(), "x", undefined)).rejects.toBeInstanceOf(ApiError);
  });

  it("limits : ce qui reste d'envois, ou rien si le serveur ne limite pas ; 429 : temps à attendre", async () => {
    const answer = (body: unknown, status = 200) => vi.stubGlobal("fetch", vi.fn(async () => Response.json(body, { status })));
    answer({ reports: { max: 30, remaining: 4, windowMs: 600_000, resetInMs: 1000 } });
    expect(await readLimit(ctx())).toMatchObject({ remaining: 4 });
    for (const body of [{ reports: null }, { reports: { max: "30" } }, {}]) {
      answer(body);
      expect(await readLimit(ctx())).toBeNull();
    }
    answer({ error: "Too many", retryInMs: 5000 }, 429);
    expect(await listMine(ctx()).catch((e: ApiError) => [e.status, e.retryInMs])).toEqual([429, 5000]);
    answer({ error: "Too many", retryInMs: "demain" }, 429);
    expect(await listMine(ctx()).catch((e: ApiError) => e.retryInMs)).toBeUndefined();
  });
});
