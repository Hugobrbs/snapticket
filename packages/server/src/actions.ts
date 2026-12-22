import { z } from "zod";
import { mergeTargets } from "./app-target";
import { renderComment, reportTitle } from "./markdown";
import {
  CommentRequestSchema,
  ReopenRequestSchema,
  SimilarRequestSchema,
  ValidateRequestSchema,
  type Report,
} from "./schema";
import type { TicketRecord, TicketStore } from "./store";
import type { Identity, Locale, ProjectConfig, Provider, TicketResult, TicketStatus, TicketStatusInfo } from "./types";

// =============================================================================
// Actions du widget sur les tickets existants (?action=…)
// =============================================================================
//
//   similar  POST  « Déjà signalé ? » : tickets proches encore ouverts (3 au plus)
//   comment  POST  « C'est le même » : commentaire sur un ticket connu du store
//   mine     GET   « Mes retours » : tickets créés avec la clé du testeur (20 au plus)
//   validate POST  le testeur valide la correction (ticket → done)
//   reopen   POST  « Toujours KO » (ticket → à faire)
//
// Le handler contrôle projet, origine, débit, clé et taille avant d'appeler ces fonctions ; elles ne
// connaissent pas HTTP et renvoient { status, body }. Un ticket d'un autre projet, ou d'un autre testeur
// pour validate et reopen, répond 404 comme un ticket inconnu : l'existence d'un ticket ne fuit pas.

export type ActionName = "similar" | "comment" | "mine" | "validate" | "reopen";

const ACTION_NAMES: ReadonlySet<string> = new Set<ActionName>(["similar", "comment", "mine", "validate", "reopen"]);

export function isAction(name: string): name is ActionName {
  return ACTION_NAMES.has(name);
}

/** Méthode attendue : mine se lit en GET, les autres envoient un corps JSON. */
export function actionMethod(name: ActionName): "GET" | "POST" {
  return name === "mine" ? "GET" : "POST";
}

/** Actions qui exigent la clé du testeur (X-Snapticket-Key). */
export function actionNeedsKey(name: ActionName): boolean {
  return name === "mine" || name === "validate" || name === "reopen";
}

/** Le fournisseur sait-il faire ce que l'action demande ? Sinon : 501. */
export function providerSupports<TTarget>(provider: Provider<TTarget>, name: ActionName): boolean {
  if (name === "comment") return typeof provider.addComment === "function";
  if (name === "validate" || name === "reopen") return typeof provider.setStatus === "function";
  return true; // sans getStatus, le statut vaut "unknown"
}

export interface SimilarTicket {
  id: string;
  key?: string;
  url?: string;
  title: string;
  status: TicketStatus;
  createdAt: string;
}

export interface MyTicket {
  id: string;
  key?: string;
  url?: string;
  title: string;
  type: string;
  status: TicketStatus;
  statusLabel: string;
  createdAt: string;
}

export interface ActionResult {
  status: number;
  body: unknown;
}

export interface ActionContext<TTarget> {
  provider: Provider<TTarget>;
  store: TicketStore;
  statuses: StatusCache<TTarget>;
  locale: Locale;
  onError: (error: unknown, context: { project?: string; reportId?: string; ticketId?: string; action?: string }) => void;
}

export interface ActionInput<TTarget> {
  /** Clé du projet annoncé (?project=), déjà contrôlé. */
  project: string;
  config: ProjectConfig<TTarget>;
  /** SHA-256 de X-Snapticket-Key (format déjà vérifié). */
  reporterKey?: string;
  /** Identité vérifiée par le serveur (identify). */
  identity?: Identity;
}

const MAX_SIMILAR = 3;
const SIMILAR_THRESHOLD = 0.5;
/** Tickets récents examinés pour les doublons, et statuts demandés au fournisseur au plus. */
const SIMILAR_SCAN = 1000;
const SIMILAR_STATUS_CHECKS = 10;
const MAX_MINE = 20;

const STATUS_LABELS: Record<Locale, Record<TicketStatus, string>> = {
  fr: { open: "À faire", in_progress: "En cours", to_validate: "À valider", done: "Terminé", closed: "Fermé", unknown: "Inconnu" },
  en: { open: "To do", in_progress: "In progress", to_validate: "To validate", done: "Done", closed: "Closed", unknown: "Unknown" },
};

/** Erreur du fournisseur (502), distinguée d'une panne du store ou d'un bug (500). */
class UpstreamError extends Error {
  constructor(readonly original: unknown) {
    super("Upstream error");
  }
}

async function upstream<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw new UpstreamError(error);
  }
}

/** Exécute une action ; ne lève jamais : toute erreur devient une réponse (et passe par onError). */
export async function runAction<TTarget>(
  ctx: ActionContext<TTarget>,
  name: ActionName,
  input: ActionInput<TTarget>,
  body: unknown,
): Promise<ActionResult> {
  try {
    switch (name) {
      case "similar": {
        const parsed = SimilarRequestSchema.safeParse(body);
        return parsed.success ? await similar(ctx, input, parsed.data) : invalid(parsed.error);
      }
      case "comment": {
        const parsed = CommentRequestSchema.safeParse(body);
        return parsed.success ? await comment(ctx, input, parsed.data) : invalid(parsed.error);
      }
      case "mine":
        return await mine(ctx, input);
      case "validate": {
        const parsed = ValidateRequestSchema.safeParse(body);
        return parsed.success ? await changeStatus(ctx, input, parsed.data.ticketId, "done") : invalid(parsed.error);
      }
      case "reopen": {
        const parsed = ReopenRequestSchema.safeParse(body);
        return parsed.success
          ? await changeStatus(ctx, input, parsed.data.ticketId, "reopened", parsed.data.message)
          : invalid(parsed.error);
      }
    }
  } catch (error) {
    const isUpstream = error instanceof UpstreamError;
    ctx.onError(isUpstream ? error.original : error, { project: input.project, action: name });
    return isUpstream
      ? { status: 502, body: { error: "The ticketing service rejected the request" } }
      : { status: 500, body: { error: "Internal error" } };
  }
}

function invalid(error: z.ZodError): ActionResult {
  return { status: 400, body: { error: "Invalid request", details: z.flattenError(error).fieldErrors } };
}

const notFound: ActionResult = { status: 404, body: { error: "Ticket not found" } };

// -----------------------------------------------------------------------------
// similar
// -----------------------------------------------------------------------------

async function similar<TTarget>(
  ctx: ActionContext<TTarget>,
  input: ActionInput<TTarget>,
  query: z.infer<typeof SimilarRequestSchema>,
): Promise<ActionResult> {
  const probe = {
    page: pageKey(query.page.url),
    words: titleWords(query.title ?? ""),
    selector: query.selector,
    source: query.source,
  };
  // Tous types confondus : ce que l'un signale comme un bug, un autre l'écrit comme une amélioration.
  const candidates = (await ctx.store.recent(input.project, SIMILAR_SCAN))
    .map((record) => ({ record, score: similarity(record, probe) }))
    .filter((c) => c.score >= SIMILAR_THRESHOLD - 1e-9)
    .sort((a, b) => b.score - a.score || b.record.createdAt.localeCompare(a.record.createdAt))
    .slice(0, SIMILAR_STATUS_CHECKS);

  // Un ticket terminé ou abandonné n'est plus un doublon : on signale à nouveau.
  const infos = await Promise.all(candidates.map((c) => ctx.statuses.get(input.project, c.record.ticket, targetOf(c.record, input.config))));
  const matches: SimilarTicket[] = [];
  candidates.forEach(({ record }, i) => {
    const status = infos[i]!.status;
    if (status === "done" || status === "closed" || matches.length >= MAX_SIMILAR) return;
    matches.push({ ...ticketFields(record.ticket), title: record.title, status, createdAt: record.createdAt });
  });
  return { status: 200, body: { matches } };
}

/**
 * Score de ressemblance : même page (0,5) + même sélecteur ou même fichier source (0,3)
 * + indice de Jaccard des mots du titre de 3 lettres ou plus (0,2 × j).
 */
export function similarity(
  record: Pick<TicketRecord, "page" | "selector" | "source" | "title">,
  probe: { page: string; words: Set<string>; selector?: string; source?: string },
): number {
  let score = 0;
  if (record.page === probe.page) score += 0.5;
  if ((probe.selector && record.selector === probe.selector) || (probe.source && record.source === probe.source)) score += 0.3;
  score += 0.2 * jaccard(titleWords(record.title), probe.words);
  return score;
}

/** Mots du titre, sans accents ni casse, de 3 lettres ou plus. */
export function titleWords(title: string): Set<string> {
  const words = title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => [...word].length >= 3);
  return new Set(words);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let common = 0;
  for (const word of a) if (b.has(word)) common++;
  return common / (a.size + b.size - common);
}

/**
 * Page d'un ticket pour la comparaison : origine + chemin, sans query ni fragment.
 * Exception : une route dans le fragment (« #/factures », « #!/factures », routeurs par hash),
 * sans quoi toutes les pages d'une telle application seraient « la même page ».
 */
export function pageKey(url: string): string {
  try {
    const u = new URL(url);
    const route = /^#!?\//.test(u.hash) ? u.hash.split("?")[0]! : "";
    return `${u.protocol}//${u.host}${u.pathname}${route}`;
  } catch {
    return url;
  }
}

// -----------------------------------------------------------------------------
// comment
// -----------------------------------------------------------------------------

async function comment<TTarget>(
  ctx: ActionContext<TTarget>,
  input: ActionInput<TTarget>,
  request: z.infer<typeof CommentRequestSchema>,
): Promise<ActionResult> {
  const record = await ctx.store.get(input.project, request.ticketId);
  if (!record) return notFound;
  const markdown = renderComment("duplicate", {
    locale: ctx.locale,
    message: request.message,
    reporter: input.identity,
    context: request.context,
  });
  await upstream(() =>
    ctx.provider.addComment!({
      ref: record.ticket,
      target: targetOf(record, input.config),
      markdown,
      trusted: input.identity?.verified === true,
      locale: ctx.locale,
    }),
  );
  return { status: 201, body: { ok: true, ...(record.ticket.url && { url: record.ticket.url }) } };
}

// -----------------------------------------------------------------------------
// mine
// -----------------------------------------------------------------------------

async function mine<TTarget>(ctx: ActionContext<TTarget>, input: ActionInput<TTarget>): Promise<ActionResult> {
  const records = await ctx.store.byReporter(input.project, reporterMatch(input), MAX_MINE);
  const infos = await Promise.all(records.map((r) => ctx.statuses.get(input.project, r.ticket, targetOf(r, input.config))));
  const tickets: MyTicket[] = records.map((record, i) => {
    const info = infos[i]!;
    return {
      ...ticketFields(record.ticket),
      title: record.title,
      type: record.type,
      status: info.status,
      statusLabel: info.label || STATUS_LABELS[ctx.locale][info.status],
      createdAt: record.createdAt,
    };
  });
  return { status: 200, body: { tickets } };
}

/** Clé du testeur, et e-mail vérifié s'il y en a un (le même testeur sur un autre navigateur). */
function reporterMatch(input: ActionInput<unknown>): { key?: string; email?: string } {
  const email = input.identity?.verified ? input.identity.email?.trim().toLowerCase() : undefined;
  return { ...(input.reporterKey && { key: input.reporterKey }), ...(email && { email }) };
}

function owns(record: TicketRecord, input: ActionInput<unknown>): boolean {
  const match = reporterMatch(input);
  return (!!match.key && record.reporterKey === match.key) || (!!match.email && record.reporterEmail === match.email);
}

// -----------------------------------------------------------------------------
// validate / reopen
// -----------------------------------------------------------------------------

/**
 * Statuts depuis lesquels le testeur peut agir. unknown : l'outil ne dit rien, on le laisse trancher.
 * Un ticket abandonné (closed) n'est pas rouvert : c'est une décision de l'équipe, pas du testeur.
 */
const VALIDATE_FROM: ReadonlySet<TicketStatus> = new Set(["to_validate", "unknown"]);
const REOPEN_FROM: ReadonlySet<TicketStatus> = new Set(["to_validate", "done", "unknown"]);

async function changeStatus<TTarget>(
  ctx: ActionContext<TTarget>,
  input: ActionInput<TTarget>,
  ticketId: string,
  change: "done" | "reopened",
  message?: string,
): Promise<ActionResult> {
  const record = await ctx.store.get(input.project, ticketId);
  if (!record || !owns(record, input)) return notFound;

  // Statut frais (pas le cache) : on ne clôt pas un ticket en cours, on ne relance pas un ticket déjà à faire.
  const target = targetOf(record, input.config);
  const current = await ctx.statuses.refresh(input.project, record.ticket, target);
  if (change === "done" && current.status === "done") return { status: 200, body: { status: "done" } };
  if (!(change === "done" ? VALIDATE_FROM : REOPEN_FROM).has(current.status)) {
    return { status: 409, body: { error: "Ticket status does not allow this change", status: current.status } };
  }

  const trusted = input.identity?.verified === true;
  // Le commentaire d'abord : si la réouverture relance un agent, il doit déjà lire le message du testeur.
  if (ctx.provider.addComment) {
    const markdown = renderComment(change === "done" ? "validate" : "reopen", {
      locale: ctx.locale,
      message,
      reporter: input.identity,
    });
    await upstream(() => ctx.provider.addComment!({ ref: record.ticket, target, markdown, trusted, locale: ctx.locale }));
  }
  await upstream(() => ctx.provider.setStatus!({ ref: record.ticket, target, status: change, trusted }));
  ctx.statuses.forget(input.project, record.ticket.id);
  return { status: 200, body: { status: change === "done" ? "done" : "open" } };
}

// -----------------------------------------------------------------------------
// Création : enregistrement du ticket
// -----------------------------------------------------------------------------

/**
 * Cible d'un ticket pour les actions : celle du projet aujourd'hui, précisée par ce que l'app avait choisi à
 * la création (projet Multica, statut de réouverture, label « à valider »…). Le ticket ne garde que la part
 * de l'app : ce que le serveur seul décide (allowUnverifiedAgent, dépôt…) suit sa config actuelle, et un
 * durcissement s'applique donc aussi aux tickets déjà créés.
 */
export function targetOf<TTarget>(record: Pick<TicketRecord, "appTarget">, config: ProjectConfig<TTarget>): TTarget {
  return record.appTarget ? mergeTargets(config.target, record.appTarget) : config.target;
}

/** Enregistrement gardé après une création réussie : rien de la description, de la console ni de la capture. */
export function ticketRecord(
  report: Report,
  ticket: TicketResult,
  reporter: { key?: string; identity?: Identity | null },
  appTarget?: object,
  locale: Locale = "en",
): TicketRecord {
  const email = reporter.identity?.verified ? reporter.identity.email?.trim().toLowerCase() : undefined;
  // Élément de la capture 1 : captures[0] fait foi quand le widget envoie des captures (voir schema.ts).
  const element = report.captures ? report.captures[0]?.element : report.selection?.element;
  return {
    project: report.project,
    reportId: report.id,
    ticket: ticketFields(ticket),
    // Titre du ticket sans son type : un retour dicté sans titre garde un titre lisible dans « Mes retours ».
    title: reportTitle(report, locale),
    type: report.type,
    page: pageKey(report.page.url),
    ...(element?.selector && { selector: element.selector }),
    ...(element?.source && { source: element.source }),
    ...(reporter.key && { reporterKey: reporter.key }),
    ...(email && { reporterEmail: email }),
    verified: reporter.identity?.verified === true,
    ...(appTarget && Object.keys(appTarget).length > 0 && { appTarget: { ...appTarget } }),
    createdAt: new Date().toISOString(),
  };
}

function ticketFields(ticket: TicketResult): TicketResult {
  return { id: ticket.id, ...(ticket.key && { key: ticket.key }), ...(ticket.url && { url: ticket.url }) };
}

// -----------------------------------------------------------------------------
// Clé du testeur
// -----------------------------------------------------------------------------

/** 32 octets aléatoires en base64url, sans remplissage : 43 caractères. */
export const REPORTER_KEY = /^[A-Za-z0-9_-]{43}$/;

/** SHA-256 en base64url : le serveur ne garde jamais la clé elle-même. WebCrypto : Node, Workers, Deno, Bun. */
export async function hashReporterKey(key: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  let binary = "";
  for (const byte of digest) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

// -----------------------------------------------------------------------------
// Cache des statuts
// -----------------------------------------------------------------------------

const STATUSES: ReadonlySet<string> = new Set<TicketStatus>(["open", "in_progress", "to_validate", "done", "closed", "unknown"]);

export interface StatusCache<TTarget> {
  /** Statut en cache (60 s par défaut), sinon demandé au fournisseur. Ne lève jamais : "unknown" en cas d'échec. */
  get(project: string, ticket: TicketResult, target: TTarget): Promise<TicketStatusInfo>;
  /** Statut frais, remis en cache. */
  refresh(project: string, ticket: TicketResult, target: TTarget): Promise<TicketStatusInfo>;
  forget(project: string, ticketId: string): void;
}

export function createStatusCache<TTarget>(
  provider: Provider<TTarget>,
  onError: ActionContext<TTarget>["onError"],
  ttlMs = 60_000,
  max = 5000,
): StatusCache<TTarget> {
  const entries = new Map<string, { at: number; info: Promise<TicketStatusInfo> }>();
  const id = (project: string, ticketId: string) => `${project}\u0000${ticketId}`;

  async function fetchStatus(project: string, ticket: TicketResult, target: TTarget): Promise<TicketStatusInfo> {
    if (!provider.getStatus) return { status: "unknown", label: "" };
    try {
      const info = await provider.getStatus(ticket, target);
      // Le fournisseur peut être écrit par un tiers : statut hors liste → unknown, libellé borné.
      const status = info && STATUSES.has(info.status) ? info.status : "unknown";
      const label = typeof info?.label === "string" ? info.label.slice(0, 100) : "";
      return { status, label };
    } catch (error) {
      onError(error, { project, ticketId: ticket.id, action: "status" });
      return { status: "unknown", label: "" };
    }
  }

  function remember(key: string, info: Promise<TicketStatusInfo>) {
    entries.delete(key);
    entries.set(key, { at: Date.now(), info });
    for (const oldest of entries.keys()) {
      if (entries.size <= max) break;
      entries.delete(oldest);
    }
  }

  return {
    get(project, ticket, target) {
      const key = id(project, ticket.id);
      const entry = entries.get(key);
      if (entry && Date.now() - entry.at < ttlMs) return entry.info;
      const info = fetchStatus(project, ticket, target);
      remember(key, info); // une promesse : deux requêtes simultanées ne font qu'un appel
      return info;
    },
    refresh(project, ticket, target) {
      const info = fetchStatus(project, ticket, target);
      remember(id(project, ticket.id), info);
      return info;
    },
    forget(project, ticketId) {
      entries.delete(id(project, ticketId));
    },
  };
}
