import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import {
  cloudflareAccess,
  createSnapticketHandler,
  memoryProvider,
  multica,
  type MulticaTarget,
  type Provider,
  type StoredTicket,
} from "@snapticket/server";
import type { HubConfig } from "./config";
import { viewer } from "./viewer";

/** Application du hub en Fetch API : testable sans serveur HTTP. */
export function createHub(config: HubConfig, provider?: Provider<MulticaTarget>) {
  let tickets: StoredTicket[] | null = null;
  if (!provider) {
    if (config.provider === "memory") {
      const memory = memoryProvider({
        baseUrl: config.publicUrl ?? `http://localhost:${config.port}`,
        prefix: "LOCAL",
        limit: config.memoryLimit,
      });
      tickets = memory.tickets;
      provider = memory;
    } else {
      provider = multica({
        apiUrl: config.multica!.apiUrl,
        token: config.multicaToken!,
        workspace: config.multica!.workspace,
        webUrl: config.multica!.webUrl,
        headers: config.multicaHeaders,
      });
    }
  }

  const reports = createSnapticketHandler<MulticaTarget>({
    provider,
    projects: config.projects,
    locale: config.locale,
    requireIdentity: config.requireIdentity,
    ...(config.rateLimit !== undefined && { rateLimit: config.rateLimit }),
    // L'adaptateur Node pose l'IP (socket, saut du proxy de confiance ou ipHeader) : c'est elle qui compte.
    ...(config.cloudflareAccess && { identify: cloudflareAccess(config.cloudflareAccess) }),
  });

  return async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const response = await route(request, pathname);
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
      if (!response.headers.has(name)) response.headers.set(name, value);
    }
    return response;
  };

  async function route(request: Request, pathname: string): Promise<Response> {
    if (pathname === "/health") return Response.json({ ok: true });
    if (pathname === "/v1/reports") return reports(request);
    // Le hub sert aussi le widget : un projet n'ajoute qu'une balise <script>, toujours à jour.
    if (pathname === "/snapticket.js" && (request.method === "GET" || request.method === "HEAD")) {
      return widgetScript(request);
    }
    if (tickets && request.method === "GET") {
      const page = viewer(tickets, pathname);
      if (page) return page;
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

let widget: Promise<{ body: Uint8Array; etag: string }> | null = null;

/** Lu et haché une seule fois par processus : le fichier ne change qu'au déploiement. */
function loadWidget() {
  widget ??= (async () => {
    const body = await readFile(createRequire(import.meta.url).resolve("@snapticket/core/global"));
    const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;
    return { body: new Uint8Array(body), etag };
  })().catch((error: unknown) => {
    widget = null;
    throw error;
  });
  return widget;
}

// no-cache + ETag : le navigateur revalide à chaque chargement (304 sans corps), une mise à jour du hub est donc vue tout de suite.
// cross-origin : le script est chargé par les apps en recette, sur d'autres origines.
async function widgetScript(request: Request): Promise<Response> {
  const { body, etag } = await loadWidget();
  const headers = {
    "Content-Type": "text/javascript; charset=utf-8",
    "Cache-Control": "no-cache",
    "Cross-Origin-Resource-Policy": "cross-origin",
    ETag: etag,
  };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : (body as BodyInit), { headers });
}
