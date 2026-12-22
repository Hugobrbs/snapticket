import { z } from "zod";
import { appText, byType, MAX_APP_LABELS } from "../app-target";
import { renderMarkdown, ticketTitle, type RenderedImage } from "../markdown";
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
  TicketStatusInfo,
} from "../types";
import { imagesOf } from "../types";
import { findSince, isReportId, mentionsReport } from "../find";
import { callSignal } from "../http";
import { rejected } from "./shared";

// =============================================================================
// Fournisseur Linear (GraphQL, https://linear.app/developers/graphql)
// =============================================================================
//
// 1. mutation fileUpload(contentType, filename, size)  → uploadUrl signée, assetUrl, en-têtes à recopier
//    PUT uploadUrl (octets bruts, Content-Type + en-têtes renvoyés), dans la minute ; une fois par image
// 2. mutation issueCreate(input)                       → issue (id, identifier, url), assetUrl dans la description
// Statut : issue(id) { state { name type } } ; validation et réouverture : états de l'équipe de l'issue
// (type completed / unstarted) puis issueUpdate(stateId) ; commentaires : commentCreate.
// Anti-doublon : issues(filter: { team.id eq, description contains <report.id>, createdAt gte }).
//
// Toutes les valeurs passent en variables GraphQL (jamais concaténées dans la requête).
// Clé : clé d'API personnelle (en-tête Authorization brut) ; un jeton OAuth s'écrit "Bearer …".

export interface LinearOptions {
  /** Clé d'API personnelle (lin_api_…) ou "Bearer <jeton OAuth>". Uniquement côté serveur. */
  apiKey: string;
  /** Défaut : https://api.linear.app/graphql */
  apiUrl?: string;
  /** En-têtes ajoutés à chaque appel GraphQL. */
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface LinearTarget {
  /** Équipe (UUID). */
  teamId: string;
  /** Projet Linear (UUID ou identifiant), facultatif. */
  projectId?: string;
  /** Labels (UUID) par type de retour. */
  labelIds?: Record<string, string[]>;
  /** Nom de l'état « corrigé, à revalider » (type started), ex. "In Review". */
  toValidateState?: string;
}

/**
 * Ce qu'une app peut choisir (snapticket.config.json, champ target) : labels (UUID) par type et état « à
 * valider ». L'équipe et le projet restent au serveur.
 */
const LinearAppTarget = z.strictObject({
  labelIds: byType(z.array(z.uuid()).max(MAX_APP_LABELS)).optional(),
  toValidateState: appText(100).optional(),
});

/** Priorité Linear d'un bug selon sa gravité : 1 urgente, 2 haute, 3 moyenne, 4 basse. */
const SEVERITY_PRIORITY: Record<NonNullable<Report["severity"]>, number> = { blocking: 1, major: 2, minor: 4 };

export class LinearError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "LinearError";
  }
}

export interface LinearState {
  id?: string;
  name?: string;
  type?: string;
  position?: number;
}

const FILE_UPLOAD = `mutation SnapticketFileUpload($contentType: String!, $filename: String!, $size: Int!) {
  fileUpload(contentType: $contentType, filename: $filename, size: $size) {
    success
    uploadFile { uploadUrl assetUrl headers { key value } }
  }
}`;

const ISSUE_CREATE = `mutation SnapticketIssueCreate($input: IssueCreateInput!) {
  issueCreate(input: $input) { success issue { id identifier url } }
}`;

const ISSUE_STATE = `query SnapticketIssueState($id: String!) {
  issue(id: $id) { state { name type } }
}`;

const TEAM_STATES = `query SnapticketTeamStates($id: String!) {
  issue(id: $id) { team { states { nodes { id name type position } } } }
}`;

const ISSUE_UPDATE = `mutation SnapticketIssueUpdate($id: String!, $input: IssueUpdateInput!) {
  issueUpdate(id: $id, input: $input) { success }
}`;

const COMMENT_CREATE = `mutation SnapticketCommentCreate($input: CommentCreateInput!) {
  commentCreate(input: $input) { success }
}`;

const FIND_ISSUES = `query SnapticketFindByReport($filter: IssueFilter!) {
  issues(filter: $filter, first: 10) { nodes { id identifier url description } }
}`;

export function linear(options: LinearOptions): Provider<LinearTarget> {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const apiUrl = options.apiUrl ?? "https://api.linear.app/graphql";

  async function graphql<T>(operation: string, query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const res = await doFetch(apiUrl, {
      method: "POST",
      headers: { ...options.headers, "Content-Type": "application/json", Authorization: options.apiKey },
      body: JSON.stringify({ query, variables }),
      redirect: "manual",
      signal: callSignal(timeoutMs, signal),
    });
    const raw = await res.text().catch(() => "");
    let body: { data?: T; errors?: Array<{ message?: string }> } | undefined;
    try {
      body = raw ? JSON.parse(raw) : undefined;
    } catch {
      body = undefined;
    }
    if (!res.ok || body?.errors?.length || !body?.data) {
      const detail = body?.errors?.map((e) => e.message).filter(Boolean).join(" ; ") || raw.replace(/\s+/g, " ");
      throw new LinearError(`Linear ${operation} → ${res.status} ${detail.slice(0, 300)}`.trim(), res.ok ? 502 : res.status);
    }
    return body.data;
  }

  async function upload(screenshot: Screenshot): Promise<string> {
    const { fileUpload } = await graphql<{
      fileUpload?: { success?: boolean; uploadFile?: { uploadUrl: string; assetUrl: string; headers?: Array<{ key: string; value: string }> } };
    }>("fileUpload", FILE_UPLOAD, { contentType: screenshot.type, filename: screenshot.filename, size: screenshot.data.byteLength });
    const file = fileUpload?.uploadFile;
    if (!fileUpload?.success || !file) throw new LinearError("Linear fileUpload → refusé", 502);

    const headers = new Headers();
    headers.set("Content-Type", screenshot.type);
    headers.set("Cache-Control", "public, max-age=31536000");
    for (const { key, value } of file.headers ?? []) headers.set(key, value);
    // URL signée : ni clé d'API, ni en-têtes de l'API GraphQL.
    const res = await doFetch(file.uploadUrl, {
      method: "PUT",
      headers,
      body: new Uint8Array(screenshot.data),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new LinearError(`Linear PUT (dépôt de la capture) → ${res.status}`, res.status);
    return file.assetUrl;
  }

  /** Un fileUpload et un PUT par image, en parallèle : chaque URL signée est indépendante. */
  async function uploadAll(input: Pick<TicketInput<LinearTarget>, "screenshots" | "screenshot" | "locale" | "onWarning">): Promise<RenderedImage[]> {
    const images = imagesOf(input);
    const uploads = await Promise.allSettled(images.map((image) => upload(image)));
    return uploads.map((outcome, i) =>
      outcome.status === "fulfilled" ? { url: outcome.value } : rejected(input, "Linear", images[i]!, i, outcome.reason, describe(outcome.reason)),
    );
  }

  return {
    name: "linear",

    parseAppTarget: (raw: unknown): Partial<LinearTarget> => LinearAppTarget.parse(raw),

    async createTicket(input: TicketInput<LinearTarget>): Promise<TicketResult> {
      const { report, reporter, target, locale } = input;
      const screenshots = await uploadAll(input);
      const markdown = renderMarkdown(report, { locale, reporter, screenshots, agentBrief: input.agentBrief });
      // Linear ne prend que des UUID de labels : les libellés ajoutés par le serveur (input.labels, par nom)
      // ne s'appliquent pas ici. Seul target.labelIds, par type de retour, est utilisé.
      const labelIds = target.labelIds && Object.hasOwn(target.labelIds, report.type) ? target.labelIds[report.type]! : [];
      const priority = report.type === "bug" && report.severity ? SEVERITY_PRIORITY[report.severity] : undefined;
      const { issueCreate } = await graphql<{
        issueCreate?: { success?: boolean; issue?: { id: string; identifier?: string; url?: string } };
      }>("issueCreate", ISSUE_CREATE, {
        input: {
          teamId: target.teamId,
          title: ticketTitle(report, locale),
          description: plainDestinations(markdown),
          ...(target.projectId && { projectId: target.projectId }),
          ...(labelIds.length && { labelIds }),
          ...(priority !== undefined && { priority }),
        },
      });
      const issue = issueCreate?.issue;
      if (!issueCreate?.success || !issue) throw new LinearError("Linear issueCreate → refusé", 502);
      return { id: issue.id, ...(issue.identifier && { key: issue.identifier }), ...(issue.url && { url: issue.url }) };
    },

    async getStatus(ref: TicketRef, target: LinearTarget): Promise<TicketStatusInfo> {
      const { issue } = await graphql<{ issue?: { state?: LinearState } }>("issue", ISSUE_STATE, { id: ref.id });
      return linearStatus(issue?.state, target.toValidateState);
    },

    async addComment({ ref, markdown, locale, attached }: CommentInput<LinearTarget>): Promise<void> {
      const text = attached ? attached.compose(await uploadAll({ ...attached, locale })) : markdown;
      const { commentCreate } = await graphql<{ commentCreate?: { success?: boolean } }>("commentCreate", COMMENT_CREATE, {
        input: { issueId: ref.id, body: plainDestinations(text) },
      });
      if (!commentCreate?.success) throw new LinearError("Linear commentCreate → refusé", 502);
    },

    /**
     * Filtre en base (équipe, description contenant l'identifiant, date de création) plutôt que la recherche
     * plein texte : pas d'index différé, pas d'approximation. Le résultat est quand même vérifié.
     */
    async findByReport({ reportId, target, since, signal }: FindByReportInput<LinearTarget>): Promise<TicketResult | undefined> {
      if (!isReportId(reportId)) return undefined;
      const { issues } = await graphql<{ issues?: { nodes?: Array<{ id?: unknown; identifier?: string; url?: string; description?: unknown }> } }>(
        "issues",
        FIND_ISSUES,
        {
          filter: {
            team: { id: { eq: target.teamId } },
            description: { contains: reportId },
            createdAt: { gte: findSince(since).toISOString() },
          },
        },
        signal,
      );
      const issue = (issues?.nodes ?? []).find((node) => typeof node.id === "string" && mentionsReport(node.description, reportId));
      return issue && { id: issue.id as string, ...(issue.identifier && { key: issue.identifier }), ...(issue.url && { url: issue.url }) };
    },

    async setStatus({ ref, status }: StatusChangeInput<LinearTarget>): Promise<void> {
      // États de l'équipe de l'issue (elle a pu changer d'équipe depuis sa création).
      const { issue } = await graphql<{ issue?: { team?: { states?: { nodes?: LinearState[] } } } }>("issue.team.states", TEAM_STATES, {
        id: ref.id,
      });
      const state = pickState(issue?.team?.states?.nodes ?? [], status);
      if (!state?.id) throw new LinearError(`Linear : aucun état ${status === "done" ? "completed" : "unstarted"} dans l'équipe`, 409);
      const { issueUpdate } = await graphql<{ issueUpdate?: { success?: boolean } }>("issueUpdate", ISSUE_UPDATE, {
        id: ref.id,
        input: { stateId: state.id },
      });
      if (!issueUpdate?.success) throw new LinearError("Linear issueUpdate → refusé", 502);
    },
  };
}

/** État Linear → statut normalisé. */
export function linearStatus(state: LinearState | undefined, toValidateState?: string): TicketStatusInfo {
  const label = (state?.name ?? "").slice(0, 50);
  switch (state?.type) {
    case "triage":
    case "backlog":
    case "unstarted":
      return { status: "open", label };
    case "started":
      return {
        status: toValidateState && state.name?.trim().toLowerCase() === toValidateState.trim().toLowerCase() ? "to_validate" : "in_progress",
        label,
      };
    case "completed":
      return { status: "done", label };
    case "canceled":
    case "duplicate":
      return { status: "closed", label };
    default:
      return { status: "unknown", label };
  }
}

/** Premier état (par position) de type completed pour une validation, unstarted (sinon backlog) pour une réouverture. */
export function pickState(states: LinearState[], status: "done" | "reopened"): LinearState | undefined {
  const first = (type: string) =>
    states.filter((s) => s.type === type).sort((a, b) => (a.position ?? 0) - (b.position ?? 0))[0];
  return status === "done" ? first("completed") : (first("unstarted") ?? first("backlog"));
}

/**
 * renderMarkdown écrit les destinations entre chevrons ([t](<u>)), forme CommonMark que l'éditeur de Linear
 * ne reconnaît pas forcément : forme classique, parenthèses encodées. Sans effet sur le texte échappé
 * (« \]\(\< » ne contient pas « ](< ») ; les destinations sont déjà sans blanc ni chevron.
 */
export function plainDestinations(markdown: string): string {
  return markdown.replace(/\]\(<([^<>\s]+)>\)/g, (_, dest: string) => `](${dest.replace(/\(/g, "%28").replace(/\)/g, "%29")})`);
}

function describe(error: unknown): string {
  if (error instanceof LinearError) return `HTTP ${error.status}`;
  return error instanceof Error ? error.message.slice(0, 120) : "erreur inconnue";
}
