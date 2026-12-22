import { ApiError, call, list, quotaOf, safeUrl, text, type ApiContext, type MessageQuota } from "./api";
import { clip, LIMITS } from "./limits";
import type { CheckedCriterion } from "./types";

// Cahier de recette : ?action=review… Les réponses sont revalidées, comme les autres (api.ts).

export type ReviewState = "pending" | "question" | "answered" | "bug" | "retest" | "validated";
const STATES = new Set<ReviewState>(["pending", "question", "answered", "bug", "retest", "validated"]);

export interface ReviewTicket {
  id: string;
  key?: string;
  url?: string;
  title: string;
  state: ReviewState;
  statusLabel: string;
  updatedAt: string;
  by?: string;
}

export interface ReviewMessage {
  id: string;
  author: "tester" | "agent" | "team";
  name?: string;
  outcome?: "validated" | "bug" | "question";
  text: string;
  createdAt: string;
}

export interface ReviewDetail extends ReviewTicket {
  description: string;
  criteria: Array<{ text: string; steps: string[] }>;
  messages: ReviewMessage[];
  /** Messages encore possibles (absent : le serveur n'en limite pas le nombre). */
  quota?: MessageQuota;
}

export interface ReviewOutcome {
  key?: string;
  url?: string;
  /** L'agent a été appelé. */
  agentNotified: boolean;
  /** Commentaire posté, mais la colonne n'a pas suivi. */
  incomplete: boolean;
  quota?: MessageQuota;
}

export interface ReviewInput {
  ticketId: string;
  /** Gardé quand le testeur réessaie le même envoi : le serveur ne le poste qu'une fois. */
  requestId?: string;
  message?: string;
  criteria?: CheckedCriterion[];
  /** Répond au dernier message de l'agent ou de l'équipe. */
  reply?: boolean;
}

/** Empreinte courte (FNV-1a, 32 bits) : reconnaît un texte sans le garder. Pas une protection. */
export function fingerprint(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(36);
}

type Target = Record<string, unknown> | undefined;

export async function listReview(ctx: ApiContext, target: Target, signal?: AbortSignal): Promise<{ tickets: ReviewTicket[]; truncated: boolean }> {
  const payload = await call(ctx, "review", { body: { target }, signal });
  return { tickets: list(payload, "tickets", 300, parseTicket), truncated: (payload as { truncated?: unknown }).truncated === true };
}

export async function getReview(ctx: ApiContext, target: Target, ticketId: string, signal?: AbortSignal): Promise<ReviewDetail> {
  const payload = (await call(ctx, "review-ticket", { body: { target, ticketId }, signal })) as { ticket?: unknown; quota?: unknown } | null;
  const ticket = parseDetail(payload?.ticket);
  if (!ticket) throw new ApiError("Réponse inattendue", 200);
  const quota = quotaOf(payload);
  return { ...ticket, ...(quota && { quota }) };
}

export async function sendReview(ctx: ApiContext, target: Target, action: "validate" | "question", input: ReviewInput): Promise<ReviewOutcome> {
  const message = input.message?.trim();
  const payload = await call(ctx, `review-${action}`, {
    body: {
      target,
      ticketId: input.ticketId,
      ...(input.requestId && { requestId: input.requestId }),
      ...(message && { message: clip(message, LIMITS.message) }),
      ...(input.criteria?.length && { criteria: input.criteria }),
      ...(input.reply && { reply: true }),
    },
    // Commentaire, colonne et état : trois écritures dans l'outil de tickets.
    timeoutMs: 30_000,
  });
  return parseOutcome(payload);
}

export function parseOutcome(value: unknown): ReviewOutcome {
  const v = (value ?? {}) as Record<string, unknown>;
  const key = text(v.key, 50);
  const quota = quotaOf(v);
  return {
    ...(quota && { quota }),
    ...(key && { key }),
    ...(safeUrl(v.url) && { url: v.url }),
    agentNotified: v.agentNotified === true,
    incomplete: v.incomplete === true,
  };
}

const long = (value: unknown, max: number) => (typeof value === "string" ? clip(value.trim(), max) : "");
const array = (value: unknown, max: number): Record<string, unknown>[] =>
  Array.isArray(value) ? value.slice(0, max).filter((item) => item && typeof item === "object") : [];

function parseTicket(value: unknown): ReviewTicket | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const id = typeof v.id === "string" ? v.id.slice(0, 200) : "";
  if (!id || !STATES.has(v.state as ReviewState)) return null;
  const key = text(v.key, 50);
  const by = text(v.by, 200);
  return {
    id,
    title: text(v.title, 300) || key || id,
    state: v.state as ReviewState,
    statusLabel: text(v.statusLabel, 60),
    updatedAt: text(v.updatedAt, 40),
    ...(key && { key }),
    ...(by && { by }),
    ...(safeUrl(v.url) && { url: v.url }),
  };
}

function parseDetail(value: unknown): ReviewDetail | null {
  const ticket = parseTicket(value);
  if (!ticket) return null;
  const v = value as Record<string, unknown>;
  return {
    ...ticket,
    description: long(v.description, 20_000),
    criteria: array(v.criteria, 50)
      .map((item) => ({
        text: text(item.text, 500),
        steps: (Array.isArray(item.steps) ? item.steps : []).slice(0, 30).map((step) => text(step, 500)).filter(Boolean),
      }))
      .filter((item) => item.text),
    messages: array(v.messages, 50).map((item) => {
      const name = text(item.name, 100);
      const outcome = item.outcome;
      return {
        id: text(item.id, 200),
        author: item.author === "tester" || item.author === "agent" ? item.author : "team",
        ...(name && { name }),
        ...((outcome === "validated" || outcome === "bug" || outcome === "question") && { outcome }),
        text: long(item.text, 8000),
        createdAt: text(item.createdAt, 40),
      };
    }),
  };
}
