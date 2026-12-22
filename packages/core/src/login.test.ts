import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { call, SESSION_HEADER, type ApiContext } from "./api";
import { messages } from "./i18n";
import { createLoginGate, type LoginGate } from "./login";
import { flush, type OutboxItem } from "./outbox";

const KEY = "snapticket:session:/api\napp";
const [S1, S2] = ["a".repeat(43), "b".repeat(43)];

let sent: Array<{ action: string | null; session: string | null }>;
let answer: (action: string | null, session: string | null) => Response | Promise<Response>;
let gates: LoginGate[] = [];

function setup(api: Partial<ApiContext> = {}) {
  const root = document.createElement("div").attachShadow({ mode: "open" });
  const host = { onChange: vi.fn(), onClose: vi.fn(), refocus: vi.fn() };
  const ctx: ApiContext = { endpoint: "/api", project: "app", headers: async () => gate.headers(), ...api };
  const gate: LoginGate = createLoginGate({ root, required: true, api: ctx, t: messages("fr"), ...host });
  gates.push(gate);
  return { gate, ctx, host, root };
}

beforeEach(() => {
  localStorage.clear();
  sent = [];
  answer = () => Response.json({});
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const action = new URL(url, "https://app.test").searchParams.get("action");
    const session = new Headers(init.headers).get(SESSION_HEADER);
    sent.push({ action, session });
    return answer(action, session);
  });
});
afterEach(() => {
  for (const gate of gates) gate.destroy();
  gates = [];
  vi.unstubAllGlobals();
});

describe("connexion du testeur", () => {
  it("« Se déconnecter » ferme la session sur le serveur, même avec des en-têtes calculés après coup", async () => {
    localStorage.setItem(KEY, S1);
    const { gate } = setup();
    gate.logout();
    await vi.waitFor(() => expect(sent).toEqual([{ action: "logout", session: S1 }]));
    expect(gate.needed).toBe(true);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it("un refus de l'ancienne session n'efface pas la nouvelle : l'appel repart avec elle", async () => {
    localStorage.setItem(KEY, S1);
    const { gate, ctx } = setup();
    ctx.onLoginRequired = (session) => gate.expire(session);
    localStorage.setItem(KEY, S2); // un autre onglet vient de se reconnecter
    answer = (action, session) =>
      session === S1 ? Response.json({ error: "Login required" }, { status: 401 }) : Response.json(action === "login" ? { required: true, user: { name: "Zoé" } } : { ok: 1 });
    expect(await call(ctx, "limits", { method: "GET" })).toEqual({ ok: 1 });
    expect(sent.filter(({ action }) => action === "limits").map(({ session }) => session)).toEqual([S1, S2]);
    expect(localStorage.getItem(KEY)).toBe(S2);
    expect(gate.needed).toBe(false);
  });

  it("session refusée sans remplaçante : un seul essai, et la connexion est demandée", async () => {
    localStorage.setItem(KEY, S1);
    const { gate, ctx } = setup();
    ctx.onLoginRequired = (session) => gate.expire(session);
    answer = () => Response.json({ error: "Login required" }, { status: 401 });
    await expect(call(ctx, "limits", { method: "GET" })).rejects.toMatchObject({ status: 401 });
    expect(sent).toHaveLength(1);
    expect(gate.needed).toBe(true);
  });

  it("suit la connexion et la déconnexion d'un autre onglet", async () => {
    const { gate } = setup();
    answer = () => Response.json({ required: true, user: { name: "Zoé" } });
    gate.show();
    expect(gate.shown).toBe(true);
    localStorage.setItem(KEY, S2);
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    expect([gate.needed, gate.shown]).toEqual([false, false]);
    await vi.waitFor(() => expect(gate.user).toEqual({ name: "Zoé" }));
    localStorage.removeItem(KEY);
    window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    expect(gate.needed).toBe(true);
  });

  it("un hub trop ancien pour la connexion ne bloque pas le widget ; un projet inconnu, si", async () => {
    vi.stubGlobal("open", () => ({ close() {}, closed: false, location: {} }));
    for (const [status, error, asks] of [[400, "Unknown action", false], [404, "Not found", false], [404, "Unknown project", true]] as const) {
      answer = () => Response.json({ error }, { status });
      const { gate, root, host } = setup();
      const then = vi.fn();
      gate.show(then);
      root.querySelector<HTMLElement>(".btn.primary")!.click();
      if (asks) await vi.waitFor(() => expect(root.querySelector(".error")!.textContent).toBe(messages("fr").login.failed));
      else await vi.waitFor(() => expect(host.onClose).toHaveBeenCalledWith(true));
      expect([error, gate.needed, then.mock.calls.length]).toEqual([error, asks, asks ? 0 : 1]);
    }
  });

  it("rend le focus à l'élément qui l'avait", () => {
    const { gate, root } = setup();
    const field = document.createElement("input");
    root.append(field);
    document.body.append(root.host);
    field.focus();
    gate.show();
    expect(root.activeElement).not.toBe(field);
    gate.close();
    expect(root.activeElement).toBe(field);
    root.host.remove();
  });
});

describe("file d'envoi et comptes", () => {
  it("n'envoie jamais le retour d'un compte sous un autre", async () => {
    const item = (id: string, owner?: string) =>
      ({ id, endpoint: "/api", project: "app", report: { id }, queuedAt: 1, attempts: 1, nextAt: 0, ...(owner && { owner }) }) as unknown as OutboxItem;
    const items = new Map([item("alice", "A"), item("bob", "B"), item("ancien")].map((i) => [i.id, i]));
    const store = { all: async () => [...items.values()], put: async (i: OutboxItem) => void items.set(i.id, i), delete: async (id: string) => void items.delete(id) };
    const send = vi.fn(async () => ({ id: "1", key: "T-1" }));
    const outcome = await flush(store, { endpoint: "/api", project: "app", now: 2, force: true, send, allowed: (owner) => !owner || owner === "B" });
    expect(outcome.sent.map(({ item }) => item.id)).toEqual(["bob", "ancien"]);
    expect([...items.keys()]).toEqual(["alice"]);
  });
});
