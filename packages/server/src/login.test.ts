import { createServer, type Server } from "node:http";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRelay, createSnapticketHandler, multicaLogin, memoryProvider, type HandlerOptions } from "./index";

// Faux Multica : OAuth (PKCE vérifié), MCP et liste des membres.
const ORIGIN = "https://recette.test";
const CALLBACK = "https://api.test/v1/reports";
let server: Server;
let api: string;
/** Comme en vrai : l'app web de Multica a une autre adresse que son API. */
let web: string;
let members: { user_id: string; name: string; email: string }[];
let calls: string[];
let down: boolean;
let signedIn: string;
const codes = new Map<string, { challenge: string; user: string; redirect: string }>();

beforeEach(async () => {
  members = [{ user_id: "u1", name: "Camille Martin", email: "camille@example.test" }];
  calls = [];
  down = false;
  signedIn = "u1";
  server = createServer(async (req, res) => {
    const url = new URL(req.url!, api);
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push(`${req.method} ${url.pathname}`);
    const base = `http://${req.headers.host}`;
    const send = (value: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (down) return send({}, 500);
    if (url.pathname === "/.well-known/oauth-authorization-server")
      return send({ authorization_endpoint: `${web}/oauth/authorize`, token_endpoint: `${base}/oauth/token`, registration_endpoint: `${base}/oauth/register`, revocation_endpoint: `${base}/oauth/revoke` });
    if (url.pathname === "/.well-known/oauth-protected-resource/w/equipe/mcp") return send({ resource: `${base}/w/equipe/mcp` });
    if (url.pathname === "/oauth/register") return send({ client_id: "client-1" }, 201);
    if (url.pathname === "/oauth/revoke") return res.writeHead(200).end();
    if (url.pathname === "/oauth/token") {
      const form = new URLSearchParams(body);
      const code = codes.get(form.get("code") ?? "");
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (!code || code.challenge !== challenge || code.redirect !== form.get("redirect_uri")) return send({ error: "invalid_grant" }, 400);
      codes.delete(form.get("code")!);
      return send({ access_token: `moa_${code.user}`, refresh_token: "mor_x" });
    }
    if (url.pathname === "/w/equipe/mcp")
      return send({ result: { content: [{ type: "text", text: JSON.stringify({ current_user_id: req.headers.authorization!.slice("Bearer moa_".length) }) }] } });
    if (req.headers.authorization !== "Bearer jeton-du-hub") return send({}, 401);
    if (url.pathname === "/api/workspaces") return send([{ id: "w1", slug: "equipe" }]);
    if (url.pathname === "/api/workspaces/w1/members") return send(members);
    return send({}, 404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  api = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  web = api.replace("127.0.0.1", "localhost");
});
afterEach(() => {
  vi.useRealTimers();
  server.close();
});

function setup(options: Partial<HandlerOptions<unknown>> = {}, project: Record<string, unknown> = {}) {
  const provider = memoryProvider({ baseUrl: "http://localhost", prefix: "T" });
  const handler = createSnapticketHandler<unknown>({
    provider: provider as never,
    projects: { app: { target: {}, origins: [ORIGIN], login: { callbackUrl: CALLBACK }, ...project } },
    login: { provider: multicaLogin({ apiUrl: api, webUrl: web, workspace: "equipe", token: "jeton-du-hub" }) },
    onError: () => {},
    ...options,
  });
  const call = (action: string, init: { method?: string; body?: unknown; session?: string; origin?: string; headers?: Record<string, string> } = {}) =>
    handler(
      new Request(`http://hub/v1/reports?project=app${action && `&action=${action}`}`, {
        method: init.method ?? "POST",
        headers: { origin: init.origin ?? ORIGIN, "content-type": "application/json", ...(init.session && { "x-snapticket-session": init.session }), ...init.headers },
        ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
      }),
    );
  const report = (session?: string, headers?: Record<string, string>) => call("", { body: { ...REPORT, id: crypto.randomUUID() }, session, headers });
  /** Ce que fait le navigateur sur Multica : autoriser, et revenir avec un code. */
  const authorize = (url: string) => {
    const params = new URL(url).searchParams;
    // La page d'autorisation ne connaît que sa propre adresse.
    if (new URL(params.get("resource")!).origin !== web) throw new Error("resource origin does not match this Multica server");
    const code = `code-${codes.size}-${Math.random()}`;
    codes.set(code, { challenge: params.get("code_challenge")!, user: signedIn, redirect: params.get("redirect_uri")! });
    return code;
  };
  const login = async () => {
    const { url, state } = await (await call("login")).json();
    return (await call("login-finish", { body: { state, code: authorize(url) } })).json() as Promise<{ session: string; user: unknown }>;
  };
  return { handler, provider, call, report, authorize, login };
}

const REPORT = {
  version: 1,
  project: "app",
  type: "bug",
  title: "Export vide",
  page: { url: "https://recette.test/", title: "Accueil" },
  environment: { viewport: { width: 1, height: 1 }, screen: { width: 1, height: 1 }, devicePixelRatio: 1, userAgent: "t", language: "fr", timezone: "Europe/Paris", colorScheme: "light" },
  createdAt: new Date().toISOString(),
  reporter: { name: "Quelqu'un d'autre" },
};

describe("connexion avec Multica", () => {
  it("sans session, rien ne passe ; connecté, le ticket porte le compte Multica", async () => {
    const { call, report, login, provider } = setup();
    expect(await (await call("login", { method: "GET" })).json()).toEqual({ required: true, provider: "Multica", user: null });
    const refused = await report();
    expect([refused.status, await refused.json()]).toEqual([401, { error: "Login required" }]);
    expect((await call("search", { body: { query: "export" } })).status).toBe(401);

    const { session, user } = await login();
    expect(user).toEqual({ name: "Camille Martin", email: "camille@example.test" });
    expect((await report(session)).status).toBe(201);
    expect(provider.tickets[0]!.markdown).toContain("Camille Martin");
    expect(provider.tickets[0]!.markdown).not.toContain("Quelqu'un d'autre");
    expect((await (await call("login", { method: "GET", session })).json()).user).toMatchObject({ name: "Camille Martin" });
    expect(calls).toContain("POST /oauth/revoke"); // le jeton Multica du testeur n'est jamais gardé
  });

  it("demande la lecture seule, avec PKCE, et n'enregistre qu'un client", async () => {
    const { call } = setup();
    const { url } = await (await call("login")).json();
    await call("login");
    const params = new URL(url).searchParams;
    expect(Object.fromEntries(params)).toMatchObject({
      response_type: "code",
      client_id: "client-1",
      redirect_uri: `${CALLBACK}?action=login-callback`,
      code_challenge_method: "S256",
      scope: "mcp:read",
      resource: `${web}/w/equipe/mcp`,
    });
    expect(calls.filter((line) => line === "POST /oauth/register")).toHaveLength(1);
  });

  it("refuse un compte Multica qui n'est pas membre du workspace", async () => {
    signedIn = "u9";
    const { call, authorize } = setup();
    const { url, state } = await (await call("login")).json();
    const res = await call("login-finish", { body: { state, code: authorize(url) } });
    expect([res.status, await res.json()]).toEqual([403, { error: "Not a member" }]);
  });

  it("passe par le relais fourni, sans session de l'app au retour de Multica", async () => {
    const { handler, authorize } = setup();
    const asked: string[] = [];
    const relay = createRelay({
      target: "http://hub/v1/reports",
      authorize: (request) => (asked.push(new URL(request.url).searchParams.get("action")!), request.headers.get("authorization") === "Bearer app"),
      fetch: async (input, init) => handler(new Request(input as URL, init)),
    });
    const send = (query: string, init: RequestInit = {}) =>
      relay(new Request(`${ORIGIN}/snapticket?${query}`, { ...init, headers: { authorization: "Bearer app", ...init.headers } }));
    const json = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body), headers: { origin: ORIGIN, "content-type": "application/json" } });

    expect(await (await send("project=app&action=login")).json()).toMatchObject({ required: true, user: null });
    const { url, state } = await (await send("project=app&action=login", json({}))).json();
    const code = authorize(url);
    // Navigation venue de Multica : ni jeton de l'app, ni Origin ; un paramètre inattendu ne passe pas.
    const back = await relay(new Request(`${CALLBACK}?action=login-callback&state=${state}&code=${code}&autre=1`, { headers: { referer: `${web}/` } }));
    expect(back.status).toBe(200);
    expect(back.headers.get("content-security-policy")).toContain("script-src 'nonce-");
    const page = await back.text();
    expect(page).toContain(code);
    expect(page).toContain(ORIGIN);
    const { session } = await (await send("project=app&action=login-finish", json({ state, code }))).json();
    const me = await send("project=app&action=login", { headers: { "x-snapticket-session": session } });
    expect((await me.json()).user).toMatchObject({ name: "Camille Martin" });
    expect(asked).not.toContain("login-callback");
  });

  it("la preuve de l'app reste exigée en plus de la connexion", async () => {
    const { call, login } = setup({ identify: async (request) => (request.headers.get("x-app") ? { name: "App", verified: true } : null) });
    expect((await call("login", { method: "GET" })).status).toBe(401);
    expect((await call("login", { method: "GET", headers: { "x-app": "1" } })).status).toBe(200);
    expect(login).toBeDefined();
  });

  it('refuse origins ["*"], même sans hub', () => {
    expect(() => setup({}, { origins: ["*"] })).toThrow(/incompatible/);
  });

  it("une adresse qui ouvre des connexions en série ne chasse pas celle des autres", async () => {
    const { call, authorize } = setup({ rateLimit: false, clientIp: (request) => request.headers.get("x-test-ip") });
    const from = (ip: string) => ({ headers: { "x-test-ip": ip } });
    const mine = await (await call("login", from("10.0.0.1"))).json();
    const flood = [];
    for (let i = 0; i < 1100; i++) flood.push((await (await call("login", from("10.0.0.2"))).json()) as { state: string; url: string });
    const finish = ({ state, url }: { state: string; url: string }) => call("login-finish", { body: { state, code: authorize(url) } });
    expect((await finish(mine)).status).toBe(200);
    expect((await finish(flood[0]!)).status).toBe(400);
    expect((await finish(flood.at(-1)!)).status).toBe(200);
  });

  it("ne cite jamais une réponse de Multica dans une erreur", async () => {
    const seen: unknown[] = [];
    const fake = (async (input: string | URL) =>
      new URL(String(input)).pathname === "/oauth/register" ? new Response("moa_SECRET pas du JSON") : fetch(input)) as typeof fetch;
    const { call } = setup({
      login: { provider: multicaLogin({ apiUrl: api, webUrl: web, workspace: "equipe", token: "t", fetch: fake }) },
      onError: (error) => void seen.push(error),
    });
    expect((await call("login")).status).toBe(502);
    expect(String(seen[0])).toContain("réponse illisible");
    expect(String(seen[0])).not.toContain("moa_");
  });

  it("un code ne sert qu'une fois, avec son state, depuis la page qui l'a demandé", async () => {
    const { call, authorize } = setup({}, { origins: [ORIGIN, "https://autre.test"] });
    const mine = await (await call("login")).json();
    const other = await (await call("login")).json();
    const code = authorize(mine.url);
    expect((await call("login-finish", { body: { state: other.state, code } })).status).toBe(502); // PKCE d'une autre demande
    expect((await call("login-finish", { body: { state: mine.state, code }, origin: "https://autre.test" })).status).toBe(400);
    expect((await call("login-finish", { body: { state: "x", code } })).status).toBe(400);
    expect((await call("login-finish", { body: { state: mine.state, code } })).status).toBe(200);
    expect((await call("login-finish", { body: { state: mine.state, code } })).status).toBe(400);
  });

  it("la page de retour ne parle qu'à la page qui a lancé la connexion, et n'injecte rien", async () => {
    const { handler, call } = setup();
    const { state } = await (await call("login")).json();
    const page = (query: string) => handler(new Request(`http://hub/v1/reports?action=login-callback&${query}`));
    const res = await page(new URLSearchParams({ state, code: "</script><script>alert(1)" }).toString());
    const html = await res.text();
    expect(html).toContain(`"${ORIGIN}"`);
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await (await page(`state=${state}&error=access_denied`)).text()).toContain('"error":"denied"');
    const unknown = await page("state=inconnu&code=abc");
    expect(unknown.status).toBe(400);
    expect(await unknown.text()).not.toContain("postMessage");
  });

  it("une personne retirée du workspace perd l'accès, même avec une session ouverte", async () => {
    const { report, login } = setup();
    const { session } = await login();
    expect((await report(session)).status).toBe(201);
    members = [];
    vi.useFakeTimers({ now: Date.now() + 6 * 60_000, toFake: ["Date"] });
    expect((await report(session)).status).toBe(401);
  });

  it("session expirée, fermée ou inventée : refusée", async () => {
    const { report, login, call } = setup({ login: { provider: multicaLogin({ apiUrl: api, webUrl: web, workspace: "equipe", token: "jeton-du-hub" }), sessionMs: 60_000 } });
    const { session } = await login();
    expect((await report("a".repeat(43))).status).toBe(401);
    await call("logout", { session });
    expect((await report(session)).status).toBe(401);
    const again = await login();
    vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ["Date"] });
    expect((await report(again.session)).status).toBe(401);
  });

  it("comme sur Multica : 30 jours, prolongés quand on s'en sert", async () => {
    const { report, login } = setup();
    const start = Date.now();
    const day = 24 * 3600_000;
    const at = (days: number) => vi.useFakeTimers({ now: start + days * day, toFake: ["Date"] });
    const used = (await login()).session;
    const idle = (await login()).session;
    at(10);
    expect((await report(idle)).status).toBe(201); // première moitié : pas prolongée
    at(29);
    expect((await report(used)).status).toBe(201); // prolongée jusqu'au 59e jour
    at(31);
    expect((await report(idle)).status).toBe(401);
    at(58);
    expect((await report(used)).status).toBe(201);
  });

  it("avec le jeton signé du back, il faut les deux", async () => {
    const { report, login, call } = setup({}, { identify: (request: Request) => (request.headers.get("x-back") ? { name: "App", verified: true } : null) });
    const direct = await call("login");
    expect([direct.status, await direct.json()]).toEqual([401, { error: "Authentication required" }]);
    expect((await report(undefined, { "x-back": "1" })).status).toBe(401);
    void login;
  });

  it("Multica en panne : les membres connus gardent l'accès, un hub qui démarre refuse sans déconnecter", async () => {
    let saved: string | null = null;
    const storage = { load: async () => saved, save: async (content: string) => void (saved = content) };
    const fresh = () => ({ login: { provider: multicaLogin({ apiUrl: api, webUrl: web, workspace: "equipe", token: "jeton-du-hub" }), storage } });
    const first = setup(fresh());
    const { session } = await first.login();
    expect(saved).not.toContain(session); // une empreinte, jamais le jeton
    down = true;
    expect((await first.report(session)).status).toBe(201);
    const restarted = setup(fresh());
    expect((await restarted.report(session)).status).toBe(503);
    down = false;
    expect((await restarted.report(session)).status).toBe(201);
  });

  it("projet sans connexion : rien ne change", async () => {
    const { call, report } = setup({}, { login: undefined });
    expect(await (await call("login", { method: "GET" })).json()).toEqual({ required: false });
    expect((await call("login")).status).toBe(404);
    expect((await report()).status).toBe(201);
  });
});
