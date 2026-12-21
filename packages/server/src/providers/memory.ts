import { z } from "zod";
import { findSince } from "../find";
import { renderMarkdown, ticketTitle } from "../markdown";
import type { Report } from "../schema";
import { imagesOf, type Identity, type Provider, type Screenshot, type TicketStatus, type TicketStatusInfo } from "../types";

// Fournisseur en mémoire : démo, développement local et tests. Aucun outil externe.

export interface StoredComment {
  markdown: string;
  /** Auteur vérifié : un vrai outil pourrait alors réveiller un agent. */
  trusted: boolean;
  createdAt: string;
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

  return {
    name: "memory",
    tickets,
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

    async addComment({ ref, markdown, trusted }) {
      const ticket = find(ref.id);
      if (!ticket) throw new Error(`Ticket ${ref.id} introuvable`);
      ticket.comments.push({ markdown, trusted, createdAt: new Date().toISOString() });
      if (ticket.comments.length > commentLimit) ticket.comments.splice(0, ticket.comments.length - commentLimit);
    },

    async setStatus({ ref, status }) {
      const ticket = find(ref.id);
      if (!ticket) throw new Error(`Ticket ${ref.id} introuvable`);
      ticket.status = status === "done" ? "done" : "open";
    },
  };
}
