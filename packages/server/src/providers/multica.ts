import { z } from "zod";
import { appLabels, byType } from "../app-target";
import { renderMarkdown, ticketTitle } from "../markdown";
import type { Report } from "../schema";
import type {
  CommentInput,
  FindByReportInput,
  Provider,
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
   * S'applique aussi aux commentaires et aux réouvertures.
   */
  allowUnverifiedAgent?: boolean;
  /** Statut Multica d'un ticket rouvert par le testeur (« Toujours KO »). Défaut : "todo". */
  reopenStatus?: string;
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

/** Statuts d'une issue Multica (colonnes du tableau). */
export const MULTICA_STATUSES = ["backlog", "todo", "in_progress", "in_review", "done", "blocked", "cancelled"] as const;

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
      status: z.enum(MULTICA_STATUSES).optional(),
      priority: z.enum(["urgent", "high", "medium", "low", "none"]).optional(),
      labels: appLabels.optional(),
      assignAgent: z.boolean().optional(),
      runAgent: z.boolean().optional(),
    }),
  ).optional(),
  reopenStatus: z.enum(MULTICA_STATUSES).optional(),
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
  status?: unknown;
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

  async function call<T>(method: string, path: string, body?: BodyInit, json = true, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = {
      ...options.headers,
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

  async function upload(screenshot: Screenshot): Promise<Attachment> {
    const form = new FormData();
    const bytes = new Uint8Array(screenshot.data); // copie : Blob attend un ArrayBuffer non partagé
    form.append("file", new Blob([bytes], { type: screenshot.type }), screenshot.filename);
    return call<Attachment>("POST", "/api/upload-file", form, false);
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

  return {
    name: "multica",

    parseAppTarget: (raw: unknown): Partial<MulticaTarget> => MulticaAppTarget.parse(raw),

    async createTicket(input: TicketInput<MulticaTarget>): Promise<TicketResult> {
      const { report, reporter, target, locale } = input;
      const route = resolveRoute(report, target);

      // Les images d'abord, en parallèle (une pièce jointe chacune) : leurs URL doivent figurer dans la
      // description. Une image refusée devient une note ; les autres sont jointes quand même.
      const images = imagesOf(input);
      const uploads = await Promise.allSettled(images.map((image) => upload(image)));
      const attachments: Attachment[] = [];
      const rendered = uploads.map((outcome, i) => {
        if (outcome.status === "rejected") return rejected(input, "Multica", images[i]!, i, outcome.reason, describe(outcome.reason));
        attachments.push(outcome.value);
        return { url: outcome.value.markdown_url || outcome.value.url };
      });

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

    async getStatus(ref: TicketRef): Promise<TicketStatusInfo> {
      return multicaStatus((await getIssue(ref)).status);
    },

    async addComment({ ref, target, markdown, trusted }: CommentInput<MulticaTarget>): Promise<void> {
      // Un commentaire sur une issue assignée à un agent le réveille. Auteur non vérifié : aucun agent,
      // ni celui du projet, ni celui qu'un humain a pu assigner depuis (lu sur l'issue ; si la lecture
      // échoue, le commentaire n'est pas posté plutôt que posté sans garde).
      let suppress: string[] = [];
      if (!trusted && !target.allowUnverifiedAgent) {
        const issue = await getIssue(ref);
        const assigned = issue.assignee_type === "agent" && typeof issue.assignee_id === "string" ? issue.assignee_id : undefined;
        suppress = [...new Set([target.agentId, assigned].filter((id): id is string => !!id))];
      }
      await call(
        "POST",
        `${issuePath(ref)}/comments`,
        JSON.stringify({ content: markdown, ...(suppress.length && { suppress_agent_ids: suppress }) }),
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
