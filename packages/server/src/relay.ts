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

import { attachedClientIp, json, readLimited } from "./http";

export interface RelayOptions {
  /** URL complète du endpoint du hub. */
  target: string;
  /** En-têtes secrets ajoutés côté serveur. */
  headers?: Record<string, string>;
  /** En-têtes de la requête d'origine à transmettre (ex. JWT SSO de l'utilisateur). */
  forwardHeaders?: string[];
  /** Taille maximale transmise. Défaut : 6 Mo. */
  maxBodyBytes?: number;
  /** IP du testeur transmise au hub (voir clientIp du handler). Défaut : celle posée par toNodeListener. */
  clientIp?: (request: Request) => string | null | undefined;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export function createRelay(options: RelayOptions) {
  const doFetch = options.fetch ?? fetch;
  const maxBody = options.maxBodyBytes ?? 6 * 1024 * 1024;
  const getIp = options.clientIp ?? attachedClientIp;

  return async function relay(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });

    const headers = new Headers(options.headers);
    for (const name of ["content-type", "origin", ...(options.forwardHeaders ?? [])]) {
      const value = request.headers.get(name);
      if (value) headers.set(name, value);
    }
    // Le hub limite le débit par IP : on lui transmet celle du testeur, établie de façon fiable
    // (jamais un en-tête du client recopié). Côté hub : trustProxy pour lire ce saut.
    const ip = getIp(request);
    if (ip) headers.set("x-forwarded-for", ip);

    const body = await readLimited(request, maxBody);
    if (!body) return json({ error: "Payload too large" }, 413);

    try {
      // Le projet annoncé (?project=) suit : le hub contrôle origine et débit avant de lire le corps.
      const target = new URL(options.target);
      const project = new URL(request.url).searchParams.get("project");
      if (project !== null) target.searchParams.set("project", project);
      const res = await doFetch(target, {
        method: "POST",
        headers,
        body: body as BodyInit,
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
