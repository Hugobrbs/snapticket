import { renderMarkdown, ticketTitle } from "../markdown";
import type { Report } from "../schema";
import type { Provider, Screenshot, TicketInput, TicketResult } from "../types";

// =============================================================================
// Fournisseur Multica (https://github.com/multica-ai/multica)
// =============================================================================
//
// 1. POST /api/upload-file (multipart "file")  → pièce jointe (id, markdown_url)
// 2. GET  /api/labels?resource_type=issue      → ids des labels, par nom (mis en cache)
// 3. POST /api/issues                          → issue, avec attachment_ids et label_ids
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
   */
  allowUnverifiedAgent?: boolean;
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

  async function call<T>(method: string, path: string, body?: BodyInit, json = true): Promise<T> {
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
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      throw new MulticaError(`Multica ${method} ${path} → ${res.status} ${detail}`.trim(), res.status);
    }
    return (await res.json()) as T;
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

    async createTicket({ report, screenshot, reporter, target, locale }: TicketInput<MulticaTarget>): Promise<TicketResult> {
      const route = resolveRoute(report, target);

      // La capture d'abord : son URL doit figurer dans la description.
      let attachment: Attachment | null = null;
      let screenshotNote: string | undefined;
      if (screenshot) {
        try {
          attachment = await upload(screenshot);
        } catch (error) {
          screenshotNote =
            locale === "fr"
              ? `Capture non jointe : Multica a refusé le fichier (${describe(error)}).`
              : `Screenshot not attached: Multica rejected the file (${describe(error)}).`;
        }
      }

      // Un label manquant ou une API de labels indisponible ne doit pas bloquer le ticket.
      const labels = await labelIds(route.labels ?? []).catch(() => []);

      const trusted = reporter?.verified === true || target.allowUnverifiedAgent === true;
      const assign = route.assignAgent === true && !!target.agentId && trusted;
      const issue = await call<{ id: string; identifier?: string }>(
        "POST",
        "/api/issues",
        JSON.stringify({
          title: ticketTitle(report, locale),
          description: renderMarkdown(report, {
            locale,
            reporter,
            screenshotUrl: attachment?.markdown_url || attachment?.url,
            screenshotNote,
          }),
          status: route.status ?? "backlog",
          priority: route.priority ?? "medium",
          assignee_type: assign ? "agent" : null,
          assignee_id: assign ? target.agentId : null,
          project_id: target.projectId ?? null,
          ...(attachment && { attachment_ids: [attachment.id] }),
          ...(labels.length && { label_ids: labels }),
          ...(assign && route.runAgent === false && { suppress_run: true }),
        }),
      );

      return {
        id: issue.id,
        ...(issue.identifier && { key: issue.identifier }),
        ...(options.webUrl && {
          url: new URL(`/${encodeURIComponent(options.workspace)}/issues/${encodeURIComponent(issue.id)}`, options.webUrl).toString(),
        }),
      };
    },
  };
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
