import { clip, LIMITS } from "./limits";
import { reportUrl } from "./submit";
import type { MyTicket, SimilarTicket, TicketStatus } from "./types";

// =============================================================================
// Actions du widget sur l'endpoint (?project=…&action=…) et clé du testeur.
// Les réponses du serveur sont revalidées : seul ce qui a la bonne forme est affiché.
// =============================================================================

export const KEY_HEADER = "X-Snapticket-Key";
const KEY_STORAGE = "snapticket:key";
/** 32 octets en base64url sans remplissage. */
const KEY_FORMAT = /^[A-Za-z0-9_-]{43}$/;
const ACTION_TIMEOUT_MS = 15_000;

let sessionKey: string | undefined;

/**
 * Clé du testeur : 32 octets aléatoires, gardés dans le navigateur. Elle relie les tickets créés ici
 * à « Mes retours » sans compte. Le serveur n'en garde que l'empreinte. Sans stockage (navigation
 * privée stricte), une clé vit le temps de la page.
 */
export function testerKey(): string | undefined {
  try {
    const stored = localStorage.getItem(KEY_STORAGE);
    if (stored && KEY_FORMAT.test(stored)) return (sessionKey = stored);
  } catch {
    // Stockage indisponible : clé de session.
  }
  sessionKey ??= generateKey();
  if (sessionKey) {
    try {
      localStorage.setItem(KEY_STORAGE, sessionKey);
    } catch {
      // Idem.
    }
  }
  return sessionKey;
}

export function generateKey(): string | undefined {
  try {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  } catch {
    return undefined; // pas de générateur sûr : aucune clé plutôt qu'une clé devinable
  }
}

export type Action = "login" | "login-finish" | "logout" | "search" | "limits" | "mine" | "validate" | "reopen" | "voice" | "transcribe" | "transcribe-live" | "review" | "review-ticket" | "review-validate" | "review-question";

export function actionUrl(endpoint: string, project: string, action: Action): string {
  const base = reportUrl(endpoint, project);
  try {
    const url = new URL(base);
    url.searchParams.set("action", action);
    return url.href;
  } catch {
    return `${base}&action=${action}`;
  }
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Limite d'envois atteinte (429) : temps à attendre. */
    readonly retryInMs?: number,
    /** Trop de messages dans une discussion de recette : la limite atteinte. */
    readonly quota?: MessageQuota,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Temps à attendre annoncé par le serveur, un jour au plus. */
export function retryDelayOf(payload: unknown): number | undefined {
  const ms = (payload as { retryInMs?: unknown } | null)?.retryInMs;
  return typeof ms === "number" && ms > 0 ? Math.min(ms, 86_400_000) : undefined;
}

/** Chaque message de recette appelle un agent : le serveur en limite le nombre. reason : la limite la plus proche. */
export interface MessageQuota {
  remaining: number;
  resetInMs: number;
  reason: "hour" | "ticket" | "unanswered";
}

export function quotaOf(payload: unknown): MessageQuota | undefined {
  const v = (payload as { quota?: Partial<MessageQuota> | null } | null)?.quota;
  if (!v || !Number.isFinite(v.remaining) || !Number.isFinite(v.resetInMs)) return undefined;
  const reason = v.reason === "hour" || v.reason === "ticket" ? v.reason : "unanswered";
  return { remaining: Math.max(0, v.remaining!), resetInMs: Math.max(0, v.resetInMs!), reason };
}

/** Langue de la dictée transcrite par le serveur (BCP 47). */
export const LANG_HEADER = "X-Snapticket-Lang";

/** Le serveur ne connaît pas cette action (ancienne version, store désactivé, fournisseur sans support). */
export function isUnsupported(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.status === 404 || error.status === 405 || error.status === 501 || (error.status === 400 && /^unknown action/i.test(error.message));
}

export interface ApiContext {
  endpoint: string;
  project: string;
  /** En-têtes de l'option headers, réévalués à chaque appel (jeton frais). */
  headers: () => Promise<HeadersInit | undefined>;
  credentials?: RequestCredentials;
  /**
   * Le serveur demande de se connecter : la session que portait la requête (sent) est absente ou expirée. true : une
   * autre l'a remplacée, l'appel repart une fois.
   */
  onLoginRequired?: (sent: string | null) => boolean;
}

/** Réponse d'un projet qui demande la connexion, à distinguer d'une session de l'app expirée. */
export const LOGIN_REQUIRED = "Login required";

interface CallOptions {
  method?: "GET" | "POST";
  body?: unknown;
  /** Corps brut (son WAV), envoyé tel quel avec son type. */
  audio?: Uint8Array;
  /** En-têtes propres à l'action. */
  extra?: Record<string, string>;
  /** Joint la clé du testeur (X-Snapticket-Key). */
  key?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export const SESSION_HEADER = "X-Snapticket-Session";

export async function call(ctx: ApiContext, action: Action, options: CallOptions, again = true): Promise<unknown> {
  const headers = new Headers(await ctx.headers());
  if (options.body !== undefined) headers.set("content-type", "application/json");
  if (options.audio) headers.set("content-type", "audio/wav");
  for (const [name, value] of Object.entries(options.extra ?? {})) headers.set(name, value);
  if (options.key) {
    const key = testerKey();
    if (key) headers.set(KEY_HEADER, key);
  }
  // Délai maximal, et annulation par l'appelant (nouvelle frappe, fermeture).
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), options.timeoutMs ?? ACTION_TIMEOUT_MS);
  const onAbort = () => abort.abort();
  let repeat = false;
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) abort.abort();
  try {
    const res = await fetch(actionUrl(ctx.endpoint, ctx.project, action), {
      method: options.method ?? "POST",
      headers,
      credentials: ctx.credentials ?? "same-origin",
      ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
      ...(options.audio && { body: options.audio as BodyInit }),
      signal: abort.signal,
    });
    const payload: unknown = await res.json().catch(() => null);
    if (!res.ok) {
      const error = (payload as { error?: unknown } | null)?.error;
      repeat = res.status === 401 && error === LOGIN_REQUIRED && !!ctx.onLoginRequired?.(headers.get(SESSION_HEADER)) && again;
      if (!repeat) throw new ApiError(typeof error === "string" ? error : `HTTP ${res.status}`, res.status, retryDelayOf(payload), quotaOf(payload));
    } else return payload;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
  return call(ctx, action, options, false);
}

// -----------------------------------------------------------------------------

/** Tickets ouverts dont le numéro ou le titre correspond (8 au plus). */
export async function searchTickets(ctx: ApiContext, query: string, target: Record<string, unknown> | undefined, signal?: AbortSignal): Promise<SimilarTicket[]> {
  const payload = await call(ctx, "search", { body: { query: clip(query.trim(), LIMITS.title), target }, signal });
  return list(payload, "matches", 8, parseTicket);
}

export interface SendLimit {
  max: number;
  remaining: number;
  windowMs: number;
  /** 0 : aucun envoi compté pour l'instant. */
  resetInMs: number;
}

/** Envois encore permis ; null si le serveur ne limite pas. */
export async function readLimit(ctx: ApiContext, signal?: AbortSignal): Promise<SendLimit | null> {
  const value = ((await call(ctx, "limits", { method: "GET", signal })) as { reports?: Partial<SendLimit> | null } | null)?.reports;
  const fields = [value?.max, value?.remaining, value?.windowMs, value?.resetInMs];
  return fields.every((field) => typeof field === "number" && field >= 0) ? (value as SendLimit) : null;
}

/** Tickets signalés avec la clé de ce navigateur (20 au plus, du plus récent). */
export async function listMine(ctx: ApiContext, signal?: AbortSignal): Promise<MyTicket[]> {
  const payload = await call(ctx, "mine", { method: "GET", key: true, signal });
  return list(payload, "tickets", 20, parseMine);
}

export async function validateTicket(ctx: ApiContext, ticketId: string): Promise<void> {
  await call(ctx, "validate", { body: { ticketId }, key: true });
}

export async function reopenTicket(ctx: ApiContext, ticketId: string, message?: string): Promise<void> {
  const text = message?.trim();
  await call(ctx, "reopen", { body: { ticketId, ...(text && { message: clip(text, LIMITS.message) }) }, key: true });
}

/** Ce que le serveur propose pour la dictée : transcription par morceaux, et leur durée maximale. */
export interface VoiceSupport {
  maxChunkMs: number;
  /** Le serveur transcrit aussi un passage encore en cours : le texte s'affiche pendant que le testeur parle. */
  live: boolean;
}

/** null : le serveur ne transcrit pas (option absente, ancienne version qui ne connaît pas l'action). */
export async function voiceSupport(ctx: ApiContext, signal?: AbortSignal): Promise<VoiceSupport | null> {
  const payload = (await call(ctx, "voice", { method: "GET", signal, timeoutMs: 5000 })) as Record<string, unknown> | null;
  if (payload?.transcription !== true || payload.sampleRate !== 16_000) return null;
  const max = payload.maxChunkMs;
  return { maxChunkMs: typeof max === "number" && max >= 1000 && max <= 120_000 ? max : 30_000, live: payload.live === true };
}

/** Un morceau de son (WAV 16 kHz) transcrit par le serveur. Le son n'est gardé ni ici ni là-bas. */
export async function transcribeChunk(ctx: ApiContext, wav: Uint8Array, lang: string, signal?: AbortSignal, live = false): Promise<string> {
  // Pas de clé du testeur : rien à relier, le son n'appartient à aucun ticket.
  const payload = (await call(ctx, live ? "transcribe-live" : "transcribe", { audio: wav, extra: { [LANG_HEADER]: lang }, signal, timeoutMs: live ? 15_000 : 60_000 })) as {
    text?: unknown;
  } | null;
  return text(payload?.text, 2000);
}

// -----------------------------------------------------------------------------
// Revalidation des réponses
// -----------------------------------------------------------------------------

const STATUSES = new Set<TicketStatus>(["open", "in_progress", "to_validate", "done", "closed", "unknown"]);

/** Seuls les liens http(s) deviennent des liens cliquables (jamais javascript: ou data:). */
export const safeUrl = (value: unknown): value is string => typeof value === "string" && /^https?:\/\//i.test(value);

export const text = (value: unknown, max: number) => (typeof value === "string" ? clip(value.replace(/\s+/g, " ").trim(), max) : "");

export function list<T>(payload: unknown, field: string, max: number, parse: (value: unknown) => T | null): T[] {
  const items = (payload as Record<string, unknown> | null)?.[field];
  if (!Array.isArray(items)) throw new ApiError("Réponse inattendue", 200);
  return items
    .slice(0, max)
    .map(parse)
    .filter((item): item is T => item !== null);
}

function parseTicket(value: unknown): SimilarTicket | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const id = typeof v.id === "string" ? v.id.slice(0, 200) : "";
  const title = text(v.title, LIMITS.title);
  if (!id || !title) return null;
  const key = text(v.key, 50);
  return {
    id,
    title,
    status: STATUSES.has(v.status as TicketStatus) ? (v.status as TicketStatus) : "unknown",
    createdAt: typeof v.createdAt === "string" ? v.createdAt.slice(0, 40) : "",
    ...(key && { key }),
    ...(safeUrl(v.url) && { url: v.url }),
  };
}

function parseMine(value: unknown): MyTicket | null {
  const ticket = parseTicket(value);
  if (!ticket) return null;
  const v = value as Record<string, unknown>;
  return { ...ticket, type: text(v.type, 50), statusLabel: text(v.statusLabel, 60) };
}
