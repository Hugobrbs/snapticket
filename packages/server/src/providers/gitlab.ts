import { z } from "zod";
import { appLabel, appLabels, byType } from "../app-target";
import { renderMarkdown, ticketTitle, type RenderedImage } from "../markdown";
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
import { callSignal, trimTrailingSlashes } from "../http";
import { mergeLabels, rejected } from "./shared";

// =============================================================================
// Fournisseur GitLab Issues (REST v4, https://docs.gitlab.com/api/)
// =============================================================================
//
// 1. POST /projects/:id/uploads (multipart "file")    → { url: "/uploads/<hash>/<fichier>", markdown },
//    un appel par image (un seul fichier par appel), en parallèle
// 2. POST /projects/:id/issues                        → issue (labels séparés par des virgules)
// Statut : GET /projects/:id/issues/:iid (state opened/closed, labels) ; validation et réouverture :
// PUT /projects/:id/issues/:iid { state_event: "close" | "reopen", remove_labels } ; commentaires :
// POST /projects/:id/issues/:iid/notes.
// Anti-doublon : GET /projects/:id/issues?search=<report.id>&in=description&created_after=<ISO>.
//
// Sécurité : GitLab exécute les « quick actions » (/close, /assign @x, /label…) écrites en début de ligne
// dans une description ou une note. Le Markdown est déjà échappé, mais une ligne de console peut
// commencer par « / » dans un bloc de code ; toute ligne qui commence par « / » est donc décalée d'une
// espace (sans effet sur le rendu, la commande n'est plus reconnue).
// Jeton : personnel, de projet ou de groupe, portée « api ».

export interface GitLabOptions {
  /** Jeton d'accès (portée api). Uniquement côté serveur. */
  token: string;
  /** URL de l'API. Défaut : https://gitlab.com/api/v4 (auto-hébergé : https://gitlab.example.com/api/v4). */
  apiUrl?: string;
  /** En-têtes ajoutés à chaque appel. */
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface GitLabTarget {
  /** Identifiant numérique ou chemin du projet ("groupe/projet"). */
  projectId: string | number;
  /** Labels par type de retour, fusionnés avec DEFAULT_GITLAB_LABELS. GitLab crée les labels absents. */
  labels?: Record<string, string[]>;
  /** Label posé par l'équipe quand le correctif est à revalider. Défaut : "to-validate". */
  toValidateLabel?: string;
}

export const DEFAULT_GITLAB_LABELS: Record<string, string[]> = {
  bug: ["bug"],
  improvement: ["improvement"],
  idea: ["idea"],
  question: ["question"],
};

const DEFAULT_TO_VALIDATE = "to-validate";

/** Ce qu'une app peut choisir (champ target) : labels par type et label « à valider ». Le projet reste au serveur. */
const GitLabAppTarget = z.strictObject({
  labels: byType(appLabels).optional(),
  toValidateLabel: appLabel.optional(),
});

export class GitLabError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GitLabError";
  }
}

export interface GitLabIssue {
  iid: number;
  web_url?: string;
  state?: string;
  labels?: Array<string | { name?: string }>;
}

interface GitLabSearchIssue extends GitLabIssue {
  description?: string | null;
}

export function gitlab(options: GitLabOptions): Provider<GitLabTarget> {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const base = trimTrailingSlashes(options.apiUrl ?? "https://gitlab.com/api/v4");

  async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = {
      ...options.headers,
      Accept: "application/json",
      Authorization: `Bearer ${options.token}`,
    };
    const isForm = body instanceof FormData;
    if (body !== undefined && !isForm) headers["Content-Type"] = "application/json";
    const res = await doFetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      redirect: "manual",
      signal: callSignal(timeoutMs, signal),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
      throw new GitLabError(`GitLab ${method} ${path} → ${res.status} ${detail}`.trim(), res.status);
    }
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new GitLabError(`GitLab ${method} ${path} → réponse illisible`, res.status);
    }
  }

  const projectPath = (target: GitLabTarget) => `/projects/${encodeURIComponent(String(target.projectId))}`;
  const issuePath = (ref: TicketRef, target: GitLabTarget) => `${projectPath(target)}/issues/${encodeURIComponent(ref.id)}`;

  async function upload(screenshot: Screenshot, target: GitLabTarget): Promise<string> {
    const form = new FormData();
    const bytes = new Uint8Array(screenshot.data); // copie : Blob attend un ArrayBuffer non partagé
    form.append("file", new Blob([bytes], { type: screenshot.type }), screenshot.filename);
    const file = await call<{ url?: string }>("POST", `${projectPath(target)}/uploads`, form);
    if (!file?.url) throw new GitLabError("GitLab : dépôt sans URL", 502);
    return file.url;
  }

  /** Un dépôt par image (l'API n'en prend qu'une par appel), en parallèle : ils sont indépendants. */
  async function uploadAll(input: Pick<TicketInput<GitLabTarget>, "screenshots" | "screenshot" | "target" | "locale" | "onWarning">): Promise<RenderedImage[]> {
    const images = imagesOf(input);
    const uploads = await Promise.allSettled(images.map((image) => upload(image, input.target)));
    return uploads.map((outcome, i) =>
      outcome.status === "fulfilled" ? { url: outcome.value } : rejected(input, "GitLab", images[i]!, i, outcome.reason, describe(outcome.reason)),
    );
  }

  return {
    name: "gitlab",

    parseAppTarget: (raw: unknown): Partial<GitLabTarget> => GitLabAppTarget.parse(raw),

    async createTicket(input: TicketInput<GitLabTarget>): Promise<TicketResult> {
      const { report, reporter, target, locale } = input;
      const screenshots = await uploadAll(input);

      // GitLab crée les labels absents (ex. « dictée » ajouté par le serveur) ; la virgule les sépare.
      const labels = mergeLabels(gitlabLabels(report.type, target), input.labels).filter((label) => !label.includes(","));
      const issue = await call<GitLabIssue>("POST", `${projectPath(target)}/issues`, {
        title: ticketTitle(report, locale),
        description: noQuickActions(renderMarkdown(report, { locale, reporter, screenshots, agentBrief: input.agentBrief })),
        ...(labels.length && { labels: labels.join(",") }),
      });

      return { id: String(issue.iid), key: `#${issue.iid}`, ...(issue.web_url && { url: issue.web_url }) };
    },

    async getStatus(ref: TicketRef, target: GitLabTarget): Promise<TicketStatusInfo> {
      return gitlabStatus(await call<GitLabIssue>("GET", issuePath(ref, target)), target.toValidateLabel ?? DEFAULT_TO_VALIDATE);
    },

    async addComment({ ref, target, markdown, locale, attached }: CommentInput<GitLabTarget>): Promise<void> {
      const body = attached ? attached.compose(await uploadAll({ ...attached, target, locale })) : markdown;
      await call("POST", `${issuePath(ref, target)}/notes`, { body: noQuickActions(body) });
    },

    /**
     * Recherche en base (titre/description, pas d'index différé) : une issue est trouvable dès sa création.
     * Les résultats sont vérifiés (identifiant exact en code en ligne dans la description).
     */
    async findByReport({ reportId, target, since, signal }: FindByReportInput<GitLabTarget>): Promise<TicketResult | undefined> {
      if (!isReportId(reportId)) return undefined;
      const query = new URLSearchParams({
        search: reportId,
        in: "description",
        created_after: findSince(since).toISOString(),
        order_by: "created_at",
        sort: "desc",
        per_page: "10",
      });
      const issues = await call<GitLabSearchIssue[]>("GET", `${projectPath(target)}/issues?${query}`, undefined, signal);
      const issue = (Array.isArray(issues) ? issues : []).find(
        (item) => typeof item.iid === "number" && mentionsReport(item.description, reportId),
      );
      return issue && { id: String(issue.iid), key: `#${issue.iid}`, ...(issue.web_url && { url: issue.web_url }) };
    },

    async setStatus({ ref, target, status }: StatusChangeInput<GitLabTarget>): Promise<void> {
      await call(
        "PUT",
        issuePath(ref, target),
        status === "done"
          ? { state_event: "close" }
          : { state_event: "reopen", remove_labels: target.toValidateLabel ?? DEFAULT_TO_VALIDATE },
      );
    },
  };
}

/** Labels du type de retour : configuration du projet, sinon défaut. La virgule sépare les labels pour GitLab. */
export function gitlabLabels(type: string, target: GitLabTarget): string[] {
  const labels =
    target.labels && Object.hasOwn(target.labels, type)
      ? target.labels[type]!
      : Object.hasOwn(DEFAULT_GITLAB_LABELS, type)
        ? DEFAULT_GITLAB_LABELS[type]!
        : [];
  return labels.map((label) => label.trim()).filter((label) => label && !label.includes(","));
}

/** Issue GitLab → statut normalisé. GitLab ne distingue pas « terminé » d'« abandonné » : closed → done. */
export function gitlabStatus(issue: GitLabIssue, toValidateLabel: string): TicketStatusInfo {
  if (issue.state === "closed") return { status: "done", label: "Closed" };
  if (issue.state !== "opened") return { status: "unknown", label: "" };
  const wanted = toValidateLabel.toLowerCase();
  const labels = (issue.labels ?? []).map((label) => (typeof label === "string" ? label : (label.name ?? "")).toLowerCase());
  return labels.includes(wanted) ? { status: "to_validate", label: toValidateLabel.slice(0, 50) } : { status: "open", label: "Open" };
}

/** Décale d'une espace toute ligne qui commence par « / » : GitLab n'y voit plus de quick action. */
export function noQuickActions(markdown: string): string {
  return markdown.replace(/^\//gm, " /");
}

function describe(error: unknown): string {
  if (error instanceof GitLabError) return `HTTP ${error.status}`;
  return error instanceof Error ? error.message.slice(0, 120) : "erreur inconnue";
}
