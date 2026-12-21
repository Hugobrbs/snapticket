import { describe, expect, it, vi } from "vitest";
import { JPEG, makeCapture, makeReport, PNG } from "../fixtures";
import { ReportSchema } from "../schema";
import { renderMarkdown } from "../markdown";
import { linear, linearStatus, LinearError, pickState, plainDestinations, type LinearTarget } from "./linear";

const SCREENSHOT = { data: JPEG, type: "image/jpeg" as const, filename: "s.jpg" };
const target: LinearTarget = { teamId: "team-1" };
const ASSET = "https://uploads.linear.app/ws/abc/s.jpg";
const UPLOAD_URL = "https://storage.googleapis.com/linear-uploads/abc?X-Goog-Signature=sig";

type Operation = (variables: Record<string, any>) => Response;

/** Faux Linear : réponses par nom d'opération GraphQL (SnapticketXxx), dépôt signé sur UPLOAD_URL. */
function fakeLinear(overrides: Record<string, Operation> = {}, put: () => Response = () => new Response(null, { status: 200 })) {
  const operations: Record<string, Operation> = {
    SnapticketFileUpload: () =>
      Response.json({
        data: {
          fileUpload: {
            success: true,
            uploadFile: { uploadUrl: UPLOAD_URL, assetUrl: ASSET, headers: [{ key: "x-goog-meta-id", value: "42" }] },
          },
        },
      }),
    SnapticketIssueCreate: () =>
      Response.json({ data: { issueCreate: { success: true, issue: { id: "uuid-1", identifier: "ENG-12", url: "https://linear.app/acme/issue/ENG-12" } } } }),
    ...overrides,
  };
  const graphql: Array<{ operation: string; variables: Record<string, any>; headers: Headers }> = [];
  const puts: Array<{ url: string; headers: Headers; body: unknown }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === UPLOAD_URL) {
      puts.push({ url, headers: new Headers(init?.headers), body: init?.body });
      return put();
    }
    const { query, variables } = JSON.parse(String(init?.body));
    const operation = /(?:mutation|query) (\w+)/.exec(query)![1]!;
    graphql.push({ operation, variables, headers: new Headers(init?.headers) });
    const handler = operations[operation];
    return handler ? handler(variables) : Response.json({ errors: [{ message: `unexpected ${operation}` }] }, { status: 400 });
  });
  const provider = linear({ apiKey: "lin_api_secret", fetch: fetchMock as typeof fetch });
  const created = () => graphql.find((g) => g.operation === "SnapticketIssueCreate")!.variables.input;
  return { provider, graphql, puts, created, fetchMock };
}

describe("linear", () => {
  it("dépose la capture (URL signée) puis crée l'issue avec l'assetUrl", async () => {
    const { provider, graphql, puts, created } = fakeLinear();
    const result = await provider.createTicket({
      report: makeReport(),
      screenshot: SCREENSHOT,
      target: { ...target, projectId: "proj-1", labelIds: { bug: ["lab-bug"] } },
      locale: "fr",
    });

    expect(result).toEqual({ id: "uuid-1", key: "ENG-12", url: "https://linear.app/acme/issue/ENG-12" });
    expect(graphql.map((g) => g.operation)).toEqual(["SnapticketFileUpload", "SnapticketIssueCreate"]);
    for (const call of graphql) expect(call.headers.get("authorization")).toBe("lin_api_secret");
    expect(graphql[0]!.variables).toEqual({ contentType: "image/jpeg", filename: "s.jpg", size: JPEG.byteLength });

    expect(puts).toHaveLength(1);
    expect(puts[0]!.headers.get("content-type")).toBe("image/jpeg");
    expect(puts[0]!.headers.get("x-goog-meta-id")).toBe("42");
    expect(puts[0]!.headers.get("authorization")).toBeNull(); // la clé ne part pas vers le stockage

    expect(created()).toMatchObject({
      teamId: "team-1",
      projectId: "proj-1",
      labelIds: ["lab-bug"],
      priority: 2, // gravité « majeur »
      title: "[Bug] Le bouton Exporter déborde",
    });
    // Adresses connues sans chevrons (forme reconnue par tous les éditeurs Markdown).
    expect(created().description).toContain(`![Capture](${ASSET})`);
    expect(created().description).toContain("[Profil](https://recette.acme.test/profil?tab=1)");
  });

  it("sans capture ni gravité : pas de dépôt, pas de priorité, pas de projet", async () => {
    const { provider, graphql, created } = fakeLinear();
    await provider.createTicket({ report: makeReport({ type: "idea", severity: undefined }), target, locale: "en" });
    expect(graphql.map((g) => g.operation)).toEqual(["SnapticketIssueCreate"]);
    expect(created().priority).toBeUndefined();
    expect(created().projectId).toBeUndefined();
    expect(created().labelIds).toBeUndefined();
    expect(created().title).toBe("[Idea] Le bouton Exporter déborde");
  });

  it("si le dépôt de la capture échoue, l'issue part quand même avec une note", async () => {
    const { provider, created } = fakeLinear({}, () => new Response("forbidden", { status: 403 }));
    const result = await provider.createTicket({ report: makeReport(), screenshot: SCREENSHOT, target, locale: "fr" });
    expect(result.id).toBe("uuid-1");
    expect(created().description).toContain("Capture non jointe : Linear a refusé le fichier \\(HTTP 403\\).");
    expect(created().description).not.toContain(ASSET);
  });

  it("erreur GraphQL (HTTP 200 ou 400) : erreur typée avec le message de Linear, sans la clé", async () => {
    const ok200 = fakeLinear({ SnapticketIssueCreate: () => Response.json({ errors: [{ message: "Entity not found: Team" }], data: null }) });
    const error = await ok200.provider.createTicket({ report: makeReport(), target, locale: "fr" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LinearError);
    expect((error as Error).message).toContain("Entity not found: Team");
    expect((error as Error).message).not.toContain("lin_api_secret");

    const bad = fakeLinear({ SnapticketIssueCreate: () => Response.json({ errors: [{ message: "Authentication required" }] }, { status: 401 }) });
    await expect(bad.provider.createTicket({ report: makeReport(), target, locale: "fr" })).rejects.toMatchObject({ status: 401 });

    const refused = fakeLinear({ SnapticketIssueCreate: () => Response.json({ data: { issueCreate: { success: false } } }) });
    await expect(refused.provider.createTicket({ report: makeReport(), target, locale: "fr" })).rejects.toThrow(/issueCreate/);
  });

  it("getStatus suit le type d'état, l'état à valider est reconnu par son nom", async () => {
    const { provider, graphql } = fakeLinear({
      SnapticketIssueState: () => Response.json({ data: { issue: { state: { name: "In Review", type: "started" } } } }),
    });
    expect(await provider.getStatus!({ id: "uuid-1" }, { ...target, toValidateState: "in review" })).toEqual({ status: "to_validate", label: "In Review" });
    expect(graphql.at(-1)!.variables).toEqual({ id: "uuid-1" });
    expect(await provider.getStatus!({ id: "uuid-1" }, target)).toEqual({ status: "in_progress", label: "In Review" });

    expect(linearStatus({ name: "Backlog", type: "backlog" }).status).toBe("open");
    expect(linearStatus({ name: "Triage", type: "triage" }).status).toBe("open");
    expect(linearStatus({ name: "Todo", type: "unstarted" }).status).toBe("open");
    expect(linearStatus({ name: "Done", type: "completed" })).toEqual({ status: "done", label: "Done" });
    expect(linearStatus({ name: "Canceled", type: "canceled" }).status).toBe("closed");
    expect(linearStatus({ name: "Duplicate", type: "duplicate" }).status).toBe("closed");
    expect(linearStatus(undefined).status).toBe("unknown");
  });

  it("setStatus choisit l'état completed / unstarted de l'équipe de l'issue", async () => {
    const states = [
      { id: "s-backlog", name: "Backlog", type: "backlog", position: 0 },
      { id: "s-todo", name: "Todo", type: "unstarted", position: 1 },
      { id: "s-done-2", name: "Shipped", type: "completed", position: 5 },
      { id: "s-done", name: "Done", type: "completed", position: 3 },
    ];
    const { provider, graphql } = fakeLinear({
      SnapticketTeamStates: () => Response.json({ data: { issue: { team: { states: { nodes: states } } } } }),
      SnapticketIssueUpdate: () => Response.json({ data: { issueUpdate: { success: true } } }),
    });
    await provider.setStatus!({ ref: { id: "uuid-1" }, target, status: "done", trusted: false });
    expect(graphql.at(-1)).toMatchObject({ operation: "SnapticketIssueUpdate", variables: { id: "uuid-1", input: { stateId: "s-done" } } });
    await provider.setStatus!({ ref: { id: "uuid-1" }, target, status: "reopened", trusted: false });
    expect(graphql.at(-1)!.variables.input).toEqual({ stateId: "s-todo" });

    expect(pickState(states.filter((s) => s.type !== "unstarted"), "reopened")?.id).toBe("s-backlog");
    expect(pickState([], "done")).toBeUndefined();
  });

  it("addComment via commentCreate", async () => {
    const { provider, graphql } = fakeLinear({
      SnapticketCommentCreate: () => Response.json({ data: { commentCreate: { success: true } } }),
    });
    await provider.addComment!({ ref: { id: "uuid-1" }, target, markdown: "> donnée\n\nMessage", trusted: false, locale: "fr" });
    expect(graphql.at(-1)!.variables).toEqual({ input: { issueId: "uuid-1", body: "> donnée\n\nMessage" } });
  });

  it("plainDestinations retire les chevrons des destinations, jamais dans le texte échappé", () => {
    expect(plainDestinations("[P](<https://a.test/x_(1)?q=2>) ![C](<https://u.test/i.jpg>)")).toBe(
      "[P](https://a.test/x_%281%29?q=2) ![C](https://u.test/i.jpg)",
    );
    const escaped = "\\[x\\]\\(\\<https://evil.test\\>\\)";
    expect(plainDestinations(escaped)).toBe(escaped);
  });
});

describe("linear : findByReport", () => {
  const report = makeReport();
  const since = new Date("2026-12-14T10:00:00.000Z");
  // Ce que Linear a reçu à la création (destinations sans chevrons).
  const description = plainDestinations(renderMarkdown(report, { locale: "fr" }));
  const found = (nodes: unknown[]) => () => Response.json({ data: { issues: { nodes } } });

  it("filtre en base (équipe, description, date de création) puis vérifie l'identifiant exact", async () => {
    const { provider, graphql } = fakeLinear({
      SnapticketFindByReport: found([
        { id: "uuid-0", identifier: "ENG-1", url: "https://linear.app/acme/issue/ENG-1", description: `Doublon de ${report.id} ?` },
        { id: "uuid-1", identifier: "ENG-12", url: "https://linear.app/acme/issue/ENG-12", description },
      ]),
    });
    const result = await provider.findByReport!({ reportId: report.id, project: "demo", target, since });

    expect(result).toEqual({ id: "uuid-1", key: "ENG-12", url: "https://linear.app/acme/issue/ENG-12" });
    expect(graphql).toHaveLength(1);
    expect(graphql[0]!.variables).toEqual({
      filter: { team: { id: { eq: "team-1" } }, description: { contains: report.id }, createdAt: { gte: "2026-12-14T10:00:00.000Z" } },
    });
    expect(graphql[0]!.headers.get("authorization")).toBe("lin_api_secret");
  });

  it("aucun ticket vérifié, ou identifiant invalide : undefined ; erreur GraphQL : LinearError sans la clé", async () => {
    const none = fakeLinear({ SnapticketFindByReport: found([{ id: "uuid-0", description: null }, { identifier: "ENG-2", description }]) });
    expect(await none.provider.findByReport!({ reportId: report.id, project: "demo", target, since })).toBeUndefined();
    expect(await none.provider.findByReport!({ reportId: "pas-un-uuid", project: "demo", target })).toBeUndefined();
    expect(none.graphql).toHaveLength(1);

    const failing = fakeLinear({ SnapticketFindByReport: () => Response.json({ errors: [{ message: "Invalid filter" }] }, { status: 400 }) });
    const error = await failing.provider.findByReport!({ reportId: report.id, project: "demo", target }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LinearError);
    expect((error as Error).message).toContain("Invalid filter");
    expect((error as Error).message).not.toContain("lin_api_secret");
  });
});

describe("linear : plusieurs captures", () => {
  const IMAGES = [
    { data: JPEG, type: "image/jpeg" as const, filename: "snapticket-3f8a2c1e.jpeg", capture: 1 },
    { data: PNG, type: "image/png" as const, filename: "snapticket-3f8a2c1e-2.png", capture: 2 },
  ];
  const report = () => ReportSchema.parse(makeReport({ captures: [makeCapture(), makeCapture()] }));

  it("un fileUpload et un PUT par image ; libellés par nom ignorés (Linear ne prend que des UUID)", async () => {
    const assets: Record<string, string> = {};
    const { provider, graphql, puts, created } = fakeLinear({
      SnapticketFileUpload: (variables) => {
        assets[variables.filename] = `https://uploads.linear.app/ws/${variables.filename}`;
        return Response.json({ data: { fileUpload: { success: true, uploadFile: { uploadUrl: UPLOAD_URL, assetUrl: assets[variables.filename], headers: [] } } } });
      },
    });
    await provider.createTicket({ report: report(), screenshots: IMAGES, target: { ...target, labelIds: { bug: ["lab-bug"] } }, locale: "fr", labels: ["dictée"] });
    expect(graphql.filter((g) => g.operation === "SnapticketFileUpload").map((g) => [g.variables.filename, g.variables.contentType, g.variables.size])).toEqual([
      ["snapticket-3f8a2c1e.jpeg", "image/jpeg", JPEG.byteLength],
      ["snapticket-3f8a2c1e-2.png", "image/png", PNG.byteLength],
    ]);
    expect(puts).toHaveLength(2);
    expect(created().labelIds).toEqual(["lab-bug"]);
    expect(created().description).toContain("![Capture 1](https://uploads.linear.app/ws/snapticket-3f8a2c1e.jpeg)");
    expect(created().description.split("#### Capture 2")[1]).toContain("![Capture 2](https://uploads.linear.app/ws/snapticket-3f8a2c1e-2.png)");
  });

  it("un dépôt refusé : note à sa place, onWarning pour cette capture", async () => {
    let n = 0;
    const { provider, created } = fakeLinear({}, () => new Response(null, { status: ++n === 2 ? 403 : 200 }));
    const onWarning = vi.fn();
    await provider.createTicket({ report: report(), screenshots: IMAGES, target, locale: "fr", onWarning });
    expect(created().description.split("#### Capture 2")[1]).toContain("_Capture non jointe : Linear a refusé le fichier \\(HTTP 403\\)._");
    expect(onWarning).toHaveBeenCalledWith(expect.any(LinearError), { action: "screenshot", capture: 2 });
  });
});
