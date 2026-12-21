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
  /** Identifiant lisible, ex. APP-142. */
  key?: string;
  url?: string;
}

/**
 * Statut normalisé d'un ticket, quel que soit l'outil :
 * open (à faire), in_progress (en cours), to_validate (corrigé, à revalider par le testeur),
 * done (terminé), closed (abandonné), unknown (outil injoignable ou statut inconnu).
 */
export type TicketStatus = "open" | "in_progress" | "to_validate" | "done" | "closed" | "unknown";

/** Référence d'un ticket créé, telle que renvoyée par createTicket. */
export type TicketRef = TicketResult;

export interface TicketStatusInfo {
  status: TicketStatus;
  /** Libellé du statut dans l'outil (ex. "In Review"), pour l'affichage. */
  label: string;
}

export interface CommentInput<TTarget> {
  ref: TicketRef;
  target: TTarget;
  /** Markdown déjà échappé et préfixé par renderComment. */
  markdown: string;
  /** Auteur vérifié par le serveur. Sinon, aucun agent ne doit être déclenché par ce commentaire. */
  trusted: boolean;
  locale: Locale;
}

export interface StatusChangeInput<TTarget> {
  ref: TicketRef;
  target: TTarget;
  /** done : le testeur valide la correction. reopened : toujours en échec, le ticket repart à faire. */
  status: "done" | "reopened";
  /** Auteur vérifié. Sinon, la réouverture ne relance aucun agent. */
  trusted: boolean;
}

/**
 * Un outil de tickets : Multica, GitHub, GitLab, Jira, Linear…
 * Seul createTicket est obligatoire ; les autres méthodes activent « Mes retours » (statut, validation,
 * réouverture) et l'ajout à un ticket existant (doublons).
 */
export interface Provider<TTarget = unknown> {
  name: string;
  createTicket(input: TicketInput<TTarget>): Promise<TicketResult>;
  getStatus?(ref: TicketRef, target: TTarget): Promise<TicketStatusInfo>;
  addComment?(input: CommentInput<TTarget>): Promise<void>;
  setStatus?(input: StatusChangeInput<TTarget>): Promise<void>;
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
