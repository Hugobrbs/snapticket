// =============================================================================
// Types publics : le rapport envoyé au serveur et les options du widget.
// Le schéma de validation côté serveur (@snapticket/server) doit rester aligné.
// =============================================================================

export type Locale = "fr" | "en";

export type Severity = "blocking" | "major" | "minor";

export interface FeedbackType {
  /** Identifiant stable, utilisé côté serveur pour le routage (ex. "bug"). */
  id: string;
  /** Libellé affiché. Par défaut, celui de la langue courante pour les types connus. */
  label?: string;
  /** Propose le champ « gravité » pour ce type. */
  severity?: boolean;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementInfo {
  /** Sélecteur CSS unique dans la page au moment de la capture. */
  selector: string;
  tag: string;
  /** Texte visible de l'élément, tronqué. */
  text?: string;
  /** Fichier et ligne du code source (attribut data-snap-src posé par @snapticket/build). */
  source?: string;
  testId?: string;
  role?: string;
  ariaLabel?: string;
}

export interface Selection {
  /** area : zone dessinée · element : élément cliqué · page : page entière. */
  kind: "area" | "element" | "page";
  /** Coordonnées dans la fenêtre, en pixels CSS. */
  rect: Rect;
  scroll: { x: number; y: number };
  element?: ElementInfo;
}

/**
 * Une capture du retour : zone, élément ou page, éventuellement sur une autre page de l'app (le testeur a
 * navigué entre deux captures). Son contexte est relevé au moment de la capture.
 */
export interface CaptureEntry {
  kind: "area" | "element" | "page";
  element?: ElementInfo;
  /** Rectangle capturé dans la fenêtre (pixels CSS) : zone dessinée, boîte de l'élément ou fenêtre. */
  area?: Rect;
  scroll?: { x: number; y: number };
  /** Page au moment de la capture, nettoyée (voir redactUrl). */
  url: string;
  title?: string;
  at: string;
  /** Capture différée (« Dans 3 s »). */
  delayed?: boolean;
  /** Légende tapée par le testeur, une ligne. */
  caption?: string;
  annotated?: boolean;
  /** false : image retirée par le testeur, contexte gardé. Sinon, une part "screenshot", dans l'ordre. */
  hasImage: boolean;
}

/** Dictée vocale : seulement le texte reconnu, jamais le son. */
export interface Dictation {
  transcript: string;
  /** Langue de la reconnaissance (BCP 47). */
  lang: string;
  /** local : sur l'appareil ; cloud : service en ligne du navigateur ; hub : transcrite par le serveur de recette. */
  engine: "local" | "cloud" | "hub";
  durationMs: number;
  /** Phrases dans l'ordre de la parole ; capture : index dans captures de la capture prise pendant la phrase. */
  segments?: Array<{ atMs: number; text: string; capture?: number }>;
}

export interface ConsoleEntry {
  level: "error" | "warn";
  message: string;
  at: string;
}

export interface NetworkEntry {
  method: string;
  url: string;
  /** 0 quand la requête n'a pas abouti (réseau, CORS, abandon). */
  status: number;
  durationMs: number;
  at: string;
}

/** Étape de reproduction : ce que le testeur a fait avant d'ouvrir le widget (jamais une valeur saisie). */
export interface StepEntry {
  type: "click" | "input" | "change" | "submit" | "navigate" | "key";
  /** Libellé court : "button « Exporter »", "input « Nom »", "/factures?page=2", "Entrée". */
  label: string;
  at: string;
  /** Chemin et requête de la page au moment de l'étape, déjà nettoyés (voir redactUrl). */
  path?: string;
}

export interface Reporter {
  name?: string;
  email?: string;
}

export type Metadata = Record<string, string | number | boolean | null>;

export interface Environment {
  viewport: { width: number; height: number };
  screen: { width: number; height: number };
  devicePixelRatio: number;
  userAgent: string;
  language: string;
  timezone: string;
  colorScheme: "light" | "dark";
  /** Nom de l'environnement (recette, preprod…). */
  env?: string;
  /** Version ou commit déployé. */
  release?: string;
}

export interface SnapReport {
  version: 1;
  /** UUID généré côté client : un renvoi avec le même id ne crée pas de doublon. */
  id: string;
  project: string;
  type: string;
  title: string;
  description?: string;
  severity?: Severity;
  page: { url: string; title: string };
  /** Copie de la capture 1, pour un serveur qui ne connaît pas captures. */
  selection?: Selection;
  /** Captures du retour, dans l'ordre (le serveur s'y fie quand le champ est présent, même vide). */
  captures?: CaptureEntry[];
  dictation?: Dictation;
  environment: Environment;
  /** Déclaré par le client : le serveur peut le remplacer par une identité vérifiée. */
  reporter?: Reporter;
  console?: ConsoleEntry[];
  network?: NetworkEntry[];
  /** Les 30 dernières étapes, de la plus ancienne à la plus récente. */
  steps?: StepEntry[];
  metadata?: Metadata;
  /** Bug constaté en recette : le rapport devient un commentaire de ce ticket. */
  review?: { ticketId: string; criteria?: CheckedCriterion[] };
  /** Ticket existant choisi par le testeur : le rapport y est ajouté, au lieu d'en créer un. */
  duplicateOf?: { ticketId: string };
  /** Cible choisie par l'app (option target), telle quelle. */
  target?: Record<string, unknown>;
  createdAt: string;
}

/** Critère d'acceptation jugé par le testeur. */
export interface CheckedCriterion {
  text: string;
  ok: boolean;
}

/** Réponse du serveur après création du ticket. */
export interface SubmitResult {
  id: string;
  /** Identifiant lisible (ex. APP-142). */
  key?: string;
  url?: string;
  /** Bug de recette (report.review) : l'agent du ticket a été appelé. */
  agentNotified?: boolean;
}

/** Statut d'un ticket, ramené à un vocabulaire commun par le serveur. */
export type TicketStatus = "open" | "in_progress" | "to_validate" | "done" | "closed" | "unknown";

/** Ticket existant, trouvé par la recherche du formulaire. */
export interface SimilarTicket {
  id: string;
  key?: string;
  url?: string;
  title: string;
  status: TicketStatus;
  createdAt: string;
}

/** Ticket signalé depuis ce navigateur (« Mes retours »). */
export interface MyTicket extends SimilarTicket {
  type: string;
  /** Statut tel que l'outil de tickets le nomme. */
  statusLabel: string;
}

/**
 * select : sélection d'une zone · page : formulaire sur toute la page · mine : « Mes retours » ·
 * delayed : capture de la page après un décompte (captureDelay), le temps d'ouvrir un menu ou de survoler une info-bulle ·
 * dictate : dictée vocale · review : « Recette », les tickets à vérifier (option target.review).
 */
export type OpenMode = "select" | "page" | "mine" | "delayed" | "dictate" | "review";

/** Dictée vocale. La reconnaissance se fait sur l'appareil ; rien n'est envoyé à un service vocal sans cloud: true. */
export interface DictationOptions {
  /**
   * Qui transcrit. auto (défaut) : le serveur de recette s'il le propose (?action=voice), sinon le navigateur.
   * hub : le serveur seulement (jamais de service vocal du navigateur). browser : le navigateur seulement.
   */
  engine?: "auto" | "hub" | "browser";
  /**
   * Sans reconnaissance sur l'appareil, utilise le service en ligne du navigateur (le son part chez son éditeur).
   * Défaut : false.
   */
  cloud?: boolean;
  /** Langue (BCP 47, ex. fr-FR). Défaut : celle du widget, précisée par celle du navigateur. */
  lang?: string;
  /** Durée maximale d'une dictée, en millisecondes. Défaut : 5 min. */
  maxDurationMs?: number;
}

export type Position = "bottom-right" | "bottom-left" | "top-right" | "top-left";

export type HeaderMap = Record<string, string>;

export interface SnapticketOptions {
  /** URL qui reçoit les rapports : route de l'app (même origine) ou hub Snapticket. */
  endpoint: string;
  /** Clé du projet dans la configuration du serveur. */
  project: string;
  env?: string;
  release?: string;
  /** Utilisateur connu de l'app. Sinon, voir askReporter. */
  user?: Reporter;
  /** Demande nom et e-mail quand user est absent (mémorisés dans le navigateur). Défaut : true. */
  askReporter?: boolean;
  /**
   * Demande de se connecter avec Multica avant tout retour. À activer avec projects.<clé>.login dans le hub, qui
   * refuse les retours sans connexion quoi que dise cette option. Défaut : false.
   */
  login?: boolean;
  /** Types proposés. Défaut : bug, improvement, idea, question. */
  types?: FeedbackType[];
  /** Langue de l'interface. Défaut : langue du navigateur (fr ou en). */
  locale?: Locale;
  position?: Position;
  /** Distance du bouton aux bords, en pixels. Défaut : { x: 20, y: 20 }. Utile pour le placer à côté d'une bulle de chat. */
  offset?: { x?: number; y?: number };
  /** Couleur principale (CSS). */
  accentColor?: string;
  /** light (défaut), dark, ou auto pour suivre le réglage du système. */
  theme?: "light" | "dark" | "auto";
  /**
   * Variables CSS du widget, pour reprendre la charte de l'application :
   * --st-font, --st-accent, --st-accent-hover, --st-radius, --st-control-radius, --st-bg, --st-fg... (voir README).
   */
  cssVars?: Record<`--st-${string}`, string>;
  /**
   * Nonce CSP pour la feuille de style du widget, seulement si le navigateur ne connaît pas les feuilles
   * construites (adoptedStyleSheets). Défaut : le nonce d'un <script nonce> de la page.
   */
  nonce?: string;
  zIndex?: number;
  /** Affiche le bouton flottant. Défaut : true. Sinon, ouvrir avec instance.open(). */
  launcher?: boolean;
  /** L'utilisateur peut déplacer les boutons, la recette et la dictée ; sa position est retenue. Défaut : true. */
  movable?: boolean;
  /** Raccourci clavier, ex. "alt+shift+s". false pour désactiver. */
  hotkey?: string | false;
  /** Joint une capture d'écran. Défaut : true. */
  screenshot?: boolean;
  /** Décompte de la capture différée (« Dans 3 s », open("delayed")), en secondes. Défaut : 3, entre 1 et 10. */
  captureDelay?: number;
  /** Captures par retour. Défaut : 5, entre 1 et 20 (le serveur doit en accepter autant : option maxScreenshots). */
  maxCaptures?: number;
  /**
   * Bouton « Recette » : les tickets de la colonne target.review à vérifier, leurs critères d'acceptation, valider,
   * poser une question à l'agent ou signaler un bug dans le ticket. Défaut : affiché dès que target.review existe.
   */
  review?: boolean;
  /** Bouton « Dicter » et dictée vocale. false pour les retirer. Défaut : activée, sur l'appareil seulement. */
  dictation?: DictationOptions | false;
  /**
   * Sélecteurs masqués sur la capture (et dont le texte n'est jamais envoyé), en plus des champs mot de passe,
   * des champs de carte bancaire (autocomplete="cc-*"), des codes à usage unique et de [data-snap-mask].
   */
  mask?: string[];
  /** Enregistre les erreurs console. Défaut : true. */
  console?: boolean;
  /** Enregistre les requêtes en échec. Défaut : true. */
  network?: boolean;
  /** Enregistre les étapes de reproduction (clics, champs modifiés, navigations ; jamais les valeurs). Défaut : true. */
  steps?: boolean;
  /** En-têtes ajoutés à l'envoi (ex. jeton d'accès). */
  headers?: HeaderMap | (() => HeaderMap | Promise<HeaderMap>);
  /** Défaut : "same-origin". "include" pour un hub sur un autre domaine protégé par cookie. */
  credentials?: RequestCredentials;
  /** Données libres ajoutées au rapport (id de compte, feature flags…). */
  metadata?: () => Metadata;
  /**
   * Où et comment le hub crée les tickets de cette app : projet Multica, colonne et labels par type de
   * retour… (champ target de snapticket.config.json). Envoyé tel quel dans chaque rapport (report.target,
   * objet JSON de 8 Ko au plus). Le serveur ne l'accepte que si le projet l'autorise (appTarget), et ne
   * retient que ce que l'outil de tickets permet à une app de choisir : sinon, l'envoi est refusé (400).
   */
  target?: Record<string, unknown>;
  /** Dernier mot avant l'envoi : modifier le rapport, ou renvoyer false pour annuler. */
  beforeSend?: (report: SnapReport) => SnapReport | false | Promise<SnapReport | false>;
  onSubmitted?: (result: SubmitResult, report: SnapReport) => void;
  onError?: (error: unknown) => void;
}

export interface SnapticketInstance {
  /**
   * Ouvre la sélection (select), le formulaire sur toute la page (page), la liste « Mes retours » (mine), la
   * capture différée de la page (delayed) ou la dictée (dictate). Un retour mis de côté (« Réduire ») est repris.
   */
  open(mode?: OpenMode): void;
  close(): void;
  setUser(user: Reporter | undefined): void;
  destroy(): void;
}
