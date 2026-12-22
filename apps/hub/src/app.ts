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
  jwtIdentity,
  linear,
  memoryProvider,
  multica,
  type Identity,
  type ProjectConfig,
  type Provider,
  type StoredTicket,
  whisperServer,
} from "@snapticket/server";
import { fileStore } from "@snapticket/server/file-store";
import type { HubConfig } from "./config";
import { loginOptions } from "./login";
import { viewer } from "./viewer";

/** Outil de tickets choisi par la configuration. Le secret vient de l'environnement (config.token). */
function createProvider(config: HubConfig): Provider<unknown> {
  const token = config.token!;
  switch (config.provider) {
    case "multica":
      return multica({
        apiUrl: config.multica!.apiUrl,
        token,
        workspace: config.multica!.workspace,
        webUrl: config.multica!.webUrl,
        headers: config.providerHeaders,
      }) as Provider<unknown>;
    case "github":
      return github({ token, ...(config.github?.apiUrl && { apiUrl: config.github.apiUrl }) }) as Provider<unknown>;
    case "gitlab":
      return gitlab({ token, ...(config.gitlab?.apiUrl && { apiUrl: config.gitlab.apiUrl }) }) as Provider<unknown>;
    case "jira":
      return jira({ token, ...config.jira! }) as Provider<unknown>;
    case "linear":
      return linear({ apiKey: token, ...(config.linear?.apiUrl && { apiUrl: config.linear.apiUrl }) }) as Provider<unknown>;
    case "memory":
      throw new Error("memory est créé par createHub");
  }
}

const signedToken = ({ audience, issuer, jwksUrl }: NonNullable<HubConfig["jwt"]>, secret: string | undefined) =>
  jwksUrl ? jwtIdentity({ audience, issuer: issuer!, jwksUrl }) : jwtIdentity({ audience, issuer, secret: secret! });

/** Projets du handler : celui qui a son propre jeton ne reconnaît que lui. */
function projectsOf(config: HubConfig) {
  return Object.fromEntries(
    Object.entries(config.projects).map(([key, { jwt, ...project }]) => [
      key,
      { ...project, ...(jwt && { identify: signedToken(jwt, config.projectJwtSecrets[key]) }) },
    ]),
  ) as Record<string, ProjectConfig<unknown>>;
}

/** Vérification de l'auteur : Cloudflare Access, jeton signé, ou les deux (le premier qui le reconnaît). */
function identification({ cloudflareAccess: access, jwt, jwtSecret }: HubConfig) {
  const checks: ((request: Request) => Promise<Identity | null>)[] = [];
  if (access) checks.push(cloudflareAccess(access));
  if (jwt) checks.push(signedToken(jwt, jwtSecret));
  if (!checks.length) return {};
  return {
    async identify(request: Request) {
      for (const check of checks) {
        const identity = await check(request);
        if (identity) return identity;
      }
      return null;
    },
  };
}

/** Application du hub en Fetch API : testable sans serveur HTTP. */
export function createHub(config: HubConfig, provider?: Provider<unknown>) {
  let tickets: StoredTicket[] | null = null;
  if (!provider) {
    if (config.provider === "memory") {
      const memory = memoryProvider({
        baseUrl: config.publicUrl ?? `http://localhost:${config.port}`,
        prefix: "LOCAL",
        limit: config.memoryLimit,
      });
      tickets = memory.tickets;
      provider = memory as Provider<unknown>;
    } else {
      provider = createProvider(config);
    }
  }

  // Les cibles ont été validées par loadConfig selon l'outil : le handler les transmet telles quelles,
  // avec les options de dictée du projet (consigne pour l'agent, libellé).
  const reports = createSnapticketHandler<unknown>({
    provider,
    projects: projectsOf(config),
    locale: config.locale,
    requireIdentity: config.requireIdentity,
    ...(config.rateLimit !== undefined && { rateLimit: config.rateLimit }),
    ...(config.discussion !== undefined && { discussion: config.discussion }),
    ...(config.lookupRateLimit !== undefined && { lookupRateLimit: config.lookupRateLimit }),
    ...(config.maxScreenshots !== undefined && { maxScreenshots: config.maxScreenshots }),
    ...(config.maxConcurrent !== undefined && { maxConcurrent: config.maxConcurrent }),
    // Mémoire des tickets (doublons, « Mes retours ») : fichier si un dossier de données est configuré.
    // Pas en mode memory : ses tickets disparaissent au redémarrage, leur mémoire doit disparaître avec eux.
    ...(config.dataDir && config.provider !== "memory" && { store: fileStore(join(config.dataDir, "tickets.jsonl")) }),
    // L'adaptateur Node pose l'IP (socket, saut du proxy de confiance ou ipHeader) : c'est elle qui compte.
    ...identification(config),
    ...loginOptions(config),
    // Dictée transcrite par whisper-server, à côté du hub : le son n'y passe que le temps de la requête.
    ...(config.transcription && { transcription: transcriptionOptions(config.transcription) }),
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
    // Le hub sert aussi le widget : un projet n'ajoute qu'une balise <script>, toujours à jour. Et le schéma
    // de snapticket.config.json, pour l'autocomplétion dans l'éditeur ("$schema").
    if (request.method === "GET" || request.method === "HEAD") {
      const asset = Object.hasOwn(ASSETS, pathname) ? ASSETS[pathname] : undefined;
      if (asset) return serveAsset(request, asset);
    }
    if (tickets && request.method === "GET") {
      const page = viewer(tickets, pathname);
      if (page) return page;
    }
    return Response.json({ error: "Not found" }, { status: 404 });
  }
}

type TranscriptionConfig = NonNullable<HubConfig["transcription"]>;

function transcriptionOptions(config: TranscriptionConfig) {
  return {
    // Le délai du handler (attente comprise) abandonne aussi l'appel à whisper-server.
    transcribe: whisperServer({ url: config.url }),
    ...(config.timeoutMs !== undefined && { timeoutMs: config.timeoutMs }),
    ...(config.maxConcurrent !== undefined && { maxConcurrent: config.maxConcurrent }),
    ...(config.maxQueue !== undefined && { maxQueue: config.maxQueue }),
    ...(config.rateLimit !== undefined && { rateLimit: config.rateLimit }),
    ...(config.live !== undefined && { live: config.live }),
  };
}

/**
 * Contrôle d'accès à whisper-server au démarrage, sans le bloquer : le hub sert les retours même si la
 * transcription est indisponible (le widget se replie alors sur le navigateur). Renvoie un avertissement,
 * ou null si le serveur répond, quel que soit son statut.
 */
export async function checkTranscription(url: string, timeoutMs = 3000): Promise<string | null> {
  try {
    await fetch(url, { method: "GET", signal: AbortSignal.timeout(timeoutMs) });
    return null;
  } catch (error) {
    const reason = error instanceof Error && error.name === "TimeoutError" ? `pas de réponse en ${timeoutMs / 1000} s` : "injoignable";
    return `transcription : whisper-server ${reason} sur ${new URL(url).host}. La dictée se repliera sur le navigateur tant qu'il ne répond pas.`;
  }
}

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

interface Asset {
  /** Fichier publié par @snapticket/core. */
  specifier: string;
  type: string;
  /** En-têtes en plus (le schéma, public, se lit aussi depuis un éditeur dans le navigateur). */
  headers?: Record<string, string>;
  /** Lu et haché une seule fois par processus : le fichier ne change qu'au déploiement. */
  loaded?: Promise<{ body: Uint8Array; etag: string }> | null;
}

const ASSETS: Record<string, Asset> = {
  "/snapticket.js": { specifier: "@snapticket/core/global", type: "text/javascript; charset=utf-8" },
  "/snapticket.schema.json": {
    specifier: "@snapticket/core/snapticket.schema.json",
    type: "application/schema+json; charset=utf-8",
    headers: { "Access-Control-Allow-Origin": "*" },
  },
};

function loadAsset(asset: Asset) {
  asset.loaded ??= (async () => {
    const body = await readFile(createRequire(import.meta.url).resolve(asset.specifier));
    const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 22)}"`;
    return { body: new Uint8Array(body), etag };
  })().catch((error: unknown) => {
    asset.loaded = null;
    throw error;
  });
  return asset.loaded;
}

// no-cache + ETag : le navigateur revalide à chaque chargement (304 sans corps), une mise à jour du hub est donc vue tout de suite.
// cross-origin : le script est chargé par les apps en recette, sur d'autres origines ; le schéma, par les éditeurs.
async function serveAsset(request: Request, asset: Asset): Promise<Response> {
  const { body, etag } = await loadAsset(asset);
  const headers = {
    "Content-Type": asset.type,
    "Cache-Control": "no-cache",
    "Cross-Origin-Resource-Policy": "cross-origin",
    ETag: etag,
    ...asset.headers,
  };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : (body as BodyInit), { headers });
}
