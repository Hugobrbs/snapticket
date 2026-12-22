import { createHash, randomBytes } from "node:crypto";
import type { Identity } from "./types";

// Connexion du testeur avec le compte de l'outil de tickets (?action=login…).
//
//   1. POST login          : le widget reçoit l'adresse à ouvrir dans une fenêtre et un « state » ;
//   2. l'outil demande de se connecter (seulement si besoin) et d'autoriser, puis renvoie sur login-callback ;
//   3. GET login-callback  : page qui transmet le code au widget qui a ouvert la fenêtre, et à lui seul ;
//   4. POST login-finish   : le hub échange le code, vérifie que la personne est membre, et ouvre la session.
//
// Le code ne vaut rien sans le secret PKCE (gardé ici) et le state (gardé par le widget) : une adresse de
// connexion envoyée à quelqu'un d'autre n'ouvre pas de session chez celui qui l'a envoyée.

export const SESSION_HEADER = "x-snapticket-session";
/** 32 octets en base64url : state et jeton de session. */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const CODE = /^[\x21-\x7e]{1,1024}$/;
const PENDING_TTL_MS = 10 * 60_000;
const MAX_PENDING = 1000;
/** Connexions en attente par adresse : une seule ne peut pas chasser celles des autres. */
const MAX_PENDING_PER_IP = 30;
const MAX_SESSIONS = 5000;
/** Comme une session Multica : 30 jours, prolongée quand on s'en sert dans la seconde moitié. */
const DEFAULT_SESSION_MS = 30 * 24 * 3600_000;

export interface LoginUser {
  id: string;
  name?: string;
  email?: string;
}

/** Outil qui sait dire qui est connecté chez lui (multicaLogin). */
export interface LoginProvider {
  /** Nom affiché dans le widget. */
  name: string;
  /** Adresse à ouvrir dans le navigateur. */
  authorizeUrl(input: { callbackUrl: string; state: string; challenge: string }): Promise<string>;
  /** Personne qui a autorisé, ou null si elle n'a pas accès à l'espace de travail. */
  exchange(input: { callbackUrl: string; code: string; verifier: string }): Promise<LoginUser | null>;
  /** Fiche à jour d'une personne déjà connectée, ou null si elle n'a plus accès. */
  member(id: string): Promise<LoginUser | null>;
}

/** L'outil ne répond pas : impossible de savoir si la personne a toujours accès. */
export class LoginUnavailable extends Error {
  constructor(cause: unknown) {
    super("Login service unavailable", { cause });
    this.name = "LoginUnavailable";
  }
}

/** Sessions gardées après un redémarrage. Le texte ne contient que des empreintes de jetons. */
export interface LoginStorage {
  load(): Promise<string | null>;
  save(content: string): Promise<void>;
}

export interface LoginOptions {
  provider: LoginProvider;
  /**
   * Durée d'une session sans s'en servir. Défaut : 30 jours, comme Multica. Utilisée passé la moitié, elle repart
   * pour la durée entière. L'accès à l'espace de travail, lui, est revérifié en continu.
   */
  sessionMs?: number;
  /** Défaut : mémoire, perdue au redémarrage. */
  storage?: LoginStorage;
  onError?: (error: unknown) => void;
}

interface Pending {
  callbackUrl: string;
  /** Page qui a lancé la connexion : la seule à qui le code est transmis. */
  origin: string;
  project: string;
  verifier: string;
  ip: string;
  expiresAt: number;
}

interface Session {
  userId: string;
  project: string;
  expiresAt: number;
}

export type Login = ReturnType<typeof createLogin>;

const token = () => randomBytes(32).toString("base64url");
const sha256 = (value: string) => createHash("sha256").update(value).digest("base64url");

export function createLogin(options: LoginOptions) {
  const { provider } = options;
  const sessionMs = options.sessionMs ?? DEFAULT_SESSION_MS;
  if (!(sessionMs > 0)) throw new Error("[snapticket] login : la durée de session doit être positive");
  const pending = new Map<string, Pending>();
  let saving = Promise.resolve();

  const sessions: Promise<Map<string, Session>> = (async () => {
    const content = await options.storage?.load();
    return new Map(content ? (JSON.parse(content) as [string, Session][]) : []);
  })().catch((error: unknown) => {
    // Fichier illisible : tout le monde se reconnecte, le hub démarre quand même.
    options.onError?.(error);
    return new Map<string, Session>();
  });

  async function persist() {
    if (!options.storage) return;
    const entries = await sessions;
    // Une écriture à la fois, toujours avec le dernier état.
    saving = saving.then(() => options.storage!.save(JSON.stringify([...entries]))).catch((error: unknown) => options.onError?.(error));
    await saving;
  }

  function sweep<T extends { expiresAt: number }>(map: Map<string, T>, max: number) {
    const now = Date.now();
    for (const [key, value] of map) if (value.expiresAt <= now) map.delete(key);
    while (map.size >= max) map.delete(map.keys().next().value!);
  }

  return {
    name: provider.name,

    async start(input: { callbackUrl: string; origin: string; project: string; ip: string }): Promise<{ url: string; state: string }> {
      const state = token();
      const verifier = token();
      const url = await provider.authorizeUrl({ callbackUrl: input.callbackUrl, state, challenge: sha256(verifier) });
      const own = [...pending].filter(([, waiting]) => waiting.ip === input.ip);
      for (const [key] of own.slice(0, Math.max(0, own.length - MAX_PENDING_PER_IP + 1))) pending.delete(key);
      sweep(pending, MAX_PENDING);
      pending.set(state, { ...input, verifier, expiresAt: Date.now() + PENDING_TTL_MS });
      return { url, state };
    },

    /** Page de retour : ne lit que l'origine à qui parler, ne consomme rien. */
    callback(params: URLSearchParams): Response {
      const state = params.get("state") ?? "";
      const waiting = pending.get(state);
      const code = params.get("code") ?? "";
      const known = waiting && waiting.expiresAt > Date.now() ? waiting : undefined;
      const message: Record<string, string> = CODE.test(code) ? { code } : { error: params.get("error") === "access_denied" ? "denied" : "failed" };
      return callbackPage(known && { origin: known.origin, message: { source: "snapticket-login", state, ...message } });
    },

    /** null : code ou state invalide. "forbidden" : connecté à l'outil, mais sans accès à l'espace de travail. */
    async finish(input: { state: unknown; code: unknown; origin: string; project: string }) {
      if (typeof input.state !== "string" || typeof input.code !== "string" || !CODE.test(input.code)) return null;
      const waiting = pending.get(input.state);
      if (!waiting || waiting.expiresAt <= Date.now() || waiting.origin !== input.origin || waiting.project !== input.project) return null;
      pending.delete(input.state);
      const user = await provider.exchange({ callbackUrl: waiting.callbackUrl, code: input.code, verifier: waiting.verifier });
      if (!user) return "forbidden" as const;
      const session = token();
      const all = await sessions;
      sweep(all, MAX_SESSIONS);
      all.set(sha256(session), { userId: user.id, project: input.project, expiresAt: Date.now() + sessionMs });
      await persist();
      return { session, user };
    },

    /** Auteur de la requête, ou null si personne n'est connecté (ou n'a plus accès). */
    async userOf(request: Request, project: string): Promise<Identity | null> {
      const value = request.headers.get(SESSION_HEADER);
      if (!value || !TOKEN.test(value)) return null;
      const all = await sessions;
      const key = sha256(value);
      const session = all.get(key);
      if (!session || session.project !== project) return null;
      const member = () =>
        provider.member(session.userId).catch((error: unknown) => {
          throw new LoginUnavailable(error);
        });
      const user = session.expiresAt > Date.now() ? await member() : null;
      if (!user) {
        all.delete(key);
        await persist();
        return null;
      }
      if (session.expiresAt - Date.now() < sessionMs / 2) {
        session.expiresAt = Date.now() + sessionMs;
        await persist();
      }
      return { verified: true, ...(user.name && { name: user.name }), ...(user.email && { email: user.email }) };
    },

    async logout(request: Request): Promise<void> {
      const value = request.headers.get(SESSION_HEADER);
      if (value && TOKEN.test(value) && (await sessions).delete(sha256(value))) await persist();
    },
  };
}

const inScript = (value: unknown) => JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

function callbackPage(target: { origin: string; message: Record<string, string> } | undefined): Response {
  const nonce = randomBytes(16).toString("base64");
  const script = target
    ? `if(window.opener){window.opener.postMessage(${inScript(target.message)},${inScript(target.origin)});window.close()}`
    : "";
  const body = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Snapticket</title>
<style nonce="${nonce}">body{display:grid;place-content:center;min-height:100vh;margin:0;padding:24px;box-sizing:border-box;background:#fff;color:#171717;font:15px/24px system-ui,sans-serif;text-align:center}p{margin:0}p+p{color:#5c5c5c;font-size:13px}@media(prefers-color-scheme:dark){body{background:#171717;color:#fff}p+p{color:#a3a3a3}}</style></head>
<body><p>${target ? "Vous pouvez fermer cette fenêtre." : "Cette demande de connexion a expiré."}</p><p>${target ? "You can close this window." : "This sign-in request has expired."}</p>
<script nonce="${nonce}">${script}</script></body></html>`;
  return new Response(body, {
    status: target ? 200 : 400,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  });
}
