import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  cloudflareAccess,
  createSnapticketHandler,
  github,
  gitlab,
  jira,
  linear,
  memoryProvider,
  multica,
  type ProjectConfig,
  type Provider,
  type StoredTicket,
} from "@snapticket/server";
import { fileStore } from "@snapticket/server/file-store";
import type { HubConfig } from "./config";
import { viewer } from "./viewer";

/** Outil de tickets choisi par la configuration. Le secret vient de l'environnement (config.token). */
function createProvider(config: HubConfig): Provider<never> {
  const token = config.token!;
  switch (config.provider) {
    case "multica":
      return multica({
        apiUrl: config.multica!.apiUrl,
        token,
        workspace: config.multica!.workspace,
        webUrl: config.multica!.webUrl,
        headers: config.providerHeaders,
      }) as Provider<never>;
    case "github":
      return github({ token, ...(config.github?.apiUrl && { apiUrl: config.github.apiUrl }) }) as Provider<never>;
    case "gitlab":
      return gitlab({ token, ...(config.gitlab?.apiUrl && { apiUrl: config.gitlab.apiUrl }) }) as Provider<never>;
    case "jira":
      return jira({ token, ...config.jira! }) as Provider<never>;
    case "linear":
      return linear({ apiKey: token, ...(config.linear?.apiUrl && { apiUrl: config.linear.apiUrl }) }) as Provider<never>;
    case "memory":
      throw new Error("memory est créé par createHub");
  }
}

/** Application du hub en Fetch API : testable sans serveur HTTP. */
export function createHub(config: HubConfig, provider?: Provider<never>) {
  let tickets: StoredTicket[] | null = null;
  if (!provider) {
    if (config.provider === "memory") {
      const memory = memoryProvider({
        baseUrl: config.publicUrl ?? `http://localhost:${config.port}`,
        prefix: "LOCAL",
        limit: config.memoryLimit,
      });
      tickets = memory.tickets;
      provider = memory as Provider<never>;
    } else {
      provider = createProvider(config);
    }
  }

  // Les cibles ont été validées par loadConfig selon l'outil : le handler les transmet telles quelles,
  // avec les options de dictée du projet (consigne pour l'agent, libellé).
  const reports = createSnapticketHandler<never>({
    provider,
    projects: config.projects as Record<string, ProjectConfig<never>>,
    locale: config.locale,
    requireIdentity: config.requireIdentity,
    ...(config.rateLimit !== undefined && { rateLimit: config.rateLimit }),
    ...(config.lookupRateLimit !== undefined && { lookupRateLimit: config.lookupRateLimit }),
    ...(config.maxScreenshots !== undefined && { maxScreenshots: config.maxScreenshots }),
    ...(config.maxConcurrent !== undefined && { maxConcurrent: config.maxConcurrent }),
    // Mémoire des tickets (doublons, « Mes retours ») : fichier si un dossier de données est configuré.
    // Pas en mode memory : ses tickets disparaissent au redémarrage, leur mémoire doit disparaître avec eux.
    ...(config.dataDir && config.provider !== "memory" && { store: fileStore(join(config.dataDir, "tickets.jsonl")) }),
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
