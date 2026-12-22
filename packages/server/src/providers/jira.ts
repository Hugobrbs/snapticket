import { z } from "zod";
import { appLabels, appText, byType } from "../app-target";
import { renderMarkdown, ticketTitle, type RenderedImage } from "../markdown";
import type { Report } from "../schema";
import { imagesOf } from "../types";
import { captureNumber, mergeLabels, rejected } from "./shared";
import type {
  CommentInput,
  FindByReportInput,
  Locale,
  Provider,
  Screenshot,
  StatusChangeInput,
  TicketInput,
  TicketRef,
  TicketResult,
  TicketStatusInfo,
} from "../types";
import { ATTACHMENT_PREFIX, markdownToAdf, markdownToWiki, wikiEscape } from "./jira-format";
import { findSince, isReportId } from "../find";
import { callSignal, trimTrailingSlashes } from "../http";

// =============================================================================
// Fournisseur Jira (Cloud : REST v3 + ADF ; Data Center / Server : REST v2 + wiki markup)
// =============================================================================
//
// 1. POST /rest/api/{3|2}/issue                         → issue (description ADF ou wiki)
// 2. POST /rest/api/{3|2}/issue/{key}/attachments       → captures en pièces jointes, toutes dans une requête
//    (une part "file" par image, X-Atlassian-Token: no-check) ; 413 : une requête par image.
//    En cas d'échec : PUT /rest/api/{3|2}/issue/{key} remplace la mention de chaque pièce jointe absente par une note.
// Statut : GET /issue/{key}?fields=status (statusCategory new / indeterminate / done) ;
// validation et réouverture : GET puis POST /issue/{key}/transitions ; commentaires : POST /issue/{key}/comment.
// Anti-doublon : GET /rest/api/3/search/jql (Cloud) ou /rest/api/2/search (Data Center), JQL
// project = KEY AND description ~ <report.id> AND created >= -Nm (voir jiraFindQuery).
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

/** Nom Jira (type d'issue, priorité, statut) choisi par une app. */
const jiraName = appText(100);

/**
 * Ce qu'une app peut choisir (snapticket.config.json, champ target) : type d'issue et labels par type,
 * priorités par gravité, statut « à valider ». Le projet et les transitions restent au serveur.
 */
const JiraAppTarget = z.strictObject({
  issueTypes: byType(jiraName).optional(),
  labels: byType(appLabels).optional(),
  priorities: z
    .union([z.literal(false), z.strictObject({ blocking: jiraName.optional(), major: jiraName.optional(), minor: jiraName.optional() })])
    .optional(),
  toValidateStatus: jiraName.optional(),
});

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

  async function call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const headers: Record<string, string> = { ...options.headers, Accept: "application/json", Authorization: authorization };
    const isForm = body instanceof FormData;
    if (isForm) headers["X-Atlassian-Token"] = "no-check";
    else if (body !== undefined) headers["Content-Type"] = "application/json";
    const res = await doFetch(`${api}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
      redirect: "manual", // une redirection = page de connexion (SSO) : l'authentification a échoué
      signal: callSignal(timeoutMs, signal),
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

  function result(issue: { id: string; key: string }): TicketResult {
    const web = trimTrailingSlashes(options.webUrl ?? site);
    return { id: issue.id, key: issue.key, url: `${web}/browse/${encodeURIComponent(issue.key)}` };
  }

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

    parseAppTarget: (raw: unknown): Partial<JiraTarget> => JiraAppTarget.parse(raw),

    async createTicket(input: TicketInput<JiraTarget>): Promise<TicketResult> {
      const { report, reporter, target, locale } = input;
      const images = imagesOf(input);
      // snapticket-<id>.<ext> pour la capture 1 (comme avant), snapticket-<id>-<N>.<ext> pour la capture N.
      const names = attachmentNames(report, images);
      // Sans note : chaque image est annoncée comme pièce jointe (image "attachment:", cf. jira-format).
      const render = (notes: Array<RenderedImage | undefined> = []) => (variant: Report) =>
        renderMarkdown(variant, {
          locale,
          reporter,
          screenshots: names.map((name, i) => notes[i] ?? { url: `${ATTACHMENT_PREFIX}${name}` }),
          agentBrief: input.agentBrief,
        });

      // Jira accepte toute chaîne sans espace : le libellé ajouté par le serveur (dictée) suit la même règle.
      const labels = mergeLabels(jiraLabels(report.type, target), input.labels?.map((label) => label.trim().replace(/\s+/g, "-")));
      const priority = jiraPriority(report, target);
      const issue = await createIssue({
        project: { key: target.projectKey },
        issuetype: { name: jiraIssueType(report.type, target) },
        summary: ticketTitle(report, locale),
        description: description(report, render(), locale),
        ...(labels.length && { labels }),
        ...(priority && { priority: { name: priority } }),
      });

      if (images.length) {
        const errors = await attachAll(issue.key, images, names);
        if (errors.some(Boolean)) {
          const notes = errors.map((error, i) => (error ? rejected(input, "Jira", images[i]!, i, error, describe(error)) : undefined));
          // Meilleur effort : la description ne doit pas annoncer une pièce jointe absente.
          await call("PUT", `/issue/${encodeURIComponent(issue.key)}`, {
            fields: { description: description(report, render(notes), locale) },
          }).catch(() => undefined);
        }
      }

      return result(issue);
    },

    getStatus,

    /**
     * Cloud : GET /rest/api/3/search/jql (l'ancien /search est retiré), cohérence à terme : une issue créée
     * à l'instant peut manquer quelques secondes. Data Center : GET /rest/api/2/search (index Lucene local).
     * Les résultats sont vérifiés : identifiant exact en code dans la description (ADF ou wiki).
     */
    async findByReport({ reportId, target, since, signal }: FindByReportInput<JiraTarget>): Promise<TicketResult | undefined> {
      if (!isReportId(reportId)) return undefined;
      const minutes = Math.max(1, Math.ceil((Date.now() - findSince(since).getTime()) / 60_000));
      const query = new URLSearchParams({
        jql: jiraFindQuery(target.projectKey, reportId, minutes),
        fields: "description",
        maxResults: "10",
      });
      const found = await call<{ issues?: Array<{ id?: unknown; key?: unknown; fields?: { description?: unknown } }> }>(
        "GET",
        `${cloud ? "/search/jql" : "/search"}?${query}`,
        undefined,
        signal,
      );
      const issue = (found?.issues ?? []).find(
        (item) => typeof item.id === "string" && typeof item.key === "string" && jiraMentionsReport(item.fields?.description, reportId),
      );
      return issue && result({ id: issue.id as string, key: issue.key as string });
    },

    async addComment({ ref, markdown, locale, attached }: CommentInput<JiraTarget>): Promise<void> {
      let text = markdown;
      if (attached) {
        // Les images d'abord, sur le ticket : le commentaire les cite par leur nom, ou dit laquelle manque.
        const images = attached.screenshots;
        const names = attachmentNames(attached.report, images);
        const errors = images.length ? await attachAll(ref.id, images, names) : [];
        text = attached.compose(
          names.map((name, i) =>
            errors[i] ? rejected({ ...attached, locale }, "Jira", images[i]!, i, errors[i], describe(errors[i])) : { url: `${ATTACHMENT_PREFIX}${name}` },
          ),
        );
      }
      const body = cloud ? markdownToAdf(text, { locale }) : markdownToWiki(text, { locale });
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

  function attachmentNames(report: Report, images: Screenshot[]): string[] {
    return images.map((image, i) => {
      const n = captureNumber(image, i);
      return `snapticket-${report.id}${n > 1 ? `-${n}` : ""}.${extension(image.type)}`;
    });
  }

  async function attach(key: string, screenshots: Screenshot[], filenames: string[]): Promise<void> {
    const form = new FormData();
    for (const [i, screenshot] of screenshots.entries()) {
      const bytes = new Uint8Array(screenshot.data); // copie : Blob attend un ArrayBuffer non partagé
      form.append("file", new Blob([bytes], { type: screenshot.type }), filenames[i]!);
    }
    await call("POST", `/issue/${encodeURIComponent(key)}/attachments`, form);
  }

  /**
   * Toutes les images en une requête (l'API accepte plusieurs parts "file"). Si Jira la refuse pour sa
   * taille (413 : limite de requête d'un proxy, ou d'une pièce jointe), chaque image est retentée seule,
   * pour joindre celles qui passent. Une autre erreur (droits, ticket introuvable, délai) vaut pour toutes :
   * la retenter image par image n'y changerait rien et risquerait des doublons. Renvoie l'erreur de chaque
   * image (undefined : jointe).
   */
  async function attachAll(key: string, screenshots: Screenshot[], filenames: string[]): Promise<unknown[]> {
    try {
      await attach(key, screenshots, filenames);
      return screenshots.map(() => undefined);
    } catch (error) {
      if (!(error instanceof JiraError && error.status === 413 && screenshots.length > 1)) return screenshots.map(() => error);
    }
    const errors: unknown[] = [];
    for (const [i, screenshot] of screenshots.entries()) {
      errors.push(await attach(key, [screenshot], [filenames[i]!]).then(() => undefined, (error: unknown) => error));
    }
    return errors;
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

/** Chaîne JQL entre guillemets : « \ » et « " » échappés. */
export function jqlString(value: string): string {
  return `"${value.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
}

/**
 * JQL de findByReport. Deux formes de recherche, car l'identifiant n'est pas indexé pareil partout :
 * - phrase exacte « "<uuid>" » : Cloud (ADF, texte brut avec ses tirets) ;
 * - dernier groupe de l'UUID (12 caractères hexadécimaux, assez rare pour ne viser que lui) : Data Center,
 *   où la description wiki porte les tirets encodés (&#45;, cf. wikiEscape) et l'UUID n'y forme plus une phrase.
 * Le résultat est de toute façon vérifié (jiraMentionsReport).
 */
export function jiraFindQuery(projectKey: string, reportId: string, minutes: number): string {
  const phrase = jqlString(`"${reportId}"`);
  const tail = jqlString(reportId.slice(reportId.lastIndexOf("-") + 1));
  return `project = ${jqlString(projectKey)} AND (description ~ ${phrase} OR description ~ ${tail}) AND created >= -${minutes}m ORDER BY created DESC`;
}

/**
 * La description porte-t-elle l'identifiant en code, comme le pied de page ? ADF (Cloud) : nœud texte égal
 * à l'identifiant, marque code. Wiki (Data Center) : {{…}} avec l'échappement de markdownToWiki.
 */
export function jiraMentionsReport(description: unknown, reportId: string): boolean {
  if (typeof description === "string") {
    return description.includes(`{{${wikiEscape(reportId)}}}`) || description.includes(`{{${reportId}}}`);
  }
  const stack: unknown[] = [description];
  for (let visited = 0; stack.length && visited < 10_000; visited++) {
    const node = stack.pop() as { text?: unknown; marks?: unknown; content?: unknown } | null;
    if (!node || typeof node !== "object") continue;
    if (node.text === reportId && Array.isArray(node.marks) && node.marks.some((mark) => (mark as { type?: unknown })?.type === "code")) {
      return true;
    }
    if (Array.isArray(node.content)) stack.push(...node.content);
  }
  return false;
}

/**
 * Variantes de plus en plus courtes du rapport, pour tenir dans la limite de Jira. Les deux dernières
 * réduisent aussi dictée, captures et étapes : 10 000 caractères de dictée et 5 captures détaillées
 * dépassent la limite une fois en ADF (chaque lien y compte deux fois, en texte et en adresse). Les
 * repères « → Capture N » de la dictée et la géométrie des captures sont toujours gardés.
 */
function shrink(report: Report): Report[] {
  const light: Report = {
    ...report,
    console: undefined,
    network: undefined,
    metadata: undefined,
    description: report.description?.slice(0, 2000),
  };
  const short: Report = {
    ...light,
    steps: report.steps?.slice(-10),
    ...(report.dictation && { dictation: shortDictation(report.dictation, 3000) }),
    ...(report.captures && {
      captures: report.captures.map((capture) => ({
        ...capture,
        ...(capture.element && {
          element: { tag: capture.element.tag, selector: capture.element.selector.slice(0, 200), source: capture.element.source },
        }),
        title: undefined,
      })),
    }),
  };
  const bare: Report = {
    ...short,
    description: report.description?.slice(0, 1000),
    steps: report.steps?.slice(-5),
    ...(report.dictation && { dictation: shortDictation(report.dictation, 1500) }),
    ...(report.captures && {
      captures: report.captures.map((capture) => ({
        ...capture,
        caption: capture.caption?.slice(0, 100),
        url: shortUrl(capture.url),
        ...(capture.element && { element: { tag: capture.element.tag, selector: capture.element.selector.slice(0, 100) } }),
        title: undefined,
      })),
    }),
  };
  return [report, { ...report, console: report.console?.slice(-5), network: report.network?.slice(-10), metadata: undefined }, light, short, bare];
}

/** Adresse longue réduite à son origine et au début de son chemin, sans requête : reste un lien vers la page. */
function shortUrl(url: string): string {
  if (url.length <= 300) return url;
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname.slice(0, 200)}`;
  } catch {
    return url.slice(0, 300);
  }
}

/** Dictée bornée à max caractères de texte ; les segments vidés gardent leur repère de capture. */
function shortDictation(dictation: NonNullable<Report["dictation"]>, max: number): NonNullable<Report["dictation"]> {
  let budget = max;
  return {
    ...dictation,
    transcript: dictation.transcript.slice(0, max),
    ...(dictation.segments && {
      segments: dictation.segments.map((segment) => {
        const text = segment.text.slice(0, Math.max(0, budget));
        budget -= text.length;
        return { ...segment, text };
      }),
    }),
  };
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
