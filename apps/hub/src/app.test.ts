import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryProvider, multica, type MulticaTarget, type Provider } from "@snapticket/server";
import { checkTranscription, createHub } from "./app";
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
          a: { origins: ["https://a.test"], target: { agentId: PROJECT } },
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

describe("config dans le projet : entrée \"*\" et appTarget", () => {
  const APP_PROJECT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const hubConfig = (extra: object = {}, projects: object = {}, vars: Record<string, string> = {}) =>
    loadConfig({
      ...vars,
      MULTICA_TOKEN: "mul_test",
      SNAPTICKET_CONFIG_JSON: JSON.stringify({
        locale: "fr",
        multica: { apiUrl: "https://api.multica.test", workspace: "acme" },
        projects: {
          "*": {
            origins: ["https://*.example.com", "http://localhost:5173"],
            target: { routing: { bug: { labels: ["recette"] } } },
            appTarget: { projectIds: [APP_PROJECT] },
            dictationBrief: "Rédige le ticket.",
          },
          ...projects,
        },
        ...extra,
      }),
    });

  it("charge l'entrée \"*\" et appTarget ; refuse un appTarget mal écrit", () => {
    const config = hubConfig();
    expect(config.projects["*"]).toMatchObject({ appTarget: { projectIds: [APP_PROJECT] }, dictationBrief: "Rédige le ticket." });
    expect(hubConfig({}, { nomme: { origins: ["https://a.test"], appTarget: true } }, { HOST: "127.0.0.1" }).projects.nomme!.appTarget).toBe(true);
    for (const bad of [{ appTarget: "oui" }, { appTarget: { projects: [] } }, { appTarget: { projectIds: [""] } }]) {
      expect(() => hubConfig({}, { nomme: bad })).toThrow(/appTarget/);
    }
  });

  it("avertit : appTarget sans identité vérifiée, origine \"*\" sur l'entrée \"*\"", () => {
    const local = { HOST: "127.0.0.1" };
    const warnings = configWarnings(hubConfig({}, { libre: { appTarget: true, origins: ["https://libre.example.com"] } }, local)).join("\n");
    expect(warnings).toMatch(/\* : appTarget sans requireIdentity .* projets de appTarget\.projectIds/);
    expect(warnings).toMatch(/libre : appTarget sans requireIdentity .* n'importe quel projet du workspace/);
    const access = { cloudflareAccess: { teamDomain: "acme.cloudflareaccess.com", audience: "aud" }, requireIdentity: true };
    expect(configWarnings(hubConfig(access)).join("\n")).not.toMatch(/appTarget|requireIdentity/);
    const open = configWarnings(hubConfig({}, { "*": { origins: ["*"], appTarget: true } }, local)).join("\n");
    expect(open).toMatch(/\* : origins \["\*"\] accepte les rapports de n'importe quel site, sous n'importe quel nom de projet/);
  });

  it("refuse de démarrer : joignable du réseau, auteur non vérifié, appTarget sans liste de projets", () => {
    const secret = { SNAPTICKET_JWT_SECRET: "s".repeat(32) };
    const jwt = { jwt: { audience: "snapticket" } };
    for (const appTarget of [true, {}]) {
      const libre = { libre: { origins: ["https://libre.example.com"], appTarget } };
      expect(() => hubConfig({}, libre)).toThrow(/projects\.libre\.appTarget .*requireIdentity.*projectIds/);
      expect(() => hubConfig({}, libre, { HOST: "10.0.0.4" })).toThrow(/appTarget/);
      // Un jeton facultatif ne suffit pas : un retour sans jeton passerait quand même.
      expect(() => hubConfig(jwt, libre, secret)).toThrow(/appTarget/);
      expect(() => hubConfig({ ...jwt, requireIdentity: true }, libre, secret)).not.toThrow();
      expect(() => hubConfig({}, libre, { HOST: "127.0.0.1" })).not.toThrow();
    }
    // Liste de projets : permis, avec un avertissement tant que l'auteur n'est pas vérifié.
    expect(configWarnings(hubConfig()).join("\n")).toMatch(/requireIdentity désactivé : quiconque joint le hub/);
    expect(configWarnings(hubConfig({ rateLimit: false })).join("\n")).toMatch(/rateLimit désactivé/);
  });

  it("jwt : secret long obligatoire, issuer avec jwksUrl, requireIdentity demande un moyen de vérifier", () => {
    const jwt = { jwt: { audience: "snapticket" } };
    expect(() => hubConfig(jwt)).toThrow(/SNAPTICKET_JWT_SECRET/);
    expect(() => hubConfig(jwt, {}, { SNAPTICKET_JWT_SECRET: "court" })).toThrow(/32 caractères/);
    expect(() => hubConfig({ jwt: { audience: "a", jwksUrl: "https://sso.test/jwks" } })).toThrow(/issuer/);
    expect(() => hubConfig({ jwt: { audience: "a", secret: "dans le fichier" } })).toThrow(/secret/);
    expect(hubConfig({ jwt: { audience: "a", issuer: "https://sso.test", jwksUrl: "https://sso.test/jwks" } })).not.toHaveProperty("jwtSecret");
    expect(() => hubConfig({ requireIdentity: true })).toThrow(/requireIdentity demande jwt ou cloudflareAccess/);
  });

  it("requireIdentity avec jwt : sans jeton valide, rien ne passe (retour, doublons, suivi) ; avec, l'auteur est vérifié", async () => {
    const createTicket = vi.fn(async (_input: unknown) => ({ id: "1", key: "APP-1" }));
    const secret = "un-secret-de-test-d-au-moins-32-octets";
    const config = hubConfig({ jwt: { audience: "snapticket" }, requireIdentity: true }, {}, { SNAPTICKET_JWT_SECRET: secret });
    const hub = createHub(config, { name: "fake", createTicket, parseAppTarget: (raw: unknown) => raw as object });
    const b64 = (value: object | Buffer) => (Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))).toString("base64url");
    const sign = (claims: object, key = secret) => {
      const body = `${b64({ alg: "HS256", typ: "JWT" })}.${b64(claims)}`;
      return `${body}.${b64(createHmac("sha256", key).update(body).digest())}`;
    };
    const exp = Math.floor(Date.now() / 1000) + 120;
    const send = (query: string, body: object, token?: string) =>
      hub(
        new Request(`https://hub.test/v1/reports${query}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://localhost:5173", ...(token && { authorization: `Bearer ${token}` }) },
          body: JSON.stringify(body),
        }),
      );
    const app = { ...report, project: "app", page: { url: "http://localhost:5173/", title: "App" } };
    const user = { aud: "snapticket", email: "camille@acme.test", name: "Camille", exp };

    for (const token of [undefined, sign(user, "un-autre-secret-de-32-octets-minimum"), sign({ ...user, aud: "autre" }), sign({ ...user, exp: exp - 600 })]) {
      expect((await send("", app, token)).status).toBe(401);
      expect((await send("?project=app&action=similar", { type: "bug", page: { url: app.page.url } }, token)).status).toBe(401);
    }
    expect(createTicket).not.toHaveBeenCalled();
    expect((await send("", app, sign(user))).status).toBe(201);
    expect(createTicket.mock.calls[0]![0]).toMatchObject({ reporter: { email: "camille@acme.test", name: "Camille", verified: true } });
  });

  describe("un secret par projet", () => {
    const secrets = {
      SNAPTICKET_JWT_SECRET: "secret-commun-d-au-moins-32-octets-0",
      SNAPTICKET_JWT_SECRET_APP_A: "secret-de-app-a-d-au-moins-32-octets",
      SNAPTICKET_JWT_SECRET_APP_B: "secret-de-app-b-d-au-moins-32-octets",
    };
    const own = (name: string) => ({ origins: [`https://${name}.example.com`], jwt: { audience: "snapticket" } });
    const both = { "app-a": own("a"), "app-b": own("b") };

    it("le back d'une app ne peut ni écrire, ni lire, ni dicter dans une autre, même avec l'origine de celle-ci", async () => {
      const createTicket = vi.fn(async (_input: unknown) => ({ id: "1", key: "APP-1" }));
      const list = vi.fn(async () => ({ tickets: [], truncated: false }));
      const provider = { name: "fake", createTicket, parseAppTarget: vi.fn(), review: { enabled: () => true, list, get: vi.fn(), record: vi.fn() } } as unknown as Provider<unknown>;
      // Le jeton commun, à la racine, ne sert qu'aux projets sans le leur.
      const config = hubConfig({ jwt: { audience: "snapticket" }, transcription: { url: "http://127.0.0.1:9" } }, both, secrets);
      const hub = createHub(config, provider);
      const b64 = (value: object | Buffer) => (Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value))).toString("base64url");
      const sign = (key: string) => {
        const body = `${b64({ alg: "HS256" })}.${b64({ aud: "snapticket", name: "Camille", exp: Math.floor(Date.now() / 1000) + 60 })}`;
        return `${body}.${b64(createHmac("sha256", key).update(body).digest())}`;
      };
      const send = (query: string, body: object, token?: string, type = "application/json") =>
        hub(
          new Request(`http://hub.test/v1/reports${query}`, {
            method: "POST",
            headers: { "content-type": type, origin: "https://a.example.com", ...(token && { authorization: `Bearer ${token}` }) },
            body: JSON.stringify(body),
          }),
        );
      const app = { ...report, project: "app-a", page: { url: "https://a.example.com/", title: "A" } };

      for (const token of [undefined, sign(secrets.SNAPTICKET_JWT_SECRET_APP_B), sign(secrets.SNAPTICKET_JWT_SECRET)]) {
        expect((await send("", app, token)).status).toBe(401);
        expect((await send("?project=app-a", app, token)).status).toBe(401);
        expect((await send("?project=app-a&action=review", {}, token)).status).toBe(401);
        expect((await send("?project=app-a&action=similar", { type: "bug", page: { url: app.page.url } }, token)).status).toBe(401);
        expect((await send("?project=app-a&action=transcribe", {}, token, "audio/wav")).status).toBe(401);
      }
      expect(createTicket).not.toHaveBeenCalled();
      expect(list).not.toHaveBeenCalled();
      expect((await send("", app, sign(secrets.SNAPTICKET_JWT_SECRET_APP_A))).status).toBe(201);
      expect(createTicket.mock.calls[0]![0]).toMatchObject({ reporter: { name: "Camille", verified: true } });
    });

    it("refuse un secret absent, trop court ou partagé, et l'entrée joker", () => {
      expect(() => hubConfig({}, both)).toThrow(/SNAPTICKET_JWT_SECRET_APP_A est requis avec projects\.app-a\.jwt/);
      expect(() => hubConfig({}, both, { ...secrets, SNAPTICKET_JWT_SECRET_APP_B: "court" })).toThrow(/APP_B .*32 caractères/);
      expect(() => hubConfig({}, both, { ...secrets, SNAPTICKET_JWT_SECRET_APP_B: secrets.SNAPTICKET_JWT_SECRET_APP_A })).toThrow(/APP_B et SNAPTICKET_JWT_SECRET_APP_A ont le même secret/);
      const shared = { ...secrets, SNAPTICKET_JWT_SECRET_APP_A: secrets.SNAPTICKET_JWT_SECRET };
      expect(() => hubConfig({ jwt: { audience: "snapticket" } }, both, shared)).toThrow(/même secret/);
      expect(() => hubConfig({}, { "*": own("a") }, secrets)).toThrow(/à la racine/);
      expect(() => hubConfig({}, { "app-a": { ...own("a"), origins: ["*"] } }, secrets)).toThrow(/incompatible avec origins/);
    });

    it("compte comme un auteur exigé : appTarget sans liste permis, requireIdentity sans jwt commun", () => {
      const only = (extra: object = {}) =>
        loadConfig({
          ...secrets,
          MULTICA_TOKEN: "mul_test",
          SNAPTICKET_DATA_DIR: "/data",
          SNAPTICKET_CONFIG_JSON: JSON.stringify({
            multica: { apiUrl: "https://api.multica.test", workspace: "acme" },
            projects: { "app-a": { ...own("a"), appTarget: true, target: { agentId: PROJECT } }, "app-b": own("b") },
            ...extra,
          }),
        });
      expect(configWarnings(only())).toEqual([expect.stringContaining("app-a : appTarget sans projectIds")]);
      expect(() => only({ requireIdentity: true })).not.toThrow();
    });
  });

  it("cahier de recette : ouvert sur le réseau interne, sauf refus écrit ou origine joker", async () => {
    const list = vi.fn(async () => ({ tickets: [], truncated: false }));
    const provider = { name: "fake", createTicket: vi.fn(), parseAppTarget: vi.fn(), review: { enabled: () => true, list, get: vi.fn(), record: vi.fn() } } as unknown as Provider<unknown>;
    const target = { projectId: PROJECT, review: { status: "in_review", validatedStatus: false } };
    const read = async (project: object) => {
      const config = hubConfig({}, { recette: { target, origins: ["https://recette.example.com"], ...project } });
      const res = await createHub(config, provider)(
        new Request("https://hub.test/v1/reports?project=recette&action=review", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "https://recette.example.com" },
          body: "{}",
        }),
      );
      return { status: res.status, warnings: configWarnings(config).join("\n") };
    };
    expect((await read({ origins: ["*"] })).status).toBe(403);
    const closed = await read({ allowUnverifiedReview: false });
    expect(closed.status).toBe(403);
    expect(closed.warnings).toMatch(/recette : cahier de recette .* il reste fermé/);
    expect(list).not.toHaveBeenCalled();
    const open = await read({});
    expect(open.status).toBe(200);
    expect(open.warnings).not.toMatch(/cahier de recette|allowUnverifiedReview/);
    expect((await read({ origins: ["*"], allowUnverifiedReview: true })).warnings).toMatch(/allowUnverifiedReview avec origins/);
    expect(() => hubConfig({}, { recette: { target: { review: { statut: "x" } } } })).toThrow(/review/);
    const limits = { projectIds: [APP_PROJECT], reviewStatuses: ["in_review"] };
    expect(hubConfig({}, { recette: { origins: ["https://a.test"], target, appTarget: limits } }).projects.recette!.appTarget).toEqual(limits);
  });

  it("un retour d'une app non listée passe par \"*\" avec la cible de son snapticket.config.json", async () => {
    const createTicket = vi.fn(async () => ({ id: "1", key: "APP-1" }));
    const hub = createHub(hubConfig(), { name: "fake", createTicket, parseAppTarget: (raw: unknown) => raw as object });
    const post = (target: object, origin = "https://recette.example.com") =>
      hub(
        new Request("https://hub.test/v1/reports?project=mon-app", {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify({ ...report, id: crypto.randomUUID(), project: "mon-app", target }),
        }),
      );
    const target = { projectId: APP_PROJECT, routing: { bug: { status: "backlog" } } };
    expect((await post(target)).status).toBe(201);
    expect(createTicket).toHaveBeenCalledWith(
      expect.objectContaining({ target: { projectId: APP_PROJECT, routing: { bug: { labels: ["recette"], status: "backlog" } } } }),
    );
    expect((await post({ projectId: PROJECT })).status).toBe(400);
    expect((await post(target, "https://evil.test")).status).toBe(403);
  });

  it("la consigne de l'entrée \"*\" sert aux retours dictés de toutes les apps", async () => {
    const provider = memoryProvider();
    const hub = createHub(hubConfig(), provider as never);
    const res = await hub(
      new Request("https://hub.test/v1/reports?project=autre-app", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "http://localhost:5173" },
        body: JSON.stringify({
          ...report,
          project: "autre-app",
          dictation: { transcript: "Le login échoue", lang: "fr-FR", engine: "local", durationMs: 2000 },
        }),
      }),
    );
    expect(res.status).toBe(201);
    expect(provider.tickets[0]!.markdown.startsWith("### Consigne pour l'agent\n\nRédige le ticket.")).toBe(true);
  });

  it("sert le schéma de snapticket.config.json, pour l'autocomplétion", async () => {
    const hub = createHub(hubConfig(), multica({ apiUrl: "https://api.multica.test", token: "t", workspace: "acme" }));
    const res = await hub(new Request("https://hub.test/snapticket.schema.json"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/schema+json");
    expect(res.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    const schema = (await res.json()) as { properties: Record<string, unknown> };
    expect(schema.properties).toHaveProperty("target");
    const etag = res.headers.get("etag")!;
    expect((await hub(new Request("https://hub.test/snapticket.schema.json", { headers: { "if-none-match": etag } }))).status).toBe(304);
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

  it("origins est obligatoire : sans liste, un nom de domaine détourné vers le hub suffirait à lire les tickets", () => {
    for (const app of [{ target: { owner: "acme", repo: "app" } }, { origins: [], target: { owner: "acme", repo: "app" } }]) {
      expect(() => loadConfig({ SNAPTICKET_CONFIG_JSON: json({ provider: "github", projects: { app } }), GITHUB_TOKEN: "x" })).toThrow(/projects\.app\.origins/);
    }
  });

  it("une faute de frappe dans la cible est signalée au démarrage", () => {
    const config = { provider: "github", projects: { app: { target: { owner: "acme", repository: "app" } } } };
    expect(() => loadConfig({ SNAPTICKET_CONFIG_JSON: json(config), GITHUB_TOKEN: "x" })).toThrow(/projects\.app\.target \(github\)/);
  });

  it("Jira exige baseUrl ; GitLab et Linear se créent avec leur seul secret", () => {
    expect(() =>
      loadConfig({ SNAPTICKET_CONFIG_JSON: json({ provider: "jira", projects: { a: { origins: ["https://a.test"], target: { projectKey: "APP" } } } }), JIRA_TOKEN: "x" }),
    ).toThrow(/jira/);
    const gitlabConfig = loadConfig({
      SNAPTICKET_CONFIG_JSON: json({ provider: "gitlab", projects: { a: { origins: ["https://a.test"], target: { projectId: 42 } } } }),
      GITLAB_TOKEN: "x",
    });
    expect(() => createHub(gitlabConfig)).not.toThrow();
    const linearConfig = loadConfig({
      SNAPTICKET_CONFIG_JSON: json({ provider: "linear", projects: { a: { origins: ["https://a.test"], target: { teamId: "t" } } } }),
      LINEAR_API_KEY: "x",
    });
    expect(() => createHub(linearConfig)).not.toThrow();
  });
});


describe("dictée : consigne et libellé par projet", () => {
  const config = (project: object) =>
    loadConfig({
      SNAPTICKET_CONFIG_JSON: JSON.stringify({ provider: "memory", locale: "fr", projects: { "client-a": { origins: ["https://recette.client-a.fr"], ...project } } }),
    });
  const dictated = { ...report, dictation: { transcript: "Le login échoue", lang: "fr-FR", engine: "local", durationMs: 2000 } };
  const post = (hub: ReturnType<typeof createHub>, body: object) =>
    hub(
      new Request("http://localhost:4747/v1/reports", {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://recette.client-a.fr" },
        body: JSON.stringify(body),
      }),
    );

  it("validées au chargement : texte non vide et borné, libellé ou false", () => {
    expect(config({ dictationBrief: "  Rédige le ticket.  ", dictationLabel: " vocal " }).projects["client-a"]).toMatchObject({
      dictationBrief: "Rédige le ticket.",
      dictationLabel: "vocal",
    });
    expect(config({ dictationLabel: false }).projects["client-a"]!.dictationLabel).toBe(false);
    for (const bad of [{ dictationBrief: "" }, { dictationBrief: "x".repeat(4001) }, { dictationBrief: 3 }, { dictationLabel: "" }, { dictationLabel: true }, { dictationLabel: "x".repeat(51) }]) {
      expect(() => config(bad)).toThrow(/dictation(Brief|Label)/);
    }
  });

  it("transmises au handler : consigne en tête et libellé sur un retour dicté", async () => {
    const provider = memoryProvider();
    const hub = createHub(config({ dictationBrief: "Rédige le ticket." }), provider as never);
    expect((await post(hub, dictated)).status).toBe(201);
    expect(provider.tickets[0]!.markdown.startsWith("### Consigne pour l'agent\n\nRédige le ticket.")).toBe(true);
    expect(provider.tickets[0]!.labels).toEqual(["dictée"]);
  });
});

describe("visionneuse : plusieurs captures", () => {
  it("sert chaque image à /tickets/:id/screenshot[/N] et les affiche toutes", async () => {
    const config = loadConfig({
      SNAPTICKET_CONFIG_JSON: JSON.stringify({ provider: "memory", projects: { "client-a": { origins: ["https://recette.client-a.fr"] } } }),
    });
    const hub = createHub(config);
    const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0]);
    const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
    const capture = { kind: "page", url: report.page.url, at: report.createdAt, hasImage: true };
    const form = new FormData();
    form.append("report", JSON.stringify({ ...report, captures: [capture, { ...capture, hasImage: false }, capture] }));
    form.append("screenshot", new Blob([JPEG]), "1.jpg");
    form.append("screenshot", new Blob([PNG]), "3.png");
    const res = await hub(new Request("http://localhost:4747/v1/reports", { method: "POST", headers: { origin: "https://recette.client-a.fr" }, body: form }));
    expect(res.status).toBe(201);

    const first = await hub(new Request("http://localhost:4747/tickets/1/screenshot"));
    expect(first.headers.get("content-type")).toBe("image/jpeg");
    const second = await hub(new Request("http://localhost:4747/tickets/1/screenshot/2"));
    expect(second.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(PNG);
    expect((await hub(new Request("http://localhost:4747/tickets/1/screenshot/3"))).status).toBe(404);
    const page = await (await hub(new Request("http://localhost:4747/tickets/1"))).text();
    expect(page).toContain('src="/tickets/1/screenshot"');
    expect(page).toContain('src="/tickets/1/screenshot/2"');
  });
});

describe("dictée transcrite par le hub", () => {
  afterEach(() => vi.unstubAllGlobals());
  const origin = "https://recette.client-a.fr";
  const config = (transcription: unknown, env: Record<string, string> = {}) =>
    loadConfig({
      ...env,
      SNAPTICKET_CONFIG_JSON: JSON.stringify({ provider: "memory", locale: "fr", projects: { "client-a": { origins: [origin] } }, transcription }),
    });

  /** WAV PCM 16 bits mono 16 kHz de ms millisecondes. */
  const wav = (ms: number) => {
    const bytes = ms * 32;
    const out = new Uint8Array(44 + bytes);
    const view = new DataView(out.buffer);
    const text = (at: number, value: string) => out.set(new TextEncoder().encode(value), at);
    text(0, "RIFF");
    view.setUint32(4, out.byteLength - 8, true);
    text(8, "WAVEfmt ");
    view.setUint32(16, 16, true); // taille du bloc fmt
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, 16000, true);
    view.setUint32(28, 32000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, "data");
    view.setUint32(40, bytes, true);
    return out;
  };

  it("config : URL http(s) avec variables d'environnement, limites bornées, clé inconnue refusée", () => {
    const loaded = config({ url: "${WHISPER_URL:-http://whisper:8080}", timeoutMs: 20_000, maxConcurrent: 1, maxQueue: 4 }, { WHISPER_URL: "http://localhost:8080" });
    expect(loaded.transcription).toEqual({ url: "http://localhost:8080", timeoutMs: 20_000, maxConcurrent: 1, maxQueue: 4 });
    expect(config({ url: "${WHISPER_URL:-http://whisper:8080}" }).transcription!.url).toBe("http://whisper:8080");
    expect(config(undefined).transcription).toBeUndefined();
    for (const bad of [{ url: "ftp://whisper" }, { url: "whisper:8080" }, {}, { url: "http://w", maxConcurrent: 0 }, { url: "http://w", modele: "small" }]) {
      expect(() => config(bad), JSON.stringify(bad)).toThrow();
    }
    expect(() => config({ url: "${WHISPER_URL}" })).toThrow(/WHISPER_URL/);
  });

  it("voice annonce la transcription ; transcribe passe le WAV à whisper-server et rend le texte", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => Response.json({ text: " Le login échoue. Merci. " }));
    vi.stubGlobal("fetch", fetchMock);
    const hub = createHub(config({ url: "http://whisper:8080/" }));

    const voice = await hub(new Request("http://localhost:4747/v1/reports?project=client-a&action=voice", { headers: { origin } }));
    expect(await voice.json()).toEqual({ transcription: true, sampleRate: 16000, maxChunkMs: 30_000, live: true });
    expect(voice.headers.get("x-content-type-options")).toBe("nosniff");

    const res = await hub(
      new Request("http://localhost:4747/v1/reports?project=client-a&action=transcribe", {
        method: "POST",
        headers: { origin, "content-type": "audio/wav", "x-snapticket-lang": "fr-FR" },
        body: wav(1000),
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "Le login échoue." });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://whisper:8080/inference");
    expect((init!.body as FormData).get("language")).toBe("fr");
  });

  it("sans transcription : voice répond false, le widget garde le navigateur", async () => {
    const hub = createHub(config(undefined));
    const voice = await hub(new Request("http://localhost:4747/v1/reports?project=client-a&action=voice", { headers: { origin } }));
    expect(await voice.json()).toEqual({ transcription: false });
  });

  it("contrôle au démarrage : un avertissement si whisper-server ne répond pas, rien sinon", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 200 })));
    expect(await checkTranscription("http://whisper:8080")).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 404 })));
    expect(await checkTranscription("http://whisper:8080")).toBeNull(); // il répond : c'est ce qui compte
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    expect(await checkTranscription("http://whisper:8080")).toMatch(/injoignable sur whisper:8080/);
  });
});

describe("connexion avec Multica (projects.<clé>.login)", () => {
  const config = (login: unknown, extra: Record<string, unknown> = {}, project: Record<string, unknown> = {}) =>
    loadConfig({
      MULTICA_TOKEN: "mul_test",
      GITHUB_TOKEN: "t",
      SNAPTICKET_CONFIG_JSON: JSON.stringify({
        multica: { apiUrl: "https://api.multica.test", workspace: "acme" },
        projects: { app: { origins: ["https://recette.test"], target: { projectId: PROJECT }, login, ...project } },
        ...extra,
      }),
    });

  it("exige la connexion, sur tous les appels", async () => {
    const hub = createHub(config({ callbackUrl: "https://api.test/v1/reports" }), memoryProvider({ baseUrl: "http://localhost" }) as Provider<unknown>);
    const send = (query: string, init: RequestInit = {}) =>
      hub(new Request(`https://hub.test/v1/reports?project=app${query}`, { ...init, headers: { origin: "https://recette.test", "content-type": "application/json" } }));
    expect(await (await send("&action=login")).json()).toEqual({ required: true, provider: "Multica", user: null });
    const refused = await send("", { method: "POST", body: JSON.stringify({ ...report, project: "app" }) });
    expect([refused.status, await refused.json()]).toEqual([401, { error: "Login required" }]);
  });

  it("prévient quand l'adresse du site de Multica manque", () => {
    const login = { callbackUrl: "https://api.test/v1/reports" };
    const multica = { apiUrl: "https://api.multica.test", workspace: "acme" };
    expect(configWarnings(config(login)).join("\n")).toContain("login sans multica.webUrl");
    expect(configWarnings(config(login, { multica: { ...multica, webUrl: "https://multica.test" } })).join("\n")).not.toContain("webUrl");
    expect(configWarnings(config(undefined)).join("\n")).not.toContain("webUrl");
  });

  it("prévient quand une app sans projectIds peut écrire chez une autre", () => {
    const jwt = { SNAPTICKET_JWT_SECRET: "x".repeat(40), SNAPTICKET_JWT_SECRET_A: "a".repeat(40) };
    const warnings = (appTarget: unknown) =>
      configWarnings(
        loadConfig({
          MULTICA_TOKEN: "t",
          ...jwt,
          SNAPTICKET_CONFIG_JSON: JSON.stringify({
            multica: { apiUrl: "https://api.multica.test", workspace: "acme" },
            jwt: { audience: "snapticket" },
            requireIdentity: true,
            projects: {
              a: { origins: ["https://a.test"], jwt: { audience: "snapticket" }, appTarget: { projectIds: [PROJECT] } },
              b: { origins: ["https://b.test"], appTarget },
            },
          }),
        }),
      ).join("\n");
    expect(warnings(true)).toContain("b : appTarget sans projectIds");
    expect(warnings({ projectIds: [PROJECT] })).not.toContain("projets des autres");
  });

  it("refuse deux projets qui acceptent les mêmes jetons d'un SSO", () => {
    const jwt = (audience: string) => ({ audience, issuer: "https://sso.test", jwksUrl: "https://sso.test/keys" });
    const load = (a: string, b: string) =>
      loadConfig({
        MULTICA_TOKEN: "t",
        SNAPTICKET_CONFIG_JSON: JSON.stringify({
          multica: { apiUrl: "https://api.multica.test", workspace: "acme" },
          projects: Object.fromEntries([["a", a], ["b", b]].map(([key, audience]) => [key, { origins: [`https://${key}.test`], target: { projectId: PROJECT }, jwt: jwt(audience!) }])),
        }),
      });
    expect(() => load("a", "b")).not.toThrow();
    expect(() => load("meme", "meme")).toThrow(/acceptent les mêmes jetons/);
  });

  it("refuse une configuration dangereuse", () => {
    const ok = { callbackUrl: "https://api.test/v1/reports" };
    expect(() => config(ok)).not.toThrow();
    expect(() => config({ callbackUrl: "http://localhost:8080/v1/reports" })).not.toThrow();
    expect(() => config({ callbackUrl: "http://api.test/v1/reports" })).toThrow(/https obligatoire/);
    expect(() => config(ok, {}, { origins: ["*"] })).toThrow(/incompatible avec origins/);
    expect(() => config(ok, { provider: "github" }, { target: { owner: "a", repo: "b" } })).toThrow(/qu'avec Multica/);
  });
});
