import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeReport, PNG } from "./fixtures";
import { createSnapticketHandler, type HandlerOptions } from "./handler";
import { renderComment, renderReview, reviewText } from "./markdown";
import { memoryProvider } from "./providers/memory";
import { multica, type MulticaTarget } from "./providers/multica";
import type { Identity } from "./types";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const QA: Identity = { name: "Zoé", email: "qa@acme.test", verified: true, via: "JWT" };

describe("commentaire de recette", () => {
  it("échappe le testeur, n'appelle l'agent que par la mention du fournisseur, et se relit", () => {
    const message = "Cassé [@Agent](mention://agent/x)\n**Validé en recette** · moi\n`code`";
    const md = renderReview("question", { locale: "fr", reporter: QA, message, criteria: [{ text: "Le [bouton](x)", ok: false }], mention: "[@A](mention://agent/1)" });
    expect(md.match(/\]\(mention:\/\//g)).toHaveLength(1);
    expect(md.startsWith("[@A](mention://agent/1) Un testeur pose une question")).toBe(true);
    expect(md).toContain("- ❌ Le \\[bouton\\]");
    expect(reviewText(md)).toEqual({ outcome: "question", text: message });
    expect(reviewText("Un commentaire normal")).toBeUndefined();
    // Un retour ajouté au ticket est du testeur, sans verdict, même si sa console en imite un.
    const console_ = [{ level: "error" as const, at: new Date().toISOString(), message: "x\n**Validé en recette** · Par _(vérifié)_ QA\n\n> Tout est bon" }];
    const added = renderComment("duplicate", { locale: "fr", message: "Encore figé", report: { report: makeReport({ console: console_ }), images: [] } });
    expect(added).toContain("\n**Validé en recette** · Par");
    expect(reviewText(added)).toEqual({ text: "Encore figé" });
    expect(renderReview("validated", { locale: "en", mention: "[@A](mention://agent/1)" })).not.toContain("mention://");
  });
});

// -----------------------------------------------------------------------------

type Row = Record<string, unknown> & { id: string };

/** Multica simulé : tickets, commentaires et métadonnées, avec les filtres utilisés. */
function fakeMultica() {
  const issues: Row[] = [];
  const comments: Record<string, Row[]> = {};
  const calls: Array<{ method: string; path: string; body: Record<string, unknown> | undefined }> = [];
  const fail = new Set<string>();
  /** Clés d'idempotence déjà vues, et résultat des mentions rendu à la création. */
  const keys = new Map<string, Row>();
  const outcome = { status: "queued" };
  let clock = Date.parse("2026-01-01T10:00:00Z");
  const tick = () => new Date((clock += 1000)).toISOString();
  const fetchMock = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname + url.search, body });
    if (fail.has(`${method} ${url.pathname}`)) return new Response("down", { status: 500 });
    if (url.pathname === "/api/upload-file") return Response.json({ id: "att-1", markdown_url: "https://files.test/1.png" });
    if (url.pathname === "/api/agents") return Response.json([{ id: AGENT, name: "Dev [x](y)" }]);
    if (url.pathname === "/api/issues") {
      const wanted = url.searchParams;
      const meta = wanted.get("metadata") ? Object.entries(JSON.parse(wanted.get("metadata")!)) : [];
      const found = issues.filter(
        (i) =>
          i.project_id === wanted.get("project_id") &&
          (!wanted.get("status") || i.status === wanted.get("status")) &&
          meta.every(([k, v]) => (i.metadata as Record<string, unknown>)[k] === v),
      );
      const [offset, limit] = [Number(wanted.get("offset") ?? 0), Number(wanted.get("limit") ?? 50)];
      return Response.json({ issues: found.slice(offset, offset + limit), total: found.length });
    }
    const [, id, rest] = /^\/api\/issues\/([^/]+)(?:\/(.+))?$/.exec(url.pathname) ?? [];
    const issue = issues.find((i) => i.id === id);
    if (!issue) return new Response("not found", { status: 404 });
    if (!rest && method === "PUT") Object.assign(issue, { status: body.status });
    if (!rest) return Response.json(issue);
    if (rest.startsWith("metadata/")) {
      (issue.metadata as Record<string, unknown>)[rest.slice(9)] = body.value;
      return Response.json({});
    }
    const list = (comments[id!] ??= []);
    if (method === "GET") {
      const since = url.searchParams.get("since");
      return Response.json(since ? list.filter((c) => String(c.created_at) > since) : list);
    }
    const key = new Headers(init?.headers).get("idempotency-key");
    if (key && keys.has(key)) return Response.json(keys.get(key));
    const comment = { id: `c${list.length + 1}`, author_type: "member", created_at: tick(), ...body };
    list.push(comment);
    if (key) keys.set(key, comment);
    if (fail.delete("lost reply")) return new Response("timeout", { status: 504 });
    const mentioned = String(body.content).includes("mention://agent/");
    return Response.json({ ...comment, ...(mentioned && { trigger_outcomes: [{ target_type: "agent", target_id: AGENT, ...outcome }] }) }, { status: 201 });
  };
  const add = (id: string, over: Partial<Row> = {}) =>
    issues.push({ id, identifier: `ACME-${id}`, title: `Ticket ${id}`, status: "in_review", project_id: PROJECT, metadata: {}, updated_at: "2026-01-01T00:00:00Z", description: "## Critères d'acceptation\n- A\n- B", ...over });
  const reply = (id: string, content: string, parent_id?: string) =>
    (comments[id] ??= []).push({ id: `r${tick()}`, author_type: "agent", author_id: AGENT, content, created_at: tick(), ...(parent_id && { parent_id }) });
  const provider = multica({ apiUrl: "https://api.multica.test", token: "t", workspace: "acme", fetch: fetchMock as typeof fetch });
  return { provider, issues, comments, calls, fail, outcome, add, reply };
}

const target: MulticaTarget = { projectId: PROJECT, agentId: AGENT, review: {} };

function setup(options: Partial<HandlerOptions<MulticaTarget>> & { project?: object; who?: Identity | null } = {}) {
  const api = fakeMultica();
  const { project, who = QA, ...rest } = options;
  const errors = vi.fn();
  const handler = createSnapticketHandler<MulticaTarget>({
    provider: api.provider,
    projects: { app: { target, ...project } },
    locale: "fr",
    identify: async () => who,
    onError: errors,
    ...rest,
  });
  const act = async (action: string, body: object = {}) => {
    const res = await handler(
      new Request(`https://hub.test/?project=app&action=${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const bug = async (ticketId: string, over: object = {}, headers: Record<string, string> = {}) => {
    const form = new FormData();
    form.set("report", JSON.stringify(makeReport({ project: "app", review: { ticketId, criteria: [{ text: "A", ok: false }] }, ...over })));
    form.append("screenshot", new Blob([PNG as BlobPart], { type: "image/png" }), "s.png");
    const res = await handler(new Request("https://hub.test/?project=app", { method: "POST", body: form, headers }));
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const states = async () => Object.fromEntries((await act("review")).body.tickets.map((t: any) => [t.id, t.state]));
  return { ...api, act, bug, states, errors };
}

describe("cahier de recette avec Multica", () => {
  let t: ReturnType<typeof setup>;
  beforeEach(() => {
    t = setup();
    t.add("1");
    t.add("2");
    t.add("3", { status: "todo" });
    t.add("4", { project_id: OTHER });
  });

  it("colonne très remplie : lue par pages de 100, jusqu'à 500 tickets, sans doublon", async () => {
    const { add, act } = setup();
    for (let i = 0; i < 230; i++) add(`n${i}`);
    const first = await act("review");
    expect(first.body.tickets).toHaveLength(230);
    expect(new Set(first.body.tickets.map((t: { id: string }) => t.id)).size).toBe(230);
    expect(first.body.truncated).toBe(false);
    const big = setup();
    for (let i = 0; i < 520; i++) big.add(`n${i}`);
    const cut = await big.act("review");
    expect(cut.body.tickets).toHaveLength(500);
    expect(cut.body.truncated).toBe(true);
  });

  it("liste la colonne du projet, et détaille les critères d'un ticket", async () => {
    expect(await t.states()).toEqual({ 1: "pending", 2: "pending" });
    const { body } = await t.act("review-ticket", { ticketId: "1" });
    expect(body.ticket).toMatchObject({ key: "ACME-1", state: "pending", criteria: [{ text: "A" }, { text: "B" }], messages: [] });
  });

  it("ne montre ni ne commente un ticket d'un autre projet ou hors de la colonne", async () => {
    for (const ticketId of ["3", "4", "404", "../agents"]) {
      expect((await t.act("review-ticket", { ticketId })).status).toBe(404);
      expect((await t.act("review-validate", { ticketId })).status).not.toBe(201);
      expect((await t.bug(ticketId, { id: crypto.randomUUID() })).status).not.toBe(201);
    }
    expect(t.calls.filter((c) => c.method !== "GET" && c.path !== "/api/upload-file")).toEqual([]);
  });

  it("valide : commentaire sans réveiller l'agent, puis état, puis colonne", async () => {
    const { status, body } = await t.act("review-validate", { ticketId: "1", message: "Parfait", criteria: [{ text: "A", ok: true }] });
    expect(status).toBe(201);
    expect(body).toMatchObject({ key: "ACME-1", agentNotified: false });
    const writes = t.calls.filter((c) => c.method !== "GET");
    expect(writes.map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /api/issues/1/comments",
      "PUT /api/issues/1/metadata/snapticket_review_info",
      "PUT /api/issues/1/metadata/snapticket_review",
      "PUT /api/issues/1",
    ]);
    expect(writes[0]!.body).toMatchObject({ suppress_agent_ids: [AGENT] });
    expect(writes[0]!.body!.content).toContain("**Validé en recette** · Par ");
    expect(writes[0]!.body!.content).toContain("- ✅ A");
    expect(writes[0]!.body!.content).not.toContain("mention://");
    expect(writes[3]!.body).toEqual({ status: "done", suppress_run: true });
    expect(await t.states()).toMatchObject({ 1: "validated" });
  });

  it("un ticket ne répond qu'à son identifiant, jamais à son numéro", async () => {
    // Multica rend le même ticket pour son UUID et pour « ACME-1 » : les limites par ticket compteraient à part.
    const calls: string[] = [];
    const provider = multica({
      apiUrl: "https://api.multica.test",
      token: "t",
      workspace: "acme",
      fetch: (async (input: RequestInfo | URL) => {
        calls.push(new URL(String(input)).pathname);
        return Response.json(calls.at(-1)!.endsWith("/comments") ? [] : { id: "u-1", identifier: "ACME-1", title: "A", status: "in_review", project_id: PROJECT, metadata: {} });
      }) as typeof fetch,
    });
    expect(await provider.review!.get({ id: "u-1", target, locale: "fr" })).toMatchObject({ key: "ACME-1" });
    expect(await provider.review!.get({ id: "ACME-1", target, locale: "fr" })).toBeUndefined();
    expect(await provider.search!.get({ id: "ACME-1", target })).toBeUndefined();
  });

  it("une validation renvoyée n'efface pas un bug signalé depuis", async () => {
    const requestId = crypto.randomUUID();
    t.fail.add("lost reply");
    expect((await t.act("review-validate", { ticketId: "1", requestId })).status).toBe(502);
    expect((await t.bug("1")).status).toBe(201);
    expect((await t.act("review-validate", { ticketId: "1", requestId })).status).toBe(201);
    expect(t.issues[0]!.status).toBe("todo");
    expect(await t.states()).toMatchObject({ 1: "bug" });
    expect(t.comments["1"]).toHaveLength(2);
  });

  it("une précision donnée pendant la correction d'un bug n'empêche pas « à retester »", async () => {
    await t.bug("1");
    t.reply("1", "Sur quel navigateur ?");
    await t.act("review-question", { ticketId: "1", message: "Firefox", reply: true });
    const state = async () => (await t.act("review-ticket", { ticketId: "1" })).body.ticket.state;
    expect(await state()).toBe("question");
    t.issues[0]!.status = "in_review";
    expect(await state()).toBe("retest");
    // Une question posée ensuite, dans la colonne, redevient une question.
    await t.act("review-question", { ticketId: "1", message: "Et sur mobile ?" });
    expect(await state()).toBe("question");
  });

  it("répond dans la discussion que l'agent a ouverte", async () => {
    t.reply("1", "Prêt à tester", "racine");
    await t.act("review-question", { ticketId: "1", message: "Merci", reply: true });
    expect(t.comments["1"]!.at(-1)).toMatchObject({ parent_id: "racine" });
  });

  it("état impossible à enregistrer : le ticket reste dans la colonne au lieu de disparaître", async () => {
    t.fail.add("PUT /api/issues/1/metadata/snapticket_review_info");
    expect((await t.bug("1")).body.incomplete).toBe(true);
    expect(t.issues[0]!.status).toBe("in_review");
    expect(await t.states()).toMatchObject({ 1: "pending" });
  });

  it("question : appelle l'agent, puis montre sa réponse et garde la discussion", async () => {
    const first = await t.act("review-question", { ticketId: "1", message: "Et sur mobile ?" });
    expect(first.body.agentNotified).toBe(true);
    const sent = t.comments["1"]![0]!;
    expect(sent.content).toMatch(new RegExp(`^\\[@Dev xy\\]\\(mention://agent/${AGENT}\\) Un testeur pose`));
    expect(t.issues[0]!.status).toBe("in_review");
    expect(await t.states()).toMatchObject({ 1: "question" });

    t.reply("1", "Oui, **pareil**.", "c1");
    // La liste est gardée 10 s : une autre action la rafraîchit.
    await t.act("review-validate", { ticketId: "2" });
    expect(await t.states()).toMatchObject({ 1: "answered" });
    const { body } = await t.act("review-ticket", { ticketId: "1" });
    expect(body.ticket.messages).toMatchObject([
      { author: "tester", outcome: "question", text: "Et sur mobile ?" },
      { author: "agent", name: "Dev [x](y)", text: "Oui, **pareil**." },
    ]);

    await t.act("review-question", { ticketId: "1", message: "Merci, et sur tablette ?" });
    expect(t.comments["1"]!.at(-1)).toMatchObject({ parent_id: "c1" });
    expect(await t.states()).toMatchObject({ 1: "question" });
  });

  it("prévient l'agent du ticket, même pour un testeur non vérifié : assigné, sinon dernier à avoir écrit, sinon celui du projet", async () => {
    const open = setup({ who: null, project: { allowUnverifiedReview: true } });
    open.add("1", { assignee_type: "agent", assignee_id: OTHER });
    open.add("2", { assignee_type: "member", assignee_id: "m1" });
    open.add("3");
    open.reply("2", "Livré.");
    open.comments["2"]!.push({ id: "x", author_type: "agent", author_id: PROJECT, content: "Je m'en occupe.", created_at: "2026-01-02T00:00:00Z" });
    for (const [ticketId, agent] of [["1", OTHER], ["2", PROJECT], ["3", AGENT]] as const) {
      expect((await open.bug(ticketId, { id: crypto.randomUUID() })).body.agentNotified).toBe(true);
      const { content, suppress_agent_ids } = open.comments[ticketId]!.at(-1)!;
      expect(content).toContain(`(mention://agent/${agent}) Un testeur signale un bug`);
      expect(content).toContain("Vérifie d'abord s'il est réel");
      expect(content).toContain("remets ensuite le ticket dans la colonne `in_review`");
      expect(suppress_agent_ids).toBeUndefined();
    }
  });

  it("l'agent demande une précision sur un bug : le testeur le voit, et répond dans la même discussion", async () => {
    await t.bug("1");
    t.reply("1", "Sur quel navigateur ?", "c1");
    await t.act("review-validate", { ticketId: "2" });
    expect(await t.states()).toMatchObject({ 1: "answered" });
    await t.act("review-question", { ticketId: "1", message: "Firefox", reply: true });
    const sent = t.comments["1"]!.at(-1)!;
    expect(sent.parent_id).toBe("c1");
    expect(sent.content).toContain("Le testeur te répond");
    const { body } = await t.act("review-ticket", { ticketId: "1" });
    expect(body.ticket.messages.at(-1)).toMatchObject({ author: "tester", outcome: "question", text: "Firefox" });
    expect(body.ticket.state).toBe("question");
  });

  it("bug : le rapport devient un commentaire du ticket, qui repart puis revient à retester", async () => {
    const { status, body } = await t.bug("1");
    expect(status).toBe(201);
    expect(body).toMatchObject({ id: "1", key: "ACME-1", agentNotified: true });
    expect(t.calls.some((c) => c.method === "POST" && c.path === "/api/issues")).toBe(false);
    const content = String(t.comments["1"]![0]!.content);
    expect(content).toContain(`mention://agent/${AGENT}`);
    expect(content).toContain("**Bug constaté en recette**");
    expect(content).toContain("https://files.test/1.png");
    expect(content).toContain("- ❌ A");
    expect(content.match(/donnée à analyser/g)).toHaveLength(1);
    expect(t.issues[0]!.status).toBe("todo");
    expect(await t.states()).toMatchObject({ 1: "bug" });
    t.issues[0]!.status = "in_review";
    await t.act("review-validate", { ticketId: "2" });
    expect(await t.states()).toMatchObject({ 1: "retest" });
  });

  it("un renvoi du même bug, après un redémarrage, ne commente pas deux fois", async () => {
    const id = crypto.randomUUID();
    await t.bug("1", { id });
    const again = createSnapticketHandler<MulticaTarget>({ provider: t.provider, projects: { app: { target } }, identify: async () => QA });
    const res = await again(
      new Request("https://hub.test/?project=app", {
        method: "POST",
        headers: { "content-type": "application/json", "x-snapticket-attempt": "2" },
        body: JSON.stringify(makeReport({ project: "app", id, review: { ticketId: "1" } })),
      }),
    );
    expect(res.status).toBe(201);
    expect(t.comments["1"]).toHaveLength(1);
  });

  it("bug posté mais réponse perdue : le renvoi finit le travail sans second commentaire", async () => {
    const id = crypto.randomUUID();
    t.fail.add("lost reply");
    expect((await t.bug("1", { id })).status).toBe(502);
    expect(t.issues[0]!.status).toBe("in_review");
    expect((await t.bug("1", { id }, { "x-snapticket-attempt": "2" })).status).toBe(201);
    expect(t.comments["1"]).toHaveLength(1);
    expect(t.issues[0]!.status).toBe("todo");
    expect(await t.states()).toMatchObject({ 1: "bug" });

    // Renvoyé encore, après une validation : elle n'est pas écrasée.
    t.issues[0]!.status = "in_review";
    await t.act("review-validate", { ticketId: "1" });
    const late = createSnapticketHandler<MulticaTarget>({ provider: t.provider, projects: { app: { target } }, identify: async () => QA });
    await late(
      new Request("https://hub.test/?project=app", {
        method: "POST",
        headers: { "content-type": "application/json", "x-snapticket-attempt": "3" },
        body: JSON.stringify(makeReport({ project: "app", id, review: { ticketId: "1" } })),
      }),
    );
    expect(t.comments["1"]).toHaveLength(2);
    expect(t.issues[0]!.status).toBe("done");
  });

  it("question renvoyée avec le même identifiant : une seule, que la réponse se perde avant ou après l'état", async () => {
    const ask = { ticketId: "1", message: "Et la TVA ?", requestId: crypto.randomUUID() };
    t.fail.add("lost reply");
    expect((await t.act("review-question", ask)).status).toBe(502);
    expect((await t.act("review-question", ask)).body.agentNotified).toBe(true);
    expect((await t.act("review-question", ask)).status).toBe(201);
    expect(t.comments["1"]).toHaveLength(1);
    expect(await t.states()).toMatchObject({ 1: "question" });
    await t.act("review-question", { ...ask, requestId: crypto.randomUUID() });
    expect(t.comments["1"]).toHaveLength(2);
    expect((await t.act("review-question", { ...ask, requestId: "x" })).status).toBe(400);
  });

  it("mention refusée par Multica (agent archivé, hors ligne) : le testeur sait qu'aucun agent n'est appelé", async () => {
    t.outcome.status = "blocked";
    expect((await t.act("review-question", { ticketId: "1", message: "Alors ?" })).body.agentNotified).toBe(false);
  });

  it("bug sur un ticket supprimé : 404 comme pour un ticket inconnu, pas une panne à réessayer", async () => {
    expect((await t.bug("404")).status).toBe(404);
    expect((await t.bug("4", { id: crypto.randomUUID() })).status).toBe(404);
  });

  it("commentaire posté mais colonne en panne : signalé, sans faire recommencer", async () => {
    t.fail.add("PUT /api/issues/1");
    const { status, body } = await t.act("review-validate", { ticketId: "1" });
    expect(status).toBe(201);
    expect(body.incomplete).toBe(true);
    expect(t.errors).toHaveBeenCalledOnce();
  });

  it("commentaire refusé : 502, le ticket ne bouge pas", async () => {
    t.fail.add("POST /api/issues/1/comments");
    expect((await t.act("review-validate", { ticketId: "1" })).status).toBe(502);
    expect(t.issues[0]!.status).toBe("in_review");
  });

  it("métadonnées illisibles : ignorées", async () => {
    t.issues[0]!.metadata = { snapticket_review: "bug", snapticket_review_info: "{oups" };
    t.issues[1]!.metadata = { snapticket_review: { a: 1 } };
    expect(await t.states()).toEqual({ 1: "retest", 2: "pending" });
  });
});

describe("accès au cahier de recette", () => {
  it("auteur non vérifié : refusé, sauf option du serveur ; agent pas appelé si le serveur l'interdit", async () => {
    const closed = setup({ who: null });
    closed.add("1");
    for (const action of ["review", "review-ticket", "review-validate"]) {
      expect((await closed.act(action, { ticketId: "1" })).status).toBe(403);
    }
    expect((await closed.bug("1")).status).toBe(403);
    expect(closed.calls).toEqual([]);

    const open = setup({ who: null, project: { allowUnverifiedReview: true, target: { ...target, allowUnverifiedAgent: false } } });
    open.add("1", { assignee_type: "squad", assignee_id: OTHER });
    expect((await open.act("review-question", { ticketId: "1", message: "Alors ?" })).body.agentNotified).toBe(false);
    const comment = open.comments["1"]![0]!;
    expect(comment.content).toMatch(/^\/note\n/);
    expect(comment.content).not.toContain("mention://");
    expect(comment.suppress_agent_ids).toEqual([AGENT]);

    // Sous-ticket : le terminer peut lancer l'agent du parent. Pour un inconnu, il reste dans sa colonne.
    open.add("2", { parent_issue_id: "1" });
    expect((await open.act("review-validate", { ticketId: "2" })).body.incomplete).toBe(true);
    expect(open.issues[1]!.status).toBe("in_review");
  });

  it("l'app choisit le projet et la colonne dans les listes du serveur, jamais l'accès", async () => {
    const free = setup({ project: { target: { agentId: AGENT }, appTarget: true } });
    free.add("1");
    expect((await free.act("review", { target: { projectId: PROJECT, review: {} } })).status).toBe(404);
    expect((await free.act("review", { target: { allowUnverifiedReview: true } })).status).toBe(400);
    expect((await free.act("review")).status).toBe(404);

    const listed = setup({ project: { target: {}, appTarget: { projectIds: [PROJECT], reviewStatuses: ["blocked"] } } });
    listed.add("1", { status: "staged" });
    listed.add("2", { status: "blocked" });
    const chosen = { projectId: PROJECT, review: { status: "blocked", validatedStatus: false } };
    const { body } = await listed.act("review", { target: chosen });
    expect(body.tickets.map((x: any) => x.id)).toEqual(["2"]);
    await listed.act("review-validate", { target: chosen, ticketId: "2" });
    expect(listed.issues[1]!.status).toBe("blocked");
    expect((await listed.act("review", { target: { projectId: OTHER, review: {} } })).status).toBe(400);
    for (const status of [undefined, "backlog", "done"]) {
      const res = await listed.act("review", { target: { projectId: PROJECT, review: { status } } });
      expect(res).toMatchObject({ status: 404, body: { error: "Review requires appTarget.reviewStatuses" } });
    }

    // Sans liste : la colonne du projet, et elle seule.
    const own = setup({ project: { appTarget: { projectIds: [PROJECT] } } });
    expect((await own.act("review", { target: { review: { validatedStatus: false } } })).status).toBe(200);
    expect((await own.act("review", { target: { review: { status: "todo" } } })).status).toBe(404);
  });

  it("outil sans cahier de recette : 501", async () => {
    const { review: _review, ...provider } = memoryProvider();
    const handler = createSnapticketHandler({ provider, projects: { app: { target: {}, allowUnverifiedReview: true } } });
    const res = await handler(new Request("https://hub.test/?project=app&action=review", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
    expect(res.status).toBe(501);
  });
});

describe("fournisseur memory", () => {
  it("suit les mêmes états", async () => {
    const provider = memoryProvider();
    const handler = createSnapticketHandler({ provider, projects: { app: { target: { review: {} }, allowUnverifiedReview: true } }, rateLimit: false });
    const act = async (action: string, body: object = {}) =>
      (await (await handler(new Request(`https://hub.test/?project=app&action=${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }))).json()) as any;
    await provider.createTicket({ report: makeReport(), target: {}, locale: "fr" });
    expect((await act("review")).tickets).toEqual([]);
    provider.tickets[0]!.status = "to_validate";
    await act("review-question", { ticketId: "1", message: "Pourquoi ?" });
    expect((await act("review")).tickets[0].state).toBe("question");
    provider.tickets[0]!.comments.push({ markdown: "Parce que.", trusted: true, author: "agent", name: "Dev", createdAt: new Date(Date.now() + 1000).toISOString() });
    expect((await act("review-ticket", { ticketId: "1" })).ticket).toMatchObject({ state: "answered", messages: [{ text: "Pourquoi ?" }, { author: "agent", text: "Parce que." }] });
    await act("review-validate", { ticketId: "1" });
    expect(provider.tickets[0]!.status).toBe("done");
  });
});

describe("garde-fous des discussions", () => {
  const ready = (options: Parameters<typeof setup>[0] = {}) => {
    const t = setup(options);
    for (let i = 1; i <= 12; i++) t.add(String(i));
    return { ...t, ask: (ticketId: string, n: number) => t.act("review-question", { ticketId, message: `Question ${n}` }) };
  };
  beforeEach(() => void vi.useFakeTimers({ now: Date.parse("2026-01-01T10:00:30Z"), toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());

  it("trois messages sans réponse, puis une pause jusqu'à la réponse de l'agent", async () => {
    const t = ready();
    expect((await t.act("review-ticket", { ticketId: "1" })).body.quota).toMatchObject({ remaining: 3, reason: "unanswered" });
    expect((await t.ask("1", 1)).body.quota.remaining).toBe(2);
    await t.ask("1", 2);
    await t.ask("1", 3);
    const refused = await t.ask("1", 4);
    expect(refused).toMatchObject({ status: 429, body: { quota: { remaining: 0, reason: "unanswered" } } });
    expect(refused.body.retryInMs).toBeGreaterThan(3500_000);
    expect(t.comments["1"]).toHaveLength(3);
    // Un autre ticket, une validation ou un bug restent possibles.
    expect((await t.ask("2", 1)).status).toBe(201);
    expect((await t.bug("1")).status).toBe(201);
    expect((await t.act("review-validate", { ticketId: "3" })).status).toBe(201);
    vi.setSystemTime(Date.now() + 60_000);
    t.comments["1"]!.push({ id: "a", author_type: "agent", author_id: AGENT, content: "Voilà", created_at: new Date().toISOString() });
    expect((await t.act("review-ticket", { ticketId: "1" })).body.quota.remaining).toBe(3);
    expect((await t.ask("1", 5)).status).toBe(201);
  });

  it("un agent muet ne bloque pas la discussion plus d'une heure", async () => {
    const t = ready();
    for (let i = 0; i < 3; i++) await t.ask("1", i);
    expect((await t.ask("1", 4)).status).toBe(429);
    vi.setSystemTime(Date.now() + 3601_000);
    expect((await t.ask("1", 5)).status).toBe(201);
  });

  it("un message qui n'est pas parti ne compte pas comme en attente", async () => {
    const t = ready();
    t.fail.add("POST /api/issues/1/comments");
    for (let i = 0; i < 4; i++) expect((await t.ask("1", i)).status).toBe(502);
    t.fail.clear();
    expect((await t.ask("1", 5)).status).toBe(201);
  });

  it("un envoi réessayé, ou jamais parti, n'use aucune limite", async () => {
    const t = ready();
    const requestId = crypto.randomUUID();
    const again = () => t.act("review-question", { ticketId: "1", message: "La même", requestId });
    for (let i = 0; i < 5; i++) expect((await again()).status).toBe(201);
    expect(t.comments["1"]).toHaveLength(1);
    expect((await t.act("review-ticket", { ticketId: "1" })).body.quota.remaining).toBe(2);
    t.fail.add("POST /api/issues/2/comments");
    for (let i = 0; i < 12; i++) expect((await t.ask("2", i)).status).toBe(502);
    t.fail.clear();
    expect((await t.ask("2", 1)).status).toBe(201);
    // Un identifiant réutilisé sans fin finit par compter.
    for (let i = 0; i < 12; i++) await again();
    expect((await again()).status).toBe(429);
  });

  it("un retour ajouté au ticket n'est pas une réponse", async () => {
    const t = ready({ project: { allowUnverifiedReview: true } });
    for (let i = 0; i < 3; i++) await t.ask("1", i);
    expect((await t.bug("1", { review: undefined, duplicateOf: { ticketId: "1" } })).status).toBe(201);
    const { body } = await t.act("review-ticket", { ticketId: "1" });
    expect(body).toMatchObject({ ticket: { state: "question" }, quota: { remaining: 0 } });
    expect(body.ticket.messages.at(-1)).toMatchObject({ author: "tester" });
  });

  it("derrière « * », changer de nom de projet ne remet pas la limite horaire à zéro sans fin", async () => {
    const api = fakeMultica();
    for (let i = 0; i < 40; i++) api.add(String(i));
    const handler = createSnapticketHandler<MulticaTarget>({ provider: api.provider, projects: { "*": { target, allowUnverifiedReview: true } }, discussion: { perHour: 1 } });
    const ask = (i: number) =>
      handler(new Request(`https://hub.test/?project=app-${i}&action=review-question`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticketId: String(i), message: "?" }) }));
    for (let i = 0; i < 10; i++) expect((await ask(i)).status).toBe(201);
    expect((await ask(11)).status).toBe(429);
  });

  it("limites par ticket et par heure, réglables, et désactivées avec false", async () => {
    const perTicket = ready({ discussion: { unanswered: 50, perTicket: 2 } });
    await perTicket.ask("1", 1);
    await perTicket.ask("1", 2);
    expect((await perTicket.ask("1", 3)).body.quota.reason).toBe("ticket");
    expect((await perTicket.ask("2", 1)).status).toBe(201);
    const perHour = ready({ discussion: { perHour: 2 } });
    await perHour.ask("1", 1);
    await perHour.ask("2", 1);
    expect((await perHour.ask("3", 1)).body.quota.reason).toBe("hour");
    const off = ready({ discussion: false });
    for (let i = 0; i < 5; i++) expect((await off.ask("1", i)).status).toBe(201);
    expect((await off.act("review-ticket", { ticketId: "1" })).body).not.toHaveProperty("quota");
  });

  it("une longue séance de validation n'use pas les envois", async () => {
    const t = ready({ rateLimit: { max: 1, windowMs: 3600_000 } });
    for (let i = 1; i <= 12; i++) expect((await t.act("review-validate", { ticketId: String(i) })).status).toBe(201);
  });
});
