import { z } from "zod";
import {
  REPORTER_KEY,
  actionMethod,
  actionNeedsKey,
  createStatusCache,
  hashReporterKey,
  isAction,
  providerSupports,
  runAction,
  ticketRecord,
  type ActionContext,
  type ActionName,
} from "./actions";
import { attachedClientIp, ipKey, json, readLimited } from "./http";
import { ReportSchema, type Report } from "./schema";
import { memoryStore, type TicketStore } from "./store";
import type { Identity, Locale, ProjectConfig, Provider, Screenshot, TicketResult } from "./types";

// =============================================================================
// Handler Fetch API : (Request) => Promise<Response>
// =============================================================================
//
// Next.js (app/api/snapticket/route.ts) :
//   const handler = createSnapticketHandler({ ... });
//   export { handler as GET, handler as POST, handler as OPTIONS };
//
// Un seul endpoint : POST crée un ticket ; ?action=similar|comment|mine|validate|reopen agit sur les
// tickets déjà créés (voir actions.ts). GET ne sert qu'à ?action=mine.
//
// Hono : app.all("/v1/reports", (c) => handler(c.req.raw))
// Node : voir @snapticket/server/node

export interface HandlerOptions<TTarget> {
  provider: Provider<TTarget>;
  /** Projets acceptés, par clé (la clé "project" envoyée par le widget). */
  projects: Record<string, ProjectConfig<TTarget>>;
  /** Identité vérifiée de l'auteur (SSO, session de l'app, cloudflareAccess()…). */
  identify?: (request: Request) => Identity | null | undefined | Promise<Identity | null | undefined>;
  /** Refuse les rapports sans identité vérifiée. Défaut : false (l'identité déclarée est indiquée comme telle). */
  requireIdentity?: boolean;
  /** Langue des tickets. Défaut : "en". */
  locale?: Locale;
  /** Taille maximale de la requête. Défaut : 6 Mo. */
  maxBodyBytes?: number;
  /** Taille maximale de la capture. Défaut : 5 Mo. */
  maxScreenshotBytes?: number;
  /** Rapports traités en même temps (lecture du corps comprise) ; au-delà : 503. Défaut : 16. */
  maxConcurrent?: number;
  /**
   * Limite par IP et par projet, comptée avant la lecture du corps (requêtes invalides comprises).
   * Défaut : 30 requêtes par tranche de 10 minutes. false pour désactiver.
   */
  rateLimit?: { max: number; windowMs: number } | false;
  /**
   * IP du client, pour la limite de débit. Défaut : l'IP de la socket posée par toNodeListener ;
   * sans elle, toutes les requêtes partagent un même compteur. Sur une plateforme qui écrase l'en-tête :
   * ipFromHeader("x-real-ip") (Vercel), ipFromHeader("cf-connecting-ip") (Cloudflare).
   * Ne jamais lire X-Forwarded-For tel quel : le client l'écrit.
   */
  clientIp?: (request: Request) => string | null | undefined;
  /** Durée pendant laquelle un renvoi du même rapport renvoie le même ticket. Défaut : 24 h. */
  idempotencyTtlMs?: number;
  /** Erreurs du fournisseur ou du store (journalisation). Défaut : console.error. */
  onError?: (error: unknown, context: { project?: string; reportId?: string; ticketId?: string; action?: string }) => void;
  /**
   * Tickets créés par ce serveur : « Mes retours », doublons, commentaires, validation.
   * Défaut : memoryStore() (perdu au redémarrage, propre à chaque instance).
   * fileStore() de @snapticket/server/file-store pour un serveur Node. false : actions désactivées (404).
   */
  store?: TicketStore | false;
  /**
   * Limite des lectures (similar, mine), compteur séparé de la création : le widget les appelle souvent.
   * Défaut : 120 requêtes par tranche de 10 minutes (désactivée si rateLimit vaut false).
   * comment, validate et reopen partagent le compteur de la création (rateLimit).
   */
  lookupRateLimit?: { max: number; windowMs: number } | false;
}

const MB = 1024 * 1024;
/** Corps des actions JSON : quelques champs courts, jamais de capture. */
const ACTION_BODY_BYTES = 16 * 1024;

export function createSnapticketHandler<TTarget>(options: HandlerOptions<TTarget>) {
  const locale = options.locale ?? "en";
  const maxBody = options.maxBodyBytes ?? 6 * MB;
  const maxScreenshot = options.maxScreenshotBytes ?? 5 * MB;
  const maxConcurrent = options.maxConcurrent ?? 16;
  const limiter = options.rateLimit === false ? null : createRateLimiter(options.rateLimit ?? { max: 30, windowMs: 10 * 60_000 });
  const idempotency = createIdempotencyStore(options.idempotencyTtlMs ?? 24 * 3600_000);
  const onError = options.onError ?? ((error, ctx) => console.error("[snapticket]", ctx, error));
  const getIp = options.clientIp ?? attachedClientIp;
  const lookupLimit = options.lookupRateLimit ?? (options.rateLimit === false ? false : { max: 120, windowMs: 10 * 60_000 });
  const lookupLimiter = lookupLimit === false ? null : createRateLimiter(lookupLimit);
  const store = options.store === false ? null : (options.store ?? memoryStore());
  const actions: ActionContext<TTarget> | null = store && {
    provider: options.provider,
    store,
    statuses: createStatusCache(options.provider, onError),
    locale,
    onError,
  };
  const allOrigins = Object.values(options.projects).flatMap((p) => p.origins ?? []);
  let inFlight = 0;

  // Une origine "*" accepte n'importe quel site : jamais avec des cookies ni une identité vérifiée,
  // sinon n'importe quelle page visitée par un testeur pourrait envoyer des tickets en son nom.
  if (options.identify && allOrigins.includes("*")) {
    throw new Error('[snapticket] origins: ["*"] est incompatible avec identify : listez les origines de recette');
  }

  const findProject = (key: string) => (Object.hasOwn(options.projects, key) ? options.projects[key] : undefined);

  /** Origine : liste du projet (mode hub, CORS), sinon même origine uniquement (route dans l'app). */
  const checkOrigin = (project: ProjectConfig<TTarget>, origin: string | null, request: Request) => {
    if (!project.origins) return { allowed: !origin || sameHost(origin, request), cors: undefined };
    const match = origin ? matchOrigin(origin, project.origins) : false;
    return { allowed: match !== false, cors: origin && match ? corsHeaders(origin, match === "exact") : undefined };
  };

  return async function handler(request: Request): Promise<Response> {
    const origin = request.headers.get("origin");

    if (request.method === "OPTIONS") {
      // Préflight : le projet n'est pas forcément connu, on accepte toute origine déclarée par un projet.
      const match = origin ? matchOrigin(origin, allOrigins) : false;
      const headers =
        origin && match ? corsHeaders(origin, match === "exact", request.headers.get("access-control-request-headers")) : undefined;
      return new Response(null, { status: 204, headers });
    }

    const params = new URL(request.url).searchParams;
    const action = params.get("action");
    if (action !== null) return handleAction(request, action, params.get("project"), origin);

    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { Allow: "GET, POST, OPTIONS" });

    // Le widget indique le projet dans l'URL (?project=) : projet, origine et débit sont contrôlés
    // avant de lire le moindre octet du corps.
    const announced = new URL(request.url).searchParams.get("project");
    const project = announced !== null ? findProject(announced) : undefined;
    if (announced !== null && !project) return json({ error: "Unknown project" }, 404);
    let cors: Record<string, string> | undefined;
    if (project) {
      const check = checkOrigin(project, origin, request);
      if (!check.allowed) return json({ error: "Origin not allowed" }, 403);
      cors = check.cors;
    }

    if (limiter && !limiter.take(`${ipKey(getIp(request) ?? undefined)}:${announced ?? "*"}`)) {
      return json({ error: "Too many reports, retry later" }, 429, { ...cors, "Retry-After": "60" });
    }

    if (inFlight >= maxConcurrent) return json({ error: "Busy, retry later" }, 503, { ...cors, "Retry-After": "5" });
    inFlight++;
    try {
      return await processReport(request, origin, announced, project, cors);
    } finally {
      inFlight--;
    }
  };

  async function processReport(
    request: Request,
    origin: string | null,
    announced: string | null,
    announcedProject: ProjectConfig<TTarget> | undefined,
    announcedCors: Record<string, string> | undefined,
  ): Promise<Response> {
    let cors = announcedCors;
    const body = await readLimited(request, maxBody);
    if (!body) return json({ error: "Payload too large" }, 413, cors);

    let parsed: { report: unknown; screenshot: Blob | null };
    try {
      parsed = await parseBody(body, request.headers.get("content-type") ?? "");
    } catch {
      return json({ error: "Malformed body" }, 400, cors);
    }

    const result = ReportSchema.safeParse(parsed.report);
    if (!result.success) {
      return json({ error: "Invalid report", details: z.flattenError(result.error).fieldErrors }, 400, cors);
    }
    const report = result.data;

    let project = announcedProject;
    if (announced !== null && report.project !== announced) return json({ error: "Project mismatch" }, 400, cors);
    if (!project) {
      project = findProject(report.project);
      if (!project) return json({ error: "Unknown project" }, 404);
      const check = checkOrigin(project, origin, request);
      if (!check.allowed) return json({ error: "Origin not allowed" }, 403);
      cors = check.cors;
    }

    const verified = await options.identify?.(request);
    if (options.requireIdentity && !verified) return json({ error: "Authentication required" }, 401, cors);
    const reporter: Identity | undefined = verified
      ? { ...verified, verified: true }
      : report.reporter && (report.reporter.name || report.reporter.email)
        ? { ...report.reporter, verified: false }
        : undefined;

    let screenshot: Screenshot | undefined;
    if (parsed.screenshot) {
      if (parsed.screenshot.size > maxScreenshot) return json({ error: "Screenshot too large" }, 413, cors);
      const data = new Uint8Array(await parsed.screenshot.arrayBuffer());
      const type = sniffImage(data);
      if (!type) return json({ error: "Screenshot must be PNG, JPEG or WebP" }, 400, cors);
      screenshot = { data, type, filename: `snapticket-${report.id.slice(0, 8)}.${type.split("/")[1]}` };
    }

    const key = `${report.project}:${report.id}`;
    const existing = idempotency.get(key);
    if (existing) {
      try {
        return json(await existing, 200, cors);
      } catch {
        // Le premier essai a échoué : on retente ci-dessous.
      }
    }

    const pending = options.provider.createTicket({ report, screenshot, reporter, target: project.target, locale });
    idempotency.set(key, pending);
    let ticket: TicketResult;
    try {
      ticket = await pending;
    } catch (error) {
      idempotency.delete(key);
      onError(error, { project: report.project, reportId: report.id });
      return json({ error: "The ticketing service rejected the report" }, 502, cors);
    }
    await remember(request, report, ticket, verified);
    return json(ticket, 201, cors);
  }

  /**
   * Garde le ticket pour « Mes retours » et les doublons. La clé du testeur n'est gardée que hachée ;
   * une clé mal formée est ignorée (le ticket est créé quand même). Une panne du store ne fait pas
   * échouer la création : le ticket existe déjà dans l'outil.
   */
  async function remember(request: Request, report: Report, ticket: TicketResult, identity: Identity | null | undefined) {
    if (!store) return;
    try {
      const raw = request.headers.get("x-snapticket-key");
      const key = raw !== null && REPORTER_KEY.test(raw) ? await hashReporterKey(raw) : undefined;
      await store.add(ticketRecord(report, ticket, { key, identity: identity ? { ...identity, verified: true } : undefined }));
    } catch (error) {
      onError(error, { project: report.project, reportId: report.id, action: "store" });
    }
  }

  /**
   * Actions sur les tickets existants. Tout ce qui ne demande pas le corps est contrôlé avant de le lire :
   * action, méthode, projet annoncé (obligatoire), origine, store, fournisseur, débit, clé, type de contenu.
   */
  async function handleAction(request: Request, name: string, announced: string | null, origin: string | null): Promise<Response> {
    if (!isAction(name)) return json({ error: "Unknown action" }, 400);
    const method = actionMethod(name);
    if (request.method !== method) return json({ error: "Method not allowed" }, 405, { Allow: `${method}, OPTIONS` });
    if (announced === null) return json({ error: "Missing project" }, 400);
    const project = findProject(announced);
    if (!project) return json({ error: "Unknown project" }, 404);
    const check = checkOrigin(project, origin, request);
    if (!check.allowed) return json({ error: "Origin not allowed" }, 403);
    const cors = check.cors;

    if (!actions) return json({ error: "Not found" }, 404, cors);
    if (!providerSupports(options.provider, name)) {
      return json({ error: "Not supported by the ticketing service" }, 501, cors);
    }

    const counter = name === "similar" || name === "mine" ? lookupLimiter : limiter;
    if (counter && !counter.take(`${ipKey(getIp(request) ?? undefined)}:${announced}`)) {
      return json({ error: "Too many requests, retry later" }, 429, { ...cors, "Retry-After": "60" });
    }

    const rawKey = request.headers.get("x-snapticket-key");
    if (rawKey !== null && !REPORTER_KEY.test(rawKey)) return json({ error: "Invalid X-Snapticket-Key" }, 400, cors);
    if (rawKey === null && actionNeedsKey(name)) return json({ error: "Missing X-Snapticket-Key" }, 400, cors);

    // JSON uniquement : un formulaire ou un text/plain (requêtes « simples », sans préflight) est refusé.
    if (method === "POST" && !(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
      return json({ error: "Content-Type must be application/json" }, 415, cors);
    }

    if (inFlight >= maxConcurrent) return json({ error: "Busy, retry later" }, 503, { ...cors, "Retry-After": "5" });
    inFlight++;
    try {
      return await processAction(request, name, announced, project, rawKey, actions, cors);
    } finally {
      inFlight--;
    }
  }

  async function processAction(
    request: Request,
    name: ActionName,
    announced: string,
    project: ProjectConfig<TTarget>,
    rawKey: string | null,
    context: ActionContext<TTarget>,
    cors: Record<string, string> | undefined,
  ): Promise<Response> {
    let body: unknown;
    if (actionMethod(name) === "POST") {
      const raw = await readLimited(request, ACTION_BODY_BYTES);
      if (!raw) return json({ error: "Payload too large" }, 413, cors);
      try {
        body = JSON.parse(new TextDecoder().decode(raw));
      } catch {
        return json({ error: "Malformed body" }, 400, cors);
      }
    }

    const verified = await options.identify?.(request);
    if (options.requireIdentity && !verified) return json({ error: "Authentication required" }, 401, cors);

    const result = await runAction(
      context,
      name,
      {
        project: announced,
        config: project,
        ...(rawKey !== null && { reporterKey: await hashReporterKey(rawKey) }),
        ...(verified && { identity: { ...verified, verified: true } }),
      },
      body,
    );
    return json(result.body, result.status, cors);
  }
}

// -----------------------------------------------------------------------------

async function parseBody(body: Uint8Array, contentType: string): Promise<{ report: unknown; screenshot: Blob | null }> {
  if (contentType.includes("application/json")) {
    return { report: JSON.parse(new TextDecoder().decode(body)), screenshot: null };
  }
  if (contentType.includes("multipart/form-data")) {
    const form = await new Response(body as BodyInit, { headers: { "content-type": contentType } }).formData();
    const raw = form.get("report");
    const text = typeof raw === "string" ? raw : raw ? await raw.text() : "";
    const screenshot = form.get("screenshot");
    return { report: JSON.parse(text), screenshot: screenshot && typeof screenshot !== "string" ? screenshot : null };
  }
  throw new Error("Unsupported content type");
}

/** Type réel de l'image d'après ses premiers octets (le Content-Type du client ne compte pas). */
export function sniffImage(data: Uint8Array): Screenshot["type"] | null {
  const starts = (...bytes: number[]) => bytes.every((b, i) => data[i] === b);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (starts(0x52, 0x49, 0x46, 0x46) && data[8] === 0x57 && data[9] === 0x45 && data[10] === 0x42 && data[11] === 0x50) {
    return "image/webp";
  }
  return null;
}

/**
 * "https://app.fr", "https://*.recette.fr" ou "*". Renvoie "exact" pour une origine listée ou un motif
 * de sous-domaines, "any" si seule l'entrée "*" correspond, false sinon.
 */
export function matchOrigin(origin: string, allowed: string[]): "exact" | "any" | false {
  let any = false;
  for (const pattern of allowed) {
    if (pattern === "*") {
      any = true;
      continue;
    }
    if (!pattern.includes("*")) {
      if (pattern.replace(/\/$/, "") === origin) return "exact";
      continue;
    }
    const [scheme, host] = pattern.split("://");
    if (!scheme || !host?.startsWith("*.")) continue;
    try {
      const url = new URL(origin);
      const suffix = host.slice(1); // ".recette.fr" (avec port éventuel)
      if (url.protocol === `${scheme}:` && url.host.endsWith(suffix) && url.host.length > suffix.length) return "exact";
    } catch {
      // origine illisible : refusée
    }
  }
  return any ? "any" : false;
}

function sameHost(origin: string, request: Request): boolean {
  try {
    const expected =
      request.headers.get("x-forwarded-host")?.split(",")[0]?.trim() ||
      request.headers.get("host") ||
      new URL(request.url).host;
    return new URL(origin).host === expected;
  } catch {
    return false;
  }
}

const ALLOWED_HEADERS = ["content-type", "authorization", "x-snapticket-key"];
const MAX_ALLOWED_HEADERS = 30;

/**
 * En-têtes CORS. Au préflight, les en-têtes demandés (Access-Control-Request-Headers) sont renvoyés
 * s'ils ne contiennent que lettres, chiffres et tirets : un nom farfelu ne peut pas injecter d'en-tête.
 */
function corsHeaders(origin: string, credentials: boolean, requestedHeaders?: string | null): Record<string, string> {
  const requested = (requestedHeaders ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter((name) => name.length > 0 && name.length <= 100 && /^[A-Za-z0-9-]+$/.test(name));
  const allowed = [...new Set([...ALLOWED_HEADERS, ...requested])].slice(0, MAX_ALLOWED_HEADERS);
  return {
    "Access-Control-Allow-Origin": origin,
    ...(credentials && { "Access-Control-Allow-Credentials": "true" }),
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": allowed.join(", "),
    "Access-Control-Max-Age": "600",
    Vary: requestedHeaders === undefined ? "Origin" : "Origin, Access-Control-Request-Headers",
  };
}

const MAX_LIMITER_KEYS = 50_000;

/** Fenêtre fixe par clé, mémoire bornée : purge des fenêtres expirées au plus une fois par fenêtre, puis éviction. */
function createRateLimiter({ max, windowMs }: { max: number; windowMs: number }) {
  const windows = new Map<string, { count: number; resetAt: number }>();
  let nextPrune = 0;
  return {
    take(key: string): boolean {
      const now = Date.now();
      let entry = windows.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
        windows.delete(key);
        windows.set(key, entry);
      }
      entry.count++;
      if (windows.size > MAX_LIMITER_KEYS) {
        if (now >= nextPrune) {
          nextPrune = now + windowMs;
          for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
        }
        // Toujours trop : on évince les plus anciennes (ordre d'insertion de la Map).
        for (const k of windows.keys()) {
          if (windows.size <= MAX_LIMITER_KEYS) break;
          windows.delete(k);
        }
      }
      return entry.count <= max;
    },
  };
}

function createIdempotencyStore(ttlMs: number) {
  const entries = new Map<string, { at: number; result: Promise<TicketResult> }>();
  return {
    get(key: string) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (Date.now() - entry.at > ttlMs) {
        entries.delete(key);
        return undefined;
      }
      return entry.result;
    },
    set(key: string, result: Promise<TicketResult>) {
      entries.set(key, { at: Date.now(), result });
      result.catch(() => {}); // évite un rejet non géré si personne n'attend
      if (entries.size > 5000) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
    },
    delete(key: string) {
      entries.delete(key);
    },
  };
}

export type { Report };
