import { z } from "zod";
import { appLabel, appLabels, byType } from "../app-target";
import { renderMarkdown, ticketTitle, type RenderedImage } from "../markdown";
import type { Report } from "../schema";
import { imagesOf } from "../types";
import { captureNumber, mergeLabels, rejected } from "./shared";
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
import { findSince, isReportId, mentionsReport } from "../find";
import { callSignal, trimTrailingSlashes } from "../http";

// =============================================================================
// Fournisseur GitHub Issues (REST, https://docs.github.com/en/rest)
// =============================================================================
//
// 1. GET  /repos/{o}/{r}                               → visibilité et branche par défaut (en cache)
// 2. GET  /repos/{o}/{r}/git/ref/heads/snapticket-assets → branche des captures ; absente :
//    GET  /repos/{o}/{r}/git/ref/heads/{défaut} puis POST /repos/{o}/{r}/git/refs
// 3. PUT  /repos/{o}/{r}/contents/screenshots/AAAA/MM/<id>[-N].<ext> (base64, branche snapticket-assets),
//    un fichier par capture, en série (409 : un second essai)
// 4. POST /repos/{o}/{r}/issues                        → issue avec lien vers chaque capture (?raw=true)
//
// GitHub n'a pas d'API de pièce jointe : la capture est commitée sur une branche dédiée. Dans un dépôt
// public, elle serait lisible par tous : elle n'est déposée que si allowPublicScreenshots vaut true.
// Jeton : fine-grained, droits Issues (lecture/écriture) et Contents (lecture/écriture) sur le dépôt.
//
// Statut : open, ou to_validate si l'issue porte le label toValidateLabel (ou le statut « In review »
// des statuts d'issue GitHub, en préversion) ; closed completed → done ; not_planned / duplicate → closed.
// Anti-doublon : GET /search/issues?q="<report.id>" repo:o/r is:issue in:body created:>=AAAA-MM-JJ
// (index de recherche différé : au mieux, voir findByReport).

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

/**
 * Ce qu'une app peut choisir (snapticket.config.json, champ target) : labels par type et label « à
 * valider ». Le dépôt, les personnes assignées (Copilot lance un agent) et allowPublicScreenshots restent
 * dans la config du serveur.
 */
const GitHubAppTarget = z.strictObject({
  labels: byType(appLabels).optional(),
  toValidateLabel: appLabel.optional(),
});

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

/** Élément de GET /search/issues (issue ou pull request). */
interface GitHubSearchItem extends GitHubIssue {
  body?: string | null;
  repository_url?: string;
  pull_request?: unknown;
}

export function github(options: GitHubOptions): Provider<GitHubTarget> {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const base = trimTrailingSlashes(options.apiUrl ?? "https://api.github.com");
  const repos = new Map<string, RepoInfo>();

  async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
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
      signal: callSignal(timeoutMs, signal),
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

  /**
   * Dépose une image sur la branche des captures. Chemin : screenshots/AAAA/MM/<report.id>.<ext> pour la
   * capture 1 (comme avant), <report.id>-<N>.<ext> pour la capture N.
   */
  async function upload(report: Report, screenshot: Screenshot, capture: number, target: GitHubTarget, info: RepoInfo): Promise<string> {
    await ensureBranch(target, info);
    const date = /^(\d{4})-(\d{2})/.exec(report.createdAt) ?? /^(\d{4})-(\d{2})/.exec(new Date().toISOString())!;
    const path = `screenshots/${date[1]}/${date[2]}/${report.id}${capture > 1 ? `-${capture}` : ""}.${extension(screenshot.type)}`;
    const contentPath = `${repoPath(target)}/contents/${path}`;
    let file: { content?: { html_url?: string } } | undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        file = await call("PUT", contentPath, {
          message: `Snapticket : capture ${report.id}${capture > 1 ? ` (${capture})` : ""}`,
          content: toBase64(screenshot.data),
          branch: GITHUB_ASSETS_BRANCH,
        });
        break;
      } catch (error) {
        // 409 : la branche a avancé pendant l'appel (image d'un autre rapport déposée au même moment).
        // Un second essai repart de la nouvelle tête.
        if (error instanceof GitHubError && error.status === 409 && attempt === 0) continue;
        if (error instanceof GitHubError && error.status === 404) info.branchReady = false; // branche supprimée
        // 422 : fichier déjà présent (rapport renvoyé depuis la file hors ligne) → on réutilise.
        if (!(error instanceof GitHubError) || error.status !== 422) throw error;
        const existing = await call<{ html_url?: string }>("GET", `${contentPath}?ref=${GITHUB_ASSETS_BRANCH}`);
        file = { content: existing };
        break;
      }
    }
    const html =
      file?.content?.html_url ??
      `https://github.com/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}/blob/${GITHUB_ASSETS_BRANCH}/${path}`;
    return `${html.split("?")[0]}?raw=true`;
  }

  /**
   * Toutes les images, une à une : chaque dépôt est un commit sur la même branche, et GitHub demande
   * d'appeler l'API des contenus en série (des appels parallèles se marchent dessus : 409).
   * Dépôt public sans allowPublicScreenshots : aucune image déposée, une note pour chacune.
   */
  async function uploadAll(input: Pick<TicketInput<GitHubTarget>, "report" | "screenshots" | "screenshot" | "target" | "locale" | "onWarning">): Promise<RenderedImage[]> {
    const images = imagesOf(input);
    if (!images.length) return [];
    let info: RepoInfo;
    try {
      info = await repoInfo(input.target);
    } catch (error) {
      return images.map((image, i) => rejected(input, "GitHub", image, i, error, describe(error)));
    }
    if (info.isPublic && input.target.allowPublicScreenshots !== true) {
      const note = input.locale === "fr" ? "Capture non jointe (dépôt public)." : "Screenshot not attached (public repository).";
      return images.map(() => ({ note }));
    }
    const out: RenderedImage[] = [];
    for (const [i, image] of images.entries()) {
      try {
        out.push({ url: await upload(input.report, image, captureNumber(image, i), input.target, info) });
      } catch (error) {
        out.push(rejected(input, "GitHub", image, i, error, describe(error)));
      }
    }
    return out;
  }

  return {
    name: "github",

    parseAppTarget: (raw: unknown): Partial<GitHubTarget> => GitHubAppTarget.parse(raw),

    async createTicket(input: TicketInput<GitHubTarget>): Promise<TicketResult> {
      const { report, reporter, target, locale } = input;
      const screenshots = await uploadAll(input);

      const trusted = reporter?.verified === true;
      // GitHub crée les labels absents (ex. « dictée » ajouté par le serveur pour un rapport dicté).
      const labels = mergeLabels(githubLabels(report.type, target), input.labels);
      const assignees = (target.assignees ?? []).filter((login) => trusted || !AGENT_LOGINS.test(login));
      const issue = await call<GitHubIssue>("POST", `${repoPath(target)}/issues`, {
        title: ticketTitle(report, locale),
        body: renderMarkdown(report, { locale, reporter, screenshots, agentBrief: input.agentBrief }),
        ...(labels.length && { labels }),
        ...(assignees.length && { assignees }),
      });

      return { id: String(issue.number), key: `#${issue.number}`, ...(issue.html_url && { url: issue.html_url }) };
    },

    async getStatus(ref: TicketRef, target: GitHubTarget): Promise<TicketStatusInfo> {
      return githubStatus(await call<GitHubIssue>("GET", issuePath(ref, target)), target.toValidateLabel ?? DEFAULT_TO_VALIDATE);
    },

    async addComment({ ref, target, markdown, locale, attached }: CommentInput<GitHubTarget>): Promise<void> {
      const body = attached ? attached.compose(await uploadAll({ ...attached, target, locale })) : markdown;
      await call("POST", `${issuePath(ref, target)}/comments`, { body });
    },

    /**
     * Anti-doublon AU MIEUX : l'API de recherche lit un index alimenté en différé (quelques secondes,
     * parfois une minute ou plus) ; une issue toute récente peut ne pas encore y figurer. Le handler ne
     * cherche que pour un rapport qui ressemble à un renvoi (assez vieux : la file hors ligne du widget
     * attend au moins une minute), ce qui laisse en général le temps à l'index. Limite propre à la
     * recherche : 30 requêtes par minute et par jeton.
     */
    async findByReport({ reportId, target, since, signal }: FindByReportInput<GitHubTarget>): Promise<TicketResult | undefined> {
      if (!isReportId(reportId)) return undefined;
      const day = findSince(since).toISOString().slice(0, 10); // created:>= au jour près (UTC)
      const query = new URLSearchParams({
        q: `"${reportId}" repo:${target.owner}/${target.repo} is:issue in:body created:>=${day}`,
        sort: "created",
        order: "desc",
        per_page: "10",
      });
      const result = await call<{ items?: GitHubSearchItem[] }>("GET", `/search/issues?${query}`, undefined, signal);
      const repo = `/repos/${target.owner}/${target.repo}`.toLowerCase();
      const issue = (result?.items ?? []).find(
        (item) =>
          typeof item.number === "number" &&
          !item.pull_request &&
          (!item.repository_url || item.repository_url.toLowerCase().endsWith(repo)) &&
          mentionsReport(item.body, reportId),
      );
      return issue && { id: String(issue.number), key: `#${issue.number}`, ...(issue.html_url && { url: issue.html_url }) };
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
