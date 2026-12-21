import { renderMarkdown, ticketTitle } from "../markdown";
import type { Report } from "../schema";
import type { Identity, Provider, Screenshot } from "../types";

// Fournisseur en mémoire : démo, développement local et tests. Aucun outil externe.

export interface StoredTicket {
  id: string;
  key: string;
  title: string;
  markdown: string;
  report: Report;
  screenshot?: Screenshot;
  reporter?: Identity;
  createdAt: string;
}

export interface MemoryProviderOptions {
  /** URL publique du serveur : sert à construire les liens vers les tickets et les captures. */
  baseUrl?: string;
  /** Préfixe des identifiants lisibles. Défaut : SNAP. */
  prefix?: string;
  /** Nombre de tickets gardés (les plus anciens sont oubliés, mémoire bornée). Défaut : 200. */
  limit?: number;
  onTicket?: (ticket: StoredTicket) => void;
}

export function memoryProvider(options: MemoryProviderOptions = {}): Provider<unknown> & { tickets: StoredTicket[] } {
  const tickets: StoredTicket[] = [];
  const prefix = options.prefix ?? "SNAP";
  const limit = options.limit ?? 200;
  let counter = 0;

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
        createdAt: new Date().toISOString(),
      };
      tickets.push(ticket);
      if (tickets.length > limit) tickets.splice(0, tickets.length - limit);
      options.onTicket?.(ticket);
      return { id, key: ticket.key, ...(base && { url: `${base}/tickets/${id}` }) };
    },
  };
}
