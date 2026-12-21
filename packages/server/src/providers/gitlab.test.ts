import { describe, expect, it, vi } from "vitest";
import { JPEG, makeCapture, makeReport, PNG } from "../fixtures";
import { ReportSchema } from "../schema";
import { renderMarkdown } from "../markdown";
import { gitlab, gitlabStatus, GitLabError, noQuickActions, type GitLabTarget } from "./gitlab";

const SCREENSHOT = { data: JPEG, type: "image/jpeg" as const, filename: "s.jpg" };
const target: GitLabTarget = { projectId: "acme/app" };
const PROJECT = "/api/v4/projects/acme%2Fapp";

type Handler = () => Response;

function fakeGitLab(overrides: Record<string, Handler> = {}) {
  const routes: Record<string, Handler> = {
    [`POST ${PROJECT}/uploads`]: () =>
      Response.json(
        { id: 5, alt: "s", url: "/uploads/66dbcd21/s.jpg", full_path: "/-/project/1/uploads/66dbcd21/s.jpg", markdown: "![s](/uploads/66dbcd21/s.jpg)" },
        { status: 201 },
      ),
    [`POST ${PROJECT}/issues`]: () => Response.json({ id: 900, iid: 12, web_url: "https://gitlab.com/acme/app/-/issues/12" }, { status: 201 }),
    ...overrides,
  };
  const calls: Array<{ method: string; path: string; headers: Headers; body: unknown }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname + url.search;
    const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, headers: new Headers(init?.headers), body });
    const handler = routes[`${method} ${path}`];
    return handler ? handler() : new Response('{"message":"404 Not found"}', { status: 404 });
  });
  const provider = gitlab({ token: "glpat-secret", fetch: fetchMock as typeof fetch });
  const issueBody = () => calls.find((c) => c.method === "POST" && c.path === `${PROJECT}/issues`)!.body as Record<string, string>;
  return { provider, calls, issueBody };
}

describe("gitlab", () => {
  it("dépose la capture puis crée l'issue avec le lien renvoyé", async () => {
    const { provider, calls, issueBody } = fakeGitLab();
    const result = await provider.createTicket({ report: makeReport(), screenshot: SCREENSHOT, target, locale: "fr" });

    expect(result).toEqual({ id: "12", key: "#12", url: "https://gitlab.com/acme/app/-/issues/12" });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([`POST ${PROJECT}/uploads`, `POST ${PROJECT}/issues`]);
    for (const call of calls) expect(call.headers.get("authorization")).toBe("Bearer glpat-secret");
    expect((calls[0]!.body as FormData).get("file")).toBeInstanceOf(Blob);
    expect(calls[0]!.headers.get("content-type")).toBeNull(); // fetch pose la frontière multipart

    expect(issueBody()).toMatchObject({ title: "[Bug] Le bouton Exporter déborde", labels: "bug" });
    expect(issueBody().description).toContain("![Capture](</uploads/66dbcd21/s.jpg>)");
  });

  it("si le dépôt de la capture échoue, l'issue part quand même avec une note", async () => {
    const { provider, issueBody } = fakeGitLab({ [`POST ${PROJECT}/uploads`]: () => new Response("too large", { status: 413 }) });
    const result = await provider.createTicket({ report: makeReport(), screenshot: SCREENSHOT, target, locale: "en" });
    expect(result.id).toBe("12");
    expect(issueBody().description).toContain("Screenshot not attached: GitLab rejected the file \\(HTTP 413\\).");
  });

  it("neutralise les quick actions dans la description (console) et les notes", async () => {
    const { provider, calls, issueBody } = fakeGitLab({
      [`POST ${PROJECT}/issues/12/notes`]: () => Response.json({ id: 1 }, { status: 201 }),
    });
    await provider.createTicket({
      report: makeReport({
        console: [{ level: "error", message: "```\n/close\n/assign @intrus\n/label ~x", at: "2026-12-21T10:00:00.000Z" }],
      }),
      target,
      locale: "fr",
    });
    const description = issueBody().description!;
    expect(description).not.toMatch(/^\//m);
    expect(description).toContain(" /close\n /assign @intrus");

    await provider.addComment!({ ref: { id: "12" }, target, markdown: "> x\n/close", trusted: false, locale: "fr" });
    expect(calls.at(-1)).toMatchObject({ path: `${PROJECT}/issues/12/notes`, body: { body: "> x\n /close" } });
    expect(noQuickActions("/a\n b\n/c")).toBe(" /a\n b\n /c");
  });

  it("labels par type, virgules refusées, type inconnu sans label", async () => {
    const { provider, calls } = fakeGitLab();
    await provider.createTicket({
      report: makeReport({ type: "question" }),
      target: { ...target, labels: { question: ["support", "a,b", " recette "] } },
      locale: "fr",
    });
    expect((calls.at(-1)!.body as Record<string, unknown>).labels).toBe("support,recette");
    await provider.createTicket({ report: makeReport({ type: "toString" }), target, locale: "fr" });
    expect((calls.at(-1)!.body as Record<string, unknown>).labels).toBeUndefined();
  });

  it("projet numérique et instance auto-hébergée", async () => {
    const fetchMock = vi.fn(async () => Response.json({ iid: 1, web_url: "https://git.acme.test/a/-/issues/1" }, { status: 201 }));
    const provider = gitlab({ token: "t", apiUrl: "https://git.acme.test/api/v4/", fetch: fetchMock as typeof fetch });
    await provider.createTicket({ report: makeReport(), target: { projectId: 42 }, locale: "fr" });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://git.acme.test/api/v4/projects/42/issues");
  });

  it("remonte une erreur typée et claire, sans le jeton", async () => {
    const { provider } = fakeGitLab({ [`POST ${PROJECT}/issues`]: () => new Response('{"message":"403 Forbidden"}', { status: 403 }) });
    const error = await provider.createTicket({ report: makeReport(), target, locale: "fr" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitLabError);
    expect((error as GitLabError).status).toBe(403);
    expect((error as Error).message).toMatch(/403 Forbidden/);
    expect((error as Error).message).not.toContain("glpat-secret");
  });

  it("getStatus : opened, opened + label à valider, closed", async () => {
    const { provider } = fakeGitLab({
      [`GET ${PROJECT}/issues/12`]: () => Response.json({ iid: 12, state: "opened", labels: ["bug", "To-Validate"] }),
    });
    expect(await provider.getStatus!({ id: "12" }, target)).toEqual({ status: "to_validate", label: "to-validate" });
    expect(gitlabStatus({ iid: 1, state: "opened", labels: ["bug"] }, "to-validate")).toEqual({ status: "open", label: "Open" });
    expect(gitlabStatus({ iid: 1, state: "closed" }, "to-validate")).toEqual({ status: "done", label: "Closed" });
    expect(gitlabStatus({ iid: 1, state: "locked" }, "to-validate").status).toBe("unknown");
  });

  it("setStatus : state_event close, ou reopen en retirant le label", async () => {
    const { provider, calls } = fakeGitLab({ [`PUT ${PROJECT}/issues/12`]: () => Response.json({ iid: 12 }) });
    await provider.setStatus!({ ref: { id: "12" }, target, status: "done", trusted: false });
    expect(calls.at(-1)).toMatchObject({ method: "PUT", body: { state_event: "close" } });
    await provider.setStatus!({ ref: { id: "12" }, target: { ...target, toValidateLabel: "QA" }, status: "reopened", trusted: true });
    expect(calls.at(-1)).toMatchObject({ method: "PUT", body: { state_event: "reopen", remove_labels: "QA" } });
  });
});

describe("gitlab : findByReport", () => {
  const report = makeReport();
  const since = new Date("2026-12-14T10:00:00.000Z");
  const description = noQuickActions(renderMarkdown(report, { locale: "fr" }));

  function fakeList(issues: unknown, status = 200) {
    const calls: URL[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      calls.push(new URL(String(input)));
      return status === 200 ? Response.json(issues) : new Response('{"message":"403 Forbidden"}', { status });
    });
    return { provider: gitlab({ token: "glpat-secret", fetch: fetchMock as typeof fetch }), calls };
  }

  it("cherche dans les descriptions du projet depuis la date demandée, et vérifie l'identifiant exact", async () => {
    const { provider, calls } = fakeList([
      // Recherche approximative (ILIKE ou plein texte) : des issues qui ne sont pas le bon ticket remontent aussi.
      { iid: 3, web_url: "https://gitlab.com/acme/app/-/issues/3", description: `Copie de ${report.id.slice(0, 8)}` },
      { iid: 4, description: null },
      { iid: 12, web_url: "https://gitlab.com/acme/app/-/issues/12", description },
    ]);
    const found = await provider.findByReport!({ reportId: report.id, project: "demo", target, since });

    expect(found).toEqual({ id: "12", key: "#12", url: "https://gitlab.com/acme/app/-/issues/12" });
    expect(calls[0]!.pathname).toBe(`${PROJECT}/issues`);
    expect(Object.fromEntries(calls[0]!.searchParams)).toEqual({
      search: report.id,
      in: "description",
      created_after: "2026-12-14T10:00:00.000Z",
      order_by: "created_at",
      sort: "desc",
      per_page: "10",
    });
  });

  it("aucun résultat vérifié, réponse inattendue ou identifiant invalide : undefined", async () => {
    const pasted = noQuickActions(renderMarkdown(makeReport({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", description: `\`${report.id}\`` }), { locale: "fr" }));
    expect(await fakeList([{ iid: 5, description: pasted }]).provider.findByReport!({ reportId: report.id, project: "demo", target, since })).toBeUndefined();
    expect(await fakeList({ message: "?" }).provider.findByReport!({ reportId: report.id, project: "demo", target, since })).toBeUndefined();
    const none = fakeList([]);
    expect(await none.provider.findByReport!({ reportId: "pas-un-uuid", project: "demo", target })).toBeUndefined();
    expect(none.calls).toHaveLength(0);
  });

  it("erreur typée, sans le jeton", async () => {
    const error = await fakeList([], 403).provider.findByReport!({ reportId: report.id, project: "demo", target, since }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitLabError);
    expect((error as Error).message).not.toContain("glpat-secret");
  });
});

describe("gitlab : plusieurs captures", () => {
  const IMAGES = [
    { data: JPEG, type: "image/jpeg" as const, filename: "snapticket-3f8a2c1e.jpeg", capture: 1 },
    { data: PNG, type: "image/png" as const, filename: "snapticket-3f8a2c1e-2.png", capture: 2 },
  ];
  const report = () => ReportSchema.parse(makeReport({ captures: [makeCapture(), makeCapture()] }));

  function fake(failing?: string) {
    const calls: Array<{ path: string; body: any }> = [];
    const provider = gitlab({
      token: "glpat-secret",
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input)).pathname;
        const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ path, body });
        if (path === `${PROJECT}/uploads`) {
          const name = ((body as FormData).get("file") as File).name;
          if (name === failing) return new Response('{"message":"403 Forbidden"}', { status: 403 });
          return Response.json({ url: `/uploads/hash/${name}` }, { status: 201 });
        }
        return Response.json({ iid: 12, web_url: "https://gitlab.com/acme/app/-/issues/12" }, { status: 201 });
      }) as typeof fetch,
    });
    return { provider, calls, issue: () => calls.find((c) => c.path === `${PROJECT}/issues`)!.body };
  }

  it("un dépôt par image, chaque lien dans sa capture ; libellé de dictée ajouté aux labels du type", async () => {
    const { provider, calls, issue } = fake();
    await provider.createTicket({ report: report(), screenshots: IMAGES, target, locale: "fr", labels: ["dictée", "a,b"] });
    expect(calls.filter((c) => c.path === `${PROJECT}/uploads`)).toHaveLength(2);
    expect(issue().labels).toBe("bug,dictée");
    expect(issue().description).toContain("![Capture 1](</uploads/hash/snapticket-3f8a2c1e.jpeg>)");
    expect(issue().description.split("#### Capture 2")[1]).toContain("![Capture 2](</uploads/hash/snapticket-3f8a2c1e-2.png>)");
  });

  it("une image refusée : l'autre reste, note et onWarning pour celle-ci", async () => {
    const { provider, issue } = fake("snapticket-3f8a2c1e-2.png");
    const onWarning = vi.fn();
    await provider.createTicket({ report: report(), screenshots: IMAGES, target, locale: "fr", onWarning });
    expect(issue().description).toContain("/uploads/hash/snapticket-3f8a2c1e.jpeg");
    expect(issue().description.split("#### Capture 2")[1]).toContain("_Capture non jointe : GitLab a refusé le fichier \\(HTTP 403\\)._");
    expect(onWarning).toHaveBeenCalledWith(expect.any(GitLabError), { action: "screenshot", capture: 2 });
  });
});
