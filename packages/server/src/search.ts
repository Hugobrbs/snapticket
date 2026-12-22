import type { SimilarTicket } from "./actions";
import type { TicketRecord } from "./store";
import type { FoundTicket } from "./types";

// Recherche d'un ticket existant (?action=search), par numéro ou par titre, pour y ajouter un retour.

export const MAX_FOUND = 8;

/** « APP-78 », « app 78 » et « 78 » désignent le même ticket. */
const compact = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

function sameKey(query: string, key: string | undefined): boolean {
  const asked = compact(query);
  if (!key || !asked) return false;
  return compact(key) === asked || (/^#?\d+$/.test(query.trim()) && /\d+$/.exec(key)?.[0] === asked);
}

/** 2 : c'est son numéro. 1 : son titre contient tous les mots cherchés, même entamés. 0 : non. */
export function matchTicket(query: string, ticket: { key?: string; title: string }): 0 | 1 | 2 {
  if (sameKey(query, ticket.key)) return 2;
  const asked = words(query);
  const title = words(ticket.title);
  return asked.length > 0 && asked.every((word) => title.some((other) => other.startsWith(word))) ? 1 : 0;
}

const words = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Le numéro demandé d'abord, puis les titres ; à égalité, l'ordre reçu. */
export function rankTickets<T extends { key?: string; title: string }>(query: string, tickets: T[]): T[] {
  return tickets
    .map((ticket) => ({ ticket, rank: matchTicket(query, ticket) }))
    .filter(({ rank }) => rank > 0)
    .sort((a, b) => b.rank - a.rank)
    .map(({ ticket }) => ticket);
}

export const recordTicket = ({ ticket, title, createdAt }: TicketRecord): FoundTicket => ({ ...ticket, title, status: "unknown", createdAt });

export const foundTicket = ({ id, key, url, title, status, createdAt }: FoundTicket): SimilarTicket => ({
  id,
  ...(key && { key }),
  ...(url && { url }),
  title,
  status,
  createdAt,
});
