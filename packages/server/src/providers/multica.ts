import { z } from "zod";
import { appLabels, byType } from "../app-target";
import { renderMarkdown, reviewText, ticketTitle, type RenderedImage, type ReviewOutcome } from "../markdown";
import type { Report } from "../schema";
import type {
  CommentInput,
  FindByReportInput,
  Provider,
  ReviewDetail,
  ReviewProvider,
  ReviewRecordInput,
  ReviewState,
  ReviewTicket,
  Screenshot,
  StatusChangeInput,
  TicketInput,
  TicketRef,
  TicketResult,
  TicketStatus,
  TicketStatusInfo,
} from "../types";
import { imagesOf } from "../types";
import { findSince, isReportId, mentionsReport } from "../find";
import { callSignal } from "../http";
import { rankTickets } from "../search";
import { mergeLabels, rejected } from "./shared";

// =============================================================================
// Fournisseur Multica (https://github.com/multica-ai/multica)
// =============================================================================
//
// 1. POST /api/upload-file (multipart "file")  → pièce jointe (id, markdown_url), une par image, en parallèle
// 2. GET  /api/labels?resource_type=issue      → ids des labels, par nom (mis en cache)
// 3. POST /api/issues                          → issue, avec attachment_ids (toutes les images) et label_ids
//
// Tickets existants (« Mes retours », doublons) :
//   GET  /api/issues/{id}           → statut
//   POST /api/issues/{id}/comments  → commentaire (suppress_agent_ids si l'auteur n'est pas vérifié)
//   PUT  /api/issues/{id}           → statut (suppress_run si l'auteur n'est pas vérifié)
//   GET  /api/issues?project_id&status, ?metadata={…} → cahier de recette : la colonne, et les tickets déjà recettés
//   PUT  /api/issues/{id}/metadata/{clé} → état de recette, gardé sur le ticket (partagé entre testeurs)
//   GET  /api/issues/search?q=<report.id>&include_closed=true → anti-doublon d'un renvoi
//
// Une issue assignée à un agent en statut "todo" lance l'agent. suppress_run l'en empêche
// (versions récentes de Multica ; les anciennes ignorent le champ et lancent l'agent).
//
// Sécurité : le endpoint des rapports est public, et un agent exécute ce qu'il lit. Par défaut,
// l'agent n'est assigné (et lancé) que si l'auteur est vérifié par le serveur (option identify :
// SSO, Cloudflare Access, session de l'app). Sinon l'issue reste non assignée, pour un tri humain.

export type MulticaPriority = "urgent" | "high" | "medium" | "low" | "none";

export interface MulticaRoute {
  /** Statut de création. Défaut : "todo" pour un bug, "backlog" sinon. */
  status?: string;
  /** Priorité. Pour un bug sans priorité fixée, elle découle de la gravité. */
  priority?: MulticaPriority;
  /** Assigne l'issue à l'agent du projet (target.agentId). */
  assignAgent?: boolean;
  /** Lance l'agent tout de suite. false = assignée mais en attente (suppress_run). */
  runAgent?: boolean;
  /** Noms de labels Multica existants. Les labels introuvables sont ignorés. */
  labels?: string[];
}

export interface MulticaTarget {
  /** Projet Multica (UUID). */
  projectId?: string;
  /** Agent à qui confier les tickets (UUID), selon le routage. */
  agentId?: string;
  /** Routage par type de retour, fusionné avec le routage par défaut. */
  routing?: Record<string, MulticaRoute>;
  /**
   * Confie aussi à l'agent les rapports d'auteurs non vérifiés. Défaut : false.
   * Dangereux si le endpoint est joignable par des inconnus : n'importe qui pourrait donner des consignes à l'agent.
   * S'applique aussi aux commentaires et aux réouvertures. Le cahier de recette, réservé à l'équipe, appelle
   * l'agent pour tous ses testeurs ; false l'en empêche aussi.
   */
  allowUnverifiedAgent?: boolean;
  /** Statut Multica d'un ticket rouvert par le testeur (« Toujours KO »). Défaut : "todo". */
  reopenStatus?: string;
  /** Cahier de recette : la colonne à faire vérifier par un humain. Absent : pas de cahier. Demande projectId. */
  review?: MulticaReview;
}

export interface MulticaReview {
  /** Colonne des tickets à recetter. Défaut : "in_review". */
  status?: string;
  /** Colonne d'un ticket validé, ou false pour ne pas le déplacer. Défaut : "done". */
  validatedStatus?: string | false;
  /** Colonne d'un ticket où un bug est constaté, ou false pour ne pas le déplacer. Défaut : reopenStatus, sinon "todo". */
  bugStatus?: string | false;
}

export interface MulticaOptions {
  /** URL de l'API, ex. https://api.multica.example.com ou http://multica-api.internal:3000 */
  apiUrl: string;
  /** Jeton personnel du compte qui crée les issues (mul_…). Uniquement côté serveur. */
  token: string;
  /** Slug du workspace. */
  workspace: string;
  /** URL de l'interface web, pour le lien renvoyé au testeur. */
  webUrl?: string;
  /** En-têtes ajoutés à chaque appel (ex. service token Cloudflare Access devant l'API). */
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export const DEFAULT_MULTICA_ROUTING: Record<string, MulticaRoute> = {
  bug: { status: "todo", assignAgent: true, runAgent: true, labels: ["bug"] },
  improvement: { status: "backlog", priority: "medium", assignAgent: true, runAgent: false, labels: ["improvement"] },
  idea: { status: "backlog", priority: "low", assignAgent: false, labels: ["idea"] },
  question: { status: "backlog", priority: "none", assignAgent: false, labels: ["question"] },
};

/** Statut d'une issue (colonne du tableau) : ceux de Multica, ou ceux ajoutés par l'espace de travail (« en_recette »). */
const statusName = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "Identifiant de statut Multica attendu (minuscules, chiffres, _ et -)");

/**
 * Ce qu'une app peut choisir (snapticket.config.json, champ target) : son projet et son agent, la colonne,
 * la priorité, les labels et l'agent par type de retour, le statut de réouverture. Jamais
 * allowUnverifiedAgent : il reste réservé au serveur. L'agent n'est de toute façon assigné que pour un
 * auteur vérifié : l'app ne peut pas assouplir cette règle.
 */
const MulticaAppTarget = z.strictObject({
  projectId: z.uuid().optional(),
  agentId: z.uuid().optional(),
  routing: byType(
    z.strictObject({
      status: statusName.optional(),
      priority: z.enum(["urgent", "high", "medium", "low", "none"]).optional(),
      labels: appLabels.optional(),
      assignAgent: z.boolean().optional(),
      runAgent: z.boolean().optional(),
    }),
  ).optional(),
  reopenStatus: statusName.optional(),
  review: z
    .strictObject({
      status: statusName.optional(),
      validatedStatus: z.union([z.literal(false), statusName]).optional(),
      bugStatus: z.union([z.literal(false), statusName]).optional(),
    })
    .optional(),
});

const SEVERITY_PRIORITY: Record<NonNullable<Report["severity"]>, MulticaPriority> = {
  blocking: "urgent",
  major: "high",
  minor: "low",
};

const LABEL_CACHE_MS = 5 * 60_000;

interface Attachment {
  id: string;
  url?: string;
  markdown_url?: string;
}

interface Label {
  id: string;
  name: string;
  resource_type?: string;
}

interface Issue {
  id?: string;
  identifier?: string;
  title?: unknown;
  description?: unknown;
  project_id?: string | null;
  status?: unknown;
  /** Pour un statut ajouté par l'espace de travail : le statut de Multica dont il relève. */
  status_category?: unknown;
  status_name?: unknown;
  created_at?: unknown;
  updated_at?: unknown;
  metadata?: Record<string, unknown> | null;
  parent_issue_id?: string | null;
  assignee_type?: string | null;
  assignee_id?: string | null;
}

/** Statuts Multica → statut normalisé. Un statut inconnu (ajouté plus tard) est traité comme « en cours ». */
const STATUS_MAP: Record<string, TicketStatus> = {
  backlog: "open",
  todo: "open",
  in_progress: "in_progress",
  blocked: "in_progress",
  in_review: "to_validate",
  done: "done",
  cancelled: "closed",
};

const STATUS_LABELS: Record<string, string> = {
  backlog: "Backlog",
  todo: "Todo",
  in_progress: "In Progress",
  blocked: "Blocked",
  in_review: "In Review",
  done: "Done",
  cancelled: "Cancelled",
};

interface Comment {
  id: string;
  author_type?: string;
  author_id?: string;
  content?: string;
  type?: string;
  parent_id?: string | null;
  created_at?: string;
  deleted_at?: string | null;
  /** À la création : ce que chaque mention a donné (queued, coalesced, deferred, blocked). Absent des anciennes versions. */
  trigger_outcomes?: { target_id?: string; status?: string }[];
}

// État de recette, dans les métadonnées du ticket. L'état a sa propre clé : Multica sait filtrer dessus.
const REVIEW_KEY = "snapticket_review";
const REVIEW_INFO_KEY = "snapticket_review_info";
const REVIEW_OUTCOMES = ["question", "bug", "validated"] as const;
/** Tickets lus par état, questions dont on cherche la réponse, et commentaires affichés. */
const REVIEW_COLUMN_LIMIT = 500;
const REVIEW_DONE_LIMIT = 200;
/** Tickets demandés à la fois à Multica. */
const REVIEW_PAGE = 100;
const REVIEW_ANSWER_CHECKS = 40;
const REVIEW_MESSAGES = 20;
const REVIEW_FIELDS = "id,identifier,title,status,status_name,project_id,metadata,updated_at";

/** Lue avec méfiance : un agent ou un humain peut écrire dans les métadonnées. */
const ReviewInfo = z.object({
  at: z.string().max(40).optional().catch(undefined),
  by: z.string().max(200).optional().catch(undefined),
  /** Dernier commentaire du testeur, et premier de la discussion. */
  comment: z.string().max(100).optional().catch(undefined),
  thread: z.string().max(100).optional().catch(undefined),
  /** Identifiant du dernier envoi. */
  request: z.string().max(100).optional().catch(undefined),
  /** Question posée pendant la correction d'un bug : le ticket reviendra « à retester ». */
  bug: z.boolean().optional().catch(undefined),
  /** L'agent appelé n'a pas pu l'être : un renvoi le redit. */
  blocked: z.boolean().optional().catch(undefined),
});

function readReview(issue: Issue): (z.infer<typeof ReviewInfo> & { outcome: ReviewOutcome }) | undefined {
  const outcome = REVIEW_OUTCOMES.find((value) => value === issue.metadata?.[REVIEW_KEY]);
  if (!outcome) return undefined;
  try {
    return { ...ReviewInfo.parse(JSON.parse(String(issue.metadata?.[REVIEW_INFO_KEY] ?? "{}"))), outcome };
  } catch {
    return { outcome };
  }
}

/** Colonnes effectives du cahier de recette. */
function reviewColumns(target: MulticaTarget) {
  const review = target.review ?? {};
  return {
    column: review.status ?? "in_review",
    validated: review.validatedStatus ?? "done",
    bug: review.bugStatus ?? target.reopenStatus ?? "todo",
  };
}

export class MulticaError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "MulticaError";
  }
}

export function multica(options: MulticaOptions): Provider<MulticaTarget> {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  let labelCache: { at: number; labels: Label[] } | null = null;

  async function call<T>(
    method: string,
    path: string,
    body?: BodyInit,
    json = true,
    signal?: AbortSignal,
    extra?: Record<string, string>,
  ): Promise<T> {
    const headers: Record<string, string> = {
      ...options.headers,
      ...extra,
      Authorization: `Bearer ${options.token}`,
      "X-Workspace-Slug": options.workspace,
    };
    if (json && body !== undefined) headers["Content-Type"] = "application/json";
    const res = await doFetch(new URL(path, options.apiUrl), {
      method,
      headers,
      body,
      redirect: "manual", // une redirection = un proxy d'authentification a refusé l'appel
      signal: callSignal(timeoutMs, signal),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      throw new MulticaError(`Multica ${method} ${path} → ${res.status} ${detail}`.trim(), res.status);
    }
    // Une mise à jour peut répondre 204 sans corps.
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  const issuePath = (ref: TicketRef) => `/api/issues/${encodeURIComponent(ref.id)}`;

  const result = (issue: { id: string; identifier?: string }): TicketResult => ({
    id: issue.id,
    ...(issue.identifier && { key: issue.identifier }),
    ...(options.webUrl && {
      url: new URL(`/${encodeURIComponent(options.workspace)}/issues/${encodeURIComponent(issue.id)}`, options.webUrl).toString(),
    }),
  });

  async function getIssue(ref: TicketRef): Promise<Issue> {
    const res = await call<Issue | { issue?: Issue } | undefined>("GET", issuePath(ref));
    return (res && "issue" in res && res.issue ? res.issue : (res as Issue | undefined)) ?? {};
  }

  /**
   * {} si le ticket n'existe pas (ou plus). Un même ticket ne répond qu'à son identifiant, jamais à son numéro :
   * sinon les limites comptées par ticket se contourneraient en alternant les deux.
   */
  const findIssue = async (id: string): Promise<Issue> => {
    try {
      const issue = await getIssue({ id });
      return issue.id?.toLowerCase() === id.toLowerCase() ? issue : {};
    } catch (error) {
      if (error instanceof MulticaError && error.status === 404) return {};
      throw error;
    }
  };

  async function upload(screenshot: Screenshot): Promise<Attachment> {
    const form = new FormData();
    const bytes = new Uint8Array(screenshot.data); // copie : Blob attend un ArrayBuffer non partagé
    form.append("file", new Blob([bytes], { type: screenshot.type }), screenshot.filename);
    return call<Attachment>("POST", "/api/upload-file", form, false);
  }

  /** Les images en parallèle, une pièce jointe chacune. Une image refusée devient une note. */
  async function uploadAll(input: Pick<TicketInput<unknown>, "screenshots" | "screenshot" | "locale" | "onWarning">) {
    const images = imagesOf(input);
    const uploads = await Promise.allSettled(images.map((image) => upload(image)));
    const attachments: Attachment[] = [];
    const rendered = uploads.map((outcome, i): RenderedImage => {
      if (outcome.status === "rejected") return rejected(input, "Multica", images[i]!, i, outcome.reason, describe(outcome.reason));
      attachments.push(outcome.value);
      return { url: outcome.value.markdown_url || outcome.value.url };
    });
    return { attachments, rendered };
  }

  async function labelIds(names: string[]): Promise<string[]> {
    if (names.length === 0) return [];
    if (!labelCache || Date.now() - labelCache.at > LABEL_CACHE_MS) {
      const res = await call<{ labels?: Label[] } | Label[]>("GET", "/api/labels?resource_type=issue");
      labelCache = { at: Date.now(), labels: Array.isArray(res) ? res : (res.labels ?? []) };
    }
    const wanted = new Set(names.map((n) => n.toLowerCase()));
    return labelCache.labels
      .filter((label) => (label.resource_type ?? "issue") === "issue" && wanted.has(label.name.toLowerCase()))
      .map((label) => label.id);
  }

  let agentCache: { at: number; names: Promise<Map<string, string>> } | null = null;
  /** Noms des agents, pour l'affichage : au mieux, une panne n'empêche rien. */
  function agentNames(): Promise<Map<string, string>> {
    if (!agentCache || Date.now() - agentCache.at > LABEL_CACHE_MS) {
      const names = call<Array<{ id?: string; name?: string }> | { agents?: Array<{ id?: string; name?: string }> }>("GET", "/api/agents")
        .then((res) => new Map((Array.isArray(res) ? res : (res?.agents ?? [])).flatMap((a) => (a.id && a.name ? [[a.id, a.name] as const] : []))))
        .catch(() => new Map<string, string>());
      agentCache = { at: Date.now(), names };
    }
    return agentCache.names;
  }

  const projectOf = (target: MulticaTarget) => target.projectId?.toLowerCase();
  /** Le ticket est du projet, et dans la colonne ou déjà recetté : rien d'autre ne se lit ni ne se commente. */
  const inReview = (issue: Issue, target: MulticaTarget) =>
    !!issue.id &&
    issue.project_id?.toLowerCase() === projectOf(target) &&
    (issue.status === reviewColumns(target).column || readReview(issue) !== undefined);

  async function comments(id: string, since?: string): Promise<Comment[]> {
    const query = since ? `?since=${encodeURIComponent(since)}` : "";
    const list = await call<Comment[]>("GET", `${issuePath({ id })}/comments${query}`);
    // Les commentaires de service (changement de statut, avancement) n'intéressent pas le testeur.
    return (Array.isArray(list) ? list : []).filter((c) => !c.deleted_at && c.content?.trim() && (c.type ?? "comment") === "comment");
  }

  const isTester = (comment: Comment) => comment.author_type === "member" && reviewText(comment.content ?? "") !== undefined;

  async function reviewState(issue: Issue, target: MulticaTarget, known?: Comment[]): Promise<ReviewState> {
    const review = readReview(issue);
    if (!review) return "pending";
    const { column, validated, bug } = reviewColumns(target);
    // Déplacé par le verdict, puis revenu dans la colonne : à tester à nouveau.
    const moved = review.outcome === "bug" || review.bug ? bug : review.outcome === "validated" ? validated : false;
    if (issue.status === column && moved !== false && moved !== column) return "retest";
    if (review.outcome === "validated") return "validated";
    // Question, ou bug sur lequel l'agent demande une précision : le testeur doit voir qu'on lui a répondu.
    const since = review.at;
    const replies = known ?? (since ? await comments(issue.id!, since).catch(() => []) : []);
    const answered = replies.some((c) => c.id !== review.comment && !isTester(c) && (!since || Date.parse(c.created_at ?? "") > Date.parse(since)));
    return answered ? "answered" : review.outcome;
  }

  async function reviewTicket(issue: Issue, target: MulticaTarget, known?: Comment[]): Promise<ReviewTicket> {
    const by = readReview(issue)?.by;
    return {
      ...result({ id: issue.id!, ...(issue.identifier && { identifier: issue.identifier }) }),
      title: typeof issue.title === "string" ? issue.title : "",
      state: await reviewState(issue, target, known),
      statusLabel: statusOf(issue).label,
      updatedAt: typeof issue.updated_at === "string" ? issue.updated_at : "",
      ...(by && { by }),
    };
  }

  async function listIssues(target: MulticaTarget, filter: Record<string, string>, limit: number) {
    const page = async (offset: number) => {
      const query = new URLSearchParams({
        project_id: target.projectId!,
        sort: "updated_at",
        direction: "desc",
        fields: REVIEW_FIELDS,
        limit: String(REVIEW_PAGE),
        ...(offset && { offset: String(offset) }),
        ...filter,
      });
      const res = await call<{ issues?: Issue[]; total?: number }>("GET", `/api/issues?${query}`);
      return { issues: res?.issues ?? [], total: res?.total };
    };
    // La première page dit combien il y en a ; les suivantes partent ensemble. Un ticket qui change de page
    // entre-temps peut arriver deux fois : l'appelant dédoublonne.
    const first = await page(0);
    const total = first.total;
    if (typeof total !== "number") {
      // Sans total : page après page, tant qu'elles sont pleines.
      const issues = [...first.issues];
      let full = first.issues.length >= REVIEW_PAGE;
      while (full && issues.length < limit) {
        const next = await page(issues.length);
        issues.push(...next.issues);
        full = next.issues.length >= REVIEW_PAGE;
      }
      return { issues, truncated: full };
    }
    const rest: number[] = [];
    for (let offset = REVIEW_PAGE; offset < Math.min(total, limit); offset += REVIEW_PAGE) rest.push(offset);
    const issues = [first, ...(await Promise.all(rest.map(page)))].flatMap((part) => part.issues);
    return { issues, truncated: total > issues.length };
  }

  /** Qui s'occupe du ticket : l'agent ou l'équipe d'agents assignés, sinon le dernier agent à y avoir écrit, sinon celui du projet. */
  async function agentOf(issue: Issue, target: MulticaTarget): Promise<{ type: string; id: string } | undefined> {
    if ((issue.assignee_type === "agent" || issue.assignee_type === "squad") && issue.assignee_id) return { type: issue.assignee_type, id: issue.assignee_id };
    const last = (await comments(issue.id!).catch(() => [])).filter((c) => c.author_type === "agent" && c.author_id).at(-1);
    const id = last?.author_id ?? target.agentId;
    return id ? { type: "agent", id } : undefined;
  }

  async function recordReview(input: ReviewRecordInput<MulticaTarget>) {
    const { target, outcome } = input;
    const issue = await findIssue(input.id);
    if (!inReview(issue, target)) return undefined;
    const ref = { id: issue.id! };
    const ticket = result({ id: issue.id!, ...(issue.identifier && { identifier: issue.identifier }) });
    // Le cahier de recette n'est ouvert qu'à l'équipe (hub sur un réseau interne) : l'agent y est appelé pour tous,
    // sauf refus explicite du serveur. Pour un nouveau ticket, la règle reste l'inverse.
    const trusted = input.trusted || target.allowUnverifiedAgent !== false;
    const previous = readReview(issue);
    const notify = trusted && outcome !== "validated" ? await agentOf(issue, target) : undefined;

    // Nouvel essai d'un envoi déjà allé au bout (réponse perdue) : rien à refaire.
    const done = { ticket, agentNotified: !!notify && !(previous?.request === input.requestId && previous?.blocked) };
    if (input.requestId && previous?.request === input.requestId) return done;
    // Commentaire déjà posté par un essai précédent : on ne reposte pas, mais on finit (colonne, état), sauf si
    // le ticket a été recetté depuis.
    const sent = input.resentReportId && (await comments(issue.id!)).find((c) => mentionsReport(c.content, input.resentReportId!));
    if (sent && previous?.at && !(Date.parse(previous.at) < Date.parse(sent.created_at ?? ""))) return done;

    const { attachments, rendered } = await uploadAll({ screenshots: sent ? [] : (input.screenshots ?? []), locale: input.locale, onWarning: input.onWarning });

    const name = notify && ((await agentNames()).get(notify.id) ?? "agent").replace(/[^\p{L}\p{N} ._-]/gu, "").trim();
    const mention = notify && `[@${name || "agent"}](mention://${notify.type}/${notify.id})`;
    // Sans agent à appeler, le commentaire ne doit réveiller personne. Un auteur non vérifié ne répond pas
    // dans la discussion : une réponse à un agent le relancerait.
    const quiet = [...new Set([target.agentId, issue.assignee_type === "agent" && issue.assignee_id])].filter((id): id is string => !!id);
    let parent = notify && outcome === "question" && (input.reply || previous?.outcome === "question") ? previous?.thread : undefined;
    if (notify && outcome === "question" && input.reply && !parent) {
      // L'agent a écrit le premier : on lui répond dans sa discussion.
      const last = (await comments(issue.id!).catch(() => [])).filter((c) => !isTester(c)).at(-1);
      parent = last && (last.parent_id ?? last.id);
    }
    // Une équipe en charge : on ne connaît pas son meneur, et /note en tête ne réveille aucun agent.
    const prefix = !notify && issue.assignee_type === "squad" ? "/note\n\n" : "";
    const post = (parentId?: string) =>
      call<Comment>(
        "POST",
        `${issuePath(ref)}/comments`,
        JSON.stringify({
          content: prefix + input.compose({ images: rendered, ...(mention && { mention, column: reviewColumns(target).column }) }),
          ...(parentId && { parent_id: parentId }),
          ...(attachments.length && { attachment_ids: attachments.map((a) => a.id) }),
          ...(!notify && quiet.length && { suppress_agent_ids: quiet }),
        }),
        true,
        undefined,
        // Un même envoi n'est posté qu'une fois, même si la réponse s'est perdue (Multica rend alors le premier).
        input.requestId ? { "Idempotency-Key": `snapticket:${input.requestId}` } : undefined,
      );
    // Discussion supprimée entre-temps : la question ouvre une nouvelle discussion.
    const comment =
      sent ||
      (await post(parent).catch((error: unknown) => {
        if (parent && error instanceof MulticaError && (error.status === 400 || error.status === 404)) {
          parent = undefined;
          return post();
        }
        throw error;
      }));
    // Agent archivé, hors ligne ou interdit à ce compte : le commentaire est là, mais personne ne répondra.
    const blocked = comment?.trigger_outcomes?.some((o) => o.status === "blocked" && (!o.target_id || o.target_id === notify?.id));

    // Renvoi d'un ancien message (Multica rend alors le premier commentaire) : le ticket a été recetté depuis, par
    // un autre testeur peut-être. Son état et sa colonne ne reviennent pas en arrière.
    if (previous?.at && comment?.id !== previous.comment && Date.parse(previous.at) > Date.parse(comment?.created_at ?? "")) return done;

    // Le commentaire est posté : un échec ensuite est signalé, sans faire recommencer le testeur (doublon).
    let incomplete = false as boolean;
    const attempt = async (step: () => Promise<unknown>) => {
      try {
        await step();
      } catch (error) {
        incomplete = true;
        input.onWarning?.(error);
      }
    };
    const { validated, bug } = reviewColumns(target);
    const status = outcome === "validated" ? validated : outcome === "bug" ? bug : false;
    const info = {
      at: comment?.created_at ?? new Date().toISOString(),
      ...(input.by && { by: input.by.slice(0, 200) }),
      ...(comment?.id && { comment: comment.id, thread: parent ?? comment.id }),
      ...(input.requestId && { request: input.requestId }),
      ...(outcome === "question" && issue.status !== reviewColumns(target).column && (previous?.outcome === "bug" || previous?.bug) && { bug: true }),
      ...(blocked && { blocked }),
    };
    const save = (key: string, value: string) => call("PUT", `${issuePath(ref)}/metadata/${key}`, JSON.stringify({ value }));
    // L'état d'abord : sorti de la colonne sans lui, le ticket disparaîtrait de la recette.
    await attempt(async () => {
      await save(REVIEW_INFO_KEY, JSON.stringify(info));
      await save(REVIEW_KEY, outcome);
    });
    // suppress_run : l'agent est déjà appelé par la mention, le changement de colonne ne doit pas le lancer deux fois.
    if (incomplete || status === false || status === issue.status) {
      // Rien à déplacer, ou pas sans état.
    } else if (!trusted && issue.parent_issue_id) {
      // Le changement de colonne d'un sous-ticket peut lancer l'agent du ticket parent : pas pour un inconnu.
      incomplete = true;
    } else {
      await attempt(() => call("PUT", issuePath(ref), JSON.stringify({ status, suppress_run: true })));
    }
    return { ticket, agentNotified: !!notify && !blocked, ...(incomplete && { incomplete }) };
  }

  const review: ReviewProvider<MulticaTarget> = {
    // Sans projet, la liste couvrirait tout l'espace de travail.
    enabled: (target) => !!target.review && !!target.projectId,
    column: (target) => reviewColumns(target).column,

    async list({ target }) {
      const [column, ...reviewed] = await Promise.all([
        listIssues(target, { status: reviewColumns(target).column }, REVIEW_COLUMN_LIMIT),
        ...REVIEW_OUTCOMES.map((outcome) => listIssues(target, { metadata: JSON.stringify({ [REVIEW_KEY]: outcome }) }, REVIEW_DONE_LIMIT)),
      ]);
      // Un ancien Multica ignorerait un filtre inconnu : l'appartenance est revérifiée ici.
      const issues = new Map<string, Issue>();
      for (const issue of [column!, ...reviewed].flatMap((page) => page.issues)) if (inReview(issue, target)) issues.set(issue.id!, issue);
      let checks = 0;
      const tickets = await Promise.all(
        [...issues.values()].map((issue) => {
          const waits = ["question", "bug"].includes(readReview(issue)?.outcome ?? "");
          const skip = waits && ++checks > REVIEW_ANSWER_CHECKS;
          return reviewTicket(issue, target, skip ? [] : undefined);
        }),
      );
      tickets.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      return { tickets, truncated: column!.truncated || checks > REVIEW_ANSWER_CHECKS };
    },

    async get({ id, target }): Promise<ReviewDetail | undefined> {
      const issue = await findIssue(id);
      if (!inReview(issue, target)) return undefined;
      const all = await comments(issue.id!);
      const names = all.some((c) => c.author_type === "agent") ? await agentNames() : new Map<string, string>();
      return {
        ...(await reviewTicket(issue, target, all)),
        description: typeof issue.description === "string" ? issue.description : "",
        messages: all.slice(-REVIEW_MESSAGES).map((c) => {
          const mine = isTester(c) ? reviewText(c.content!) : undefined;
          const name = c.author_type === "agent" ? names.get(c.author_id ?? "") : undefined;
          return {
            id: c.id,
            author: mine ? "tester" : c.author_type === "agent" ? "agent" : "team",
            ...(name && { name }),
            ...(mine && { outcome: mine.outcome }),
            text: mine ? mine.text : c.content!,
            createdAt: c.created_at ?? "",
          };
        }),
      };
    },

    record: recordReview,
  };

  return {
    name: "multica",
    review,

    parseAppTarget: (raw: unknown): Partial<MulticaTarget> => MulticaAppTarget.parse(raw),

    async createTicket(input: TicketInput<MulticaTarget>): Promise<TicketResult> {
      const { report, reporter, target, locale } = input;
      const route = resolveRoute(report, target);

      // Les images d'abord : leurs URL doivent figurer dans la description.
      const { attachments, rendered } = await uploadAll(input);

      // Un label manquant ou une API de labels indisponible ne doit pas bloquer le ticket. Les labels
      // ajoutés par le serveur (dictée) doivent exister dans Multica, comme ceux du routage.
      const labels = await labelIds(mergeLabels(route.labels ?? [], input.labels)).catch(() => []);

      const trusted = reporter?.verified === true || target.allowUnverifiedAgent === true;
      const assign = route.assignAgent === true && !!target.agentId && trusted;
      const issue = await call<{ id: string; identifier?: string }>(
        "POST",
        "/api/issues",
        JSON.stringify({
          title: ticketTitle(report, locale),
          description: renderMarkdown(report, { locale, reporter, screenshots: rendered, agentBrief: input.agentBrief }),
          status: route.status ?? "backlog",
          priority: route.priority ?? "medium",
          assignee_type: assign ? "agent" : null,
          assignee_id: assign ? target.agentId : null,
          project_id: target.projectId ?? null,
          ...(attachments.length && { attachment_ids: attachments.map((attachment) => attachment.id) }),
          ...(labels.length && { label_ids: labels }),
          ...(assign && route.runAgent === false && { suppress_run: true }),
        }),
      );

      return result(issue);
    },

    /**
     * GET /api/issues/search : recherche LIKE (insensible à la casse) dans titres, descriptions et
     * commentaires de l'espace de travail, sans filtre de date (appliqué ici sur created_at). Elle lit
     * un réplica : une issue toute récente peut manquer un instant. Résultats vérifiés (description).
     */
    async findByReport({ reportId, target, since, signal }: FindByReportInput<MulticaTarget>): Promise<TicketResult | undefined> {
      if (!isReportId(reportId)) return undefined;
      const query = new URLSearchParams({ q: reportId, include_closed: "true", limit: "10" });
      if (target.projectId) query.set("project_id", target.projectId);
      const res = await call<{ issues?: Array<{ id?: unknown; identifier?: string; description?: unknown; created_at?: unknown }> }>(
        "GET",
        `/api/issues/search?${query}`,
        undefined,
        true,
        signal,
      );
      const from = findSince(since).getTime();
      const issue = (res?.issues ?? []).find(
        (item) =>
          typeof item.id === "string" &&
          mentionsReport(item.description, reportId) &&
          // Date illisible : gardée (la vérification de l'identifiant suffit).
          !(typeof item.created_at === "string" && Date.parse(item.created_at) < from),
      );
      return issue && result({ id: issue.id as string, ...(typeof issue.identifier === "string" && { identifier: issue.identifier }) });
    },

    async getStatus(ref: TicketRef, target: MulticaTarget): Promise<TicketStatusInfo> {
      return statusOf(await getIssue(ref), target);
    },

    search: {
      // La recherche de Multica lit aussi descriptions et commentaires : seuls le numéro et le titre comptent ici.
      // Sans projet, elle couvrirait tout l'espace de travail.
      enabled: (target) => !!target.projectId,
      async find({ query, target, limit }) {
        const params = new URLSearchParams({ q: query, project_id: target.projectId!, include_closed: "false", limit: "20" });
        const res = await call<{ issues?: Issue[] }>("GET", `/api/issues/search?${params}`);
        const issues = (res?.issues ?? []).flatMap((issue) =>
          issue.id && typeof issue.title === "string" && issue.project_id?.toLowerCase() === projectOf(target)
            ? [{ ...result({ id: issue.id, ...(issue.identifier && { identifier: issue.identifier }) }), title: issue.title, status: statusOf(issue, target).status, createdAt: typeof issue.created_at === "string" ? issue.created_at : "" }]
            : [],
        );
        return rankTickets(query, issues).slice(0, limit);
      },
      async get({ id, target }) {
        const issue = target.projectId ? await findIssue(id) : {};
        if (!issue.id || issue.project_id?.toLowerCase() !== projectOf(target)) return undefined;
        return result({ id: issue.id, ...(issue.identifier && { identifier: issue.identifier }) });
      },
    },

    async addComment({ ref, target, markdown, trusted, locale, attached }: CommentInput<MulticaTarget>): Promise<void> {
      // Un commentaire sur une issue assignée à un agent le réveille. Auteur non vérifié : aucun agent,
      // ni celui du projet, ni celui qu'un humain a pu assigner depuis (lu sur l'issue ; si la lecture
      // échoue, le commentaire n'est pas posté plutôt que posté sans garde).
      let suppress: string[] = [];
      let prefix = "";
      if (!trusted && !target.allowUnverifiedAgent) {
        const issue = await getIssue(ref);
        const assigned = issue.assignee_type === "agent" && typeof issue.assignee_id === "string" ? issue.assignee_id : undefined;
        suppress = [...new Set([target.agentId, assigned].filter((id): id is string => !!id))];
        // Une équipe en charge : on ne connaît pas son meneur, et /note en tête ne réveille aucun agent.
        if (issue.assignee_type === "squad") prefix = "/note\n\n";
      }
      const images = attached && (await uploadAll({ ...attached, locale }));
      await call(
        "POST",
        `${issuePath(ref)}/comments`,
        JSON.stringify({
          content: prefix + (images ? attached.compose(images.rendered) : markdown),
          ...(images?.attachments.length && { attachment_ids: images.attachments.map((attachment) => attachment.id) }),
          ...(suppress.length && { suppress_agent_ids: suppress }),
        }),
        true,
        undefined,
        // Un même retour n'est ajouté qu'une fois, même si la réponse s'est perdue.
        attached && { "Idempotency-Key": `snapticket:${attached.report.id}` },
      );
    },

    async setStatus({ ref, target, status, trusted }: StatusChangeInput<MulticaTarget>): Promise<void> {
      const value = status === "done" ? "done" : (target.reopenStatus ?? "todo");
      // Une issue assignée à un agent qui repasse en « todo » relance l'agent : pas pour un auteur non vérifié.
      const quiet = !trusted && !target.allowUnverifiedAgent;
      await call("PUT", issuePath(ref), JSON.stringify({ status: value, ...(quiet && { suppress_run: true }) }));
    },
  };
}

/** Statut Multica → statut normalisé et libellé affiché par Multica. */
export function multicaStatus(raw: unknown): TicketStatusInfo {
  if (typeof raw !== "string" || !raw) return { status: "unknown", label: "" };
  const status = Object.hasOwn(STATUS_MAP, raw) ? STATUS_MAP[raw]! : "in_progress";
  const label = Object.hasOwn(STATUS_LABELS, raw)
    ? STATUS_LABELS[raw]!
    : raw.replace(/[^\w -]/g, "").replace(/_/g, " ").slice(0, 50).replace(/^./, (c) => c.toUpperCase());
  return { status, label };
}

/** Statut d'une issue. La colonne de recette attend le testeur, quel que soit son nom. */
function statusOf(issue: Issue, target?: MulticaTarget): TicketStatusInfo {
  const known = multicaStatus(issue.status);
  const own = typeof issue.status === "string" && !Object.hasOwn(STATUS_MAP, issue.status) && typeof issue.status_category === "string";
  const status = target?.review && issue.status === reviewColumns(target).column ? "to_validate" : own && known.status !== "unknown" ? multicaStatus(issue.status_category).status : known.status;
  return { status, label: typeof issue.status_name === "string" && issue.status_name ? issue.status_name.slice(0, 50) : known.label };
}

/** Routage effectif : défaut du type, surchargé par la configuration du projet, puis gravité. */
export function resolveRoute(report: Report, target: MulticaTarget): MulticaRoute {
  const base = Object.hasOwn(DEFAULT_MULTICA_ROUTING, report.type)
    ? DEFAULT_MULTICA_ROUTING[report.type]!
    : { status: "backlog", assignAgent: false };
  const custom = target.routing && Object.hasOwn(target.routing, report.type) ? target.routing[report.type]! : {};
  const route: MulticaRoute = { ...base, ...custom };
  if (!custom.priority && report.severity && report.type === "bug") {
    route.priority = SEVERITY_PRIORITY[report.severity];
  }
  return route;
}

function describe(error: unknown): string {
  if (error instanceof MulticaError) return `HTTP ${error.status}`;
  return error instanceof Error ? error.message.slice(0, 120) : "erreur inconnue";
}
