import { describe, expect, it, vi } from "vitest";
import { JPEG, makeCapture, makeReport, PNG } from "../fixtures";
import { ReportSchema } from "../schema";
import { renderMarkdown } from "../markdown";
import { github, githubStatus, GitHubError, type GitHubTarget } from "./github";

const REPORT_ID = "3f8a2c1e-7b4d-4e2a-9c1f-0a1b2c3d4e5f";
const ASSET_PATH = `screenshots/2026/12/${REPORT_ID}.jpg`;
const SCREENSHOT = { data: JPEG, type: "image/jpeg" as const, filename: "s.jpg" };
const target: GitHubTarget = { owner: "acme", repo: "app" };

type Handler = () => Response;

/** Faux GitHub : réponses par « MÉTHODE chemin », 404 sinon. */
function fakeGitHub(overrides: Record<string, Handler> = {}, repo: Record<string, unknown> = { private: true, default_branch: "main" }) {
  const routes: Record<string, Handler> = {
    "GET /repos/acme/app": () => Response.json(repo),
    "GET /repos/acme/app/git/ref/heads/snapticket-assets": () => new Response('{"message":"Not Found"}', { status: 404 }),
    "GET /repos/acme/app/git/ref/heads/main": () => Response.json({ ref: "refs/heads/main", object: { sha: "a".repeat(40) } }),
    "POST /repos/acme/app/git/refs": () => Response.json({ ref: "refs/heads/snapticket-assets" }, { status: 201 }),
    [`PUT /repos/acme/app/contents/${ASSET_PATH}`]: () =>
      Response.json({ content: { path: ASSET_PATH, html_url: `https://github.com/acme/app/blob/snapticket-assets/${ASSET_PATH}` } }, { status: 201 }),
    "POST /repos/acme/app/issues": () => Response.json({ number: 42, html_url: "https://github.com/acme/app/issues/42" }, { status: 201 }),
    ...overrides,
  };
  const calls: Array<{ method: string; path: string; headers: Headers; body: Record<string, unknown> | undefined }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname + url.search;
    calls.push({ method, path, headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const handler = routes[`${method} ${path}`];
    return handler ? handler() : new Response('{"message":"Not Found"}', { status: 404 });
  });
  const provider = github({ token: "ghp_secret", fetch: fetchMock as typeof fetch });
  const issueBody = () => calls.find((c) => c.method === "POST" && c.path === "/repos/acme/app/issues")!.body!;
  return { provider, calls, issueBody };
}

describe("github", () => {
  it("dépose la capture sur la branche dédiée (créée au besoin) puis crée l'issue", async () => {
    const { provider, calls, issueBody } = fakeGitHub();
    const result = await provider.createTicket({ report: makeReport(), screenshot: SCREENSHOT, target, locale: "fr" });

    expect(result).toEqual({ id: "42", key: "#42", url: "https://github.com/acme/app/issues/42" });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual([
      "GET /repos/acme/app",
      "GET /repos/acme/app/git/ref/heads/snapticket-assets",
      "GET /repos/acme/app/git/ref/heads/main",
      "POST /repos/acme/app/git/refs",
      `PUT /repos/acme/app/contents/${ASSET_PATH}`,
      "POST /repos/acme/app/issues",
    ]);
    for (const call of calls) {
      expect(call.headers.get("authorization")).toBe("Bearer ghp_secret");
      expect(call.headers.get("accept")).toBe("application/vnd.github+json");
      expect(call.headers.get("x-github-api-version")).toBe("2022-11-28");
      expect(call.headers.get("user-agent")).toBe("snapticket");
    }
    expect(calls[3]!.body).toEqual({ ref: "refs/heads/snapticket-assets", sha: "a".repeat(40) });
    expect(calls[4]!.body).toMatchObject({ branch: "snapticket-assets", content: btoa(String.fromCharCode(...JPEG)) });

    expect(issueBody()).toMatchObject({ title: "[Bug] Le bouton Exporter déborde", labels: ["bug"] });
    expect(issueBody().assignees).toBeUndefined();
    expect(issueBody().body).toContain(`![Capture](<https://github.com/acme/app/blob/snapticket-assets/${ASSET_PATH}?raw=true>)`);
  });

  it("réutilise la branche existante et met en cache le dépôt", async () => {
    const { provider, calls } = fakeGitHub({
      "GET /repos/acme/app/git/ref/heads/snapticket-assets": () => Response.json({ object: { sha: "b".repeat(40) } }),
    });
    await provider.createTicket({ report: makeReport(), screenshot: SCREENSHOT, target, locale: "fr" });
    await provider.createTicket({ report: makeReport(), screenshot: SCREENSHOT, target, locale: "fr" });
    const paths = calls.map((c) => `${c.method} ${c.path}`);
    expect(paths.filter((p) => p === "GET /repos/acme/app")).toHaveLength(1);
    expect(paths.filter((p) => p.includes("/git/ref"))).toHaveLength(1);
    expect(paths).not.toContain("POST /repos/acme/app/git/refs");
  });

  it("dépôt public : la capture n'est pas déposée, sauf allowPublicScreenshots", async () => {
    const pub = fakeGitHub({}, { private: false, visibility: "public", default_branch: "main" });
    await pub.provider.createTicket({ report: makeReport(), screenshot: SCREENSHOT, target, locale: "fr" });
    expect(pub.calls.some((c) => c.method === "PUT")).toBe(false);
    expect(pub.issueBody().body).toContain("Capture non jointe \\(dépôt public\\).");

    const allowed = fakeGitHub({}, { private: false, visibility: "public", default_branch: "main" });
    await allowed.provider.createTicket({
      report: makeReport(),
      screenshot: SCREENSHOT,
      target: { ...target, allowPublicScreenshots: true },
      locale: "en",
    });
    expect(allowed.calls.some((c) => c.method === "PUT")).toBe(true);
  });

  it("si le dépôt de la capture échoue, l'issue part quand même avec une note", async () => {
    const { provider, issueBody } = fakeGitHub({
      [`PUT /repos/acme/app/contents/${ASSET_PATH}`]: () => new Response("boom", { status: 500 }),
    });
    const result = await provider.createTicket({ report: makeReport(), screenshot: SCREENSHOT, target, locale: "fr" });
    expect(result.id).toBe("42");
    expect(issueBody().body).toContain("Capture non jointe : GitHub a refusé le fichier \\(HTTP 500\\).");
    expect(issueBody().body).not.toContain("![Capture]");
  });

  it("fichier déjà présent (rapport renvoyé) : le lien existant est réutilisé", async () => {
    const { provider, issueBody } = fakeGitHub({
      [`PUT /repos/acme/app/contents/${ASSET_PATH}`]: () => new Response('{"message":"sha wasn\'t supplied"}', { status: 422 }),
      [`GET /repos/acme/app/contents/${ASSET_PATH}?ref=snapticket-assets`]: () =>
        Response.json({ html_url: `https://github.com/acme/app/blob/snapticket-assets/${ASSET_PATH}` }),
    });
    await provider.createTicket({ report: makeReport(), screenshot: SCREENSHOT, target, locale: "fr" });
    expect(issueBody().body).toContain(`blob/snapticket-assets/${ASSET_PATH}?raw=true`);
  });

  it("labels par type et assignés ; le Copilot coding agent n'est assigné que pour un auteur vérifié", async () => {
    const custom: GitHubTarget = { ...target, labels: { idea: ["idée", "triage"] }, assignees: ["octocat", "Copilot"] };
    const { provider, calls } = fakeGitHub();
    await provider.createTicket({ report: makeReport({ type: "idea" }), target: custom, locale: "fr" });
    expect(calls.at(-1)!.body).toMatchObject({ labels: ["idée", "triage"], assignees: ["octocat"] });

    await provider.createTicket({
      report: makeReport({ type: "constructor" }),
      target: custom,
      locale: "fr",
      reporter: { email: "qa@acme.test", verified: true },
    });
    expect(calls.at(-1)!.body!.labels).toBeUndefined();
    expect(calls.at(-1)!.body!.assignees).toEqual(["octocat", "Copilot"]);
  });

  it("remonte une erreur typée et claire, sans le jeton", async () => {
    const { provider } = fakeGitHub({ "POST /repos/acme/app/issues": () => new Response('{"message":"Bad credentials"}', { status: 401 }) });
    const error = await provider.createTicket({ report: makeReport(), target, locale: "fr" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).status).toBe(401);
    expect((error as Error).message).toMatch(/POST \/repos\/acme\/app\/issues → 401 .*Bad credentials/);
    expect((error as Error).message).not.toContain("ghp_secret");
  });

  it("getStatus lit l'état, le motif de fermeture et le label à valider", async () => {
    const { provider } = fakeGitHub({
      "GET /repos/acme/app/issues/42": () => Response.json({ number: 42, state: "open", labels: [{ name: "To-Validate" }] }),
    });
    expect(await provider.getStatus!({ id: "42" }, target)).toEqual({ status: "to_validate", label: "to-validate" });

    expect(githubStatus({ number: 1, state: "open", labels: [] }, "to-validate")).toEqual({ status: "open", label: "Open" });
    expect(githubStatus({ number: 1, state: "open", status: { name: "In progress" } }, "x")).toEqual({ status: "in_progress", label: "In progress" });
    expect(githubStatus({ number: 1, state: "open", status: { name: "In review" } }, "x")).toEqual({ status: "to_validate", label: "In review" });
    expect(githubStatus({ number: 1, state: "closed", state_reason: "completed" }, "x")).toEqual({ status: "done", label: "Closed" });
    expect(githubStatus({ number: 1, state: "closed", state_reason: null }, "x").status).toBe("done");
    expect(githubStatus({ number: 1, state: "closed", state_reason: "not_planned" }, "x")).toEqual({ status: "closed", label: "Not planned" });
    expect(githubStatus({ number: 1, state: "closed", state_reason: "duplicate" }, "x").status).toBe("closed");
  });

  it("setStatus ferme (completed) ou rouvre en retirant le label", async () => {
    const { provider, calls } = fakeGitHub({
      "PATCH /repos/acme/app/issues/42": () => Response.json({ number: 42 }),
      "DELETE /repos/acme/app/issues/42/labels/%C3%A0%20valider": () => new Response('{"message":"Label does not exist"}', { status: 404 }),
    });
    await provider.setStatus!({ ref: { id: "42" }, target, status: "done", trusted: false });
    expect(calls.at(-1)).toMatchObject({ method: "PATCH", body: { state: "closed", state_reason: "completed" } });

    await provider.setStatus!({ ref: { id: "42" }, target: { ...target, toValidateLabel: "à valider" }, status: "reopened", trusted: false });
    expect(calls.at(-2)).toMatchObject({ method: "PATCH", body: { state: "open", state_reason: "reopened" } });
    expect(calls.at(-1)).toMatchObject({ method: "DELETE", path: "/repos/acme/app/issues/42/labels/%C3%A0%20valider" });
  });

  it("addComment poste le Markdown tel quel", async () => {
    const { provider, calls } = fakeGitHub({
      "POST /repos/acme/app/issues/42/comments": () => Response.json({ id: 1 }, { status: 201 }),
    });
    await provider.addComment!({ ref: { id: "42" }, target, markdown: "> donnée\n\nMessage", trusted: false, locale: "fr" });
    expect(calls.at(-1)).toMatchObject({ method: "POST", path: "/repos/acme/app/issues/42/comments", body: { body: "> donnée\n\nMessage" } });
  });

  it("GitHub Enterprise : apiUrl avec chemin", async () => {
    const fetchMock = vi.fn(async () => Response.json({ number: 3, html_url: "https://ghe.test/acme/app/issues/3" }, { status: 201 }));
    const provider = github({ token: "t", apiUrl: "https://ghe.test/api/v3/", fetch: fetchMock as typeof fetch });
    await provider.createTicket({ report: makeReport(), target, locale: "fr" });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://ghe.test/api/v3/repos/acme/app/issues");
  });
});

describe("github : findByReport", () => {
  const report = makeReport();
  const since = new Date("2026-12-14T10:00:00.000Z");
  const body = renderMarkdown(report, { locale: "fr" });
  const repoUrl = "https://api.github.com/repos/acme/app";

  /** Faux GET /search/issues : renvoie items, et garde l'URL et le signal de chaque appel. */
  function fakeSearch(items: unknown[], response?: () => Response) {
    const calls: Array<{ url: URL; signal?: AbortSignal | null; headers: Headers }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: new URL(String(input)), signal: init?.signal, headers: new Headers(init?.headers) });
      return response?.() ?? Response.json({ total_count: items.length, incomplete_results: false, items });
    });
    return { provider: github({ token: "ghp_secret", fetch: fetchMock as typeof fetch }), calls };
  }

  it("cherche l'identifiant entre guillemets dans le corps des issues du dépôt, depuis la date demandée", async () => {
    const { provider, calls } = fakeSearch([
      { number: 42, html_url: "https://github.com/acme/app/issues/42", body, repository_url: repoUrl },
    ]);
    const found = await provider.findByReport!({ reportId: report.id, project: "demo", target, since });

    expect(found).toEqual({ id: "42", key: "#42", url: "https://github.com/acme/app/issues/42" });
    expect(calls).toHaveLength(1);
    const { url, headers } = calls[0]!;
    expect(url.pathname).toBe("/search/issues");
    expect(url.searchParams.get("q")).toBe(`"${report.id}" repo:acme/app is:issue in:body created:>=2026-12-14`);
    expect(Object.fromEntries([...url.searchParams].filter(([k]) => k !== "q"))).toEqual({ sort: "created", order: "desc", per_page: "10" });
    expect(headers.get("authorization")).toBe("Bearer ghp_secret");
  });

  it("écarte les faux positifs de la recherche : identifiant absent, en texte libre, pull request, autre dépôt", async () => {
    // Le testeur a collé l'identifiant dans sa description, avec ou sans accents graves : le rendu l'échappe.
    const pasted = renderMarkdown(
      makeReport({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", description: `voir ${report.id} et \`${report.id}\`` }),
      { locale: "fr" },
    );
    expect(pasted).not.toContain(`\`${report.id}\``);
    const { provider } = fakeSearch([
      { number: 1, body: "Rien à voir", repository_url: repoUrl },
      { number: 2, body: pasted, repository_url: repoUrl },
      { number: 3, body, repository_url: repoUrl, pull_request: { url: "x" } },
      { number: 4, body, repository_url: "https://api.github.com/repos/acme/autre" },
      { number: 5, body: null, repository_url: repoUrl },
      { body, repository_url: repoUrl },
    ]);
    expect(await provider.findByReport!({ reportId: report.id, project: "demo", target, since })).toBeUndefined();
  });

  it("garde le premier résultat vérifié, même s'il n'est pas en tête", async () => {
    const { provider } = fakeSearch([
      { number: 1, body: `Mention ${report.id}`, repository_url: repoUrl },
      { number: 7, body, repository_url: repoUrl, html_url: "https://github.com/acme/app/issues/7" },
    ]);
    expect(await provider.findByReport!({ reportId: report.id, project: "demo", target, since })).toMatchObject({ id: "7" });
  });

  it("identifiant qui n'est pas un UUID : aucune requête", async () => {
    const { provider, calls } = fakeSearch([]);
    expect(await provider.findByReport!({ reportId: '" OR repo:autre/x', project: "demo", target })).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("erreur typée sans le jeton ; le signal de l'appelant interrompt l'appel", async () => {
    const { provider, calls } = fakeSearch([], () => new Response('{"message":"Validation Failed"}', { status: 422 }));
    const controller = new AbortController();
    controller.abort();
    const error = await provider
      .findByReport!({ reportId: report.id, project: "demo", target, since, signal: controller.signal })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GitHubError);
    expect((error as GitHubError).status).toBe(422);
    expect((error as Error).message).not.toContain("ghp_secret");
    expect(calls[0]!.signal?.aborted).toBe(true);
  });
});

describe("github : plusieurs captures", () => {
  const THIRD = `screenshots/2026/12/${REPORT_ID}-3.png`;
  const IMAGES = [
    { data: JPEG, type: "image/jpeg" as const, filename: "a.jpeg", capture: 1 },
    { data: PNG, type: "image/png" as const, filename: "b.png", capture: 3 },
  ];
  const report = () => ReportSchema.parse(makeReport({ captures: [makeCapture(), makeCapture({ hasImage: false }), makeCapture()] }));
  const put = (path: string) => () =>
    Response.json({ content: { html_url: `https://github.com/acme/app/blob/snapticket-assets/${path}` } }, { status: 201 });

  it("un fichier par capture ; liens dans leurs captures, libellé ajouté", async () => {
    const { provider, calls, issueBody } = fakeGitHub({ [`PUT /repos/acme/app/contents/${THIRD}`]: put(THIRD) });
    await provider.createTicket({ report: report(), screenshots: IMAGES, target, locale: "fr", labels: ["dictée"] });
    const puts = calls.filter((c) => c.method === "PUT").map((c) => c.path);
    expect(puts).toEqual([`/repos/acme/app/contents/${ASSET_PATH}`, `/repos/acme/app/contents/${THIRD}`]);
    expect(calls.find((c) => c.path.endsWith(THIRD))!.body).toMatchObject({ content: btoa(String.fromCharCode(...PNG)), message: `Snapticket : capture ${REPORT_ID} (3)` });
    expect(issueBody().labels).toEqual(["bug", "dictée"]);
    expect(issueBody().body).toContain(`![Capture 1](<https://github.com/acme/app/blob/snapticket-assets/${ASSET_PATH}?raw=true>)`);
    expect(String(issueBody().body).split("#### Capture 3")[1]).toContain(`![Capture 3](<https://github.com/acme/app/blob/snapticket-assets/${THIRD}?raw=true>)`);
  });

  it("dépôts en série : jamais deux commits en même temps sur la branche", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const provider = github({
      token: "ghp_secret",
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const path = new URL(String(input)).pathname;
        if (init?.method === "PUT") {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          inFlight--;
          return Response.json({ content: { html_url: `https://github.com/acme/app/blob/snapticket-assets/${path}` } }, { status: 201 });
        }
        if (path === "/repos/acme/app") return Response.json({ private: true, default_branch: "main" });
        if (path.endsWith("/git/ref/heads/snapticket-assets")) return Response.json({ object: { sha: "b".repeat(40) } });
        return Response.json({ number: 1 }, { status: 201 });
      }) as typeof fetch,
    });
    await provider.createTicket({ report: report(), screenshots: [...IMAGES, { ...IMAGES[0]!, capture: 2 }], target, locale: "fr" });
    expect(maxInFlight).toBe(1);
  });

  it("409 (branche avancée par un autre dépôt) : un second essai", async () => {
    let attempts = 0;
    const { provider, calls, issueBody } = fakeGitHub({
      [`PUT /repos/acme/app/contents/${THIRD}`]: () => (++attempts === 1 ? new Response('{"message":"is at x but expected y"}', { status: 409 }) : put(THIRD)()),
    });
    await provider.createTicket({ report: report(), screenshots: IMAGES, target, locale: "fr" });
    expect(calls.filter((c) => c.path.endsWith(THIRD))).toHaveLength(2);
    expect(String(issueBody().body)).toContain(`${THIRD}?raw=true`);
  });

  it("une image refusée : note à sa place, l'autre est déposée, onWarning avec son numéro de capture", async () => {
    const { provider, issueBody } = fakeGitHub({ [`PUT /repos/acme/app/contents/${THIRD}`]: () => new Response("boom", { status: 500 }) });
    const onWarning = vi.fn();
    const result = await provider.createTicket({ report: report(), screenshots: IMAGES, target, locale: "fr", onWarning });
    expect(result.id).toBe("42");
    const body = String(issueBody().body);
    expect(body).toContain(`${ASSET_PATH}?raw=true`);
    expect(body.split("#### Capture 3")[1]).toContain("_Capture non jointe : GitHub a refusé le fichier \\(HTTP 500\\)._");
    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(onWarning).toHaveBeenCalledWith(expect.any(GitHubError), { action: "screenshot", capture: 3 });
  });

  it("dépôt public : aucune image déposée, une note pour chacune", async () => {
    const { provider, calls, issueBody } = fakeGitHub({}, { private: false, visibility: "public", default_branch: "main" });
    await provider.createTicket({ report: report(), screenshots: IMAGES, target, locale: "fr" });
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
    expect(String(issueBody().body).match(/Capture non jointe \\\(dépôt public\\\)\./g)).toHaveLength(2);
  });
});
