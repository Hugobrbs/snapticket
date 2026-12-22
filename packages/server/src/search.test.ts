import { describe, expect, it, vi } from "vitest";
import { JPEG, makeReport, PNG } from "./fixtures";
import { createSnapticketHandler, type HandlerOptions } from "./handler";
import { github } from "./providers/github";
import { gitlab } from "./providers/gitlab";
import { jira } from "./providers/jira";
import { linear } from "./providers/linear";
import { memoryProvider } from "./providers/memory";
import { multica } from "./providers/multica";
import { matchTicket, rankTickets } from "./search";
import type { Provider } from "./types";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const OTHER = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

describe("correspondance", () => {
  it("par numéro, sous toutes ses formes, ou par mots du titre, même entamés", () => {
    const ticket = { key: "APP-78", title: "Écran figé après l'export" };
    for (const query of ["APP-78", "app 78", "78", "#78", " app78 "]) expect(matchTicket(query, ticket), query).toBe(2);
    for (const query of ["ecran", "export fig", "ÉCRAN EXPORT"]) expect(matchTicket(query, ticket), query).toBe(1);
    for (const query of ["7", "178", "écran import", "?!", ""]) expect(matchTicket(query, ticket), query).toBe(0);
    expect(rankTickets("78", [{ key: "APP-2", title: "78 lignes" }, { key: "APP-78", title: "x" }, { title: "rien" }]).map((t) => t.title)).toEqual(["x", "78 lignes"]);
  });
});

// -----------------------------------------------------------------------------

function setup(options: Partial<HandlerOptions<unknown>> & { project?: object; provider?: Provider<unknown> } = {}) {
  const memory = memoryProvider();
  const { project, provider = memory, ...rest } = options;
  const handler = createSnapticketHandler<unknown>({ provider, projects: { app: { target: {}, ...project } }, locale: "fr", onError: () => {}, ...rest });
  const call = async (action: string, body?: object) => {
    const res = await handler(
      new Request(`https://hub.test/?project=app&action=${action}`, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    );
    return { status: res.status, headers: res.headers, body: (await res.json()) as Record<string, any> };
  };
  const send = async (report: object, ...images: Uint8Array[]) => {
    const form = new FormData();
    form.append("report", JSON.stringify({ ...makeReport({ id: crypto.randomUUID(), project: "app" }), ...report }));
    for (const image of images) form.append("screenshot", new Blob([image as BlobPart]), "s");
    const res = await handler(new Request("https://hub.test/?project=app", { method: "POST", body: form }));
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  return { memory, call, send };
}

describe("recherche et ajout à un ticket", () => {
  it("cherche, puis ajoute le retour entier au ticket, sans en créer un autre", async () => {
    const { memory, call, send } = setup();
    const { body: first } = await send({ title: "Écran figé" });
    await send({ title: "Autre chose" });
    const found = await call("search", { query: "ecran" });
    expect(found.body.matches).toEqual([expect.objectContaining({ id: first.id, key: "SNAP-1", status: "open" })]);
    expect((await call("search", { query: "2" })).body.matches[0].key).toBe("SNAP-2");
    expect((await call("search", { query: " " })).status).toBe(400);

    const report = { title: "Encore figé", description: "Au second export", duplicateOf: { ticketId: first.id } };
    const id = crypto.randomUUID();
    expect(await send({ id, ...report }, JPEG)).toMatchObject({ status: 201, body: { id: first.id, key: "SNAP-1" } });
    await send({ id, ...report }, JPEG); // renvoi du même retour
    expect(memory.tickets).toHaveLength(2);
    const [comment, ...others] = memory.tickets[0]!.comments;
    expect(others).toHaveLength(0);
    expect(comment!.markdown).toContain("Encore figé");
    expect(comment!.markdown).toContain("Au second export");
    expect(comment!.screenshots).toHaveLength(1);
    expect(comment!.trusted).toBe(false);
  });

  it("ticket inconnu : 404 ; terminé : plus proposé ; outil sans commentaire : 501", async () => {
    const { memory, call, send } = setup();
    expect((await send({ duplicateOf: { ticketId: "nope" } })).status).toBe(404);
    await send({ title: "Écran figé" });
    memory.tickets[0]!.status = "done";
    expect((await call("search", { query: "écran" })).body.matches).toEqual([]);
    const { addComment: _none, ...mute } = memoryProvider();
    const quiet = setup({ provider: mute as Provider<unknown> });
    expect((await quiet.call("search", { query: "x" })).status).toBe(501);
    expect((await quiet.send({ duplicateOf: { ticketId: "1" } })).status).toBe(501);
  });

  it("ticket supprimé dans l'outil depuis : 404, et le widget en fait un nouveau ticket", async () => {
    const { memory, send } = setup();
    const { body } = await send({ title: "Écran figé" });
    memory.tickets.length = 0;
    expect((await send({ duplicateOf: { ticketId: body.id } })).status).toBe(404);
  });

  it("des tickets terminés n'en cachent pas un ouvert", async () => {
    const { memory, call, send } = setup();
    await send({ title: "Export figé" });
    for (let i = 0; i < 9; i++) await send({ title: "Export figé" });
    for (const ticket of memory.tickets.slice(1)) ticket.status = "done";
    expect((await call("search", { query: "export" })).body.matches).toEqual([expect.objectContaining({ key: "SNAP-1" })]);
  });

  it("outil sans projet où chercher : les tickets de Snapticket", async () => {
    const memory = memoryProvider();
    const provider = { ...memory, search: { ...memory.search!, enabled: () => false, find: async () => [] } };
    const { call, send } = setup({ provider, project: { allowUnverifiedReview: true } });
    await send({ title: "Écran figé" });
    expect((await call("search", { query: "écran" })).body.matches).toHaveLength(1);
  });

  it("auteur non vérifié : seuls les tickets créés par Snapticket, sauf si le serveur ouvre la recette", async () => {
    const provider = memoryProvider();
    const foreign = await provider.createTicket({ report: makeReport({ title: "Salaires confidentiels" }), target: {}, locale: "fr" });
    const closed = setup({ provider });
    expect((await closed.call("search", { query: "salaires" })).body.matches).toEqual([]);
    expect((await closed.send({ duplicateOf: { ticketId: foreign.id } })).status).toBe(404);
    for (const open of [setup({ provider, project: { allowUnverifiedReview: true } }), setup({ provider, identify: async () => ({ name: "Zoé", verified: true }) })]) {
      expect((await open.call("search", { query: "salaires" })).body.matches).toHaveLength(1);
      expect((await open.send({ duplicateOf: { ticketId: foreign.id } })).status).toBe(201);
    }
  });
});

describe("limite d'envois", () => {
  it("dit ce qui reste sans le consommer, puis combien de temps attendre", async () => {
    const { call, send } = setup({ rateLimit: { max: 2, windowMs: 60_000 } });
    expect((await call("limits")).body).toEqual({ reports: { max: 2, remaining: 2, windowMs: 60_000, resetInMs: 0 } });
    await send({});
    expect((await call("limits")).body.reports).toMatchObject({ remaining: 1 });
    await send({});
    const refused = await send({});
    expect(refused.status).toBe(429);
    expect(refused.body.retryInMs).toBeGreaterThan(50_000);
    expect((await call("limits")).body.reports).toMatchObject({ remaining: 0 });
    expect((await setup({ rateLimit: false }).call("limits")).body).toEqual({ reports: null });
    expect((await call("limits", {})).status).toBe(405);
  });

  it("ne pas annoncer le projet dans l'URL ne donne pas un second compteur", async () => {
    const handler = createSnapticketHandler({ provider: memoryProvider(), projects: { app: { target: {} } }, rateLimit: { max: 1, windowMs: 60_000 } });
    const send = (query: string) => {
      const form = new FormData();
      form.set("report", JSON.stringify(makeReport({ project: "app", id: crypto.randomUUID() })));
      return handler(new Request(`https://hub.test/${query}`, { method: "POST", body: form }));
    };
    expect((await send("?project=app")).status).toBe(201);
    expect((await send("")).status).toBe(429);
  });

  it("derrière \"*\", c'est le plafond commun des apps qui compte s'il est plus bas", async () => {
    const handler = createSnapticketHandler({ provider: memoryProvider(), projects: { "*": { target: {} } }, rateLimit: { max: 1, windowMs: 60_000 } });
    const post = (app: string) => handler(new Request(`https://hub.test/?project=${app}`, { method: "POST", body: "x" }));
    for (let i = 0; i < 10; i++) await post(`app-${i}`);
    const res = await handler(new Request("https://hub.test/?project=app-neuve&action=limits"));
    expect(await res.json()).toMatchObject({ reports: { remaining: 0, max: 10 } });
  });
});

// -----------------------------------------------------------------------------

describe("multica : recherche dans le projet", () => {
  const issues = [
    { id: "i1", identifier: "ACME-7", title: "Export figé", status: "en_recette", status_category: "in_progress", project_id: PROJECT, created_at: "2026-01-01T00:00:00Z" },
    { id: "i2", identifier: "ACME-8", title: "Autre", status: "todo", project_id: PROJECT },
    { id: "i3", identifier: "ACME-9", title: "Export d'une autre équipe", status: "todo", project_id: OTHER },
  ];
  const calls: string[] = [];
  const provider = multica({
    apiUrl: "https://api.multica.test",
    token: "t",
    workspace: "acme",
    fetch: (async (input: RequestInfo | URL) => {
      const { pathname, search } = new URL(String(input));
      calls.push(pathname + search);
      if (pathname === "/api/issues/search") return Response.json({ issues });
      const issue = issues.find((i) => pathname === `/api/issues/${i.id}`);
      return issue ? Response.json(issue) : new Response("", { status: 404 });
    }) as typeof fetch,
  });

  it("ne rend que des tickets du projet dont le numéro ou le titre correspond", async () => {
    const target = { projectId: PROJECT };
    expect(await provider.search!.find({ query: "export", target, limit: 8 })).toEqual([expect.objectContaining({ id: "i1", key: "ACME-7", status: "in_progress" })]);
    expect(calls[0]).toContain(`project_id=${PROJECT}`);
    expect(await provider.search!.find({ query: "export", target: {}, limit: 8 })).toEqual([]);
    expect(await provider.search!.get({ id: "i1", target })).toMatchObject({ key: "ACME-7" });
    expect(await provider.search!.get({ id: "i3", target })).toBeUndefined();
    expect(await provider.search!.get({ id: "i1", target: {} })).toBeUndefined();
  });
});

describe("images d'un retour ajouté à un ticket", () => {
  const REF = { id: "42", key: "APP-42" };
  const report = makeReport();
  const attached = () => ({
    report,
    screenshots: [
      { data: JPEG, type: "image/jpeg" as const, filename: "1.jpg" },
      { data: PNG, type: "image/png" as const, filename: "2.png" },
    ],
    compose: (images: Array<{ url?: string; note?: string }>) => images.map((image) => (image.url ? `![x](${image.url})` : image.note)).join("\n\n"),
    onWarning: vi.fn(),
  });
  /** Répond à chaque appel par la première règle qui correspond, et garde les corps JSON. */
  const fake = (rules: Array<[RegExp, (n: number) => Response]>) => {
    const calls: Array<{ path: string; headers: Headers; body: any }> = [];
    let n = 0;
    const impl = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const path = `${init?.method ?? "GET"} ${url.pathname}`;
      calls.push({ path, headers: new Headers(init?.headers), body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
      return rules.find(([pattern]) => pattern.test(path))?.[1](++n) ?? new Response("{}", { status: 404 });
    };
    return { calls, fetch: impl as typeof fetch };
  };
  const input = (target: object) => ({ ref: REF, target: target as never, markdown: "sans images", trusted: false, locale: "fr" as const, attached: attached() });

  it("Multica : pièces jointes du commentaire, une image refusée devient une note, un seul envoi, aucun agent réveillé", async () => {
    let uploads = 0;
    const { calls, fetch } = fake([
      [/upload-file/, () => (++uploads === 1 ? Response.json({ id: "att-1", markdown_url: "https://files.test/1" }) : new Response("", { status: 500 }))],
      [/GET .*\/issues\/42$/, () => Response.json({ id: "42", assignee_type: "squad", assignee_id: "s1" })],
      [/POST .*\/comments/, () => Response.json({ id: "c1" })],
    ]);
    const provider = multica({ apiUrl: "https://m.test", token: "t", workspace: "w", fetch });
    const comment = input({ agentId: "a1" });
    await provider.addComment!(comment);
    const { body, headers } = calls.at(-1)!;
    expect(body.content).toMatch(/^\/note\n\n!\[x\]\(https:\/\/files\.test\/1\)\n\n\S/);
    expect(body.attachment_ids).toEqual(["att-1"]);
    expect(body.suppress_agent_ids).toEqual(["a1"]);
    expect(headers.get("idempotency-key")).toBe(`snapticket:${report.id}`);
    expect(comment.attached.onWarning).toHaveBeenCalledTimes(1);
  });

  it("GitHub, GitLab, Linear et Jira : déposées, puis citées dans le commentaire", async () => {
    const gh = fake([
      [/POST .*\/comments/, () => Response.json({ id: 1 })],
      [/PUT .*\/contents\//, (n) => Response.json({ content: { html_url: `https://gh.test/${n}` } })],
      [/GET \/repos\/acme\/app$/, () => Response.json({ private: true, default_branch: "main" })],
      [/./, () => Response.json({ object: { sha: "s" }, sha: "s" })],
    ]);
    await github({ token: "t", fetch: gh.fetch }).addComment!(input({ owner: "acme", repo: "app" }));
    expect(gh.calls.at(-1)!.body.body.match(/!\[x\]\(https:\/\/gh\.test/g)).toHaveLength(2);

    const gl = fake([[/uploads/, (n) => Response.json({ url: `/uploads/${n}` })], [/notes/, () => Response.json({ id: 1 })]]);
    await gitlab({ token: "t", fetch: gl.fetch }).addComment!(input({ projectId: 1 }));
    expect(gl.calls.at(-1)!.body.body.match(/!\[x\]\(\/uploads/g)).toHaveLength(2);

    const jr = fake([[/attachments/, () => Response.json([{ id: "1" }])], [/comment/, () => Response.json({ id: "1" })]]);
    await jira({ baseUrl: "https://jira.test", token: "t", deployment: "datacenter", fetch: jr.fetch }).addComment!(input({ projectKey: "APP" }));
    expect(jr.calls.filter((c) => c.path.includes("attachments")).length).toBeGreaterThan(0);
    expect(jr.calls.at(-1)!.body.body).toContain(`snapticket-${report.id}.jpg`);
    expect(jr.calls.at(-1)!.body.body).toContain(`snapticket-${report.id}-2.png`);

    const posted: string[] = [];
    const lnFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "PUT") return new Response("");
      const { query, variables } = JSON.parse(String(init!.body));
      if (query.includes("fileUpload")) return Response.json({ data: { fileUpload: { success: true, uploadFile: { uploadUrl: "https://up.test/x", assetUrl: "https://uploads.linear.app/a", headers: [] } } } });
      posted.push(JSON.stringify(variables));
      return Response.json({ data: { commentCreate: { success: true } } });
    }) as typeof fetch;
    await linear({ apiKey: "k", fetch: lnFetch }).addComment!(input({ teamId: "t" }));
    expect(posted[0]!.match(/uploads\.linear\.app/g)).toHaveLength(2);
  });
});
