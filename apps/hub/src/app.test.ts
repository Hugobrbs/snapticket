import { describe, expect, it, vi } from "vitest";
import { memoryProvider, type MulticaTarget, type Provider } from "@snapticket/server";
import { createHub } from "./app";
import { configWarnings, loadConfig } from "./config";

const PROJECT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const env = {
  MULTICA_TOKEN: "mul_test",
  SNAPTICKET_CONFIG_JSON: JSON.stringify({
    locale: "fr",
    multica: { apiUrl: "https://api.multica.test", workspace: "acme" },
    projects: { "client-a": { origins: ["https://recette.client-a.fr"], target: { projectId: PROJECT } } },
  }),
};

const report = {
  version: 1,
  id: "3f8a2c1e-7b4d-4e2a-9c1f-0a1b2c3d4e5f",
  project: "client-a",
  type: "bug",
  title: "Erreur au login",
  page: { url: "https://recette.client-a.fr/login", title: "Login" },
  environment: {
    viewport: { width: 1, height: 1 },
    screen: { width: 1, height: 1 },
    devicePixelRatio: 1,
    userAgent: "test",
    language: "fr",
    timezone: "Europe/Paris",
    colorScheme: "light",
  },
  createdAt: "2026-12-21T10:00:00.000Z",
};

describe("loadConfig", () => {
  it("lit la configuration JSON et exige le jeton Multica", () => {
    expect(loadConfig(env).projects["client-a"]!.target.projectId).toBe(PROJECT);
    expect(() => loadConfig({ ...env, MULTICA_TOKEN: undefined })).toThrow(/MULTICA_TOKEN/);
    expect(() => loadConfig({ MULTICA_TOKEN: "x" })).toThrow(/SNAPTICKET_CONFIG/);
  });
});

describe("hub", () => {
  it("expose /health et /v1/reports, transmet la cible du projet au fournisseur", async () => {
    const createTicket = vi.fn(async () => ({ id: "1", key: "APP-1" }));
    const provider: Provider<MulticaTarget> = { name: "fake", createTicket };
    const hub = createHub(loadConfig(env), provider);

    expect((await hub(new Request("https://hub.test/health"))).status).toBe(200);
    expect((await hub(new Request("https://hub.test/nope"))).status).toBe(404);

    const res = await hub(
      new Request("https://hub.test/v1/reports", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://recette.client-a.fr" },
        body: JSON.stringify(report),
      }),
    );
    expect(res.status).toBe(201);
    expect(res.headers.get("access-control-allow-origin")).toBe("https://recette.client-a.fr");
    expect(createTicket).toHaveBeenCalledWith(expect.objectContaining({ target: { projectId: PROJECT }, locale: "fr" }));
  });
});

describe("hub en mode memory", () => {
  it("fonctionne sans jeton Multica, sert le widget et affiche les tickets reçus", async () => {
    const config = loadConfig({
      PORT: "4747",
      SNAPTICKET_CONFIG_JSON: JSON.stringify({ provider: "memory", projects: { "client-a": { origins: ["https://recette.client-a.fr"] } } }),
    });
    const hub = createHub(config);

    const script = await hub(new Request("http://localhost:4747/snapticket.js"));
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("javascript");
    expect(await script.text()).toContain("Snapticket");
    const etag = script.headers.get("etag")!;
    const revalidated = await hub(new Request("http://localhost:4747/snapticket.js", { headers: { "if-none-match": etag } }));
    expect(revalidated.status).toBe(304);

    const res = await hub(
      new Request("http://localhost:4747/v1/reports", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://recette.client-a.fr" },
        body: JSON.stringify(report),
      }),
    );
    expect(await res.json()).toEqual({ id: "1", key: "LOCAL-1", url: "http://localhost:4747/tickets/1" });
    expect(await (await hub(new Request("http://localhost:4747/tickets"))).text()).toContain("LOCAL-1");
    expect(await (await hub(new Request("http://localhost:4747/tickets/1"))).text()).toContain("Erreur au login");
  });

  it("exige la section multica avec provider multica", () => {
    expect(() =>
      loadConfig({ MULTICA_TOKEN: "x", SNAPTICKET_CONFIG_JSON: JSON.stringify({ projects: { a: {} } }) }),
    ).toThrow(/multica/);
  });

  it("mode memory : écoute en local, refusé en production, en-têtes de sécurité", async () => {
    const json = JSON.stringify({ provider: "memory", projects: { a: { origins: ["http://localhost:5173"] } } });
    expect(loadConfig({ SNAPTICKET_CONFIG_JSON: json }).host).toBe("127.0.0.1");
    expect(() => loadConfig({ SNAPTICKET_CONFIG_JSON: json, NODE_ENV: "production" })).toThrow(/memory/);
    const hub = createHub(loadConfig({ SNAPTICKET_CONFIG_JSON: json }));
    const page = await hub(new Request("http://localhost:3000/tickets"));
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(page.headers.get("x-content-type-options")).toBe("nosniff");
    const script = await hub(new Request("http://localhost:3000/snapticket.js"));
    expect(script.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
  });
});

describe("avertissements de configuration", () => {
  it("signale un agent sans identité vérifiée, allowUnverifiedAgent et l'origine *", () => {
    const config = loadConfig({
      MULTICA_TOKEN: "x",
      SNAPTICKET_CONFIG_JSON: JSON.stringify({
        multica: { apiUrl: "https://api.multica.test", workspace: "acme" },
        projects: {
          a: { target: { agentId: PROJECT } },
          b: { origins: ["*"], target: { agentId: PROJECT, allowUnverifiedAgent: true } },
        },
      }),
    });
    expect(config.trustProxy).toBe(false);
    const warnings = configWarnings(config).join("\n");
    expect(warnings).toMatch(/a : agentId configuré sans identité vérifiée/);
    expect(warnings).toMatch(/b : origins \["\*"\]/);
    expect(warnings).toMatch(/b : allowUnverifiedAgent/);
  });
});

describe("mémoire des tickets", () => {
  it("dataDir (ou SNAPTICKET_DATA_DIR) : les tickets survivent à un redémarrage du hub", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "snapticket-hub-"));
    try {
      const env = {
        SNAPTICKET_DATA_DIR: dir,
        GITLAB_TOKEN: "x",
        SNAPTICKET_CONFIG_JSON: JSON.stringify({
          provider: "gitlab",
          projects: { "client-a": { origins: ["https://recette.client-a.fr"], target: { projectId: 1 } } },
        }),
      };
      // L'outil de tickets garde ses tickets entre deux démarrages du hub : on le simule.
      const tool = memoryProvider({ baseUrl: "https://gitlab.test" });
      const key = "k".repeat(43);
      const post = (hub: ReturnType<typeof createHub>) =>
        hub(
          new Request("http://localhost:3000/v1/reports?project=client-a", {
            method: "POST",
            headers: { "content-type": "application/json", origin: "https://recette.client-a.fr", "x-snapticket-key": key },
            body: JSON.stringify({ ...report, project: "client-a" }),
          }),
        );
      expect((await post(createHub(loadConfig(env), tool as never))).status).toBe(201);
      await new Promise((r) => setTimeout(r, 50));
      const restarted = createHub(loadConfig(env), tool as never);
      const mine = await restarted(
        new Request("http://localhost:3000/v1/reports?project=client-a&action=mine", {
          headers: { origin: "https://recette.client-a.fr", "x-snapticket-key": key },
        }),
      );
      expect(mine.status).toBe(200);
      expect((await mine.json()).tickets).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("autres outils de tickets", () => {
  const json = (config: object) => JSON.stringify(config);

  it("GitHub : secret dans GITHUB_TOKEN, cible validée", () => {
    const config = {
      provider: "github",
      projects: { app: { origins: ["https://recette.app.test"], target: { owner: "acme", repo: "app" } } },
    };
    expect(() => loadConfig({ SNAPTICKET_CONFIG_JSON: json(config) })).toThrow(/GITHUB_TOKEN/);
    const loaded = loadConfig({ SNAPTICKET_CONFIG_JSON: json(config), GITHUB_TOKEN: "x" });
    expect(loaded.projects.app!.target).toEqual({ owner: "acme", repo: "app" });
    expect(() => createHub(loaded)).not.toThrow();
  });

  it("une faute de frappe dans la cible est signalée au démarrage", () => {
    const config = { provider: "github", projects: { app: { target: { owner: "acme", repository: "app" } } } };
    expect(() => loadConfig({ SNAPTICKET_CONFIG_JSON: json(config), GITHUB_TOKEN: "x" })).toThrow(/projects\.app\.target \(github\)/);
  });

  it("Jira exige baseUrl ; GitLab et Linear se créent avec leur seul secret", () => {
    expect(() =>
      loadConfig({ SNAPTICKET_CONFIG_JSON: json({ provider: "jira", projects: { a: { target: { projectKey: "APP" } } } }), JIRA_TOKEN: "x" }),
    ).toThrow(/jira/);
    const gitlabConfig = loadConfig({
      SNAPTICKET_CONFIG_JSON: json({ provider: "gitlab", projects: { a: { target: { projectId: 42 } } } }),
      GITLAB_TOKEN: "x",
    });
    expect(() => createHub(gitlabConfig)).not.toThrow();
    const linearConfig = loadConfig({
      SNAPTICKET_CONFIG_JSON: json({ provider: "linear", projects: { a: { target: { teamId: "t" } } } }),
      LINEAR_API_KEY: "x",
    });
    expect(() => createHub(linearConfig)).not.toThrow();
  });
});

