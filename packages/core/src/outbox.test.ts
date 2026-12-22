import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./capture", async () => {
  const { fakeScreenshot } = await import("./test-utils");
  return { captureViewport: vi.fn(async () => fakeScreenshot()), preloadCapture: vi.fn() };
});

import { init } from "./index";
import {
  enqueue,
  flush,
  idbOutbox,
  imagesOf,
  isRetryable,
  OUTBOX,
  retryDelay,
  startOutbox,
  type OutboxItem,
  type OutboxStore,
} from "./outbox";
import { SubmitError } from "./submit";
import { $, callsTo, fakeIndexedDB, flush as tick, header, reportOf, routed, shadow, submitForm, type, wait } from "./test-utils";
import type { SnapReport, SnapticketInstance } from "./types";

const DAY = 24 * 60 * 60 * 1000;

function memoryStore(initial: OutboxItem[] = []): OutboxStore & { data: Map<string, OutboxItem> } {
  const data = new Map(initial.map((item) => [item.id, item]));
  return {
    data,
    all: async () => [...data.values()],
    put: async (item) => void data.set(item.id, item),
    delete: async (id) => void data.delete(id),
  };
}

const report = (id: string) => ({ id, version: 1, project: "demo" }) as unknown as SnapReport;
const item = (id: string, extra: Partial<OutboxItem> = {}): OutboxItem => ({
  id,
  endpoint: "/api",
  project: "demo",
  report: report(id),
  queuedAt: 0,
  attempts: 1,
  nextAt: 0,
  ...extra,
});

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("file : règles", () => {
  it("met en file les échecs passagers seulement : réseau, délai, 429, 502, 503, 504", () => {
    expect(isRetryable(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryable(new DOMException("Timeout", "TimeoutError"))).toBe(true);
    for (const status of [429, 502, 503, 504]) expect(isRetryable(new SubmitError("x", status))).toBe(true);
    for (const status of [400, 401, 403, 413, 500]) expect(isRetryable(new SubmitError("x", status))).toBe(false);
    expect(isRetryable(new DOMException("Aborted", "AbortError"))).toBe(false);
  });

  it("recul exponentiel : 1 min, 2, 4… plafonné à 1 h", () => {
    expect([1, 2, 3, 4].map(retryDelay)).toEqual([60_000, 120_000, 240_000, 480_000]);
    expect(retryDelay(20)).toBe(OUTBOX.maxRetryMs);
  });

  it("20 éléments au plus (les plus anciens partent), 7 jours au plus, le même id remplace l'ancien", async () => {
    const now = 10 * DAY;
    const store = memoryStore([
      item("expiré", { queuedAt: now - 8 * DAY }),
      ...Array.from({ length: 20 }, (_, i) => item(`r${i}`, { queuedAt: now - DAY + i })),
    ]);
    await enqueue(store, item("r5", { queuedAt: now, attempts: 3 }), now); // même id : pas de place en plus
    expect(store.data.size).toBe(20);
    expect(store.data.has("expiré")).toBe(false);
    expect(store.data.get("r5")!.attempts).toBe(3);

    await enqueue(store, item("nouveau", { queuedAt: now + 1 }), now + 1);
    expect(store.data.size).toBe(20);
    expect(store.data.has("r0")).toBe(false); // le plus ancien
    expect(store.data.has("nouveau")).toBe(true);
  });

  it("renvoie les éléments dus, du plus ancien au plus récent, avec le même rapport (idempotent)", async () => {
    const store = memoryStore([item("b", { queuedAt: 2 }), item("a", { queuedAt: 1 }), item("plus-tard", { queuedAt: 3, nextAt: 5000 })]);
    const send = vi.fn(async (entry: OutboxItem) => ({ id: `T-${entry.id}` }));
    const outcome = await flush(store, { endpoint: "/api", project: "demo", now: 1000, send });
    expect(send.mock.calls.map(([entry]) => entry.report.id)).toEqual(["a", "b"]);
    expect(outcome.sent.map((s) => s.result.id)).toEqual(["T-a", "T-b"]);
    expect(outcome.remaining).toBe(1);
    expect([...store.data.keys()]).toEqual(["plus-tard"]);

    // Retour du réseau : tout repart, même ce qui n'était pas encore dû.
    await flush(store, { endpoint: "/api", project: "demo", now: 1000, force: true, send });
    expect(store.data.size).toBe(0);
  });

  it("échec passager : recul ; refus définitif : retiré ; réseau coupé : on n'insiste pas", async () => {
    const store = memoryStore([item("a", { queuedAt: 1 }), item("b", { queuedAt: 2 }), item("c", { queuedAt: 3 }), item("autre", { endpoint: "/v2" })]);
    const send = vi
      .fn()
      .mockRejectedValueOnce(new SubmitError("saturé", 503))
      .mockRejectedValueOnce(new SubmitError("invalide", 400))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const outcome = await flush(store, { endpoint: "/api", project: "demo", now: 1000, send });
    expect(store.data.get("a")).toMatchObject({ attempts: 2, nextAt: 1000 + retryDelay(2) });
    expect(store.data.has("b")).toBe(false);
    expect(outcome.failed.map((f) => f.item.id)).toEqual(["b"]);
    expect(store.data.get("c")).toMatchObject({ attempts: 2 });
    expect(store.data.has("autre")).toBe(true); // autre endpoint : jamais envoyé ici
    expect(outcome.remaining).toBe(3);
  });

  it("session expirée : le retour attend la prochaine connexion ; ticket sorti de la recette : il part en ticket normal", async () => {
    const review = { ticketId: "t1" };
    const store = memoryStore([
      item("401"),
      item("403"),
      item("403-recette", { report: { ...report("403-recette"), review } }),
      item("404-recette", { report: { ...report("404-recette"), review } }),
    ]);
    const send = vi.fn(async (sent: OutboxItem) => {
      if (sent.id === "404-recette" && !sent.report.review) return { id: "9", key: "APP-9" };
      throw new SubmitError("non", Number(sent.id.slice(0, 3)));
    });
    const first = await flush(store, { endpoint: "/api", project: "demo", now: 1000, send });
    expect(first.failed.map((f) => f.item.id)).toEqual(["403"]);
    expect([...store.data.keys()].sort()).toEqual(["401", "403-recette", "404-recette"]);
    const second = await flush(store, { endpoint: "/api", project: "demo", now: 2000, send });
    expect(second.sent.map((s) => s.item.id)).toEqual(["404-recette"]);
  });

  it("un élément de plus de 7 jours est retiré sans envoi", async () => {
    const store = memoryStore([item("vieux", { queuedAt: 0 })]);
    const send = vi.fn();
    await flush(store, { endpoint: "/api", project: "demo", now: 8 * DAY, force: true, send });
    expect(send).not.toHaveBeenCalled();
    expect(store.data.size).toBe(0);
  });
});

describe("file : IndexedDB", () => {
  it("sans IndexedDB : pas de file", () => {
    vi.stubGlobal("indexedDB", undefined);
    expect(idbOutbox()).toBeNull();
  });

  it("base snapticket-outbox : écrit, relit et supprime (capture en octets)", async () => {
    const idb = fakeIndexedDB();
    vi.stubGlobal("indexedDB", idb.factory);
    const store = idbOutbox()!;
    const data = new Uint8Array([1, 2, 3]).buffer;
    await store.put(item("a", { screenshot: { type: "image/jpeg", data } }));
    await store.put(item("b"));
    const all = await store.all();
    expect(all.map((entry) => entry.id).sort()).toEqual(["a", "b"]);
    expect(new Uint8Array(all.find((entry) => entry.id === "a")!.screenshot!.data)).toEqual(new Uint8Array([1, 2, 3]));
    await store.delete("a");
    expect(idb.items().map((entry) => entry.id)).toEqual(["b"]);
  });
});

describe("file : pilotage", () => {
  it("met en file, puis renvoie au retour du réseau ; le drapeau évite d'ouvrir IndexedDB pour rien", async () => {
    const store = memoryStore();
    const storeOf = vi.fn(() => store);
    const send = vi.fn().mockResolvedValue({ id: "T-1" });
    const onSent = vi.fn();
    const runner = startOutbox({ endpoint: "/api", project: "demo", send, onSent, store: storeOf });

    await runner.flush(true);
    expect(storeOf).not.toHaveBeenCalled(); // rien en attente : IndexedDB n'est pas ouvert

    const shots = [new Blob(["jpeg"], { type: "image/jpeg" }), new Blob(["png"], { type: "image/png" })];
    expect(await runner.add(report("r1"), shots)).toBe(true);
    expect(localStorage.getItem("snapticket:outbox")).toBe("1");
    expect(store.data.get("r1")!.screenshots!.map((image) => image.type)).toEqual(["image/jpeg", "image/png"]);

    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(onSent).toHaveBeenCalledWith({ id: "T-1" }, report("r1")));
    const [sentReport, sentShots, attempt] = send.mock.calls[0]!;
    expect(sentReport.id).toBe("r1");
    expect(await Promise.all((sentShots as Blob[]).map((blob) => blob.text()))).toEqual(["jpeg", "png"]);
    expect(attempt).toBe(2); // premier envoi direct, puis celui-ci
    await vi.waitFor(() => expect(localStorage.getItem("snapticket:outbox")).toBeNull());
    runner.stop();
  });

  it("une entrée d'avant les captures multiples (une seule image) repart avec son image", async () => {
    const data = new Uint8Array([1, 2, 3]).buffer;
    const store = memoryStore([item("old", { queuedAt: Date.now(), attempts: 3, screenshot: { type: "image/jpeg", data } })]);
    localStorage.setItem("snapticket:outbox", "1");
    const send = vi.fn().mockResolvedValue({ id: "T-9" });
    const runner = startOutbox({ endpoint: "/api", project: "demo", send, store: () => store });
    await runner.flush(true);
    const [, shots, attempt] = send.mock.calls[0]!;
    expect(shots).toHaveLength(1);
    expect(new Uint8Array(await (shots as Blob[])[0]!.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(attempt).toBe(4);
    runner.stop();
  });

  it("sans image : liste vide, rien de stocké", async () => {
    const store = memoryStore();
    const runner = startOutbox({ endpoint: "/api", project: "demo", send: vi.fn(), store: () => store });
    expect(await runner.add(report("r2"), [])).toBe(true);
    expect(store.data.get("r2")!.screenshots).toBeUndefined();
    expect(imagesOf(store.data.get("r2")!)).toEqual([]);
    runner.stop();
  });

  it("réessaie toutes les 60 s tant que la file n'est pas vide, et au démarrage", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    localStorage.setItem("snapticket:outbox", "1");
    const store = memoryStore([item("r1", { queuedAt: Date.now() })]);
    const send = vi.fn().mockRejectedValueOnce(new SubmitError("saturé", 503)).mockResolvedValue({ id: "T-1" });
    const runner = startOutbox({ endpoint: "/api", project: "demo", send, store: () => store });

    await vi.advanceTimersByTimeAsync(2000); // démarrage
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000); // élément pas encore dû (recul de 2 min)
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(store.data.size).toBe(0);
    runner.stop();
  });

  it("sans IndexedDB, add renvoie false (le widget affiche l'erreur)", async () => {
    const runner = startOutbox({ endpoint: "/api", project: "demo", send: vi.fn(), store: () => null });
    expect(await runner.add(report("r1"), [])).toBe(false);
    runner.stop();
  });
});

describe("widget : envoi hors ligne", () => {
  let instance: SnapticketInstance | undefined;
  afterEach(() => instance?.destroy());

  it("503 : le rapport attend dans IndexedDB, toast « Envoyé dès que possible », puis repart avec le même id", async () => {
    const idb = fakeIndexedDB();
    vi.stubGlobal("indexedDB", idb.factory);
    let online = false;
    const fetchMock = routed(() =>
      online
        ? Response.json({ id: "1", key: "APP-7", url: "https://t.test/7" }, { status: 201 })
        : Response.json({ error: "redémarrage" }, { status: 503 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onSubmitted = vi.fn();
    const onError = vi.fn();
    instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr", onSubmitted, onError, headers: { Authorization: "Bearer t" } });
    instance.open("page");
    await tick();
    type($("input[name=title]"), "Export cassé");
    submitForm();

    await vi.waitFor(() => expect($(".toast").textContent).toContain("Envoyé dès que possible"));
    expect(shadow().querySelector(".backdrop")?.classList.contains("leaving")).toBe(true);
    expect(onError).not.toHaveBeenCalled();
    const [queued] = idb.items();
    expect(queued).toMatchObject({ endpoint: "/api/snapticket", project: "demo", attempts: 1 });
    expect(queued!.screenshots).toMatchObject([{ type: "image/jpeg" }]);

    online = true;
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(onSubmitted).toHaveBeenCalled());
    const [first, second] = callsTo(fetchMock, null);
    expect((await reportOf(second![1])).id).toBe((await reportOf(first![1])).id);
    // En-têtes réévalués au renvoi, clé du testeur comprise.
    expect(header(second![1], "authorization")).toBe("Bearer t");
    expect(header(second![1], "x-snapticket-key")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Premier envoi, puis renvoi depuis la file : le serveur sait qu'il s'agit d'un nouvel essai.
    expect([header(first![1], "x-snapticket-attempt"), header(second![1], "x-snapticket-attempt")]).toEqual(["1", "2"]);
    await wait(250); // animation de sortie de l'ancien toast
    expect($(".toast").textContent).toContain("Ticket APP-7 créé");
    await vi.waitFor(() => expect(idb.items()).toHaveLength(0));
  });

  it("sans IndexedDB (navigation privée) : l'erreur s'affiche comme avant", async () => {
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("fetch", routed(() => Promise.reject(new TypeError("Failed to fetch"))));
    const onError = vi.fn();
    instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr", onError });
    instance.open("page");
    await tick();
    type($("input[name=title]"), "Export cassé");
    submitForm();
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    expect($(".error").textContent).toContain("L'envoi a échoué");
    expect($<HTMLInputElement>("input[name=title]").value).toBe("Export cassé");
  });

  it("une erreur de beforeSend n'est jamais mise en file", async () => {
    const idb = fakeIndexedDB();
    vi.stubGlobal("indexedDB", idb.factory);
    vi.stubGlobal("fetch", routed(() => Response.json({ id: "1" }, { status: 201 })));
    const onError = vi.fn();
    instance = init({
      endpoint: "/api/snapticket",
      project: "demo",
      onError,
      beforeSend: () => {
        throw new TypeError("bug de l'app");
      },
    });
    instance.open("page");
    await tick();
    type($("input[name=title]"), "Export cassé");
    submitForm();
    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    expect(idb.items()).toHaveLength(0);
  });
});
