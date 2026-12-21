import { renderMarkdown, ticketTitle } from "../markdown";
import type { Report } from "../schema";
import type {
  CommentInput,
  Locale,
  Provider,
  Screenshot,
  StatusChangeInput,
  TicketInput,
  TicketRef,
  TicketResult,
  TicketStatusInfo,
} from "../types";
import { ATTACHMENT_PREFIX, markdownToAdf, markdownToWiki } from "./jira-format";
import { trimTrailingSlashes } from "../http";

// =============================================================================
// Fournisseur Jira (Cloud : REST v3 + ADF ; Data Center / Server : REST v2 + wiki markup)
// =============================================================================
//
// 1. POST /rest/api/{3|2}/issue                         → issue (description ADF ou wiki)
// 2. POST /rest/api/{3|2}/issue/{key}/attachments       → capture en pièce jointe (X-Atlassian-Token: no-check)
//    En cas d'échec : PUT /rest/api/{3|2}/issue/{key} remplace la mention de la pièce jointe par une note.
// Statut : GET /issue/{key}?fields=status (statusCategory new / indeterminate / done) ;
// validation et réouverture : GET puis POST /issue/{key}/transitions ; commentaires : POST /issue/{key}/comment.
//
// Authentification : Basic email:jeton API (Cloud) si email est fourni, sinon Bearer (jeton d'accès
// personnel Data Center, ou jeton OAuth / compte de service).
// La capture est jointe après la création (l'API exige le ticket) : la description la mentionne par son
// nom (ADF) ou l'affiche en vignette (wiki). Description bornée (32 767 caractères côté Jira) : au-delà,
// console, requêtes et métadonnées sont réduites.

export type JiraDeployment = "cloud" | "datacenter";

export interface JiraOptions {
  /** URL du site, ex. https://acme.atlassian.net ou https://jira.acme.fr (chemin de contexte accepté). */
  baseUrl: string;
  /** Jeton API (Cloud, avec email) ou jeton d'accès personnel (Data Center). Uniquement côté serveur. */
  token: string;
  /** E-mail du compte (Cloud) : authentification Basic email:token. */
  email?: string;
  /** Défaut : "cloud" si email est fourni ou si le site est en .atlassian.net, sinon "datacenter". */
  deployment?: JiraDeployment;
  /** URL de l'interface web pour le lien du ticket, si différente de baseUrl (ex. passerelle api.atlassian.com). */
  webUrl?: string;
  /** En-têtes ajoutés à chaque appel. */
  headers?: Record<string, string>;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface JiraTarget {
  /** Clé du projet, ex. "APP". */
  projectKey: string;
  /** Type d'issue par type de retour. Défaut : "Bug" pour bug, "Task" sinon. */
  issueTypes?: Record<string, string>;
  /** Labels par type de retour (les espaces deviennent des tirets, Jira les refuse). */
  labels?: Record<string, string[]>;
  /** Priorité par gravité (noms Jira) pour un bug, ou false pour ne jamais la fixer. Défaut : DEFAULT_JIRA_PRIORITIES. */
  priorities?: Partial<Record<NonNullable<Report["severity"]>, string>> | false;
  /** Nom du statut qui signifie « corrigé, à revalider par le testeur » (ex. "In Review", "Resolved"). */
  toValidateStatus?: string;
  /** Nom de la transition (ou du statut d'arrivée) à utiliser ; sinon choisie par catégorie de statut. */
  transitions?: { done?: string; reopened?: string };
}

export const DEFAULT_JIRA_PRIORITIES: Record<NonNullable<Report["severity"]>, string> = {
  blocking: "Highest",
  major: "High",
  minor: "Low",
};

const MAX_DESCRIPTION = 32_000;

export class JiraError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Erreurs par champ renvoyées par Jira (ex. { priority: "Field 'priority' cannot be set…" }). */
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
    this.name = "JiraError";
  }
}

export interface JiraStatus {
  name?: string;
  statusCategory?: { key?: string; id?: number };
}

export interface JiraTransition {
  id: string;
  name?: string;
  to?: JiraStatus;
}

export function jira(options: JiraOptions): Provider<JiraTarget> {
  const doFetch = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const site = trimTrailingSlashes(options.baseUrl);
  const deployment = options.deployment ?? (options.email || isCloudHost(site) ? "cloud" : "datacenter");
  const cloud = deployment === "cloud";
  const api = `${site}/rest/api/${cloud ? 3 : 2}`;
  const authorization = options.email ? `Basic ${base64(`${options.email}:${options.token}`)}` : `Bearer ${options.token}`;

  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { ...options.headers, Accept: "application/json", Authorization: authorization };
    const isForm = body instanceof FormData;
    if (isForm) headers["X-Atlassian-Token"] = "no-check";
    else if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await doFetch(`${api}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      redirect: "manual", // une redirection = page de connexion (SSO) : l'authentification a échoué
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      let fields: Record<string, string> = {};
      let detail = raw.replace(/\s+/g, " ").slice(0, 300);
      try {
        const parsed = JSON.parse(raw) as { errorMessages?: string[]; errors?: Record<string, string> };
        fields = parsed.errors && typeof parsed.errors === "object" ? parsed.errors : {};
        detail = [...(parsed.errorMessages ?? []), ...Object.entries(fields).map(([k, v]) => `${k}: ${v}`)].join(" ; ").slice(0, 300) || detail;
      } catch {
        // corps non JSON : texte brut
      }
      throw new JiraError(`Jira ${method} ${path} → ${res.status} ${detail}`.trim(), res.status, fields);
    }
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new JiraError(`Jira ${method} ${path} → réponse illisible`, res.status);
    }
  }

  const issuePath = (ref: TicketRef) => `/issue/${encodeURIComponent(ref.id)}`;

  async function getStatus(ref: TicketRef, target: JiraTarget): Promise<TicketStatusInfo> {
    const issue = await call<{ fields?: { status?: JiraStatus } }>("GET", `${issuePath(ref)}?fields=status`);
    return jiraStatus(issue.fields?.status, target.toValidateStatus);
  }

  /** Description au format du déploiement, réduite si elle dépasse la limite de Jira. */
  function description(report: Report, render: (report: Report) => string, locale: Locale): unknown {
    let value: unknown;
    for (const variant of shrink(report)) {
      const markdown = render(variant);
      value = cloud ? markdownToAdf(markdown, { locale }) : markdownToWiki(markdown, { locale });
      if ((cloud ? JSON.stringify(value) : (value as string)).length <= MAX_DESCRIPTION) break;
    }
    return value;
  }

  async function createIssue(fields: Record<string, unknown>): Promise<{ id: string; key: string }> {
    // Un champ absent de l'écran de création (priorité, labels) ou un type d'issue inconnu du projet
    // ne doit pas faire perdre le retour : on retente sans, au plus deux fois.
    for (let attempt = 0; ; attempt++) {
      try {
        return await call<{ id: string; key: string }>("POST", "/issue", { fields });
      } catch (error) {
        if (!(error instanceof JiraError) || error.status !== 400 || attempt >= 2) throw error;
        let changed = false;
        for (const name of ["priority", "labels"]) {
          if (Object.hasOwn(error.fields, name) && Object.hasOwn(fields, name)) {
            delete fields[name];
            changed = true;
          }
        }
        const type = (fields.issuetype as { name: string }).name;
        if (Object.hasOwn(error.fields, "issuetype") && type !== "Task") {
          fields.issuetype = { name: "Task" };
          changed = true;
        }
        if (!changed) throw error;
      }
    }
  }

  return {
    name: "jira",

    async createTicket({ report, screenshot, reporter, target, locale }: TicketInput<JiraTarget>): Promise<TicketResult> {
      const filename = screenshot ? `snapticket-${report.id}.${extension(screenshot.type)}` : undefined;
      // Sans note : la capture est annoncée comme pièce jointe (image "attachment:", cf. jira-format).
      const render = (screenshotNote?: string) => (variant: Report) =>
        renderMarkdown(variant, {
          locale,
          reporter,
          screenshotUrl: !screenshotNote && filename ? `${ATTACHMENT_PREFIX}${filename}` : undefined,
          screenshotNote,
        });

      const labels = jiraLabels(report.type, target);
      const priority = jiraPriority(report, target);
      const issue = await createIssue({
        project: { key: target.projectKey },
        issuetype: { name: jiraIssueType(report.type, target) },
        summary: ticketTitle(report, locale),
        description: description(report, render(), locale),
        ...(labels.length && { labels }),
        ...(priority && { priority: { name: priority } }),
      });

      if (screenshot && filename) {
        try {
          await attach(issue.key, screenshot, filename);
        } catch (error) {
          const note =
            locale === "fr"
              ? `Capture non jointe : Jira a refusé le fichier (${describe(error)}).`
              : `Screenshot not attached: Jira rejected the file (${describe(error)}).`;
          // Meilleur effort : la description ne doit pas annoncer une pièce jointe absente.
          await call("PUT", `/issue/${encodeURIComponent(issue.key)}`, {
            fields: { description: description(report, render(note), locale) },
          }).catch(() => undefined);
        }
      }

      const web = trimTrailingSlashes(options.webUrl ?? site);
      return { id: issue.id, key: issue.key, url: `${web}/browse/${encodeURIComponent(issue.key)}` };
    },

    getStatus,

    async addComment({ ref, markdown, locale }: CommentInput<JiraTarget>): Promise<void> {
      const body = cloud ? markdownToAdf(markdown, { locale }) : markdownToWiki(markdown, { locale });
      await call("POST", `${issuePath(ref)}/comment`, { body });
    },

    async setStatus({ ref, target, status }: StatusChangeInput<JiraTarget>): Promise<void> {
      const { transitions = [] } = await call<{ transitions?: JiraTransition[] }>("GET", `${issuePath(ref)}/transitions`);
      const transition = pickTransition(transitions, status, target);
      if (!transition) {
        // Déjà dans l'état voulu (ex. validé deux fois) : rien à faire. Sinon, le workflow ne le permet pas.
        const current = await getStatus(ref, target);
        const reached = status === "done" ? current.status === "done" : current.status === "open" || current.status === "in_progress";
        if (reached) return;
        throw new JiraError(
          `Jira : aucune transition disponible vers ${status === "done" ? "« terminé »" : "« à faire »"} depuis « ${current.label} »`,
          409,
        );
      }
      await call("POST", `${issuePath(ref)}/transitions`, { transition: { id: transition.id } });
    },
  };

  async function attach(key: string, screenshot: Screenshot, filename: string): Promise<void> {
    const form = new FormData();
    const bytes = new Uint8Array(screenshot.data); // copie : Blob attend un ArrayBuffer non partagé
    form.append("file", new Blob([bytes], { type: screenshot.type }), filename);
    await call("POST", `/issue/${encodeURIComponent(key)}/attachments`, form);
  }
}

/** Catégorie de statut Jira (clé, ou identifiant : 2 = new, 4 = indeterminate, 3 = done). */
function category(status: JiraStatus | undefined): "new" | "indeterminate" | "done" | undefined {
  const key = status?.statusCategory?.key;
  if (key === "new" || key === "indeterminate" || key === "done") return key;
  const id = status?.statusCategory?.id;
  return id === 2 ? "new" : id === 4 ? "indeterminate" : id === 3 ? "done" : undefined;
}

const same = (a: string | undefined, b: string | undefined) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/** Statut Jira → statut normalisé. Le statut « à revalider » est reconnu par son nom, quelle que soit sa catégorie. */
export function jiraStatus(status: JiraStatus | undefined, toValidateStatus?: string): TicketStatusInfo {
  const label = (status?.name ?? "").slice(0, 50);
  if (same(status?.name, toValidateStatus)) return { status: "to_validate", label };
  switch (category(status)) {
    case "new":
      return { status: "open", label };
    case "indeterminate":
      return { status: "in_progress", label };
    case "done":
      return { status: "done", label };
    default:
      return { status: "unknown", label };
  }
}

/**
 * Transition à appliquer : celle nommée dans la configuration (nom de transition ou de statut d'arrivée),
 * sinon la première vers la catégorie done (validation) ou new (réouverture, à défaut indeterminate),
 * en évitant le statut « à revalider ».
 */
export function pickTransition(transitions: JiraTransition[], status: "done" | "reopened", target: JiraTarget): JiraTransition | undefined {
  const wanted = status === "done" ? target.transitions?.done : target.transitions?.reopened;
  if (wanted) return transitions.find((t) => same(t.name, wanted) || same(t.to?.name, wanted));
  const usable = transitions.filter((t) => !same(t.to?.name, target.toValidateStatus));
  if (status === "done") return usable.find((t) => category(t.to) === "done");
  return usable.find((t) => category(t.to) === "new") ?? usable.find((t) => category(t.to) === "indeterminate");
}

export function jiraIssueType(type: string, target: JiraTarget): string {
  if (target.issueTypes && Object.hasOwn(target.issueTypes, type)) return target.issueTypes[type]!;
  return type === "bug" ? "Bug" : "Task";
}

export function jiraLabels(type: string, target: JiraTarget): string[] {
  const labels = target.labels && Object.hasOwn(target.labels, type) ? target.labels[type]! : [];
  return labels.map((label) => label.trim().replace(/\s+/g, "-").slice(0, 255)).filter(Boolean);
}

/** Priorité d'un bug selon sa gravité (comme le routage Multica). */
export function jiraPriority(report: Report, target: JiraTarget): string | undefined {
  if (target.priorities === false || report.type !== "bug" || !report.severity) return undefined;
  return target.priorities?.[report.severity] ?? DEFAULT_JIRA_PRIORITIES[report.severity];
}

/** Variantes de plus en plus courtes du rapport, pour tenir dans la limite de Jira. */
function shrink(report: Report): Report[] {
  return [
    report,
    { ...report, console: report.console?.slice(-5), network: report.network?.slice(-10), metadata: undefined },
    { ...report, console: undefined, network: undefined, metadata: undefined, description: report.description?.slice(0, 2000) },
  ];
}

function isCloudHost(site: string): boolean {
  try {
    const host = new URL(site).hostname;
    return host.endsWith(".atlassian.net") || host === "api.atlassian.com";
  } catch {
    return false;
  }
}

function extension(type: Screenshot["type"]): string {
  return type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
}

function base64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function describe(error: unknown): string {
  if (error instanceof JiraError) return `HTTP ${error.status}`;
  return error instanceof Error ? error.message.slice(0, 120) : "erreur inconnue";
}
