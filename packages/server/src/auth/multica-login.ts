import type { LoginProvider, LoginUser } from "../login";

// « Se connecter avec Multica », par le serveur OAuth 2.1 de Multica (PKCE, sans secret). Le jeton obtenu ne sert
// qu'à lire qui vient d'autoriser, puis il est révoqué : les tickets partent avec le jeton du hub.

const TIMEOUT_MS = 10_000;
/** Liste des membres gardée ce temps : délai maximal pour qu'une personne retirée de Multica perde l'accès. */
const MEMBERS_TTL_MS = 5 * 60_000;
/** Multica en panne : la dernière liste connue sert encore ce temps. */
const MEMBERS_STALE_MS = 30 * 60_000;

export interface MulticaLoginOptions {
  /** Adresse de l'API Multica. */
  apiUrl: string;
  /**
   * Adresse de l'app web de Multica, si elle diffère : la page d'autorisation y vit, et refuse une ressource qui
   * porte une autre adresse. Défaut : apiUrl.
   */
  webUrl?: string;
  /** Slug de l'espace de travail : ses membres, et eux seuls, peuvent se connecter. */
  workspace: string;
  /** Jeton du hub, pour lire les membres. */
  token: string;
  headers?: Record<string, string>;
  /** Nom montré par Multica sur la page d'autorisation. */
  clientName?: string;
  /** Clients OAuth déjà enregistrés auprès de Multica (clé : adresses de Multica et de retour). Défaut : mémoire. */
  clients?: { get(key: string): Promise<string | undefined>; set(key: string, clientId: string): Promise<void> };
  fetch?: typeof fetch;
}

interface Metadata {
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string;
  revocation_endpoint?: string;
}

export class MulticaLoginError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MulticaLoginError";
  }
}

/** L'erreur de JSON.parse cite le texte reçu : elle ne sort pas d'ici. */
function parse<T>(what: string, text: string | undefined): T {
  try {
    return (text ? JSON.parse(text) : undefined) as T;
  } catch {
    throw new MulticaLoginError(`Multica, ${what} : réponse illisible`);
  }
}

export function multicaLogin(options: MulticaLoginOptions): LoginProvider {
  const doFetch = options.fetch ?? fetch;
  const known = new Map<string, string>();
  const clients = options.clients ?? { get: async (url: string) => known.get(url), set: async (url: string, id: string) => void known.set(url, id) };
  const registering = new Map<string, Promise<string>>();
  const mcpPath = `/w/${encodeURIComponent(options.workspace)}/mcp`;
  let metadata: Promise<Metadata & { resource: string }> | null = null;
  const describe = async (base: string) => {
    const [server, { resource }] = await Promise.all([
      send<Metadata>("OAuth", new URL("/.well-known/oauth-authorization-server", base)),
      send<{ resource: string }>("ressource OAuth", new URL(`/.well-known/oauth-protected-resource${mcpPath}`, base)),
    ]);
    return { ...server, resource };
  };
  let members: { at: number; list: Promise<Map<string, LoginUser>> } | null = null;
  let last: { at: number; list: Map<string, LoginUser> } | null = null;

  async function send<T>(what: string, url: string | URL, init: RequestInit = {}): Promise<T> {
    const res = await doFetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = await res.text();
    // Jamais le corps dans l'erreur : il peut contenir un jeton.
    if (!res.ok) throw new MulticaLoginError(`Multica, ${what} : HTTP ${res.status}`);
    return parse<T>(what, text);
  }

  const discover = () =>
    (metadata ??= describe(options.webUrl ?? options.apiUrl).catch((error: unknown) => {
      metadata = null;
      throw error;
    }));

  /** Un client par adresse de retour, et par Multica : changer d'instance en enregistre un nouveau. */
  const clientKey = (callbackUrl: string) => `${options.webUrl ?? options.apiUrl} ${callbackUrl}`;

  async function clientFor(callbackUrl: string): Promise<string> {
    const existing = await clients.get(clientKey(callbackUrl));
    if (existing) return existing;
    let current = registering.get(callbackUrl);
    if (!current) {
      current = (async () => {
        const { registration_endpoint } = await discover();
        const { client_id } = await send<{ client_id: string }>("enregistrement", registration_endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            client_name: options.clientName ?? "Snapticket",
            redirect_uris: [callbackUrl],
            token_endpoint_auth_method: "none",
            grant_types: ["authorization_code"],
            response_types: ["code"],
          }),
        });
        await clients.set(clientKey(callbackUrl), client_id);
        return client_id;
      })().finally(() => registering.delete(callbackUrl));
      registering.set(callbackUrl, current);
    }
    return current;
  }

  function currentMembers(): Promise<Map<string, LoginUser>> {
    if (members && Date.now() - members.at < MEMBERS_TTL_MS) return members.list;
    const headers = { ...options.headers, Authorization: `Bearer ${options.token}`, "X-Workspace-Slug": options.workspace };
    const list = readMembers(headers).then(
      (people) => {
        last = { at: Date.now(), list: people };
        return people;
      },
      (error: unknown) => {
        members = null; // la prochaine requête réessaie
        if (last && Date.now() - last.at < MEMBERS_STALE_MS) return last.list;
        throw error;
      },
    );
    members = { at: Date.now(), list };
    return list;
  }

  async function readMembers(headers: Record<string, string>): Promise<Map<string, LoginUser>> {
      const found = await send<{ id: string; slug: string }[] | { workspaces: { id: string; slug: string }[] }>(
        "espaces de travail",
        new URL("/api/workspaces", options.apiUrl),
        { headers },
      );
      const workspace = (Array.isArray(found) ? found : found.workspaces).find((item) => item.slug === options.workspace);
      if (!workspace) throw new MulticaLoginError(`Multica : espace de travail « ${options.workspace} » introuvable`);
      const people = await send<{ user_id: string; name?: string; email?: string }[]>(
        "membres",
        new URL(`/api/workspaces/${encodeURIComponent(workspace.id)}/members`, options.apiUrl),
        { headers },
      );
      return new Map(people.map(({ user_id, name, email }) => [user_id, { id: user_id, ...(name && { name }), ...(email && { email }) }]));
  }

  return {
    name: "Multica",

    async authorizeUrl({ callbackUrl, state, challenge }) {
      const [{ authorization_endpoint, resource }, clientId] = await Promise.all([discover(), clientFor(callbackUrl)]);
      const url = new URL(authorization_endpoint);
      for (const [name, value] of Object.entries({
        response_type: "code",
        client_id: clientId,
        redirect_uri: callbackUrl,
        code_challenge: challenge,
        code_challenge_method: "S256",
        state,
        scope: "mcp:read",
        resource,
      })) {
        url.searchParams.set(name, value);
      }
      return url.href;
    },

    async exchange({ callbackUrl, code, verifier }) {
      const { token_endpoint, revocation_endpoint, resource } = await discover();
      const client_id = await clientFor(callbackUrl);
      const form = (values: Record<string, string>): RequestInit => ({ method: "POST", body: new URLSearchParams(values) });
      const granted = await send<{ access_token: string; refresh_token?: string }>(
        "échange du code",
        token_endpoint,
        form({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: callbackUrl, client_id, resource }),
      );
      let userId: string | undefined;
      try {
        const answer = await send<{ result?: { isError?: boolean; content?: { text?: string }[] } }>("identité", resource, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${granted.access_token}` },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_members", arguments: { limit: 1 } } }),
        });
        const text = answer.result?.isError ? undefined : answer.result?.content?.[0]?.text;
        userId = parse<{ current_user_id?: string } | undefined>("identité", text)?.current_user_id;
      } finally {
        if (revocation_endpoint) {
          await send("révocation", revocation_endpoint, form({ token: granted.refresh_token ?? granted.access_token, client_id })).catch(() => {});
        }
      }
      if (!userId) throw new MulticaLoginError("Multica n'a pas dit qui a autorisé la connexion");
      // Liste relue : la personne vient peut-être d'être invitée.
      members = null;
      return (await currentMembers()).get(userId) ?? null;
    },

    member: async (id) => (await currentMembers()).get(id) ?? null,
  };
}
