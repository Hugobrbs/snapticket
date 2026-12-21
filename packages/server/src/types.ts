import type { Report } from "./schema";

export type Locale = "fr" | "en";

export interface Screenshot {
  data: Uint8Array;
  type: "image/png" | "image/jpeg" | "image/webp";
  filename: string;
}

/** Auteur du rapport. verified = identité prouvée par le serveur (SSO, JWT…), sinon simplement déclarée. */
export interface Identity {
  name?: string;
  email?: string;
  verified: boolean;
  /** Comment l'identité a été vérifiée (ex. "Cloudflare Access"). */
  via?: string;
}

export interface TicketInput<TTarget> {
  report: Report;
  screenshot?: Screenshot;
  reporter?: Identity;
  /** Configuration propre au projet pour ce fournisseur (projet Multica, agent…). */
  target: TTarget;
  locale: Locale;
}

export interface TicketResult {
  id: string;
  /** Identifiant lisible, ex. DAV-142. */
  key?: string;
  url?: string;
}

/** Un outil de tickets : Multica aujourd'hui, GitHub, GitLab, Linear, Jira… demain. */
export interface Provider<TTarget = unknown> {
  name: string;
  createTicket(input: TicketInput<TTarget>): Promise<TicketResult>;
}

export interface ProjectConfig<TTarget = unknown> {
  /** Configuration envoyée au fournisseur pour ce projet. */
  target: TTarget;
  /**
   * Origines autorisées à appeler directement le serveur (mode hub, CORS), ex. "https://recette.client.fr"
   * ou "https://*.recette.client.fr". Absent : seules les requêtes de même origine sont acceptées.
   */
  origins?: string[];
}
