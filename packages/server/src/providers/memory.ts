import { renderMarkdown, ticketTitle } from "../markdown";
import type { Report } from "../schema";
import type { Identity, Provider, Screenshot, TicketStatus, TicketStatusInfo } from "../types";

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
  screenshot?: Screenshot;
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

  return {
    name: "memory",
    tickets,
    async createTicket({ report, screenshot, reporter, locale }) {
      const number = ++counter;
      const id = String(number);
      const base = options.baseUrl?.replace(/\/$/, "");
      const ticket: StoredTicket = {
        id,
        key: `${prefix}-${number}`,
        title: ticketTitle(report, locale),
        markdown: renderMarkdown(report, {
          locale,
          reporter,
          screenshotUrl: screenshot && base ? `${base}/tickets/${id}/screenshot` : undefined,
        }),
        report,
        ...(screenshot && { screenshot }),
        ...(reporter && { reporter }),
        status: "open",
        comments: [],
        createdAt: new Date().toISOString(),
      };
      tickets.push(ticket);
      if (tickets.length > limit) tickets.splice(0, tickets.length - limit);
      options.onTicket?.(ticket);
      return { id, key: ticket.key, ...(base && { url: `${base}/tickets/${id}` }) };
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
