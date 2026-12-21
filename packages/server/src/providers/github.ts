import { renderMarkdown, ticketTitle } from "../markdown";
import type { Report } from "../schema";
import type {
  CommentInput,
  Provider,
  Screenshot,
  StatusChangeInput,
  TicketInput,
  TicketRef,
  TicketResult,
  TicketStatusInfo,
} from "../types";
import { trimTrailingSlashes } from "../http";

// =============================================================================
// Fournisseur GitHub Issues (REST, https://docs.github.com/en/rest)
// =============================================================================
//
// 1. GET  /repos/{o}/{r}                               → visibilité et branche par défaut (en cache)
// 2. GET  /repos/{o}/{r}/git/ref/heads/snapticket-assets → branche des captures ; absente :
//    GET  /repos/{o}/{r}/git/ref/heads/{défaut} puis POST /repos/{o}/{r}/git/refs
// 3. PUT  /repos/{o}/{r}/contents/screenshots/AAAA/MM/<id>.<ext> (base64, branche snapticket-assets)
// 4. POST /repos/{o}/{r}/issues                        → issue avec lien vers la capture (?raw=true)
//
// GitHub n'a pas d'API de pièce jointe : la capture est commitée sur une branche dédiée. Dans un dépôt
// public, elle serait lisible par tous : elle n'est déposée que si allowPublicScreenshots vaut true.
// Jeton : fine-grained, droits Issues (lecture/écriture) et Contents (lecture/écriture) sur le dépôt.
//
// Statut : open, ou to_validate si l'issue porte le label toValidateLabel (ou le statut « In review »
// des statuts d'issue GitHub, en préversion) ; closed completed → done ; not_planned / duplicate → closed.

export interface GitHubOptions {
  /** Jeton (fine-grained conseillé). Uniquement côté serveur. */
  token: string;
  /** URL de l'API. Défaut : https://api.github.com (GitHub Enterprise Server : https://ghe.example.com/api/v3). */
  apiUrl?: string;
  /** En-têtes ajoutés à chaque appel. */
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface GitHubTarget {
  owner: string;
  repo: string;
  /** Labels par type de retour, fusionnés avec DEFAULT_GITHUB_LABELS. GitHub crée les labels absents. */
  labels?: Record<string, string[]>;
  /**
   * Logins assignés à chaque issue (tri humain). Le Copilot coding agent n'est assigné (et donc lancé)
   * que pour un auteur vérifié.
   */
  assignees?: string[];
  /** Label posé par l'équipe quand le correctif est à revalider. Défaut : "to-validate". */
  toValidateLabel?: string;
  /** Dépose la capture même si le dépôt est public (elle devient publique). Défaut : false. */
  allowPublicScreenshots?: boolean;
}

export const DEFAULT_GITHUB_LABELS: Record<string, string[]> = {
  bug: ["bug"],
  improvement: ["enhancement"],
  idea: ["enhancement"],
  question: ["question"],
};

export const GITHUB_ASSETS_BRANCH = "snapticket-assets";

const REPO_CACHE_MS = 5 * 60_000;
const DEFAULT_TO_VALIDATE = "to-validate";
/** Logins du Copilot coding agent : l'assigner lance un agent. */
const AGENT_LOGINS = /^(copilot|copilot-swe-agent)(\[bot\])?$/i;

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

interface RepoInfo {
  at: number;
  isPublic: boolean;
  defaultBranch: string;
  branchReady: boolean;
}

export interface GitHubIssue {
  number: number;
  html_url?: string;
  state?: string;
  state_reason?: string | null;
  labels?: Array<string | { name?: string }>;
  status?: { name?: string } | null;
}

export function github(options: GitHubOptions): Provider<GitHubTarget> {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const base = trimTrailingSlashes(options.apiUrl ?? "https://api.github.com");
  const repos = new Map<string, RepoInfo>();

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {
      ...options.headers,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "snapticket",
      Authorization: `Bearer ${options.token}`,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await doFetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 300);
      throw new GitHubError(`GitHub ${method} ${path} → ${res.status} ${detail}`.trim(), res.status);
    }
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new GitHubError(`GitHub ${method} ${path} → réponse illisible`, res.status);
    }
  }

  const repoPath = (target: GitHubTarget) => `/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`;
  const issuePath = (ref: TicketRef, target: GitHubTarget) => `${repoPath(target)}/issues/${encodeURIComponent(ref.id)}`;

  async function repoInfo(target: GitHubTarget): Promise<RepoInfo> {
    const key = `${target.owner}/${target.repo}`.toLowerCase();
    const cached = repos.get(key);
    if (cached && Date.now() - cached.at < REPO_CACHE_MS) return cached;
    const repo = await call<{ private?: boolean; visibility?: string; default_branch?: string }>("GET", repoPath(target));
    const info: RepoInfo = {
      at: Date.now(),
      isPublic: repo.visibility ? repo.visibility === "public" : repo.private === false,
      defaultBranch: repo.default_branch || "main",
      branchReady: cached?.branchReady ?? false,
    };
    repos.set(key, info);
    return info;
  }

  /** Crée la branche des captures depuis la branche par défaut si elle n'existe pas. */
  async function ensureBranch(target: GitHubTarget, info: RepoInfo): Promise<void> {
    if (info.branchReady) return;
    try {
      await call("GET", `${repoPath(target)}/git/ref/heads/${GITHUB_ASSETS_BRANCH}`);
    } catch (error) {
      if (!(error instanceof GitHubError) || error.status !== 404) throw error;
      const head = await call<{ object: { sha: string } }>(
        "GET",
        `${repoPath(target)}/git/ref/heads/${info.defaultBranch.split("/").map(encodeURIComponent).join("/")}`,
      );
      try {
        await call("POST", `${repoPath(target)}/git/refs`, { ref: `refs/heads/${GITHUB_ASSETS_BRANCH}`, sha: head.object.sha });
      } catch (createError) {
        // 422 : créée entre-temps par une requête concurrente.
        if (!(createError instanceof GitHubError) || createError.status !== 422) throw createError;
      }
    }
    info.branchReady = true;
  }

  async function upload(report: Report, screenshot: Screenshot, target: GitHubTarget): Promise<string> {
    const info = await repoInfo(target);
    await ensureBranch(target, info);
    const date = /^(\d{4})-(\d{2})/.exec(report.createdAt) ?? /^(\d{4})-(\d{2})/.exec(new Date().toISOString())!;
    const path = `screenshots/${date[1]}/${date[2]}/${report.id}.${extension(screenshot.type)}`;
    const contentPath = `${repoPath(target)}/contents/${path}`;
    let file: { content?: { html_url?: string } } | undefined;
    try {
      file = await call("PUT", contentPath, {
        message: `Snapticket : capture ${report.id}`,
        content: toBase64(screenshot.data),
        branch: GITHUB_ASSETS_BRANCH,
      });
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) info.branchReady = false; // branche supprimée
      // 422 : fichier déjà présent (rapport renvoyé depuis la file hors ligne) → on réutilise.
      if (!(error instanceof GitHubError) || error.status !== 422) throw error;
      const existing = await call<{ html_url?: string }>("GET", `${contentPath}?ref=${GITHUB_ASSETS_BRANCH}`);
      file = { content: existing };
    }
    const html =
      file?.content?.html_url ??
      `https://github.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/blob/${GITHUB_ASSETS_BRANCH}/${path}`;
    return `${html.split("?")[0]}?raw=true`;
  }

  return {
    name: "github",

    async createTicket({ report, screenshot, reporter, target, locale }: TicketInput<GitHubTarget>): Promise<TicketResult> {
      let screenshotUrl: string | undefined;
      let screenshotNote: string | undefined;
      if (screenshot) {
        try {
          const info = await repoInfo(target);
          if (info.isPublic && target.allowPublicScreenshots !== true) {
            screenshotNote = locale === "fr" ? "Capture non jointe (dépôt public)." : "Screenshot not attached (public repository).";
          } else {
            screenshotUrl = await upload(report, screenshot, target);
          }
        } catch (error) {
          screenshotNote =
            locale === "fr"
              ? `Capture non jointe : GitHub a refusé le fichier (${describe(error)}).`
              : `Screenshot not attached: GitHub rejected the file (${describe(error)}).`;
        }
      }

      const trusted = reporter?.verified === true;
      const labels = githubLabels(report.type, target);
      const assignees = (target.assignees ?? []).filter((login) => trusted || !AGENT_LOGINS.test(login));
      const issue = await call<GitHubIssue>("POST", `${repoPath(target)}/issues`, {
        title: ticketTitle(report, locale),
        body: renderMarkdown(report, { locale, reporter, screenshotUrl, screenshotNote }),
        ...(labels.length && { labels }),
        ...(assignees.length && { assignees }),
      });

      return { id: String(issue.number), key: `#${issue.number}`, ...(issue.html_url && { url: issue.html_url }) };
    },

    async getStatus(ref: TicketRef, target: GitHubTarget): Promise<TicketStatusInfo> {
      return githubStatus(await call<GitHubIssue>("GET", issuePath(ref, target)), target.toValidateLabel ?? DEFAULT_TO_VALIDATE);
    },

    async addComment({ ref, target, markdown }: CommentInput<GitHubTarget>): Promise<void> {
      await call("POST", `${issuePath(ref, target)}/comments`, { body: markdown });
    },

    async setStatus({ ref, target, status }: StatusChangeInput<GitHubTarget>): Promise<void> {
      if (status === "done") {
        await call("PATCH", issuePath(ref, target), { state: "closed", state_reason: "completed" });
        return;
      }
      await call("PATCH", issuePath(ref, target), { state: "open", state_reason: "reopened" });
      const label = target.toValidateLabel ?? DEFAULT_TO_VALIDATE;
      try {
        await call("DELETE", `${issuePath(ref, target)}/labels/${encodeURIComponent(label)}`);
      } catch (error) {
        if (!(error instanceof GitHubError) || error.status !== 404) throw error; // label absent : rien à retirer
      }
    },
  };
}

/** Labels du type de retour : configuration du projet, sinon défaut. */
export function githubLabels(type: string, target: GitHubTarget): string[] {
  if (target.labels && Object.hasOwn(target.labels, type)) return target.labels[type]!;
  return Object.hasOwn(DEFAULT_GITHUB_LABELS, type) ? DEFAULT_GITHUB_LABELS[type]! : [];
}

/** Issue GitHub → statut normalisé. */
export function githubStatus(issue: GitHubIssue, toValidateLabel: string): TicketStatusInfo {
  if (issue.state === "closed") {
    if (issue.state_reason === "not_planned") return { status: "closed", label: "Not planned" };
    if (issue.state_reason === "duplicate") return { status: "closed", label: "Duplicate" };
    return { status: "done", label: "Closed" };
  }
  if (issue.state !== "open") return { status: "unknown", label: "" };
  const wanted = toValidateLabel.toLowerCase();
  const labels = (issue.labels ?? []).map((label) => (typeof label === "string" ? label : (label.name ?? "")).toLowerCase());
  if (labels.includes(wanted)) return { status: "to_validate", label: toValidateLabel.slice(0, 50) };
  const planning = issue.status?.name;
  if (planning === "In review") return { status: "to_validate", label: planning };
  if (planning === "In progress") return { status: "in_progress", label: planning };
  return { status: "open", label: planning ? planning.slice(0, 50) : "Open" };
}

function extension(type: Screenshot["type"]): string {
  return type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function describe(error: unknown): string {
  if (error instanceof GitHubError) return `HTTP ${error.status}`;
  return error instanceof Error ? error.message.slice(0, 120) : "erreur inconnue";
}
