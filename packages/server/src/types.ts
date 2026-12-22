import type { AppTargetLimits } from "./app-target";
import type { RenderedImage } from "./markdown";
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
  /** Retour entier ajouté à un ticket existant : ses images, et de quoi écrire le commentaire avec leurs adresses. */
  attached?: AttachedReport;
}

export interface AttachedReport {
  report: Report;
  screenshots: Screenshot[];
  /** Le même texte que markdown, avec les images déposées (ou une note pour une image refusée), dans l'ordre. */
  compose: (images: RenderedImage[]) => string;
  onWarning?: TicketInput<unknown>["onWarning"];
}

/** Ticket trouvé par une recherche. */
export interface FoundTicket extends TicketResult {
  title: string;
  status: TicketStatus;
  createdAt: string;
}

/** Recherche dans l'outil. Ne rend que des tickets du projet désigné par la cible. */
export interface TicketSearch<TTarget> {
  /** Faux : cette cible ne permet pas de chercher dans l'outil (projet absent). On se limite aux tickets de Snapticket. */
  enabled?(target: TTarget): boolean;
  /** Tickets ouverts dont le numéro ou le titre correspond. */
  find(input: { query: string; target: TTarget; limit: number }): Promise<FoundTicket[]>;
  /** undefined : ticket inconnu, ou d'un autre projet. */
  get(input: { id: string; target: TTarget }): Promise<TicketResult | undefined>;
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
 * État d'un ticket dans le cahier de recette :
 * pending (à tester), question (question posée, sans réponse), answered (réponse reçue), bug (bug signalé),
 * retest (revenu dans la colonne après un bug ou une validation), validated (validé par un testeur).
 */
export type ReviewState = "pending" | "question" | "answered" | "bug" | "retest" | "validated";

export interface ReviewTicket extends TicketResult {
  title: string;
  state: ReviewState;
  /** Statut dans l'outil (« In Review »). */
  statusLabel: string;
  updatedAt: string;
  /** Dernier testeur à s'être prononcé. */
  by?: string;
}

export interface ReviewMessage {
  id: string;
  /** tester : écrit depuis le widget ; agent ; team : un humain, dans l'outil de tickets. */
  author: "tester" | "agent" | "team";
  name?: string;
  /** Verdict porté par un commentaire du testeur. Absent : un retour ajouté au ticket. */
  outcome?: "validated" | "bug" | "question";
  /** Texte simple pour tester, Markdown sinon. */
  text: string;
  createdAt: string;
}

export interface ReviewDetail extends ReviewTicket {
  /** Description Markdown du ticket. */
  description: string;
  /** Derniers commentaires, du plus ancien au plus récent. */
  messages: ReviewMessage[];
}

export interface ReviewRecordInput<TTarget> {
  id: string;
  target: TTarget;
  outcome: "validated" | "bug" | "question";
  /** Markdown du commentaire. mention : syntaxe de l'outil pour appeler l'agent, absente si rien ne l'appelle. */
  compose(parts: { images: RenderedImage[]; mention?: string; column?: string }): string;
  /** Répond au dernier message : à poster dans la même discussion. */
  reply?: boolean;
  locale: Locale;
  /** Captures d'un bug. */
  screenshots?: Screenshot[];
  /** Auteur vérifié. */
  trusted: boolean;
  /** Nom du testeur, gardé avec l'état. */
  by?: string;
  /** Identifiant de l'envoi (pour un bug : du rapport), gardé d'un essai à l'autre : un seul commentaire par identifiant. */
  requestId?: string;
  /** Renvoi d'un même rapport (file hors ligne) : ne pas reposter si un commentaire porte déjà cet identifiant, mais finir le travail. */
  resentReportId?: string;
  onWarning?: (error: unknown, detail?: { action: "screenshot"; capture?: number }) => void;
}

export interface ReviewResult {
  ticket: TicketResult;
  /** L'agent a été appelé par ce commentaire. */
  agentNotified: boolean;
  /** Commentaire posté, mais la colonne ou l'état n'a pas pu être changé. */
  incomplete?: boolean;
}

/** Cahier de recette d'un outil de tickets. */
export interface ReviewProvider<TTarget> {
  /** La cible désigne-t-elle une colonne à recetter ? Sinon : 404 Review not enabled. */
  enabled(target: TTarget): boolean;
  /**
   * Colonne désignée par la cible. Une app ne peut choisir que celle du projet, ou une colonne de
   * appTarget.reviewStatuses. Absent : la colonne ne dépend pas de la cible.
   */
  column?(target: TTarget): string;
  list(input: { target: TTarget; locale: Locale }): Promise<{ tickets: ReviewTicket[]; truncated: boolean }>;
  /** undefined : ticket inconnu, d'un autre projet, ou hors de la recette. */
  get(input: { id: string; target: TTarget; locale: Locale }): Promise<ReviewDetail | undefined>;
  record(input: ReviewRecordInput<TTarget>): Promise<ReviewResult | undefined>;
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
  /** Absent : la recherche se limite aux tickets créés par Snapticket. */
  search?: TicketSearch<TTarget>;
  /**
   * Ticket déjà créé pour ce rapport, cherché dans l'outil (un renvoi arrivé sur une autre instance, ou après
   * un redémarrage). Doit vérifier que le ticket trouvé porte bien l'identifiant exact : une recherche plein
   * texte renvoie des approximations. undefined : aucun ticket. Une erreur est journalisée par le handler,
   * qui crée alors le ticket.
   */
  findByReport?(input: FindByReportInput<TTarget>): Promise<TicketResult | undefined>;
  /**
   * Ce qu'une app peut choisir elle-même dans la cible (report.target, champ target de son
   * snapticket.config.json), quand le projet l'autorise (ProjectConfig.appTarget). Reçoit la valeur brute
   * venue du navigateur, renvoie la part validée, que le handler fusionne sur la cible du projet
   * (mergeTargets : objets clé par clé, les champs de l'app l'emportent).
   *
   * Liste blanche stricte : lever une erreur (ZodError de préférence, son détail est renvoyé au widget)
   * pour tout champ inconnu, interdit ou invalide ; le rapport est alors refusé (400). N'y acceptez jamais
   * ce qui relâche la sécurité (allowUnverifiedAgent…) : n'importe qui peut écrire cette valeur.
   * Absente : toute cible venue d'une app est refusée (400 Target not allowed).
   */
  parseAppTarget?(raw: unknown): Partial<TTarget>;
  /** Cahier de recette (?action=review…). Absent : 501. */
  review?: ReviewProvider<TTarget>;
}

export interface ProjectConfig<TTarget = unknown> {
  /** Configuration envoyée au fournisseur pour ce projet (et défauts d'une cible choisie par l'app). */
  target: TTarget;
  /**
   * L'app peut-elle préciser la cible elle-même (report.target, champ target de son snapticket.config.json) ?
   * - false (défaut) : un rapport qui en porte une est refusé (400 Target not allowed) ;
   * - true : tout ce que le fournisseur permet (Provider.parseAppTarget), fusionné sur target ;
   * - { projectIds } : idem, mais un projectId hors de la liste est refusé (400 Target not allowed) ;
   * - { reviewStatuses } : colonnes dont l'app peut montrer les tickets (cahier de recette). Sans elle, seule la
   *   colonne de target.review du projet est lisible.
   * La cible de l'app passe par le navigateur : quiconque joint le serveur depuis une origine permise peut
   * l'écrire. À réserver à un serveur dont les auteurs sont vérifiés (identify, requireIdentity).
   */
  appTarget?: boolean | AppTargetLimits;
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
   * attendu, résultat obtenu. » Défaut : aucune. Jamais choisie par l'app : sur l'entrée "*", elle sert à
   * toutes les apps qui n'ont pas leur propre entrée.
   */
  dictationBrief?: string;
  /**
   * Libellé ajouté aux tickets dictés, en plus de ceux du type (Multica : le label doit exister ; GitHub,
   * GitLab, Jira : créé au besoin ; Linear : non géré, libellés par UUID). Défaut : "dictée" (locale fr)
   * ou "dictation" (en). false : aucun. L'app peut le remplacer (target.dictationLabel) si appTarget l'autorise.
   */
  dictationLabel?: string | false;
  /**
   * Ouvre le cahier de recette aux auteurs non vérifiés. Défaut : false (403). Il montre la description et
   * les commentaires des tickets de la colonne : à réserver à un serveur que seule l'équipe peut joindre.
   */
  allowUnverifiedReview?: boolean;
  /**
   * Vérification de l'auteur propre à ce projet, à la place de celle du handler, jamais en plus : une preuve
   * valable pour un autre projet (ou pour tout le serveur) ne vaut rien ici. Elle rend l'auteur obligatoire :
   * sans elle, il suffirait de ne rien prouver pour écrire dans ce projet.
   */
  identify?: (request: Request) => Identity | null | undefined | Promise<Identity | null | undefined>;
  /**
   * Connexion obligatoire avec le compte de l'outil de tickets (option login du handler), en plus de identify s'il
   * est là. callbackUrl : adresse de l'endpoint vue du navigateur (celle du relais, ou du hub), où l'outil renvoie.
   */
  login?: { callbackUrl: string };
}
