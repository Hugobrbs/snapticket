import { describe, expect, it, vi } from "vitest";
import { JPEG, makeReport } from "../fixtures";
import { multica, multicaStatus, resolveRoute, type MulticaTarget } from "./multica";

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const VERIFIED = { email: "qa@acme.test", verified: true, via: "SSO" } as const;
const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function fakeMultica(overrides: { upload?: Response; labels?: Response } = {}) {
  const calls: Array<{ method: string; path: string; headers: Headers; body: unknown }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const path = url.pathname + url.search;
    const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init?.method ?? "GET", path, headers: new Headers(init?.headers), body });
    if (path === "/api/upload-file") {
      return overrides.upload ?? Response.json({ id: "att-1", url: "https://s3/x.jpg", markdown_url: "https://files/x.jpg" });
    }
    if (path === "/api/labels?resource_type=issue") {
      return (
        overrides.labels ??
        Response.json({ labels: [{ id: "lab-bug", name: "Bug", resource_type: "issue" }, { id: "lab-ux", name: "ux", resource_type: "issue" }] })
      );
    }
    if (path === "/api/issues") return Response.json({ id: "iss-1", identifier: "ACME-7" }, { status: 201 });
    return new Response("not found", { status: 404 });
  });
  const provider = multica({
    apiUrl: "https://api.multica.test",
    token: "mul_test",
    workspace: "acme",
    webUrl: "https://multica.test",
    headers: { "CF-Access-Client-Id": "id" },
    fetch: fetchMock as typeof fetch,
  });
  return { provider, calls };
}

const target: MulticaTarget = { projectId: PROJECT, agentId: AGENT };

describe("multica", () => {
  it("dépose la capture, résout les labels et crée l'issue assignée à l'agent", async () => {
    const { provider, calls } = fakeMultica();
    const result = await provider.createTicket({
      report: makeReport(),
      screenshot: { data: JPEG, type: "image/jpeg", filename: "s.jpg" },
      reporter: { email: "qa@acme.test", verified: true, via: "Cloudflare Access" },
      target,
      locale: "fr",
    });

    expect(result).toEqual({ id: "iss-1", key: "ACME-7", url: "https://multica.test/acme/issues/iss-1" });
    expect(calls.map((c) => c.path)).toEqual(["/api/upload-file", "/api/labels?resource_type=issue", "/api/issues"]);
    for (const call of calls) {
      expect(call.headers.get("authorization")).toBe("Bearer mul_test");
      expect(call.headers.get("x-workspace-slug")).toBe("acme");
      expect(call.headers.get("cf-access-client-id")).toBe("id");
    }
    expect((calls[0]!.body as FormData).get("file")).toBeInstanceOf(Blob);

    const issue = calls[2]!.body as Record<string, unknown>;
    expect(issue).toMatchObject({
      title: "[Bug] Le bouton Exporter déborde",
      status: "todo",
      priority: "high", // gravité « majeur »
      assignee_type: "agent",
      assignee_id: AGENT,
      project_id: PROJECT,
      attachment_ids: ["att-1"],
      label_ids: ["lab-bug"],
    });
    expect(issue.suppress_run).toBeUndefined();
    expect(issue.description).toContain("![Capture](<https://files/x.jpg>)");
    expect(issue.description).toContain("qa@acme.test");
    expect(issue.description).toContain("vérifié via Cloudflare Access");
  });

  it("une idée part en backlog, sans agent", async () => {
    const { provider, calls } = fakeMultica();
    await provider.createTicket({ report: makeReport({ type: "idea", severity: undefined }), target, locale: "fr" });
    const issue = calls.at(-1)!.body as Record<string, unknown>;
    expect(issue).toMatchObject({ status: "backlog", priority: "low", assignee_type: null, assignee_id: null });
    expect(issue.title).toBe("[Idée] Le bouton Exporter déborde");
  });

  it("une amélioration est assignée mais l'agent ne démarre pas (suppress_run)", async () => {
    const { provider, calls } = fakeMultica();
    await provider.createTicket({ report: makeReport({ type: "improvement" }), target, locale: "en", reporter: VERIFIED });
    expect(calls.at(-1)!.body).toMatchObject({ assignee_id: AGENT, status: "backlog", suppress_run: true });
  });

  it("un auteur non vérifié ne déclenche jamais l'agent, même pour un bug", async () => {
    const { provider, calls } = fakeMultica();
    await provider.createTicket({
      report: makeReport(),
      target,
      locale: "fr",
      reporter: { name: "Inconnu", verified: false },
    });
    expect(calls.at(-1)!.body).toMatchObject({ assignee_type: null, assignee_id: null, status: "todo" });
    await provider.createTicket({ report: makeReport(), target, locale: "fr" });
    expect(calls.at(-1)!.body).toMatchObject({ assignee_id: null });
  });

  it("allowUnverifiedAgent rétablit l'assignation sans auteur vérifié (choix explicite)", async () => {
    const { provider, calls } = fakeMultica();
    await provider.createTicket({ report: makeReport(), target: { ...target, allowUnverifiedAgent: true }, locale: "fr" });
    expect(calls.at(-1)!.body).toMatchObject({ assignee_id: AGENT });
  });

  it("un type nommé comme une propriété d'Object ne récupère pas de routage", async () => {
    const { provider, calls } = fakeMultica();
    await provider.createTicket({ report: makeReport({ type: "constructor" }), target, locale: "fr", reporter: VERIFIED });
    expect(calls.at(-1)!.body).toMatchObject({ status: "backlog", assignee_id: null });
  });

  it("sans agentId configuré, rien n'est assigné même pour un bug", async () => {
    const { provider, calls } = fakeMultica();
    await provider.createTicket({ report: makeReport(), target: { projectId: PROJECT }, locale: "fr" });
    expect(calls.at(-1)!.body).toMatchObject({ assignee_type: null, assignee_id: null });
  });

  it("si le dépôt de la capture échoue, le ticket est quand même créé avec une note", async () => {
    const { provider, calls } = fakeMultica({ upload: new Response("disabled", { status: 501 }) });
    await provider.createTicket({
      report: makeReport(),
      screenshot: { data: JPEG, type: "image/jpeg", filename: "s.jpg" },
      target,
      locale: "fr",
    });
    const issue = calls.at(-1)!.body as Record<string, unknown>;
    expect(issue.attachment_ids).toBeUndefined();
    expect(issue.description).toContain("Capture non jointe");
  });

  it("si l'API des labels échoue, le ticket part sans labels", async () => {
    const { provider, calls } = fakeMultica({ labels: new Response("ko", { status: 500 }) });
    await provider.createTicket({ report: makeReport(), target, locale: "fr" });
    expect((calls.at(-1)!.body as Record<string, unknown>).label_ids).toBeUndefined();
  });

  it("remonte une erreur claire si Multica refuse l'issue", async () => {
    const fetchMock = vi.fn(async () => new Response("unauthorized", { status: 401 }));
    const provider = multica({ apiUrl: "https://x.test", token: "mul_x", workspace: "w", fetch: fetchMock as typeof fetch });
    await expect(provider.createTicket({ report: makeReport(), target, locale: "fr" })).rejects.toThrow(/401/);
  });
});

describe("resolveRoute", () => {
  it("la configuration du projet surcharge le défaut, et la gravité fixe la priorité d'un bug", () => {
    expect(resolveRoute(makeReport({ severity: "blocking" }), {})).toMatchObject({ status: "todo", priority: "urgent" });
    expect(resolveRoute(makeReport(), { routing: { bug: { runAgent: false, priority: "low" } } })).toMatchObject({
      status: "todo",
      priority: "low",
      runAgent: false,
    });
    expect(resolveRoute(makeReport({ type: "custom" }), {})).toMatchObject({ status: "backlog", assignAgent: false });
  });
});

/** Faux Multica pour les tickets existants : GET/PUT /api/issues/{id}, POST /api/issues/{id}/comments. */
function fakeIssues(issue: Record<string, unknown> | Response = { id: "iss-1", status: "in_review" }, putResponse?: Response) {
  const calls: Array<{ method: string; path: string; body: unknown }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    calls.push({ method, path: url.pathname, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.pathname === "/api/issues/iss-1" && method === "GET") return issue instanceof Response ? issue : Response.json(issue);
    if (url.pathname === "/api/issues/iss-1" && method === "PUT") return putResponse ?? new Response(null, { status: 204 });
    if (url.pathname === "/api/issues/iss-1/comments" && method === "POST") return Response.json({ id: "c-1" }, { status: 201 });
    return new Response("not found", { status: 404 });
  });
  const provider = multica({ apiUrl: "https://api.multica.test", token: "mul_test", workspace: "acme", fetch: fetchMock as typeof fetch });
  return { provider, calls };
}

const REF = { id: "iss-1", key: "ACME-7" };

describe("multica : tickets existants", () => {
  it("getStatus ramène les statuts Multica au vocabulaire commun", async () => {
    const { provider, calls } = fakeIssues();
    expect(await provider.getStatus!(REF, target)).toEqual({ status: "to_validate", label: "In Review" });
    expect(calls).toEqual([{ method: "GET", path: "/api/issues/iss-1", body: undefined }]);

    expect(multicaStatus("backlog").status).toBe("open");
    expect(multicaStatus("todo").status).toBe("open");
    expect(multicaStatus("in_progress").status).toBe("in_progress");
    expect(multicaStatus("blocked").status).toBe("in_progress");
    expect(multicaStatus("done").status).toBe("done");
    expect(multicaStatus("cancelled")).toEqual({ status: "closed", label: "Cancelled" });
    expect(multicaStatus("waiting_customer")).toEqual({ status: "in_progress", label: "Waiting customer" });
    expect(multicaStatus("constructor").status).toBe("in_progress");
    expect(multicaStatus(undefined)).toEqual({ status: "unknown", label: "" });
  });

  it("getStatus remonte l'erreur de Multica (le handler en fait un statut unknown)", async () => {
    const { provider } = fakeIssues(new Response("ko", { status: 500 }));
    await expect(provider.getStatus!(REF, target)).rejects.toThrow(/500/);
  });

  it("auteur non vérifié : le commentaire ne réveille ni l'agent du projet ni l'agent assigné", async () => {
    const { provider, calls } = fakeIssues({ id: "iss-1", status: "in_review", assignee_type: "agent", assignee_id: "agent-humainement-assigne" });
    await provider.addComment!({ ref: REF, target, markdown: "> donnée", trusted: false, locale: "fr" });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /api/issues/iss-1", "POST /api/issues/iss-1/comments"]);
    expect(calls[1]!.body).toEqual({ content: "> donnée", suppress_agent_ids: [AGENT, "agent-humainement-assigne"] });
  });

  it("auteur non vérifié : si l'issue est illisible, le commentaire n'est pas posté", async () => {
    const { provider, calls } = fakeIssues(new Response("ko", { status: 503 }));
    await expect(provider.addComment!({ ref: REF, target, markdown: "x", trusted: false, locale: "fr" })).rejects.toThrow(/503/);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
  });

  it("auteur vérifié : commentaire posté tel quel, sans suppression", async () => {
    const { provider, calls } = fakeIssues();
    await provider.addComment!({ ref: REF, target, markdown: "ok", trusted: true, locale: "fr" });
    expect(calls).toEqual([{ method: "POST", path: "/api/issues/iss-1/comments", body: { content: "ok" } }]);
  });

  it("setStatus : done, réouverture en todo (ou reopenStatus), suppress_run sans auteur vérifié", async () => {
    const { provider, calls } = fakeIssues();
    await provider.setStatus!({ ref: REF, target, status: "done", trusted: true });
    await provider.setStatus!({ ref: REF, target, status: "reopened", trusted: false });
    await provider.setStatus!({ ref: REF, target: { ...target, reopenStatus: "in_progress" }, status: "reopened", trusted: true });
    await provider.setStatus!({ ref: REF, target: { ...target, allowUnverifiedAgent: true }, status: "reopened", trusted: false });
    expect(calls.map((c) => [c.method, c.path, c.body])).toEqual([
      ["PUT", "/api/issues/iss-1", { status: "done" }],
      ["PUT", "/api/issues/iss-1", { status: "todo", suppress_run: true }],
      ["PUT", "/api/issues/iss-1", { status: "in_progress" }],
      ["PUT", "/api/issues/iss-1", { status: "todo" }],
    ]);
  });

  it("encode l'identifiant dans le chemin", async () => {
    const { provider, calls } = fakeIssues();
    await provider.getStatus!({ id: "../admin?x=1" }, target).catch(() => {});
    expect(calls[0]!.path).toBe("/api/issues/..%2Fadmin%3Fx%3D1");
  });
});
