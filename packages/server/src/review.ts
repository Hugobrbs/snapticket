import { z } from "zod";
import { acceptanceCriteria, type Criterion } from "./acceptance";
import { renderReview } from "./markdown";
import { AppTargetSchema, CheckedCriteria, message, searchQuery, ticketId } from "./schema";
import type { Identity, Locale, Provider, ReviewDetail, ReviewResult, ReviewTicket } from "./types";

// =============================================================================
// Cahier de recette (?action=review…) : les tickets d'une colonne, à vérifier par un humain
// =============================================================================
//
//   review           les tickets à recetter et ceux déjà recettés, avec leur état
//   review-ticket    un ticket : description, critères d'acceptation, derniers commentaires
//   review-validate  « c'est validé » : commentaire, puis colonne des tickets validés
//   review-question  question posée à l'agent, en commentaire du ticket
//
// Un bug passe par l'envoi normal (captures, console…), avec report.review : le rapport devient un
// commentaire du ticket au lieu d'un nouveau ticket (voir handler.ts).
//
// Toutes en POST : la cible de l'app (projet, colonne) voyage dans le corps. Ces actions montrent le contenu
// des tickets : le handler les réserve aux auteurs vérifiés (sauf allowUnverifiedReview), et le fournisseur
// ne répond que pour un ticket du projet qui est dans la colonne ou déjà recetté.

export const REVIEW_ACTIONS = ["review", "review-ticket", "review-validate", "review-question"] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];

export const isReviewAction = (name: string): name is ReviewAction => (REVIEW_ACTIONS as readonly string[]).includes(name);
/** Lectures : comptées avec « Mes retours » et les doublons. */
export const isReviewLookup = (name: ReviewAction | "search") => name === "search" || name === "review" || name === "review-ticket";

const target = AppTargetSchema.optional();
/** Identifiant de l'envoi, le même quand le testeur réessaie : le commentaire n'est posté qu'une fois. */
const requestId = z.uuid().optional();
const Requests = {
  search: z.object({ target, query: searchQuery }),
  review: z.object({ target }),
  "review-ticket": z.object({ target, ticketId }),
  "review-validate": z.object({ target, ticketId, requestId, message: message(5000).optional(), criteria: CheckedCriteria.optional() }),
  "review-question": z.object({ target, ticketId, requestId, message: message(5000), criteria: CheckedCriteria.optional(), reply: z.boolean().optional() }),
} as const;

interface ReviewRequest {
  query?: string;
  target?: Record<string, unknown>;
  ticketId?: string;
  requestId?: string;
  message?: string;
  criteria?: z.infer<typeof CheckedCriteria>;
  /** La question répond au dernier message de la discussion. */
  reply?: boolean;
}

export function parseReviewRequest(name: ReviewAction | "search", body: unknown): { ok: true; data: ReviewRequest } | { ok: false; details: unknown } {
  const parsed = Requests[name].safeParse(body);
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, details: z.flattenError(parsed.error).fieldErrors };
}

export interface ReviewContext<TTarget> {
  provider: Provider<TTarget>;
  locale: Locale;
  cache: ReviewCache;
  onError: (error: unknown, context: { project?: string; ticketId?: string; action?: string }) => void;
}

export interface ReviewCall<TTarget> {
  project: string;
  /** Cible effective : celle du projet, précisée par l'app. */
  target: TTarget;
  identity?: Identity;
}

const MAX_DESCRIPTION = 20_000;
const MAX_MESSAGE = 8000;
const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

const notFound = { status: 404, body: { error: "Ticket not found" } };

export async function runReview<TTarget>(
  ctx: ReviewContext<TTarget>,
  name: ReviewAction,
  call: ReviewCall<TTarget>,
  request: ReviewRequest,
): Promise<{ status: number; body: unknown }> {
  const review = ctx.provider.review!;
  if (!review.enabled(call.target)) return { status: 404, body: { error: "Review not enabled" } };
  const id = request.ticketId!;
  try {
    if (name === "review") {
      const { tickets, truncated } = await ctx.cache.get(call.target, () => review.list({ target: call.target, locale: ctx.locale }));
      return { status: 200, body: { tickets, truncated } };
    }
    if (name === "review-ticket") {
      const ticket = await review.get({ id, target: call.target, locale: ctx.locale });
      return ticket ? { status: 200, body: { ticket: present(ticket) } } : notFound;
    }
    const outcome = name === "review-validate" ? "validated" : "question";
    const result = await review.record({
      id,
      target: call.target,
      outcome,
      requestId: request.requestId,
      locale: ctx.locale,
      trusted: call.identity?.verified === true,
      by: call.identity?.name ?? call.identity?.email,
      reply: request.reply,
      compose: ({ mention, column }) =>
        renderReview(outcome, {
          locale: ctx.locale,
          reporter: call.identity,
          message: request.message,
          criteria: request.criteria,
          mention,
          column,
          reply: request.reply,
        }),
      onWarning: (error) => ctx.onError(error, { project: call.project, ticketId: id, action: name }),
    });
    ctx.cache.forget(call.target);
    return result ? { status: 201, body: reviewResponse(result) } : notFound;
  } catch (error) {
    ctx.onError(error, { project: call.project, ...(id && { ticketId: id }), action: name });
    return { status: 502, body: { error: "The ticketing service rejected the request" } };
  }
}

/** Réponse à une validation, une question ou un bug : le ticket, et ce qui s'est réellement passé. */
export function reviewResponse(result: ReviewResult) {
  return { ...result.ticket, agentNotified: result.agentNotified, ...(result.incomplete && { incomplete: true }) };
}

function present(ticket: ReviewDetail): ReviewDetail & { criteria: Criterion[] } {
  return {
    ...ticket,
    criteria: acceptanceCriteria(ticket.description),
    description: cut(ticket.description, MAX_DESCRIPTION),
    messages: ticket.messages.map((item) => ({ ...item, text: cut(item.text, MAX_MESSAGE) })),
  };
}

type Listing = { tickets: ReviewTicket[]; truncated: boolean };

export interface ReviewCache {
  get(target: unknown, load: () => Promise<Listing>): Promise<Listing>;
  forget(target: unknown): void;
}

/** Listes gardées 10 s : plusieurs testeurs qui suivent la même colonne ne multiplient pas les appels. */
export function createReviewCache(ttlMs = 10_000, max = 200): ReviewCache {
  const entries = new Map<string, { at: number; value: Promise<Listing> }>();
  return {
    get(target, load) {
      const key = JSON.stringify(target);
      const entry = entries.get(key);
      if (entry && Date.now() - entry.at < ttlMs) return entry.value;
      const value = load();
      entries.delete(key);
      entries.set(key, { at: Date.now(), value });
      // Un échec n'est pas gardé : l'appel suivant réessaie.
      value.catch(() => entries.get(key)?.value === value && entries.delete(key));
      for (const oldest of entries.keys()) {
        if (entries.size <= max) break;
        entries.delete(oldest);
      }
      return value;
    },
    forget: (target) => void entries.delete(JSON.stringify(target)),
  };
}
