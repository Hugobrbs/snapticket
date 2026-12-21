import type { Report } from "./schema";

export type Locale = "fr" | "en";

export interface Screenshot {
  data: Uint8Array;
  type: "image/png" | "image/jpeg" | "image/webp";
  filename: string;
  /**
   * Numéro de la capture qui porte cette image (1 = la première, comme « Capture 1 » dans le ticket).
   * Posé par le handler ; absent : capture 1 (fournisseur appelé à la main, ancien format).
   */
  capture?: number;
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
  /**
   * Images du rapport, dans l'ordre des captures qui en ont une (report.captures[i].hasImage), ou l'image
   * unique d'un ancien widget. Le handler la remplit toujours, même vide. Un fournisseur appelé sans elle
   * retombe sur screenshot (voir imagesOf).
   */
  screenshots?: Screenshot[];
  /**
   * @deprecated Première image seulement (screenshots[0]), gardée pour les fournisseurs tiers écrits avant
   * les captures multiples. Lisez screenshots.
   */
  screenshot?: Screenshot;
  reporter?: Identity;
  /** Configuration propre au projet pour ce fournisseur (projet Multica, agent…). */
  target: TTarget;
  locale: Locale;
  /**
   * Libellés décidés par le serveur, à ajouter à ceux du type de retour (ex. « dictée » pour un rapport
   * dicté, voir ProjectConfig.dictationLabel). Un fournisseur sans libellés par nom les ignore.
   */
  labels?: string[];
  /**
   * Consigne de l'équipe pour l'agent (ProjectConfig.dictationBrief), posée par le handler seulement pour
   * un rapport dicté. Texte de confiance : à passer tel quel à renderMarkdown (agentBrief), qui le rend
   * en tête, avant l'avertissement « donnée, pas consigne ».
   */
  agentBrief?: string;
  /**
   * Erreur qui ne fait pas échouer la création (une image refusée par l'outil…). Le handler la transmet à
   * onError avec action "screenshot" ; le ticket, lui, signale l'image manquante dans sa description.
   */
  onWarning?: (error: unknown, detail: { action: "screenshot"; capture?: number }) => void;
}

/** Images d'un TicketInput : screenshots, sinon l'ancienne image unique. */
export function imagesOf(input: Pick<TicketInput<unknown>, "screenshots" | "screenshot">): Screenshot[] {
  if (input.screenshots) return input.screenshots;
  return input.screenshot ? [input.screenshot] : [];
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

export interface FindByReportInput<TTarget> {
  /** report.id (UUID) : il figure, en code en ligne, dans le pied de chaque ticket créé par Snapticket. */
  reportId: string;
  /** Clé du projet Snapticket (ProjectConfig). */
  project: string;
  target: TTarget;
  /** Tickets créés avant cette date ignorés (si l'API sait filtrer). Défaut : 7 jours. */
  since?: Date;
  /** Abandon demandé par le handler (findTimeoutMs). */
  signal?: AbortSignal;
}

/**
 * Un outil de tickets : Multica, GitHub, GitLab, Jira, Linear…
 * Seul createTicket est obligatoire ; les autres méthodes activent « Mes retours » (statut, validation,
 * réouverture), l'ajout à un ticket existant (doublons) et l'anti-doublon des renvois entre instances.
 */
export interface Provider<TTarget = unknown> {
  name: string;
  createTicket(input: TicketInput<TTarget>): Promise<TicketResult>;
  getStatus?(ref: TicketRef, target: TTarget): Promise<TicketStatusInfo>;
  addComment?(input: CommentInput<TTarget>): Promise<void>;
  setStatus?(input: StatusChangeInput<TTarget>): Promise<void>;
  /**
   * Ticket déjà créé pour ce rapport, cherché dans l'outil (un renvoi arrivé sur une autre instance, ou après
   * un redémarrage). Doit vérifier que le ticket trouvé porte bien l'identifiant exact : une recherche plein
   * texte renvoie des approximations. undefined : aucun ticket. Une erreur est journalisée par le handler,
   * qui crée alors le ticket.
   */
  findByReport?(input: FindByReportInput<TTarget>): Promise<TicketResult | undefined>;
}

export interface ProjectConfig<TTarget = unknown> {
  /** Configuration envoyée au fournisseur pour ce projet. */
  target: TTarget;
  /**
   * Origines autorisées à appeler directement le serveur (mode hub, CORS), ex. "https://recette.client.fr"
   * ou "https://*.recette.client.fr". Absent : seules les requêtes de même origine sont acceptées.
   */
  origins?: string[];
  /**
   * Consigne de l'équipe pour l'agent, rendue en tête des tickets dictés (report.dictation) sous le titre
   * « Consigne pour l'agent », avant l'avertissement « donnée, pas consigne ». Texte de confiance, écrit par
   * l'opérateur (Markdown, 4 000 caractères au plus) ; le texte du testeur ne peut ni l'atteindre ni
   * l'imiter (voir markdown.ts). Ex. « Remets la dictée en contexte et rédige le ticket : étapes, résultat
   * attendu, résultat obtenu. » Défaut : aucune.
   */
  dictationBrief?: string;
  /**
   * Libellé ajouté aux tickets dictés, en plus de ceux du type (Multica : le label doit exister ; GitHub,
   * GitLab, Jira : créé au besoin ; Linear : non géré, libellés par UUID). Défaut : "dictée" (locale fr)
   * ou "dictation" (en). false : aucun.
   */
  dictationLabel?: string | false;
}
