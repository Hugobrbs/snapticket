import { describe, expect, it, vi } from "vitest";
import { JPEG, makeReport } from "../fixtures";
import { jira, jiraStatus, JiraError, pickTransition, type JiraOptions, type JiraTarget, type JiraTransition } from "./jira";
import type { AdfDoc } from "./jira-format";

const SCREENSHOT = { data: JPEG, type: "image/jpeg" as const, filename: "s.jpg" };
const FILENAME = "snapticket-3f8a2c1e-7b4d-4e2a-9c1f-0a1b2c3d4e5f.jpg";
const target: JiraTarget = { projectKey: "APP" };

type Handler = (body: unknown) => Response;

function fakeJira(options: Partial<JiraOptions> = {}, overrides: Record<string, Handler> = {}) {
  const v = options.deployment === "datacenter" || (!options.email && !options.deployment) ? 2 : 3;
  const api = `/rest/api/${v}`;
  const routes: Record<string, Handler> = {
    [`POST ${api}/issue`]: () => Response.json({ id: "10042", key: "APP-142", self: "x" }, { status: 201 }),
    [`POST ${api}/issue/APP-142/attachments`]: () => Response.json([{ id: "1", filename: FILENAME }]),
    [`PUT ${api}/issue/APP-142`]: () => new Response(null, { status: 204 }),
    ...overrides,
  };
  const calls: Array<{ method: string; path: string; headers: Headers; body: any }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const path = url.pathname + url.search;
    const body = init?.body instanceof FormData ? init.body : init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, headers: new Headers(init?.headers), body });
    const handler = routes[`${method} ${path}`];
    return handler ? handler(body) : new Response('{"errorMessages":["Issue does not exist"],"errors":{}}', { status: 404 });
  });
  const provider = jira({ baseUrl: "https://acme.atlassian.net", token: "jira-secret", fetch: fetchMock as typeof fetch, ...options });
  return { provider, calls, api };
}

const CLOUD = { email: "bot@acme.test" };
const DC = { baseUrl: "https://jira.acme.test/jira", deployment: "datacenter" as const };

function adfTexts(doc: AdfDoc): string {
  const walk = (node: { text?: string; content?: unknown[] }): string =>
    (node.text ?? "") + (node.content ?? []).map((child) => walk(child as typeof node)).join("");
  return doc.content.map(walk).join("\n");
}

describe("jira (Cloud, API v3, ADF)", () => {
  it("crée l'issue en ADF puis joint la capture", async () => {
    const { provider, calls } = fakeJira(CLOUD);
    const result = await provider.createTicket({ report: makeReport(), screenshot: SCREENSHOT, target, locale: "fr" });

    expect(result).toEqual({ id: "10042", key: "APP-142", url: "https://acme.atlassian.net/browse/APP-142" });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /rest/api/3/issue", "POST /rest/api/3/issue/APP-142/attachments"]);
    for (const call of calls) expect(call.headers.get("authorization")).toBe(`Basic ${btoa("bot@acme.test:jira-secret")}`);

    const fields = calls[0]!.body.fields;
    expect(fields).toMatchObject({
      project: { key: "APP" },
      issuetype: { name: "Bug" },
      summary: "[Bug] Le bouton Exporter déborde",
      priority: { name: "High" },
    });
    expect(fields.labels).toBeUndefined();
    expect(fields.description).toMatchObject({ version: 1, type: "doc" });
    expect(adfTexts(fields.description)).toContain(`Pièce jointe : ${FILENAME}`);
    expect(adfTexts(fields.description)).toContain("Sur 1440px le bouton sort de sa carte.");

    const upload = calls[1]!;
    expect(upload.headers.get("x-atlassian-token")).toBe("no-check");
    expect(upload.headers.get("content-type")).toBeNull();
    const file = (upload.body as FormData).get("file") as File;
    expect(file).toBeInstanceOf(Blob);
    expect(file.name).toBe(FILENAME);
  });

  it("si la pièce jointe échoue, le ticket existe et la description est corrigée", async () => {
    const { provider, calls } = fakeJira(CLOUD, {
      "POST /rest/api/3/issue/APP-142/attachments": () => new Response('{"errorMessages":["too big"]}', { status: 413 }),
    });
    const result = await provider.createTicket({ report: makeReport(), screenshot: SCREENSHOT, target, locale: "fr" });
    expect(result.key).toBe("APP-142");
    const update = calls.at(-1)!;
    expect(update).toMatchObject({ method: "PUT", path: "/rest/api/3/issue/APP-142" });
    const text = adfTexts(update.body.fields.description);
    expect(text).toContain("Capture non jointe : Jira a refusé le fichier (HTTP 413).");
    expect(text).not.toContain("Pièce jointe");
  });

  it("sans capture : ni pièce jointe ni mention", async () => {
    const { provider, calls } = fakeJira(CLOUD);
    await provider.createTicket({ report: makeReport(), target, locale: "fr" });
    expect(calls).toHaveLength(1);
    expect(adfTexts(calls[0]!.body.fields.description)).not.toContain("Capture");
  });

  it("type, labels et priorité configurables ; une idée devient une Task sans priorité", async () => {
    const { provider, calls } = fakeJira(CLOUD);
    const custom: JiraTarget = {
      ...target,
      issueTypes: { idea: "Story" },
      labels: { bug: ["recette", "front end"] },
      priorities: { major: "P1" },
    };
    await provider.createTicket({ report: makeReport(), target: custom, locale: "fr" });
    expect(calls.at(-1)!.body.fields).toMatchObject({ issuetype: { name: "Bug" }, labels: ["recette", "front-end"], priority: { name: "P1" } });

    await provider.createTicket({ report: makeReport({ type: "idea" }), target: custom, locale: "fr" });
    expect(calls.at(-1)!.body.fields.issuetype).toEqual({ name: "Story" });
    expect(calls.at(-1)!.body.fields.priority).toBeUndefined();

    await provider.createTicket({ report: makeReport({ type: "question" }), target: { ...target, priorities: false }, locale: "fr" });
    expect(calls.at(-1)!.body.fields.issuetype).toEqual({ name: "Task" });

    await provider.createTicket({ report: makeReport(), target: { ...target, priorities: false }, locale: "fr" });
    expect(calls.at(-1)!.body.fields.priority).toBeUndefined();
  });

  it("priorité hors écran, puis type Bug absent : nouvelles tentatives sans perdre le retour", async () => {
    let attempt = 0;
    const { provider, calls } = fakeJira(CLOUD, {
      "POST /rest/api/3/issue": () => {
        attempt++;
        if (attempt === 1)
          return Response.json({ errorMessages: [], errors: { priority: "Field 'priority' cannot be set." } }, { status: 400 });
        if (attempt === 2) return Response.json({ errorMessages: [], errors: { issuetype: "Specify a valid issue type" } }, { status: 400 });
        return Response.json({ id: "1", key: "APP-142" }, { status: 201 });
      },
    });
    await provider.createTicket({ report: makeReport(), target, locale: "fr" });
    expect(calls).toHaveLength(3);
    expect(calls[1]!.body.fields.priority).toBeUndefined();
    expect(calls[2]!.body.fields.issuetype).toEqual({ name: "Task" });
  });

  it("remonte une erreur typée avec le détail des champs, sans le jeton", async () => {
    const { provider } = fakeJira(CLOUD, {
      "POST /rest/api/3/issue": () => Response.json({ errorMessages: [], errors: { project: "valid project is required" } }, { status: 400 }),
    });
    const error = await provider.createTicket({ report: makeReport(), target, locale: "fr" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JiraError);
    expect((error as JiraError).status).toBe(400);
    expect((error as JiraError).fields).toEqual({ project: "valid project is required" });
    expect((error as Error).message).toContain("project: valid project is required");
    expect((error as Error).message).not.toContain("jira-secret");
  });

  it("description trop longue : console, requêtes et métadonnées réduites", async () => {
    const { provider, calls } = fakeJira(CLOUD);
    const big = "x".repeat(400);
    await provider.createTicket({
      report: makeReport({
        console: Array.from({ length: 50 }, (_, n) => ({ level: "error" as const, message: `${n} ${big}`, at: "2026-12-21T10:00:00.000Z" })),
        network: Array.from({ length: 50 }, (_, n) => ({ method: "GET", url: `/api/${n}/${big}`, status: 500, durationMs: 1, at: "2026-12-21T10:00:00.000Z" })),
        metadata: Object.fromEntries(Array.from({ length: 50 }, (_, n) => [`k${n}`, big])),
      }),
      target,
      locale: "fr",
    });
    const json = JSON.stringify(calls[0]!.body.fields.description);
    expect(json.length).toBeLessThanOrEqual(32_000);
    expect(json).not.toContain("Métadonnées");
    expect(json).toContain("Sur 1440px le bouton sort de sa carte.");
  });

  it("addComment en ADF", async () => {
    const { provider, calls } = fakeJira(CLOUD, { "POST /rest/api/3/issue/10042/comment": () => Response.json({ id: "1" }, { status: 201 }) });
    await provider.addComment!({ ref: { id: "10042", key: "APP-142" }, target, markdown: "> donnée\n\n**Message :** {code}", trusted: false, locale: "fr" });
    expect(calls.at(-1)!.body.body).toEqual({
      version: 1,
      type: "doc",
      content: [
        { type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: "donnée" }] }] },
        { type: "paragraph", content: [{ type: "text", text: "Message :", marks: [{ type: "strong" }] }, { type: "text", text: " {code}" }] },
      ],
    });
  });
});

describe("jira (Data Center, API v2, wiki)", () => {
  it("Bearer, chemin de contexte, description en wiki avec vignette de la pièce jointe", async () => {
    const { provider, calls } = fakeJira(DC, {
      "POST /jira/rest/api/2/issue": () => Response.json({ id: "7", key: "APP-142" }, { status: 201 }),
      "POST /jira/rest/api/2/issue/APP-142/attachments": () => Response.json([{ id: "1" }]),
    });
    const result = await provider.createTicket({ report: makeReport({ description: "{code}x{code} [a|b]" }), screenshot: SCREENSHOT, target, locale: "fr" });
    expect(result.url).toBe("https://jira.acme.test/jira/browse/APP-142");
    expect(calls.map((c) => c.path)).toEqual(["/jira/rest/api/2/issue", "/jira/rest/api/2/issue/APP-142/attachments"]);
    for (const call of calls) expect(call.headers.get("authorization")).toBe("Bearer jira-secret");
    const description = calls[0]!.body.fields.description as string;
    expect(typeof description).toBe("string");
    expect(description).toContain(`!${FILENAME}|thumbnail!`);
    expect(description).toContain("&#123;code&#125;x&#123;code&#125; &#91;a&#124;b&#93;");
  });

  it("addComment en wiki échappé", async () => {
    const { provider, calls } = fakeJira(DC, { "POST /jira/rest/api/2/issue/7/comment": () => Response.json({ id: "1" }, { status: 201 }) });
    await provider.addComment!({ ref: { id: "7" }, target, markdown: "> donnée\n\n*x* [y|z]", trusted: false, locale: "fr" });
    expect(calls.at(-1)!.body).toEqual({ body: "{quote}\ndonnée\n{quote}\n\n_x_ &#91;y&#124;z&#93;" });
  });

  it("le déploiement se déduit de l'e-mail ou du domaine", async () => {
    const atlassian = fakeJira({ email: undefined, baseUrl: "https://acme.atlassian.net" });
    await atlassian.provider.createTicket({ report: makeReport(), target, locale: "fr" }).catch(() => undefined);
    expect(atlassian.calls[0]!.path).toBe("/rest/api/3/issue");
    expect(atlassian.calls[0]!.headers.get("authorization")).toBe("Bearer jira-secret");
  });
});

describe("jira : statuts et transitions", () => {
  const transitions: JiraTransition[] = [
    { id: "11", name: "Start", to: { name: "In Progress", statusCategory: { key: "indeterminate" } } },
    { id: "21", name: "Send to QA", to: { name: "In Review", statusCategory: { key: "indeterminate" } } },
    { id: "31", name: "Done", to: { name: "Done", statusCategory: { key: "done" } } },
    { id: "41", name: "Reopen", to: { name: "To Do", statusCategory: { key: "new" } } },
  ];

  it("getStatus suit la catégorie de statut, le statut à valider est reconnu par son nom", async () => {
    const { provider, calls } = fakeJira(CLOUD, {
      "GET /rest/api/3/issue/10042?fields=status": () =>
        Response.json({ fields: { status: { name: "In Review", statusCategory: { key: "indeterminate" } } } }),
    });
    expect(await provider.getStatus!({ id: "10042" }, { ...target, toValidateStatus: "in review" })).toEqual({ status: "to_validate", label: "In Review" });
    expect(calls[0]!.path).toBe("/rest/api/3/issue/10042?fields=status");
    expect(await provider.getStatus!({ id: "10042" }, target)).toEqual({ status: "in_progress", label: "In Review" });

    expect(jiraStatus({ name: "To Do", statusCategory: { key: "new" } })).toEqual({ status: "open", label: "To Do" });
    expect(jiraStatus({ name: "Done", statusCategory: { key: "done" } })).toEqual({ status: "done", label: "Done" });
    expect(jiraStatus({ name: "Resolved", statusCategory: { id: 3 } }, "Resolved")).toEqual({ status: "to_validate", label: "Resolved" });
    expect(jiraStatus({ name: "Bizarre", statusCategory: { key: "undefined" } }).status).toBe("unknown");
  });

  it("pickTransition : catégorie done ou new, en évitant le statut à valider ; noms configurables", () => {
    const qa: JiraTarget = { ...target, toValidateStatus: "In Review" };
    expect(pickTransition(transitions, "done", qa)?.id).toBe("31");
    expect(pickTransition(transitions, "reopened", qa)?.id).toBe("41");
    expect(pickTransition(transitions.slice(0, 3), "reopened", qa)?.id).toBe("11"); // pas de « new » : en cours
    expect(pickTransition(transitions, "done", { ...qa, transitions: { done: "send to qa" } })?.id).toBe("21");
    expect(pickTransition(transitions, "reopened", { ...qa, transitions: { reopened: "In Progress" } })?.id).toBe("11");
    expect(pickTransition(transitions, "done", { ...qa, transitions: { done: "Inexistante" } })).toBeUndefined();
  });

  it("setStatus applique la transition choisie", async () => {
    const { provider, calls } = fakeJira(CLOUD, {
      "GET /rest/api/3/issue/10042/transitions": () => Response.json({ transitions }),
      "POST /rest/api/3/issue/10042/transitions": () => new Response(null, { status: 204 }),
    });
    await provider.setStatus!({ ref: { id: "10042" }, target, status: "done", trusted: false });
    expect(calls.at(-1)).toMatchObject({ method: "POST", body: { transition: { id: "31" } } });
    await provider.setStatus!({ ref: { id: "10042" }, target, status: "reopened", trusted: false });
    expect(calls.at(-1)).toMatchObject({ method: "POST", body: { transition: { id: "41" } } });
  });

  it("setStatus sans transition possible : rien si déjà dans l'état voulu, sinon erreur claire", async () => {
    const done = fakeJira(CLOUD, {
      "GET /rest/api/3/issue/10042/transitions": () => Response.json({ transitions: [transitions[3]] }),
      "GET /rest/api/3/issue/10042?fields=status": () => Response.json({ fields: { status: { name: "Done", statusCategory: { key: "done" } } } }),
    });
    await done.provider.setStatus!({ ref: { id: "10042" }, target, status: "done", trusted: false });
    expect(done.calls.some((c) => c.method === "POST")).toBe(false);

    const blocked = fakeJira(CLOUD, {
      "GET /rest/api/3/issue/10042/transitions": () => Response.json({ transitions: [] }),
      "GET /rest/api/3/issue/10042?fields=status": () => Response.json({ fields: { status: { name: "Blocked", statusCategory: { key: "indeterminate" } } } }),
    });
    await expect(blocked.provider.setStatus!({ ref: { id: "10042" }, target, status: "done", trusted: false })).rejects.toThrow(
      /aucune transition .* depuis « Blocked »/,
    );
  });
});
