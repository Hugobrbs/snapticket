import { z } from "zod";
import { findSince, mentionsReport } from "../find";
import { renderMarkdown, reviewText, ticketTitle, type ReviewOutcome } from "../markdown";
import type { Report } from "../schema";
import { rankTickets } from "../search";
import { imagesOf, type Identity, type Provider, type ReviewProvider, type ReviewState, type ReviewTicket, type Screenshot, type TicketStatus, type TicketStatusInfo } from "../types";

// Fournisseur en mémoire : démo, développement local et tests. Aucun outil externe.

export interface StoredComment {
  markdown: string;
  /** Auteur vérifié : un vrai outil pourrait alors réveiller un agent. */
  trusted: boolean;
  createdAt: string;
  /** Images d'un retour ajouté au ticket. */
  screenshots?: Screenshot[];
  /** Cahier de recette : auteur affiché. Absent : écrit depuis le widget. */
  author?: "agent" | "team";
  name?: string;
}

export interface StoredTicket {
  id: string;
  key: string;
  title: string;
  markdown: string;
  report: Report;
  /** Première image (screenshots[0]), gardée pour les outils qui ne lisent qu'elle. */
  screenshot?: Screenshot;
  /** Toutes les images, dans l'ordre des captures qui en ont une. Servies sur /tickets/:id/screenshot[/N]. */
  screenshots?: Screenshot[];
  /** Libellés ajoutés par le serveur (ex. « dictée »). */
  labels?: string[];
  /** Cible effective reçue : celle du projet, précisée par l'app (report.target) s'il l'autorise. */
  target?: unknown;
  reporter?: Identity;
  /** Statut normalisé ; modifiable à la main pour la démo (ex. "to_validate" pour tester « Valider »). */
  status: TicketStatus;
  comments: StoredComment[];
  createdAt: string;
  /** Verdict du testeur dans le cahier de recette. */
  review?: { outcome: ReviewOutcome; at: string; by?: string; request?: string; bug?: boolean };
}

export interface MemoryProviderOptions {
  /** URL publique du serveur : sert à construire les liens vers les tickets et les captures. */
  baseUrl?: string;
  /** Préfixe des identifiants lisibles. Défaut : SNAP. */
  prefix?: string;
  /** Nombre de tickets gardés (les plus anciens sont oubliés, mémoire bornée). Défaut : 200. */
  limit?: number;
  /** Commentaires gardés par ticket (les plus anciens sont oubliés). Défaut : 50. */
  commentLimit?: number;
  onTicket?: (ticket: StoredTicket) => void;
}

export function memoryProvider(options: MemoryProviderOptions = {}): Provider<unknown> & { tickets: StoredTicket[] } {
  const tickets: StoredTicket[] = [];
  const prefix = options.prefix ?? "SNAP";
  const limit = options.limit ?? 200;
  const commentLimit = options.commentLimit ?? 50;
  let counter = 0;

  const find = (id: string) => tickets.find((ticket) => ticket.id === id);
  const base = options.baseUrl?.replace(/\/$/, "");
  const result = (ticket: StoredTicket) => ({ id: ticket.id, key: ticket.key, ...(base && { url: `${base}/tickets/${ticket.id}` }) });

  // Cahier de recette : la « colonne » est l'ensemble des tickets to_validate, si la cible a un champ review.
  const inReview = (ticket: StoredTicket | undefined): ticket is StoredTicket =>
    !!ticket && (ticket.status === "to_validate" || ticket.review !== undefined);
  const gone = (id: string) => Object.assign(new Error(`Ticket ${id} introuvable`), { status: 404 });
  const reviewTicket = (ticket: StoredTicket): ReviewTicket => {
    const { review } = ticket;
    const answered = review && ticket.comments.some((c) => c.author && c.createdAt > review.at);
    const state: ReviewState = !review
      ? "pending"
      : review.outcome === "question" && !(review.bug && ticket.status === "to_validate")
        ? answered ? "answered" : "question"
        : ticket.status === "to_validate" ? "retest" : review.outcome === "bug" && answered ? "answered" : review.outcome;
    return {
      ...result(ticket),
      title: ticket.title,
      state,
      statusLabel: "",
      updatedAt: ticket.comments[ticket.comments.length - 1]?.createdAt ?? ticket.createdAt,
      ...(review?.by && { by: review.by }),
    };
  };
  const review: ReviewProvider<unknown> = {
    enabled: (target) => !!(target as { review?: unknown } | undefined)?.review,
    async list() {
      return { tickets: tickets.filter(inReview).map(reviewTicket).reverse(), truncated: false };
    },
    async get({ id }) {
      const ticket = find(id);
      if (!inReview(ticket)) return undefined;
      return {
        ...reviewTicket(ticket),
        description: ticket.markdown,
        messages: ticket.comments.map((comment, i) => {
          const mine = comment.author ? undefined : reviewText(comment.markdown);
          return {
            id: String(i),
            author: comment.author ?? (mine ? "tester" : "team"),
            ...(comment.name && { name: comment.name }),
            ...(mine && { outcome: mine.outcome }),
            text: mine ? mine.text : comment.markdown,
            createdAt: comment.createdAt,
          };
        }),
      };
    },
    async record(input) {
      const ticket = find(input.id);
      if (!inReview(ticket)) return undefined;
      const allowed = (input.target as { allowUnverifiedAgent?: unknown } | undefined)?.allowUnverifiedAgent !== false;
      const notify = (input.trusted || allowed) && input.outcome !== "validated";
      const repeated = input.requestId !== undefined && ticket.review?.request === input.requestId;
      if (!repeated && (!input.resentReportId || !ticket.comments.some((c) => mentionsReport(c.markdown, input.resentReportId!)))) {
        const at = new Date().toISOString();
        // Précision donnée sur un bug en cours de correction : le ticket reviendra « à retester ».
        const bug = input.outcome === "question" && ticket.status !== "to_validate" && (ticket.review?.outcome === "bug" || ticket.review?.bug);
        const markdown = input.compose({ images: (input.screenshots ?? []).map(() => ({})), ...(notify && { mention: "@agent" }) });
        ticket.comments.push({ markdown, trusted: input.trusted, createdAt: at });
        if (ticket.comments.length > commentLimit) ticket.comments.splice(0, ticket.comments.length - commentLimit);
        ticket.review = { outcome: input.outcome, at, ...(input.by && { by: input.by }), ...(input.requestId && { request: input.requestId }), ...(bug && { bug }) };
        if (input.outcome !== "question") ticket.status = input.outcome === "validated" ? "done" : "open";
      }
      return { ticket: result(ticket), agentNotified: notify };
    },
  };

  return {
    name: "memory",
    tickets,
    review,
    // Essais et tests : l'app peut tout choisir (objet JSON, borné par le schéma du rapport), sauf ce que le
    // handler réserve au serveur. La cible effective est gardée sur le ticket, pour vérification.
    parseAppTarget: (raw: unknown) => z.record(z.string(), z.unknown()).parse(raw),
    async createTicket(input) {
      const { report, reporter, locale } = input;
      const images = imagesOf(input);
      const number = ++counter;
      const id = String(number);
      const ticket: StoredTicket = {
        id,
        key: `${prefix}-${number}`,
        title: ticketTitle(report, locale),
        markdown: renderMarkdown(report, {
          locale,
          reporter,
          // Image i : /tickets/:id/screenshot pour la première (comme avant), /tickets/:id/screenshot/<i+1> ensuite.
          screenshots: images.map((_, i) => (base ? { url: `${base}/tickets/${id}/screenshot${i ? `/${i + 1}` : ""}` } : {})),
          agentBrief: input.agentBrief,
        }),
        report,
        ...(images[0] && { screenshot: images[0], screenshots: images }),
        ...(input.labels?.length && { labels: input.labels }),
        ...(input.target !== undefined && { target: input.target }),
        ...(reporter && { reporter }),
        status: "open",
        comments: [],
        createdAt: new Date().toISOString(),
      };
      tickets.push(ticket);
      if (tickets.length > limit) tickets.splice(0, tickets.length - limit);
      options.onTicket?.(ticket);
      return result(ticket);
    },

    async findByReport({ reportId, project, since }) {
      // Le rapport est gardé tel quel : comparaison exacte, du plus récent au plus ancien.
      const from = findSince(since).toISOString();
      for (let i = tickets.length - 1; i >= 0; i--) {
        const ticket = tickets[i]!;
        if (ticket.report.id === reportId && ticket.report.project === project && ticket.createdAt >= from) return result(ticket);
      }
      return undefined;
    },

    async getStatus(ref): Promise<TicketStatusInfo> {
      // Ticket oublié (au-delà de limit) : statut inconnu, comme un outil injoignable.
      // Pas de libellé propre à l'outil : le handler affiche le libellé traduit du statut.
      return { status: find(ref.id)?.status ?? "unknown", label: "" };
    },

    search: {
      async find({ query, limit: max }) {
        const open = tickets.filter(({ status }) => status !== "done" && status !== "closed").reverse();
        return rankTickets(query, open).slice(0, max).map((t) => ({ ...result(t), title: t.title, status: t.status, createdAt: t.createdAt }));
      },
      async get({ id }) {
        const ticket = find(id);
        return ticket && result(ticket);
      },
    },

    async addComment({ ref, markdown, trusted, attached }) {
      const ticket = find(ref.id);
      if (!ticket) throw gone(ref.id);
      ticket.comments.push({
        markdown: attached ? attached.compose(attached.screenshots.map(() => ({}))) : markdown,
        trusted,
        createdAt: new Date().toISOString(),
        ...(attached?.screenshots.length && { screenshots: attached.screenshots }),
      });
      if (ticket.comments.length > commentLimit) ticket.comments.splice(0, ticket.comments.length - commentLimit);
    },

    async setStatus({ ref, status }) {
      const ticket = find(ref.id);
      if (!ticket) throw gone(ref.id);
      ticket.status = status === "done" ? "done" : "open";
    },
  };
}
