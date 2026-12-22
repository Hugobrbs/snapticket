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
  targetOf,
  type ActionName,
} from "./actions";
import { checkAppTargetOption, mergeTargets, readAppTarget, type AppChoice } from "./app-target";
import { FIND_WINDOW_MS } from "./find";
import { attachedClientIp, ipKey, json, readLimited } from "./http";
import { renderComment, renderReview, reportTitle, type RenderedImage } from "./markdown";
import { createReportSchema, DEFAULT_MAX_CAPTURES, MAX_CAPTURES_LIMIT, type Report } from "./schema";
import {
  createReviewCache,
  isReviewAction,
  parseReviewRequest,
  reviewResponse,
  runReview,
  type ReviewAction,
  type ReviewContext,
} from "./review";
import { createDiscussionGuard, createRateLimiter, type DiscussionLimits } from "./rate-limit";
import { foundTicket, MAX_FOUND, rankTickets, recordTicket } from "./search";
import { createLogin, LoginUnavailable, type LoginOptions } from "./login";
import { memoryStore, type TicketStore } from "./store";
import {
  createTranscriptionService,
  DEFAULT_TRANSCRIBE_RATE,
  LIVE_RATE,
  WAV_SAMPLE_RATE,
  type TranscriptionOptions,
} from "./transcribe";
import type { FoundTicket, Identity, Locale, ProjectConfig, Provider, ReviewDetail, Screenshot, TicketResult } from "./types";

// =============================================================================
// Handler Fetch API : (Request) => Promise<Response>
// =============================================================================
//
// Next.js (app/api/snapticket/route.ts) :
//   const handler = createSnapticketHandler({ ... });
//   export { handler as GET, handler as POST, handler as OPTIONS };
//
// Un seul endpoint : POST crée un ticket ; ?action=similar|comment|mine|validate|reopen agit sur les
// tickets déjà créés (voir actions.ts). GET ne sert qu'à ?action=mine et ?action=voice. La dictée
// transcrite par le serveur passe par ?action=voice et ?action=transcribe (voir transcribe.ts).
//
// Hono : app.all("/v1/reports", (c) => handler(c.req.raw))
// Node : voir @snapticket/server/node

export interface HandlerOptions<TTarget> {
  provider: Provider<TTarget>;
  /**
   * Projets acceptés, par clé (la clé "project" envoyée par le widget). L'entrée "*" sert à tout projet
   * non listé (un hub pour toute une organisation, chaque app réglée par son snapticket.config.json) : même
   * contrôle d'origine, compteurs de débit par clé de projet réelle. Une entrée nommée garde la priorité.
   */
  projects: Record<string, ProjectConfig<TTarget>>;
  /** Identité vérifiée de l'auteur (SSO, session de l'app, cloudflareAccess()…). */
  identify?: (request: Request) => Identity | null | undefined | Promise<Identity | null | undefined>;
  /** Refuse les rapports sans identité vérifiée. Défaut : false (l'identité déclarée est indiquée comme telle). */
  requireIdentity?: boolean;
  /** Langue des tickets. Défaut : "en". */
  locale?: Locale;
  /**
   * Taille maximale de la requête, images comprises. Défaut : 10 Mo, soit 5 captures JPEG ou WebP
   * d'environ 1,5 Mo (le widget les compresse) plus le rapport, avec de la marge. Le corps est gardé en
   * mémoire le temps du traitement (jusqu'à deux copies pendant la lecture du multipart) : avec
   * maxConcurrent à 16, compter jusqu'à 16 × 2 × maxBodyBytes au pire. Sur une petite machine (512 Mo),
   * baissez maxConcurrent plutôt que cette limite.
   */
  maxBodyBytes?: number;
  /** Taille maximale de chaque image. Défaut : 5 Mo (une capture PNG d'un ancien widget y tient). */
  maxScreenshotBytes?: number;
  /**
   * Captures par rapport : entrées de report.captures et parts multipart "screenshot". Défaut : 5,
   * entre 1 et 20.
   */
  maxScreenshots?: number;
  /** Rapports traités en même temps (lecture du corps comprise) ; au-delà : 503. Défaut : 16. */
  maxConcurrent?: number;
  /**
   * Limite par IP et par projet, comptée avant la lecture du corps (requêtes invalides comprises).
   * Défaut : 30 requêtes par heure. false pour désactiver.
   */
  rateLimit?: { max: number; windowMs: number } | false;
  /**
   * Garde-fous des questions et réponses de la recette, qui appellent un agent : 30 par heure et par testeur,
   * 10 sur un même ticket, 3 d'affilée sans réponse. false pour les désactiver (défaut si rateLimit vaut false).
   */
  discussion?: DiscussionLimits | false;
  /**
   * IP du client, pour la limite de débit. Défaut : l'IP de la socket posée par toNodeListener ;
   * sans elle, toutes les requêtes partagent un même compteur. Sur une plateforme qui écrase l'en-tête :
   * ipFromHeader("x-real-ip") (Vercel), ipFromHeader("cf-connecting-ip") (Cloudflare).
   * Ne jamais lire X-Forwarded-For tel quel : le client l'écrit.
   */
  clientIp?: (request: Request) => string | null | undefined;
  /** Durée pendant laquelle un renvoi du même rapport renvoie le même ticket (mémoire de l'instance). Défaut : 24 h. */
  idempotencyTtlMs?: number;
  /**
   * Anti-doublon d'un renvoi du même rapport (même report.id : file hors ligne du widget, délai dépassé,
   * 504 d'un proxy alors que le ticket a été créé). Chaque niveau ajoute une étape avant la création :
   *   "memory"   : requêtes en cours et récentes de cette instance seulement ;
   *   "store"    : + store des tickets (byReport) : couvre un redémarrage (fileStore), et plusieurs
   *                instances si le store est partagé (Redis, SQL…) ;
   *   "provider" : + recherche dans l'outil (provider.findByReport), pour un rapport qui ressemble à un
   *                renvoi (créé dans le navigateur il y a 10 s ou plus) : plusieurs instances sans store
   *                partagé. Un envoi normal n'attend rien de plus.
   * Défaut : "provider". Le ticket retrouvé est renvoyé avec le statut 200 (201 pour une création).
   * Un ticket retrouvé dans l'outil n'entre pas dans « Mes retours » de celui qui renvoie : l'identifiant
   * du rapport est lisible dans le ticket, ce n'est pas une preuve d'auteur.
   */
  dedupe?: "memory" | "store" | "provider";
  /** Délai de la recherche dans l'outil (dedupe "provider") ; au-delà, le ticket est créé. Défaut : 5 s. */
  findTimeoutMs?: number;
  /**
   * Erreurs du fournisseur ou du store (journalisation). Défaut : console.error. Une image refusée par
   * l'outil arrive ici avec action "screenshot" et le numéro de la capture : le ticket est créé quand même,
   * l'image manquante y est signalée.
   */
  onError?: (
    error: unknown,
    context: { project?: string; reportId?: string; ticketId?: string; action?: string; capture?: number },
  ) => void;
  /**
   * Tickets créés par ce serveur : « Mes retours », doublons, commentaires, validation.
   * Défaut : memoryStore() (perdu au redémarrage, propre à chaque instance).
   * fileStore() de @snapticket/server/file-store pour un serveur Node. false : actions désactivées (404).
   */
  store?: TicketStore | false;
  /**
   * Limite des lectures (similar, mine), compteur séparé de la création : le widget les appelle souvent.
   * Défaut : 120 requêtes par tranche de 10 minutes (désactivée si rateLimit vaut false).
   * Les validations et messages de la recette passent aussi par là, avant leurs propres garde-fous (discussion).
   * comment, validate et reopen partagent le compteur de la création (rateLimit).
   */
  lookupRateLimit?: { max: number; windowMs: number } | false;
  /**
   * Dictée transcrite par le serveur : le widget envoie le son par morceaux (?action=transcribe) et ne
   * reçoit que le texte. Elle marche alors dans tous les navigateurs, sans modèle chez le testeur. Absente :
   * ?action=voice répond { transcription: false } et le widget garde la reconnaissance du navigateur.
   *   transcription: { transcribe: whisperServer({ url: "http://whisper:8080" }) }
   * Le son n'est jamais gardé ni journalisé. Voir TranscriptionOptions pour les limites.
   */
  transcription?: TranscriptionOptions;
  /** Connexion des testeurs avec le compte de l'outil de tickets, pour les projets qui ont login. Voir multicaLogin(). */
  login?: LoginOptions;
}

const MB = 1024 * 1024;
/** Corps des actions JSON : quelques champs courts, jamais de capture. */
const ACTION_BODY_BYTES = 16 * 1024;
/** Tickets récents examinés par la recherche, quand l'outil n'est pas interrogé. */
const SEARCH_SCAN = 1000;
const isOpen = ({ status }: FoundTicket) => status !== "done" && status !== "closed";
const DEDUPE_LEVELS: ReadonlyArray<NonNullable<HandlerOptions<unknown>["dedupe"]>> = ["memory", "store", "provider"];
/**
 * Âge (report.createdAt, horloge du navigateur) à partir duquel un rapport est peut-être un renvoi.
 * Le widget date le rapport au clic sur « Envoyer » et la file hors ligne garde cette date : un premier
 * envoi arrive en quelques secondes ; un renvoi après un délai dépassé (60 s) ou un 504 de proxy a
 * forcément plus de 10 s. Reste non couvert : une réponse perdue suivie d'un rechargement de la page en
 * moins de 10 s. Une horloge en retard ne coûte qu'une recherche de trop ; en avance, on retombe sur la création.
 */
const RESEND_AGE_MS = 10_000;
/** Consigne de l'équipe (dictationBrief) : bornée, elle passe en tête de chaque ticket dicté. */
const MAX_BRIEF_CHARS = 4000;
const MAX_LABEL_CHARS = 50;
const DEFAULT_DICTATION_LABEL: Record<Locale, string> = { fr: "dictée", en: "dictation" };
/** Entrée de projects qui sert à tout projet non listé. */
const ANY_PROJECT = "*";
/** Corps d'une action de recette : message, critères jugés et cible de l'app. */
const REVIEW_BODY_BYTES = 128 * 1024;
/** Bug signalé sur un ticket inconnu, d'un autre projet ou sorti de la recette : 404. */
class ReviewNotFound extends Error {}
/** Clé de projet acceptée par l'entrée "*" : celle du schéma du rapport (report.project). */
const PROJECT_KEY = /^[\w.-]{1,100}$/;
/**
 * Derrière l'entrée "*", chaque nom de projet a son compteur : sans plafond commun, varier le nom suffirait
 * à contourner la limite. Toutes les apps de l'entrée "*" partagent donc aussi, par IP, un compteur de
 * JOKER_RATE_FACTOR fois la limite.
 */
const JOKER_RATE_FACTOR = 10;

export function createSnapticketHandler<TTarget>(options: HandlerOptions<TTarget>) {
  const locale = options.locale ?? "en";
  const maxBody = options.maxBodyBytes ?? 10 * MB;
  const maxScreenshot = options.maxScreenshotBytes ?? 5 * MB;
  const maxScreenshots = options.maxScreenshots ?? DEFAULT_MAX_CAPTURES;
  if (!Number.isInteger(maxScreenshots) || maxScreenshots < 1 || maxScreenshots > MAX_CAPTURES_LIMIT) {
    throw new Error(`[snapticket] maxScreenshots : entier entre 1 et ${MAX_CAPTURES_LIMIT}`);
  }
  const reportSchema = createReportSchema({ maxCaptures: maxScreenshots });
  for (const [name, project] of Object.entries(options.projects)) {
    checkDictationOptions(name, project);
    checkAppTargetOption(name, project.appTarget, options.provider.name, typeof options.provider.parseAppTarget === "function");
  }
  const maxConcurrent = options.maxConcurrent ?? 16;
  const rateLimit = options.rateLimit === false ? false : (options.rateLimit ?? { max: 30, windowMs: 3600_000 });
  const limiter = rateLimit === false ? null : createRateLimiter(rateLimit);
  const idempotency = createIdempotencyStore(options.idempotencyTtlMs ?? 24 * 3600_000);
  const dedupe = options.dedupe ?? "provider";
  if (!DEDUPE_LEVELS.includes(dedupe)) throw new Error('[snapticket] dedupe : "memory", "store" ou "provider"');
  const findTimeoutMs = options.findTimeoutMs ?? 5_000;
  if (!(findTimeoutMs > 0)) throw new Error("[snapticket] findTimeoutMs doit être positif");
  const onError = options.onError ?? ((error, ctx) => console.error("[snapticket]", ctx, error));
  const getIp = options.clientIp ?? attachedClientIp;
  const lookupLimit = options.lookupRateLimit ?? (options.rateLimit === false ? false : { max: 120, windowMs: 10 * 60_000 });
  const lookupLimiter = lookupLimit === false ? null : createRateLimiter(lookupLimit);
  const hasJoker = Object.hasOwn(options.projects, ANY_PROJECT);
  const jokerLimit = (limit: { max: number; windowMs: number } | false) =>
    hasJoker && limit !== false ? createRateLimiter({ max: limit.max * JOKER_RATE_FACTOR, windowMs: limit.windowMs }) : null;
  const jokerLimiter = jokerLimit(rateLimit);
  const jokerLookupLimiter = jokerLimit(lookupLimit);
  const store = options.store === false ? null : (options.store ?? memoryStore());
  const actions: ActionContext<TTarget> | null = store && {
    provider: options.provider,
    store,
    statuses: createStatusCache(options.provider, onError),
    locale,
    onError,
  };
  const reviews: ReviewContext<TTarget> = { provider: options.provider, locale, cache: createReviewCache(), onError };
  const discussionLimits = options.discussion ?? (options.rateLimit === false ? false : {});
  const discussions = discussionLimits === false ? null : createDiscussionGuard(discussionLimits, JOKER_RATE_FACTOR);
  const login = options.login ? createLogin({ onError: (error) => onError(error, { action: "login" }), ...options.login }) : null;
  if (!login && Object.values(options.projects).some((project) => project.login)) {
    throw new Error("[snapticket] projects.<clé>.login demande l'option login du serveur");
  }
  const allOrigins = Object.values(options.projects).flatMap((p) => p.origins ?? []);
  let inFlight = 0;
  // Transcription : ses propres places et son propre compteur de débit, jamais ceux des rapports.
  const voice = options.transcription ? createTranscriptionService(options.transcription, onError) : null;
  const transcribeLimit =
    options.transcription?.rateLimit ?? (options.rateLimit === false ? false : DEFAULT_TRANSCRIBE_RATE);
  const transcribeLimiter = transcribeLimit === false ? null : createRateLimiter(transcribeLimit);
  const jokerTranscribeLimiter = jokerLimit(transcribeLimit);
  const live = options.transcription?.live !== false;
  const liveLimit = transcribeLimit === false ? false : LIVE_RATE;
  const liveLimiter = liveLimit === false ? null : createRateLimiter(liveLimit);
  const jokerLiveLimiter = jokerLimit(liveLimit);

  // Une origine "*" accepte n'importe quel site : jamais avec des cookies ni une identité vérifiée,
  // sinon n'importe quelle page visitée par un testeur pourrait envoyer des tickets en son nom.
  if (allOrigins.includes("*") && (options.identify || Object.values(options.projects).some((p) => (p.identify || p.login) && p.origins?.includes("*")))) {
    throw new Error('[snapticket] origins: ["*"] est incompatible avec identify et login : listez les origines de recette');
  }

  // Un projet qui a sa propre vérification n'accepte qu'elle : le back d'une autre app ne peut pas écrire chez lui.
  const vouchedFor = (request: Request, project: ProjectConfig<TTarget>) => (project.identify ?? options.identify)?.(request);
  // login s'ajoute à la preuve de l'app quand il y en a une, il ne la remplace pas.
  const needsVoucher = (project: ProjectConfig<TTarget>) => !!(project.identify || options.requireIdentity || (project.login && options.identify));
  // Avec login, l'auteur est le compte de l'outil : l'app se porte garante (si elle le doit), puis la session dit qui.
  const authorOf = async (request: Request, project: ProjectConfig<TTarget>, name: string) => {
    if (!project.login) return vouchedFor(request, project);
    if (needsVoucher(project) && !(await vouchedFor(request, project))) return null;
    return login!.userOf(request, name);
  };
  const needsAuthor = (project: ProjectConfig<TTarget>) => !!project.login || needsVoucher(project);
  const unauthorized = (project: ProjectConfig<TTarget>, cors: Record<string, string> | undefined) =>
    json({ error: project.login ? "Login required" : "Authentication required" }, 401, cors);

  /** Entrée nommée, sinon l'entrée "*" pour une clé bien formée. La clé "*" elle-même n'est pas un projet. */
  const findProject = (key: string): ProjectConfig<TTarget> | undefined => {
    if (key === ANY_PROJECT) return undefined;
    if (Object.hasOwn(options.projects, key)) return options.projects[key];
    return hasJoker && PROJECT_KEY.test(key) ? options.projects[ANY_PROJECT] : undefined;
  };
  const viaJoker = (key: string) => hasJoker && !Object.hasOwn(options.projects, key);

  /** Ce qui reste d'envois à cette adresse : le plus contraignant des deux compteurs. */
  const sendLimit = (ip: string, key: string | null) => {
    if (!limiter) return null;
    const own = limiter.peek(`${ip}:${key ?? "*"}`);
    const shared = jokerLimiter && key !== null && viaJoker(key) ? jokerLimiter.peek(ip) : own;
    return shared.remaining < own.remaining ? shared : own;
  };
  /** 429, avec le temps à attendre : dans l'en-tête, et dans le corps (illisible en en-tête d'une autre origine). */
  const tooMany = (error: string, key: string | null, ip: string, cors: Record<string, string> | undefined) => {
    const retryInMs = Math.max(1000, sendLimit(ip, key)?.resetInMs ?? 60_000);
    return json({ error, retryInMs }, 429, { ...cors, "Retry-After": String(Math.ceil(retryInMs / 1000)) });
  };

  /** Compteur du projet, et compteur commun des apps de l'entrée "*". */
  const takeRate = (
    counter: ReturnType<typeof createRateLimiter> | null,
    joker: ReturnType<typeof createRateLimiter> | null,
    ip: string,
    key: string | null,
  ) => {
    if (counter && !counter.take(`${ip}:${key ?? "*"}`)) return false;
    return !(joker && key !== null && viaJoker(key) && !joker.take(ip));
  };

  /** Origine : liste du projet (mode hub, CORS), sinon même origine uniquement (route dans l'app). */
  const checkOrigin = (project: ProjectConfig<TTarget>, origin: string | null, request: Request) => {
    if (!project.origins) return { allowed: !origin || sameHost(origin, request), cors: undefined };
    const match = origin ? matchOrigin(origin, project.origins) : false;
    return { allowed: match !== false, cors: origin && match ? corsHeaders(origin, match === "exact") : undefined };
  };

  return async function handler(request: Request): Promise<Response> {
    try {
      return await handle(request);
    } catch (error) {
      // L'outil ne dit pas qui est connecté : personne n'entre, et le widget réessaiera.
      if (!(error instanceof LoginUnavailable)) throw error;
      onError(error.cause, { action: "login" });
      return json({ error: "Login service unavailable" }, 503, { "Retry-After": "30" });
    }
  };

  async function handle(request: Request): Promise<Response> {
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
    if (action !== null && isLoginAction(action)) return handleLogin(request, action, params, origin);
    if (action === "limits") return handleLimits(request, params.get("project"), origin);
    if (action === "voice" || action === "transcribe" || action === "transcribe-live") return handleVoice(request, action, params.get("project"), origin);
    if (action !== null && (action === "search" || isReviewAction(action))) return handleReview(request, action, params.get("project"), origin);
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

    if (!takeRate(limiter, jokerLimiter, ipKey(getIp(request) ?? undefined), announced)) {
      return tooMany("Too many reports, retry later", announced, ipKey(getIp(request) ?? undefined), cors);
    }

    if (inFlight >= maxConcurrent) return json({ error: "Busy, retry later" }, 503, { ...cors, "Retry-After": "5" });
    inFlight++;
    try {
      return await processReport(request, origin, announced, project, cors);
    } finally {
      inFlight--;
    }
  }

  /** Connexion avec le compte de l'outil (login.ts). login en GET : qui est connecté, et s'il faut l'être. */
  async function handleLogin(request: Request, name: LoginAction, params: URLSearchParams, origin: string | null): Promise<Response> {
    const methods = name === "login" ? ["GET", "POST"] : name === "login-callback" ? ["GET"] : ["POST"];
    if (!methods.includes(request.method)) return json({ error: "Method not allowed" }, 405, { Allow: [...methods, "OPTIONS"].join(", ") });
    // Ouverte par l'outil de tickets, sans en-tête Origin : la page ne parle qu'à celle qui a lancé la connexion.
    if (name === "login-callback") return login ? login.callback(params) : json({ error: "Not found" }, 404);

    const key = params.get("project");
    if (key === null) return json({ error: "Missing project" }, 400);
    const project = findProject(key);
    if (!project) return json({ error: "Unknown project" }, 404);
    const check = checkOrigin(project, origin, request);
    if (!check.allowed) return json({ error: "Origin not allowed" }, 403);
    const cors = check.cors;
    if (!login || !project.login) return name === "login" && request.method === "GET" ? json({ required: false }, 200, cors) : json({ error: "Not found" }, 404, cors);
    const ip = ipKey(getIp(request) ?? undefined);
    if (!takeRate(lookupLimiter, jokerLookupLimiter, ip, key)) {
      return json({ error: "Too many requests, retry later" }, 429, { ...cors, "Retry-After": "60" });
    }
    if (needsVoucher(project) && !(await vouchedFor(request, project))) return json({ error: "Authentication required" }, 401, cors);
    if (request.method === "GET") return json({ required: true, provider: login.name, user: await login.userOf(request, key) }, 200, cors);
    if (name === "logout") {
      await login.logout(request);
      return json({ ok: true }, 200, cors);
    }

    const page = origin ?? new URL(request.url).origin;
    try {
      if (name === "login") {
        const callbackUrl = new URL(project.login.callbackUrl);
        callbackUrl.searchParams.set("action", "login-callback");
        return json(await login.start({ callbackUrl: callbackUrl.href, origin: page, project: key, ip }), 200, cors);
      }
      const raw = await readLimited(request, 4096);
      let body: { state?: unknown; code?: unknown } | null = null;
      try {
        if (raw) body = JSON.parse(new TextDecoder().decode(raw)) as { state?: unknown; code?: unknown } | null;
      } catch {
        // Corps illisible : même réponse qu'un code invalide.
      }
      const result = body && (await login.finish({ state: body.state, code: body.code, origin: page, project: key }));
      if (!result) return json({ error: "Invalid login" }, 400, cors);
      if (result === "forbidden") return json({ error: "Not a member" }, 403, cors);
      const { name: userName, email } = result.user;
      return json({ session: result.session, user: { name: userName, email } }, 200, cors);
    } catch (error) {
      onError(error, { project: key, action: "login" });
      return json({ error: "The ticketing service rejected the login" }, 502, cors);
    }
  }

  async function processReport(
    request: Request,
    origin: string | null,
    announced: string | null,
    announcedProject: ProjectConfig<TTarget> | undefined,
    announcedCors: Record<string, string> | undefined,
  ): Promise<Response> {
    let cors = announcedCors;
    const parsed = await readBody(request, maxBody);
    if (parsed === "too-large") return json({ error: "Payload too large" }, 413, cors);
    if (parsed === "malformed") return json({ error: "Malformed body" }, 400, cors);
    if (parsed.files.length > maxScreenshots) return json({ error: "Too many screenshots" }, 400, cors);

    const result = reportSchema.safeParse(parsed.report);
    if (!result.success) {
      return json({ error: "Invalid report", details: z.flattenError(result.error).fieldErrors }, 400, cors);
    }
    // La cible choisie par l'app n'est pas transmise au fournisseur avec le rapport : elle n'entre dans la
    // cible effective qu'après les contrôles plus bas.
    const { target: rawTarget, ...report } = result.data;

    let project = announcedProject;
    if (announced !== null && report.project !== announced) return json({ error: "Project mismatch" }, 400, cors);
    if (!project) {
      project = findProject(report.project);
      if (!project) return json({ error: "Unknown project" }, 404);
      const check = checkOrigin(project, origin, request);
      if (!check.allowed) return json({ error: "Origin not allowed" }, 403);
      cors = check.cors;
      // Projet connu seulement maintenant : ne pas l'annoncer dans l'URL ne donne pas droit à un second compteur.
      const ip = ipKey(getIp(request) ?? undefined);
      if (!takeRate(limiter, jokerLimiter, ip, report.project)) return tooMany("Too many reports, retry later", report.project, ip, cors);
    }

    const verified = await authorOf(request, project, report.project);
    if (!verified && needsAuthor(project)) return unauthorized(project, cors);

    // Cible choisie par l'app : autorisée par le projet, validée par le fournisseur (liste blanche).
    let app: AppChoice<TTarget> | undefined;
    if (rawTarget !== undefined) {
      const read = readAppTarget<TTarget>(rawTarget, project.appTarget, options.provider.parseAppTarget?.bind(options.provider));
      if (!read.ok) return json({ error: read.error, ...(read.details && { details: read.details }) }, 400, cors);
      app = read;
    }

    if (report.review) {
      const refused = reviewRefusal(project, app, verified);
      if (refused) return json({ error: refused.error }, refused.status, cors);
    } else if (report.duplicateOf && !options.provider.addComment) {
      return json({ error: "Not supported by the ticketing service" }, 501, cors);
    }

    const reporter: Identity | undefined = verified
      ? { ...verified, verified: true }
      : report.reporter && (report.reporter.name || report.reporter.email)
        ? { ...report.reporter, verified: false }
        : undefined;

    // Images : une part "screenshot" par capture qui a hasImage, dans l'ordre (ancien format : 0 ou 1).
    // Le nombre est contrôlé avant de lire le moindre octet d'image, puis chaque taille, puis chaque type.
    const owners = report.captures ? report.captures.flatMap((capture, i) => (capture.hasImage ? [i + 1] : [])) : [1];
    const files = parsed.files;
    if (report.captures ? files.length !== owners.length : files.length > 1) {
      return json({ error: "Screenshots do not match captures" }, 400, cors);
    }
    if (files.some((file) => file.size > maxScreenshot)) return json({ error: "Screenshot too large" }, 413, cors);
    const screenshots: Screenshot[] = [];
    for (const [i, file] of files.entries()) {
      const data = new Uint8Array(await file.arrayBuffer());
      const type = sniffImage(data);
      if (!type) return json({ error: "Screenshot must be PNG, JPEG or WebP" }, 400, cors);
      const capture = owners[i]!;
      screenshots.push({ data, type, filename: screenshotFilename(report.id, capture, type), capture });
    }
    files.length = 0; // les Blob du multipart ne sont plus utiles : seules les copies vérifiées restent en mémoire

    // a. Même instance : requête en cours ou récente pour ce rapport. Si elle a échoué, elle s'est retirée
    // et l'on reprend ; une autre requête a pu reprendre avant nous (la boucle attend alors la sienne).
    const key = `${report.project}:${report.id}`;
    for (let existing = idempotency.get(key); existing; existing = idempotency.get(key)) {
      try {
        return json(await existing, 200, cors);
      } catch {
        idempotency.delete(key, existing);
      }
    }

    // b, c, d dans une seule promesse posée tout de suite (sans await avant) : un renvoi simultané sur cette
    // instance l'attend au lieu de refaire recherche et création.
    const outcome = resolveTicket(request, report, {
      screenshots,
      reporter,
      verified,
      project,
      app,
      resent: (sendAttempt(request.headers.get("x-snapticket-attempt")) ?? 1) >= 2,
    });
    const ticket = outcome.then((o) => o.ticket);
    idempotency.set(key, ticket);
    let resolved: { ticket: TicketResult; created: boolean };
    try {
      resolved = await outcome;
    } catch (error) {
      idempotency.delete(key, ticket);
      if (error instanceof ReviewNotFound) return json({ error: "Ticket not found" }, 404, cors);
      onError(error, { project: report.project, reportId: report.id });
      return json({ error: "The ticketing service rejected the report" }, 502, cors);
    }
    return json(resolved.ticket, resolved.created ? 201 : 200, cors);
  }

  /**
   * Ticket du rapport : déjà connu du store (b), retrouvé dans l'outil (c), sinon créé (d).
   * Ne rejette que si la création échoue : store et recherche sont des aides, leurs pannes passent par onError.
   */
  async function resolveTicket(
    request: Request,
    report: Report,
    input: {
      screenshots: Screenshot[];
      reporter?: Identity;
      verified: Identity | null | undefined;
      project: ProjectConfig<TTarget>;
      /** Choix de l'app (report.target), déjà validé. */
      app?: AppChoice<TTarget>;
      /** Le widget annonce un renvoi (X-Snapticket-Attempt ≥ 2). */
      resent: boolean;
    },
  ): Promise<{ ticket: TicketResult; created: boolean }> {
    const context = { project: report.project, reportId: report.id };
    // Cible effective : celle du projet, précisée par l'app. Elle sert aussi à la recherche dans l'outil.
    const target = input.app ? mergeTargets(input.project.target, input.app.target) : input.project.target;

    // Bug de recette : commentaire sur le ticket existant, qui n'entre ni dans « Mes retours » ni dans les doublons.
    if (report.review) {
      const { review, ...bug } = report;
      const result = await options.provider.review!.record({
        id: review.ticketId,
        target,
        locale,
        outcome: "bug",
        requestId: report.id,
        trusted: !!input.verified,
        by: input.reporter?.name ?? input.reporter?.email,
        screenshots: input.screenshots,
        ...((input.resent || maybeResend(report.createdAt, Date.now())) && { resentReportId: report.id }),
        compose: ({ images, mention, column }) =>
          renderReview("bug", {
            locale,
            reporter: input.reporter,
            message: reportTitle(bug, locale),
            criteria: review.criteria,
            mention,
            column,
            report: { report: bug, images },
          }),
        onWarning: (error, detail) => onError(error, { ...context, ...detail }),
      });
      if (!result) throw new ReviewNotFound();
      reviews.cache.forget(target);
      return { ticket: reviewResponse(result), created: true };
    }

    // Ticket choisi par le testeur : le retour entier y est ajouté, sans créer de ticket ni toucher au store.
    if (report.duplicateOf) {
      const { duplicateOf, ...added } = report;
      const found = await existingTicket(duplicateOf.ticketId, report.project, input.project, input.app, input.verified);
      if (!found) throw new ReviewNotFound();
      const compose = (images: RenderedImage[]) =>
        renderComment("duplicate", { locale, reporter: input.reporter, message: reportTitle(added, locale), report: { report: added, images } });
      await options.provider.addComment!({
        ref: found.ticket,
        target: found.target,
        markdown: compose([]),
        trusted: !!input.verified,
        locale,
        attached: { report: added, screenshots: input.screenshots, compose, onWarning: (error, detail) => onError(error, { ...context, ...detail }) },
      }).catch((error: unknown) => {
        // Ticket supprimé dans l'outil depuis : 404, et le widget en fait un nouveau ticket au lieu de réessayer.
        const status = (error as { status?: unknown } | null)?.status;
        throw status === 404 || status === 410 ? new ReviewNotFound() : error;
      });
      return { ticket: found.ticket, created: true };
    }

    // b. Store : redémarrage (fileStore), autre instance si le store est partagé. Lecture locale ou d'un
    // aller-retour : faite à chaque envoi.
    if (store && dedupe !== "memory") {
      try {
        const record = await store.byReport(report.project, report.id);
        if (record) return { ticket: record.ticket, created: false };
      } catch (error) {
        onError(error, { ...context, action: "store" });
      }
    }

    // c. Outil de tickets : seulement pour un renvoi (annoncé par le widget, ou rapport assez ancien), et
    // borné par findTimeoutMs.
    const resend = input.resent || maybeResend(report.createdAt, Date.now());
    if (dedupe === "provider" && options.provider.findByReport && resend) {
      const found = await findInProvider(report, target);
      // Pas enregistré dans le store : l'identifiant du rapport est lisible dans le pied du ticket (une
      // issue publique, par exemple). L'enregistrer au nom de celui qui renvoie permettrait à n'importe quel
      // lecteur du ticket de se l'approprier (« Mes retours », valider, rouvrir, commenter) et d'associer
      // son propre titre au ticket dans les suggestions de doublons. Un renvoi de plus refera la recherche.
      if (found) return { ticket: found, created: false };
    }

    // d. Création. La consigne de l'équipe et le libellé ne concernent que les rapports dictés.
    const dictated = report.dictation !== undefined;
    const label = input.app?.dictationLabel ?? input.project.dictationLabel ?? DEFAULT_DICTATION_LABEL[locale];
    const brief = input.project.dictationBrief?.trim();
    const ticket = await options.provider.createTicket({
      report,
      screenshots: input.screenshots,
      screenshot: input.screenshots[0],
      reporter: input.reporter,
      target,
      locale,
      labels: dictated && label !== false ? [label.trim()] : [],
      ...(dictated && brief && { agentBrief: brief }),
      onWarning: (error, detail) => onError(error, { ...context, ...detail }),
    });
    await remember(request, report, ticket, input.verified, input.app?.target);
    return { ticket, created: true };
  }

  /** provider.findByReport au mieux : délai court, erreur ou réponse inattendue → undefined (et onError). */
  async function findInProvider(report: Report, target: TTarget): Promise<TicketResult | undefined> {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new DOMException(`findByReport : délai de ${findTimeoutMs} ms dépassé`, "TimeoutError")),
      findTimeoutMs,
    );
    try {
      // Un fournisseur tiers peut ignorer le signal : la course garantit le délai quoi qu'il arrive.
      const timeout = new Promise<never>((_, reject) =>
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }),
      );
      const search = Promise.resolve().then(() =>
        options.provider.findByReport!({
          reportId: report.id,
          project: report.project,
          target,
          since: new Date(Date.now() - FIND_WINDOW_MS),
          signal: controller.signal,
        }),
      );
      const found = await Promise.race([search, timeout]);
      if (found === undefined || found === null) return undefined;
      const ticket = cleanTicket(found);
      if (!ticket) throw new Error(`findByReport (${options.provider.name}) : ticket sans identifiant`);
      return ticket;
    } catch (error) {
      onError(error, { project: report.project, reportId: report.id, action: "find" });
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Garde le ticket pour « Mes retours » et les doublons. La clé du testeur n'est gardée que hachée ;
   * une clé mal formée est ignorée (le ticket est créé quand même). Une panne du store ne fait pas
   * échouer la création : le ticket existe déjà dans l'outil.
   */
  async function remember(
    request: Request,
    report: Report,
    ticket: TicketResult,
    identity: Identity | null | undefined,
    appTarget: Partial<TTarget> | undefined,
  ) {
    if (!store) return;
    try {
      const raw = request.headers.get("x-snapticket-key");
      const key = raw !== null && REPORTER_KEY.test(raw) ? await hashReporterKey(raw) : undefined;
      const reporter = { key, identity: identity ? { ...identity, verified: true } : undefined };
      await store.add(ticketRecord(report, ticket, reporter, appTarget as object | undefined, locale));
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

    const lookup = name === "similar" || name === "mine";
    const counter = lookup ? lookupLimiter : limiter;
    if (!takeRate(counter, lookup ? jokerLookupLimiter : jokerLimiter, ipKey(getIp(request) ?? undefined), announced)) {
      if (!lookup) return tooMany("Too many requests, retry later", announced, ipKey(getIp(request) ?? undefined), cors);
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

  /**
   * Chercher dans tout le projet de l'outil montre des titres de tickets que Snapticket n'a pas créés : même
   * règle que le cahier de recette. Sinon, la recherche se limite aux tickets créés par Snapticket.
   */
  function searchesTool(project: ProjectConfig<TTarget>, app: AppChoice<TTarget> | undefined, verified: Identity | null | undefined): boolean {
    const search = options.provider.search;
    if (!search || !(verified || project.allowUnverifiedReview === true) || !ownProject(project, app)) return false;
    return search.enabled?.(app ? mergeTargets(project.target, app.target) : project.target) ?? true;
  }

  /** Le projet de l'outil est celui du serveur, ou l'un de ceux qu'il liste (appTarget.projectIds). */
  function ownProject(project: ProjectConfig<TTarget>, app: AppChoice<TTarget> | undefined): boolean {
    const chosen = (app?.target as { projectId?: unknown } | undefined)?.projectId;
    const own = (project.target as { projectId?: unknown } | undefined)?.projectId;
    const listed = typeof project.appTarget === "object" && project.appTarget.projectIds !== undefined;
    return chosen === undefined || listed || String(chosen).toLowerCase() === String(own).toLowerCase();
  }

  /** Ticket auquel un testeur peut ajouter un retour : créé par Snapticket pour ce projet, ou trouvé par la recherche. */
  async function existingTicket(
    id: string,
    name: string,
    project: ProjectConfig<TTarget>,
    app: AppChoice<TTarget> | undefined,
    verified: Identity | null | undefined,
  ): Promise<{ ticket: TicketResult; target: TTarget } | undefined> {
    const record = store && (await store.get(name, id));
    if (record) return { ticket: record.ticket, target: targetOf(record, project) };
    if (!searchesTool(project, app, verified)) return undefined;
    const target = app ? mergeTargets(project.target, app.target) : project.target;
    const ticket = await options.provider.search!.get({ id, target });
    return ticket && { ticket, target };
  }

  async function searchTickets(
    query: string,
    name: string,
    project: ProjectConfig<TTarget>,
    app: AppChoice<TTarget> | undefined,
    verified: Identity | null | undefined,
  ): Promise<{ status: number; body: unknown }> {
    try {
      let tickets: FoundTicket[] = [];
      if (searchesTool(project, app, verified)) {
        const target = app ? mergeTargets(project.target, app.target) : project.target;
        tickets = await options.provider.search!.find({ query, target, limit: MAX_FOUND });
      } else if (store) {
        const records = (await store.recent(name, SEARCH_SCAN)).map((record) => ({ record, key: record.ticket.key, title: record.title }));
        const ranked = rankTickets(query, records).slice(0, MAX_FOUND * 4);
        // Par lots : les statuts viennent de l'outil, et des tickets terminés ne doivent pas en cacher un ouvert.
        for (let i = 0; i < ranked.length && tickets.filter(isOpen).length < MAX_FOUND; i += MAX_FOUND) {
          const batch = ranked.slice(i, i + MAX_FOUND);
          const infos = await Promise.all(batch.map(({ record }) => actions!.statuses.get(name, record.ticket, targetOf(record, project))));
          tickets.push(...batch.map(({ record }, n) => ({ ...recordTicket(record), status: infos[n]!.status })));
        }
      }
      return { status: 200, body: { matches: tickets.filter(isOpen).slice(0, MAX_FOUND).map(foundTicket) } };
    } catch (error) {
      onError(error, { project: name, action: "search" });
      return { status: 502, body: { error: "The ticketing service rejected the request" } };
    }
  }

  /**
   * Le cahier de recette montre des tickets : auteur vérifié exigé (sauf allowUnverifiedReview), et une app
   * ne choisit le projet et la colonne lus que dans les listes du serveur (appTarget.projectIds et
   * reviewStatuses). Sinon un testeur, en forgeant la cible, lirait tout ce que le jeton du serveur voit.
   * 403 : l'auteur. 404 : la config du serveur.
   */
  function reviewRefusal(
    project: ProjectConfig<TTarget>,
    app: AppChoice<TTarget> | undefined,
    verified: Identity | null | undefined,
  ): { status: number; error: string } | null {
    const review = options.provider.review;
    if (!review) return { status: 501, error: "Not supported by the ticketing service" };
    if (!verified && project.allowUnverifiedReview !== true) return { status: 403, error: "Review requires a verified author" };
    if (!ownProject(project, app)) return { status: 404, error: "Review requires appTarget.projectIds" };
    const target = app ? mergeTargets(project.target, app.target) : project.target;
    if (!review.enabled(target)) return { status: 404, error: "Review not enabled" };
    if (app && review.column) {
      const allowed = typeof project.appTarget === "object" ? [...(project.appTarget.reviewStatuses ?? [])] : [];
      if ((project.target as { review?: unknown } | undefined)?.review) allowed.push(review.column(project.target));
      if (!allowed.includes(review.column(target))) return { status: 404, error: "Review requires appTarget.reviewStatuses" };
    }
    return null;
  }

  /** Cahier de recette (review.ts) et recherche (search.ts) : mêmes contrôles que les autres actions, sans clé de testeur. */
  async function handleReview(request: Request, name: ReviewAction | "search", announced: string | null, origin: string | null): Promise<Response> {
    if (request.method !== "POST") return json({ error: "Method not allowed" }, 405, { Allow: "POST, OPTIONS" });
    if (announced === null) return json({ error: "Missing project" }, 400);
    const project = findProject(announced);
    if (!project) return json({ error: "Unknown project" }, 404);
    const check = checkOrigin(project, origin, request);
    if (!check.allowed) return json({ error: "Origin not allowed" }, 403);
    const cors = check.cors;
    if (name === "search" ? !options.provider.addComment : !options.provider.review) return json({ error: "Not supported by the ticketing service" }, 501, cors);

    // Une validation n'appelle aucun agent, et une séance de recette en compte beaucoup : elle n'use pas les envois.
    // Les messages ont leurs garde-fous, plus bas.
    const ip = ipKey(getIp(request) ?? undefined);
    if (!takeRate(lookupLimiter, jokerLookupLimiter, ip, announced)) {
      return json({ error: "Too many requests, retry later" }, 429, { ...cors, "Retry-After": "60" });
    }
    if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("application/json")) {
      return json({ error: "Content-Type must be application/json" }, 415, cors);
    }
    if (inFlight >= maxConcurrent) return json({ error: "Busy, retry later" }, 503, { ...cors, "Retry-After": "5" });
    inFlight++;
    try {
      const raw = await readLimited(request, REVIEW_BODY_BYTES);
      if (!raw) return json({ error: "Payload too large" }, 413, cors);
      let body: unknown;
      try {
        body = JSON.parse(new TextDecoder().decode(raw));
      } catch {
        return json({ error: "Malformed body" }, 400, cors);
      }
      const verified = await authorOf(request, project, announced);
      if (!verified && needsAuthor(project)) return unauthorized(project, cors);
      const parsed = parseReviewRequest(name, body);
      if (!parsed.ok) return json({ error: "Invalid request", details: parsed.details }, 400, cors);

      let app: AppChoice<TTarget> | undefined;
      if (parsed.data.target !== undefined) {
        const read = readAppTarget<TTarget>(parsed.data.target, project.appTarget, options.provider.parseAppTarget?.bind(options.provider));
        if (!read.ok) return json({ error: read.error, ...(read.details && { details: read.details }) }, 400, cors);
        app = read;
      }
      if (name === "search") {
        const found = await searchTickets(parsed.data.query!, announced, project, app, verified);
        return json(found.body, found.status, cors);
      }
      const refused = reviewRefusal(project, app, verified);
      if (refused) return json({ error: refused.error }, refused.status, cors);
      const ticketId = parsed.data.ticketId;
      const discussion = ticketId ? discussions?.(verified?.email ?? ip, announced, ticketId, viaJoker(announced)) : undefined;
      if (name === "review-question" && discussion && !discussion.take(parsed.data.requestId)) {
        const quota = discussion.quota();
        const retryInMs = Math.max(1000, quota.resetInMs);
        return json({ error: "Too many messages, retry later", retryInMs, quota }, 429, { ...cors, "Retry-After": String(Math.ceil(retryInMs / 1000)) });
      }
      const result = await runReview(
        reviews,
        name,
        {
          project: announced,
          target: app ? mergeTargets(project.target, app.target) : project.target,
          ...(verified && { identity: { ...verified, verified: true } }),
        },
        parsed.data,
      );
      if (!discussion) return json(result.body, result.status, cors);
      if (name === "review-question" && result.status !== 201) discussion.release();
      if (result.status >= 400) return json(result.body, result.status, cors);
      if (name === "review-ticket") discussion.seen((result.body as { ticket: ReviewDetail }).ticket.messages);
      return json({ ...(result.body as object), quota: discussion.quota() }, result.status, cors);
    } finally {
      inFlight--;
    }
  }

  /** Combien d'envois il reste au testeur, pour que le widget le dise avant qu'il n'écrive (GET, ne compte pas comme un envoi). */
  function handleLimits(request: Request, announced: string | null, origin: string | null): Response {
    if (request.method !== "GET") return json({ error: "Method not allowed" }, 405, { Allow: "GET, OPTIONS" });
    if (announced === null) return json({ error: "Missing project" }, 400);
    const project = findProject(announced);
    if (!project) return json({ error: "Unknown project" }, 404);
    const check = checkOrigin(project, origin, request);
    if (!check.allowed) return json({ error: "Origin not allowed" }, 403);
    const ip = ipKey(getIp(request) ?? undefined);
    if (!takeRate(lookupLimiter, jokerLookupLimiter, ip, announced)) {
      return json({ error: "Too many requests, retry later" }, 429, { ...check.cors, "Retry-After": "60" });
    }
    return json({ reports: sendLimit(ip, announced) }, 200, check.cors);
  }

  /**
   * Dictée transcrite par le serveur. voice (GET) : ce que le serveur sait faire, pour que le widget choisisse
   * son moteur. transcribe (POST, WAV brut) : un morceau de son, rendu en texte ; transcribe-live : le même, encore
   * en cours, pour l'affichage en direct (refusé plutôt que mis en attente). Mêmes contrôles que les
   * autres actions (projet annoncé, origine, débit, identité), avant de lire le moindre octet de son ; elles
   * ne dépendent pas du store des tickets.
   */
  async function handleVoice(
    request: Request,
    name: "voice" | "transcribe" | "transcribe-live",
    announced: string | null,
    origin: string | null,
  ): Promise<Response> {
    const method = name === "voice" ? "GET" : "POST";
    if (request.method !== method) return json({ error: "Method not allowed" }, 405, { Allow: `${method}, OPTIONS` });
    if (announced === null) return json({ error: "Missing project" }, 400);
    const project = findProject(announced);
    if (!project) return json({ error: "Unknown project" }, 404);
    const check = checkOrigin(project, origin, request);
    if (!check.allowed) return json({ error: "Origin not allowed" }, 403);
    const cors = check.cors;
    const ip = ipKey(getIp(request) ?? undefined);

    if (name === "voice") {
      // Une lecture, comptée comme « Déjà signalé ? » et « Mes retours ».
      if (!takeRate(lookupLimiter, jokerLookupLimiter, ip, announced)) {
        return json({ error: "Too many requests, retry later" }, 429, { ...cors, "Retry-After": "60" });
      }
      const body = voice ? { transcription: true, sampleRate: WAV_SAMPLE_RATE, maxChunkMs: voice.maxChunkMs, live } : { transcription: false };
      return json(body, 200, cors);
    }

    if (!voice) return json({ error: "Transcription not enabled" }, 404, cors);
    const isLive = name === "transcribe-live";
    if (isLive && !live) return json({ error: "Live transcription not enabled" }, 404, cors);
    if (!(isLive ? takeRate(liveLimiter, jokerLiveLimiter, ip, announced) : takeRate(transcribeLimiter, jokerTranscribeLimiter, ip, announced))) {
      return json({ error: "Too many requests, retry later" }, 429, { ...cors, "Retry-After": "60" });
    }
    const verified = await authorOf(request, project, announced);
    if (!verified && needsAuthor(project)) return unauthorized(project, cors);
    return voice.handle(request, announced, cors, isLive);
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

    const verified = await authorOf(request, project, announced);
    if (!verified && needsAuthor(project)) return unauthorized(project, cors);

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

/**
 * Lit et décode le corps : JSON, ou multipart avec une part "report" et des parts "screenshot" (fichiers,
 * dans l'ordre d'envoi ; une part texte de ce nom est ignorée, comme avant). Le corps brut n'est référencé
 * que dans cette fonction : il peut être libéré dès que le multipart est décodé.
 */
async function readBody(request: Request, maxBody: number): Promise<{ report: unknown; files: Blob[] } | "too-large" | "malformed"> {
  const body = await readLimited(request, maxBody);
  if (!body) return "too-large";
  const contentType = request.headers.get("content-type") ?? "";
  try {
    if (contentType.includes("application/json")) {
      return { report: JSON.parse(new TextDecoder().decode(body)), files: [] };
    }
    if (contentType.includes("multipart/form-data")) {
      const form = await new Response(body as BodyInit, { headers: { "content-type": contentType } }).formData();
      const raw = form.get("report");
      const text = typeof raw === "string" ? raw : raw ? await raw.text() : "";
      const files = form.getAll("screenshot").filter((part): part is File => typeof part !== "string");
      return { report: JSON.parse(text), files };
    }
  } catch {
    return "malformed";
  }
  return "malformed";
}

/** Nom du fichier de l'image : celui d'avant pour la capture 1, suffixé du numéro de capture ensuite. */
function screenshotFilename(reportId: string, capture: number, type: Screenshot["type"]): string {
  return `snapticket-${reportId.slice(0, 8)}${capture > 1 ? `-${capture}` : ""}.${type.split("/")[1]}`;
}

/**
 * En-tête X-Snapticket-Attempt : numéro d'essai posé par le widget (1 = premier envoi, 2 et plus = renvoi).
 * Seul un entier de 1 à 50 compte ; toute autre valeur est ignorée (le rapport est traité comme avant,
 * d'après son âge). L'en-tête ne fait que déclencher plus tôt la recherche dans l'outil, que la date du
 * rapport, écrite elle aussi par le client, permet déjà : il n'ouvre rien de plus.
 */
export function sendAttempt(value: string | null): number | undefined {
  if (value === null || !/^\d{1,2}$/.test(value.trim())) return undefined;
  const attempt = Number(value.trim());
  return attempt >= 1 && attempt <= 50 ? attempt : undefined;
}

/** Options de dictée d'un projet, vérifiées au démarrage (elles viennent du code ou de la configuration). */
function checkDictationOptions(name: string, project: ProjectConfig<unknown>): void {
  const { dictationBrief: brief, dictationLabel: label } = project;
  if (brief !== undefined && (typeof brief !== "string" || !brief.trim() || brief.length > MAX_BRIEF_CHARS)) {
    throw new Error(`[snapticket] projects.${name}.dictationBrief : texte de 1 à ${MAX_BRIEF_CHARS} caractères`);
  }
  if (label !== undefined && label !== false && (typeof label !== "string" || !label.trim() || label.length > MAX_LABEL_CHARS)) {
    throw new Error(`[snapticket] projects.${name}.dictationLabel : false ou texte de 1 à ${MAX_LABEL_CHARS} caractères`);
  }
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

// X-Snapticket-Attempt (indice de renvoi) n'y figure pas : comme tout en-tête non simple, le navigateur
// l'annonce au préflight (Access-Control-Request-Headers), qui le renvoie autorisé (voir corsHeaders).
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

const LOGIN_ACTIONS = ["login", "login-callback", "login-finish", "logout"] as const;
type LoginAction = (typeof LOGIN_ACTIONS)[number];
const isLoginAction = (name: string): name is LoginAction => (LOGIN_ACTIONS as readonly string[]).includes(name);

/** Le rapport a-t-il été créé dans le navigateur il y a RESEND_AGE_MS ou plus (date illisible : oui) ? */
export function maybeResend(createdAt: string, now: number): boolean {
  const at = Date.parse(createdAt);
  return !Number.isFinite(at) || now - at >= RESEND_AGE_MS;
}

/** Ticket renvoyé par un fournisseur (peut-être tiers) : id obligatoire, key et url seulement si ce sont des chaînes. */
function cleanTicket(value: unknown): TicketResult | undefined {
  const t = value as Partial<Record<keyof TicketResult, unknown>> | null;
  if (!t || typeof t !== "object" || typeof t.id !== "string" || !t.id) return undefined;
  return {
    id: t.id,
    ...(typeof t.key === "string" && t.key && { key: t.key }),
    ...(typeof t.url === "string" && t.url && { url: t.url }),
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
    /** Retire l'entrée si elle porte encore cette promesse (une requête plus récente a pu la remplacer). */
    delete(key: string, result: Promise<TicketResult>) {
      if (entries.get(key)?.result === result) entries.delete(key);
    },
  };
}

export type { Report };
