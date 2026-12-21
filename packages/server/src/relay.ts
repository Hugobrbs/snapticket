// =============================================================================
// Relais : une route de l'app qui transmet au hub Snapticket
// =============================================================================
//
// Utile quand le hub n'est pas joignable depuis le navigateur (réseau privé, protégé par un
// service token) : le widget poste en même origine, le relais ajoute les secrets côté serveur.
//
//   export const POST = createRelay({
//     target: process.env.SNAPTICKET_HUB_URL + "/v1/reports",
//     headers: { "CF-Access-Client-Id": "...", "CF-Access-Client-Secret": "..." },
//     forwardHeaders: ["cf-access-jwt-assertion"],
//   });
//   export const GET = POST; // « Mes retours » (?action=mine) se lit en GET

import { attachedClientIp, json, readLimited } from "./http";

export interface RelayOptions {
  /** URL complète du endpoint du hub. */
  target: string;
  /** En-têtes secrets ajoutés côté serveur. */
  headers?: Record<string, string>;
  /** En-têtes de la requête d'origine à transmettre (ex. JWT SSO de l'utilisateur). */
  forwardHeaders?: string[];
  /** Taille maximale transmise. Défaut : 10 Mo, comme le handler (plusieurs captures par rapport). */
  maxBodyBytes?: number;
  /** IP du testeur transmise au hub (voir clientIp du handler). Défaut : celle posée par toNodeListener. */
  clientIp?: (request: Request) => string | null | undefined;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export function createRelay(options: RelayOptions) {
  const doFetch = options.fetch ?? fetch;
  const maxBody = options.maxBodyBytes ?? 10 * 1024 * 1024;
  const getIp = options.clientIp ?? attachedClientIp;

  return async function relay(request: Request): Promise<Response> {
    const params = new URL(request.url).searchParams;
    const action = params.get("action");
    // GET : uniquement « Mes retours » ; le hub refuse lui-même toute autre combinaison.
    const isGet = request.method === "GET" && action === "mine";
    if (request.method !== "POST" && !isGet) {
      return new Response(null, { status: 405, headers: { Allow: "GET, POST" } });
    }

    const headers = new Headers(options.headers);
    // x-snapticket-key : clé du testeur (Mes retours, validation) ; le hub ne garde que son empreinte.
    // x-snapticket-attempt : numéro d'essai du widget (renvoi) ; le hub ignore une valeur invalide.
    // Le corps part tel quel (multipart compris : toutes les parts "screenshot", avec la frontière du content-type).
    for (const name of ["content-type", "origin", "x-snapticket-key", "x-snapticket-attempt", ...(options.forwardHeaders ?? [])]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    // Le hub limite le débit par IP : on lui transmet celle du testeur, établie de façon fiable
    // (jamais un en-tête du client recopié). Côté hub : trustProxy pour lire ce saut.
    const ip = getIp(request);
    if (ip) headers.set("x-forwarded-for", ip);
    // Un GET de même origine part sans en-tête Origin : le relais indique la sienne, que le hub contrôle
    // comme pour un POST (un navigateur envoie toujours Origin en cross-origin, donc rien n'est contourné).
    if (isGet && !headers.has("origin")) headers.set("origin", new URL(request.url).origin);

    const body = isGet ? undefined : await readLimited(request, maxBody);
    if (body === null) return json({ error: "Payload too large" }, 413);

    try {
      // Le projet annoncé (?project=) et l'action suivent : le hub contrôle origine et débit avant de lire le corps.
      const target = new URL(options.target);
      const project = params.get("project");
      if (project !== null) target.searchParams.set("project", project);
      if (action !== null) target.searchParams.set("action", action);
      const res = await doFetch(target, {
        method: isGet ? "GET" : "POST",
        headers,
        ...(body && { body: body as BodyInit }),
        redirect: "manual",
        signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
      });
      if (res.status >= 300 && res.status < 400) {
        return Response.json({ error: "Hub unreachable (authentication proxy redirect)" }, { status: 502 });
      }
      return new Response(res.body, {
        status: res.status,
        headers: { "Content-Type": res.headers.get("content-type") ?? "application/json" },
      });
    } catch {
      return Response.json({ error: "Hub unreachable" }, { status: 502 });
    }
  };
}
