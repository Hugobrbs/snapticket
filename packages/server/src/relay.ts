// =============================================================================
// Relais : la route de l'app qui transmet au hub Snapticket
// =============================================================================
//
// Le hub ne répond qu'au réseau interne : le navigateur parle au back de l'app, en même origine, et le back
// transmet au hub ceux qu'il laisse passer. Il sert aussi le script du widget.
//
//   // /snapticket/* dans l'app
//   const relay = createRelay({
//     target: "http://snapticket-hub:3000/v1/reports",
//     authorize: async (request) => Boolean(await getUser(request)),
//     forwardHeaders: ["cf-access-jwt-assertion"], // app derrière Cloudflare Access
//   });
//   export { relay as GET, relay as POST };

import { attachedClientIp, CLIENT_IP_HEADER, json, readLimited } from "./http";

export interface RelayOptions {
  /** URL complète du endpoint du hub, sur le réseau interne : http://snapticket-hub:3000/v1/reports */
  target: string;
  /**
   * Qui a le droit de passer : l'utilisateur connecté à l'app, en général. Obligatoire, car sans ce contrôle
   * la route rouvrirait à tout Internet un hub gardé sur le réseau interne. App déjà fermée en entier par un
   * proxy (Cloudflare Access, VPN) : () => true.
   */
  authorize: (request: Request) => boolean | Promise<boolean>;
  /** En-têtes secrets ajoutés côté serveur. */
  headers?: Record<string, string>;
  /** En-têtes de la requête d'origine à transmettre (ex. JWT SSO de l'utilisateur). */
  forwardHeaders?: string[];
  /** Taille maximale transmise. Défaut : 10 Mo, comme le handler (plusieurs captures par rapport). */
  maxBodyBytes?: number;
  /** IP du testeur transmise au hub (voir clientIp du handler). Défaut : celle posée par toNodeListener. */
  clientIp?: (request: Request) => string | null | undefined;
  /**
   * Adresse publique de l'app (https://recette.app.fr), pour les lectures : le navigateur n'y joint pas Origin.
   * Défaut : celle du Referer, sinon celle de la requête, souvent fausse derrière un proxy TLS (http://…).
   */
  origin?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** Actions du hub lues en GET : « Mes retours », ce que le hub sait transcrire, et qui est connecté. */
const GET_ACTIONS = new Set(["mine", "voice", "limits", "login"]);
/** Retour de l'outil de tickets après une connexion : ce qu'il ajoute à l'adresse. */
const LOGIN_CALLBACK = "login-callback";
const CALLBACK_PARAMS = ["state", "code", "error"];
// x-snapticket-key : clé du testeur (Mes retours, validation) ; le hub ne garde que son empreinte.
// x-snapticket-attempt : numéro d'essai du widget (renvoi) ; le hub ignore une valeur invalide.
// x-snapticket-lang : langue d'un passage dicté.
// x-snapticket-session : connexion du testeur avec l'outil de tickets (login), vérifiée par le hub.
// Le corps part tel quel (multipart compris : toutes les parts "screenshot", avec la frontière du content-type).
const REQUEST_HEADERS = ["content-type", "origin", "x-snapticket-key", "x-snapticket-session", "x-snapticket-attempt", "x-snapticket-lang"];
const RESPONSE_HEADERS = ["content-type", "content-security-policy", "referrer-policy", "cache-control", "etag", "retry-after"];

function refererOrigin(request: Request): string | undefined {
  const referer = request.headers.get("referer") ?? "";
  return /^https?:/i.test(referer) && URL.canParse(referer) ? new URL(referer).origin : undefined;
}

export function createRelay(options: RelayOptions) {
  if (typeof options.authorize !== "function") {
    throw new Error("createRelay : authorize est requis (qui, dans l'app, a le droit d'atteindre le hub)");
  }
  const doFetch = options.fetch ?? fetch;
  const maxBody = options.maxBodyBytes ?? 10 * 1024 * 1024;
  const getIp = options.clientIp ?? attachedClientIp;

  async function send(target: URL, init: RequestInit): Promise<Response> {
    try {
      const res = await doFetch(target, { ...init, redirect: "manual", signal: AbortSignal.timeout(options.timeoutMs ?? 30_000) });
      if (res.status >= 300 && res.status < 400 && res.status !== 304) {
        return json({ error: "Hub unreachable (authentication proxy redirect)" }, 502);
      }
      const headers = new Headers({ "Content-Type": "application/json", "X-Content-Type-Options": "nosniff" });
      for (const name of RESPONSE_HEADERS) {
        const value = res.headers.get(name);
        if (value) headers.set(name, value);
      }
      return new Response(res.body, { status: res.status, headers });
    } catch {
      return json({ error: "Hub unreachable" }, 502);
    }
  }

  return async function relay(request: Request): Promise<Response> {
    const { pathname, searchParams: params, origin } = new URL(request.url);
    // Le script du widget est le même pour tous et ne contient rien de l'app : servi sans authorize, une balise
    // <script> n'enverrait pas le jeton d'une app sans cookie.
    if (request.method === "GET" && pathname.endsWith("/snapticket.js")) {
      const etag = request.headers.get("if-none-match");
      return send(new URL("../snapticket.js", options.target), { headers: etag ? { "if-none-match": etag } : {} });
    }

    const action = params.get("action");
    // Navigation venue de l'outil de tickets : elle ne porte ni le jeton de l'app ni un cookie SameSite=Strict.
    // Servie sans authorize : la page ne fait que rendre le code au widget qui a lancé la connexion.
    const isCallback = request.method === "GET" && action === LOGIN_CALLBACK;
    const isGet = isCallback || (request.method === "GET" && GET_ACTIONS.has(action ?? ""));
    if (request.method !== "POST" && !isGet) {
      return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
    }
    if (!isCallback && (await options.authorize(request)) !== true) return json({ error: "Authentication required" }, 401);

    const headers = new Headers(options.headers);
    for (const name of [...REQUEST_HEADERS, ...(options.forwardHeaders ?? [])]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    // Le hub limite le débit par IP : on lui transmet celle du testeur, établie de façon fiable (jamais un
    // en-tête du client recopié). Dans un en-tête à part : X-Forwarded-For avec une adresse publique est, pour
    // le hub, le signe qu'il est exposé, et il refuse. Côté hub : trustProxy pour la lire.
    const ip = getIp(request);
    if (ip) headers.set(CLIENT_IP_HEADER, ip);
    else headers.delete(CLIENT_IP_HEADER);
    // Un GET de même origine part sans en-tête Origin : le relais indique la sienne, que le hub contrôle
    // comme pour un POST (un navigateur envoie toujours Origin en cross-origin, donc rien n'est contourné).
    if (isGet && !isCallback && !headers.has("origin")) headers.set("origin", options.origin ? new URL(options.origin).origin : (refererOrigin(request) ?? origin));

    const body = isGet ? undefined : await readLimited(request, maxBody);
    if (body === null) return json({ error: "Payload too large" }, 413);

    // Le projet annoncé (?project=) et l'action suivent : le hub contrôle origine et débit avant de lire le corps.
    const target = new URL(options.target);
    const project = params.get("project");
    if (project !== null) target.searchParams.set("project", project);
    if (action !== null) target.searchParams.set("action", action);
    for (const name of isCallback ? CALLBACK_PARAMS : []) {
      const value = params.get(name);
      if (value !== null) target.searchParams.set(name, value);
    }
    return send(target, { method: isGet ? "GET" : "POST", headers, ...(body && { body: body as BodyInit }) });
  };
}
