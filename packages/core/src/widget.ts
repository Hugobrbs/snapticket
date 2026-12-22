import type { AnnotateSession, Shape } from "./annotate";
import {
  ApiError,
  readLimit,
  searchTickets,
  isUnsupported,
  KEY_HEADER,
  listMine,
  reopenTicket,
  safeUrl,
  testerKey,
  transcribeChunk,
  validateTicket,
  voiceSupport,
  type Action,
  type ApiContext,
  type VoiceSupport,
  LOGIN_REQUIRED,
  SESSION_HEADER,
} from "./api";
import { captureViewport, preloadCapture, type Screenshot } from "./capture";
import { acquireRecorder, collectEnvironment, redactUrl, type Recorder } from "./context";
import type { DictationResult, DictationSession } from "./dictation";
import { applyStyles, clearTip, h, icon, ICONS, inComposition, leave, pageNonce, setTip, trapFocus, TYPE_ICONS, reveal } from "./dom";
import { deepElementAt, describeElement, hoverLabel } from "./element";
import { messages, resolveLocale, type Messages } from "./i18n";
import { cleanMetadata, clip, LIMITS } from "./limits";
import { buildMask } from "./mask";
import { keepOnTop, type Layers } from "./layer";
import { createLoginGate, type LoginGate } from "./login";
import { isRetryable, startOutbox, type OutboxRunner } from "./outbox";
import { shieldEvents } from "./shield";
import { tooltips } from "./tooltip";
import { styles } from "./styles";
import { SubmitError, sendReport, uuid } from "./submit";
import { fingerprint, listReview, getReview, sendReview, type ReviewTicket } from "./review-api";
import type { ReviewMemory } from "./review";
import { grip, movable } from "./move";
import { technicalChoice } from "./technical";
import { ticketPicker } from "./tickets";
import { limitPill, minutes } from "./limit";
import type {
  CaptureEntry,
  CheckedCriterion,
  Dictation,
  ElementInfo,
  Environment,
  FeedbackType,
  HeaderMap,
  Locale,
  MyTicket,
  OpenMode,
  Rect,
  Reporter,
  Selection,
  Severity,
  SimilarTicket,
  SnapReport,
  SnapticketOptions,
  SubmitResult,
} from "./types";

/** Captures par retour : 5 par défaut, 20 au plus (plafond du serveur). */
export function maxCaptures(value: unknown): number {
  const count = Number(value ?? 5);
  return Number.isFinite(count) ? Math.min(20, Math.max(1, Math.round(count))) : 5;
}

export const DEFAULT_TYPES: FeedbackType[] = [
  { id: "bug", severity: true },
  { id: "improvement" },
  { id: "idea" },
  { id: "question" },
];

const SEVERITIES: Severity[] = ["blocking", "major", "minor"];
/** Panneau de recette : ticket ouvert et critères jugés, gardés le temps de l'onglet (navigation entre pages). */
const REVIEW_STORAGE_KEY = "snapticket:review";
const REPORTER_STORAGE_KEY = "snapticket:reporter";
const CLICK_TOLERANCE = 5;
const MIN_AREA = 8;
const TOAST_MS = 8000;
const SEND_TIMEOUT_MS = 60_000;
/** Anti-rebond de la recherche de doublons pendant la saisie du titre. */
/** Premier coup d'œil à « Mes retours » après l'init, pour le point du lanceur. */
const MINE_CHECK_DELAY_MS = 3000;
/** Délai après un clic pendant lequel une requête refusée peut demander de se connecter. */
const GESTURE_MS = 10_000;

// Événements arrêtés à l'hôte du widget, en bouillonnement : les modales de la page (Radix, MUI, Headless UI...) ne
// doivent ni se fermer sur un clic « à l'extérieur », ni reprendre le focus, ni bloquer le défilement du formulaire.
// Les évènements discrets sont déjà arrêtés plus tôt, en capture sur window (voir shield.ts) : restent ici molette
// et toucher qui glisse, et une seconde ligne de défense.
const HOST_EVENTS = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "touchstart",
  "touchend",
  "touchmove",
  "wheel",
  "focusin",
  "focusout",
  "keydown",
  "keyup",
] as const;

// Touches qui font défiler la page : bloquées pendant la capture, pour que les masques restent en place.
const SCROLL_KEYS = new Set([" ", "PageDown", "PageUp", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"]);

type State = "idle" | "selecting" | "delayed" | "capturing" | "editing" | "sending" | "mine" | "dictating" | "review";

/** Décompte de la capture différée, en secondes : 3 par défaut, entre 1 et 10. */
export function captureDelay(value: unknown): number {
  const seconds = Number(value ?? 3);
  return Number.isFinite(seconds) ? Math.min(10, Math.max(1, Math.round(seconds))) : 3;
}

/**
 * Hôte : boîte vide en haut à gauche, d'où partent nos éléments en position fixe. all:initial et !important dans
 * le style en ligne : rien ne passe devant, ni les styles du navigateur pour [popover] (bordure, marges, fond,
 * display:none quand il est caché), ni ceux qu'une app pose sur [popover] ou sur tout élément (animations,
 * transform, couleurs). Le texte de base reprend nos variables, comme :host.
 */
const hostStyle = (zIndex: number) =>
  "all:initial!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;" +
  "display:block!important;overflow:visible!important;pointer-events:auto!important;color:var(--st-fg)!important;" +
  "font:14px/20px var(--st-font)!important;letter-spacing:-0.006em!important;-webkit-font-smoothing:antialiased!important;" +
  `z-index:${zIndex}!important;`;

/** Capture du brouillon : contexte relevé au moment de la capture, image, et de quoi reprendre ses annotations. */
interface DraftCapture {
  entry: Omit<CaptureEntry, "caption" | "annotated" | "hasImage">;
  caption: string;
  /** Image affichée et envoyée : l'originale, ou l'annotée. null : capture impossible ou désactivée. */
  screenshot: Screenshot | null;
  /** Image d'origine d'une capture annotée (sans URL : elle n'est plus affichée). */
  original?: Omit<Screenshot, "url">;
  shapes?: Shape[];
  /** false : image retirée par le testeur, gardée pour la remettre. */
  include: boolean;
}

/** Dictée du brouillon. Les phrases désignent leur capture elle-même : en supprimer une ne décale rien. */
interface DraftDictation extends Omit<Dictation, "segments"> {
  segments: Array<{ atMs: number; text: string; capture?: DraftCapture }>;
  /** Transcription corrigée par le testeur : les phrases ne lui correspondent plus. */
  edited: boolean;
}

interface Draft {
  /** Réutilisé à chaque nouvel essai : le serveur ne crée pas de doublon. */
  id: string;
  type: string;
  title: string;
  description: string;
  severity?: Severity;
  technical: boolean;
  reporter: Reporter;
  environment?: Environment;
  captures: DraftCapture[];
  /** Capture affichée dans le formulaire. */
  current: number;
  dictation?: DraftDictation;
  /** Envois déjà tentés (X-Snapticket-Attempt). */
  attempts: number;
  /** Bug constaté en recette : le retour part en commentaire de ce ticket. */
  review?: { ticket: ReviewTicket; criteria: CheckedCriterion[] };
  /** Ticket existant choisi par le testeur : l'envoi y ajoute le retour, au lieu d'en créer un. */
  duplicate?: SimilarTicket;
}

/**
 * Retour mis de côté (« Réduire ») quand le widget est remplacé (update(), nouvel init) : le suivant le reprend,
 * s'il envoie au même endpoint et au même projet, pour le même utilisateur. En mémoire seulement : jamais écrit
 * nulle part.
 */
let stash: { key: string; draft: Draft; owner: string } | null = null;

/** Identité d'un testeur, pour rattacher un retour mis de côté à celui qui l'a commencé. "" : anonyme. */
const identityOf = (user: Reporter | undefined) => user?.email?.trim().toLowerCase() || user?.name?.trim() || "";

interface DialogRefs {
  backdrop: HTMLElement;
  dialog: HTMLElement;
  sendButton: HTMLButtonElement;
  error: HTMLElement;
  title: HTMLInputElement;
  /** Coupe la recherche de ticket et le compteur d'envois. */
  stop: () => void;
  /** Redessine les captures (après annotation). */
  refreshPreview: () => void;
}

export class Widget {
  private readonly host: HTMLElement;
  private readonly root: ShadowRoot;
  private readonly t: Messages;
  private readonly types: FeedbackType[];
  private readonly recorder: Recorder;
  private readonly matchesHotkey: ((e: KeyboardEvent) => boolean) | null;
  private readonly launcher: HTMLButtonElement | null = null;
  private readonly launcherDot: HTMLElement;
  private readonly launcherText: HTMLElement;
  /** Nombre de captures du retour mis de côté. */
  private readonly launcherCount: HTMLElement;
  private readonly dock: HTMLElement | null = null;
  private readonly dictateButton: HTMLButtonElement | null = null;
  private readonly reviewButton: HTMLButtonElement | null = null;
  /** Panneau « Recette » ouvert. */
  private review: { refresh(): void; destroy(): void } | null = null;
  /** Arrêt du déplacement : des boutons, et du panneau ouvert (recette ou dictée). */
  private stopMoveDock: (() => void) | null = null;
  private stopMovePanel: (() => void) | null = null;
  private readonly reviewMemory: ReviewMemory & { open?: boolean };
  /** Avis tels que cet onglet les a lus ou écrits en dernier : ce qui en diffère vient de lui. */
  private savedChecks: Record<string, string>;
  /** Sélecteur des zones sensibles : masquées sur la capture, texte jamais envoyé. */
  private readonly mask: string;
  private readonly locale: Locale;
  /** Nonce CSP pour les feuilles de style en balise <style> (navigateurs sans adoptedStyleSheets). */
  private readonly nonce: string | undefined;
  private readonly api: ApiContext;
  /** Requêtes de fond (compteurs, limites) : un refus se note, sans jamais demander de se connecter. */
  private readonly quietApi: ApiContext;
  /** Connexion avec le compte de l'outil de tickets. */
  private readonly login: LoginGate;
  private readonly outbox: OutboxRunner;
  /** Top layer : au-dessus des modales, popovers et plein écran de l'app. */
  private readonly layers: Layers;
  private readonly stopShield: () => void;
  private readonly stopTooltips: () => void;
  /** Décompte de la capture différée, en secondes. */
  private readonly delay: number;
  private readonly maxCaptures: number;

  private state: State = "idle";
  private user: Reporter | undefined;
  private draft: Draft | null = null;
  private dialog: DialogRefs | null = null;
  private cleanupSelection: (() => void) | null = null;
  private toast: HTMLElement | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | undefined;
  private returnFocus: HTMLElement | null = null;
  /** Incrémenté à chaque capture et à chaque fermeture : une capture dépassée est ignorée. */
  private generation = 0;
  private captureUi: HTMLElement[] = [];
  private sendAbort: AbortController | null = null;
  private destroyed = false;
  private readonly idleListeners = new Set<() => void>();
  /** Actions que l'endpoint ne connaît pas (404/501) : on ne les redemande plus. */
  private readonly unsupported = new Set<Action>();
  private mineTimer: ReturnType<typeof setTimeout> | undefined;
  private badgeLoading = false;
  /** Tickets à valider, d'après le dernier « Mes retours ». */
  private toValidate = 0;
  /** Bouton « Mes retours » de la barre de sélection, mis à jour quand le compteur arrive. */
  private mineButton: HTMLElement | null = null;
  private panel: HTMLElement | null = null;
  /** Éditeur d'annotations ouvert (ou en cours de chargement). */
  private annotating = false;
  private annotator: AnnotateSession | null = null;
  /** Retour mis de côté (« Réduire ») : le lanceur le propose, le testeur navigue entre deux captures. */
  private parked: Draft | null = null;
  /** Testeur qui a mis le retour de côté : un autre (déconnexion, changement de compte) ne le voit jamais. */
  private parkedOwner = "";
  /** Sélection lancée depuis le formulaire (« Ajouter une capture ») : Échap y revient. */
  private adding = false;
  /** Dictée en cours (ou en préparation). */
  private dictation: DictationSession | null = null;
  /** Dernier clic du testeur dans le widget : une requête de fond n'ouvre jamais la connexion d'elle-même. */
  private gestureAt = 0;
  /** « Mes retours » ouvert : à recharger après une connexion. */
  private reloadMine: (() => void) | null = null;
  /** Ligne « Envoyé par… » du formulaire ouvert. */
  private accountSlot: HTMLElement | null = null;
  /** Réponse de ?action=voice, gardée pour la page. */
  private voice: Promise<VoiceSupport | null> | undefined;

  constructor(private readonly options: SnapticketOptions) {
    this.locale = resolveLocale(options.locale);
    this.t = messages(this.locale);
    this.types = options.types?.length ? options.types : DEFAULT_TYPES;
    this.user = options.user;
    this.mask = buildMask(options.mask);
    this.matchesHotkey = options.hotkey === false ? null : parseHotkey(options.hotkey ?? "alt+shift+s");
    this.delay = captureDelay(options.captureDelay);
    this.maxCaptures = maxCaptures(options.maxCaptures);
    this.reviewMemory = this.canReview ? loadReviewMemory(options.project) : { checks: {} };
    this.savedChecks = { ...this.reviewMemory.checks };

    this.host = document.createElement("snapticket-widget");
    this.host.setAttribute("data-snapticket", "");
    this.host.style.cssText = hostStyle(options.zIndex ?? 2147483000);
    if (options.accentColor) this.host.style.setProperty("--st-accent", options.accentColor);
    this.host.setAttribute("data-theme", options.theme ?? "light");
    for (const [name, value] of Object.entries(options.cssVars ?? {})) {
      if (name.startsWith("--st-")) this.host.style.setProperty(name, value);
    }
    if (options.offset?.x !== undefined) this.host.style.setProperty("--st-x", `${options.offset.x}px`);
    if (options.offset?.y !== undefined) this.host.style.setProperty("--st-y", `${options.offset.y}px`);
    this.root = this.host.attachShadow({ mode: "open" });
    this.nonce = options.nonce ?? pageNonce();
    applyStyles(this.root, styles, this.nonce);
    for (const type of HOST_EVENTS) this.host.addEventListener(type, stopPropagation, { passive: true });

    // Nombre « à valider » : posé sur le lanceur quand un ticket attend l'avis du testeur.
    this.launcherDot = h("span", { class: "launcher-dot", hidden: true, "aria-hidden": "true" });
    this.launcherText = h("span", {}, this.t.launcher);
    this.launcherCount = h("span", { class: "launcher-count", hidden: true, "aria-hidden": "true" });
    if (options.launcher !== false) {
      this.launcher = h(
        "button",
        {
          class: "launcher",
          type: "button",
          "aria-label": this.t.launcher,
          onclick: () => this.open(),
          // Le bouton de l'app qui a le focus (menu, liste déroulante) le garde : rien ne se ferme sur blur.
          onmousedown: keepFocus,
        },
        icon(ICONS.report),
        this.launcherText,
        this.launcherCount,
        this.launcherDot,
      );
      // « Dicter » à côté : jamais caché selon le navigateur, le clic explique ce qui manque.
      this.dictateButton =
        options.dictation === false
          ? null
          : h(
              "button",
              {
                class: "dictate",
                type: "button",
                // Nom accessible gardé quand le libellé se replie en icône (écran étroit).
                "aria-label": this.t.dictate,
                title: this.t.dictateHint,
                onclick: () => this.open("dictate"),
                onmousedown: keepFocus,
              },
              icon(ICONS.mic),
              h("span", {}, this.t.dictate),
            );
      this.reviewButton = this.canReview
        ? h(
            "button",
            {
              class: "dictate review-open",
              type: "button",
              "aria-label": this.t.review.title,
              title: this.t.review.hint,
              onclick: () => this.open("review"),
              onmousedown: keepFocus,
            },
            icon(ICONS.checklist),
            h("span", {}, this.t.review.title),
            h("b", { class: "review-count", hidden: true, "aria-hidden": "true" }),
          )
        : null;
      this.dock = h(
        "div",
        { class: `dock pos-${this.position}` },
        this.canMove && grip(this.t.move, this.t.moveHint),
        this.reviewButton,
        this.dictateButton,
        this.launcher,
      );
      this.root.append(this.dock);
      if (this.canMove) this.stopMoveDock = movable({ element: this.dock, name: `${options.project}:dock` });
    }

    this.api = {
      endpoint: options.endpoint,
      project: options.project,
      credentials: options.credentials,
      headers: () => this.userHeaders(),
      onLoginRequired: (sent) => this.loginRequired(sent),
    };
    this.quietApi = { ...this.api, onLoginRequired: (sent) => this.login.expire(sent) };
    this.login = createLoginGate({
      root: this.root,
      required: options.login === true,
      api: this.api,
      t: this.t,
      onChange: () => this.loginChanged(),
      onClose: (connected) => {
        if (!connected) this.gestureAt = 0; // refusée : on ne redemande qu'après un nouveau clic
        if (!this.destroyed && !this.isBusy()) this.notifyIdle();
      },
      refocus: () => {
        const target = this.state === "idle" ? this.launcher : this.dialog && !this.dialog.backdrop.hidden ? this.dialog.sendButton : null;
        target?.focus({ preventScroll: true });
      },
    });
    const gesture = (event: Event) => {
      if (!(event.target as Element | null)?.closest?.(".login")) this.gestureAt = Date.now();
    };
    this.root.addEventListener("click", gesture, true);

    // Sous <html> et non <body> : les routeurs qui remplacent le body (Turbo, Astro, htmx) ne l'emportent pas,
    // et les modales qui masquent les enfants du body (aria-hidden) ne le cachent pas.
    let stopShield: (() => void) | undefined;
    let layers: Layers | undefined;
    try {
      document.documentElement.append(this.host);
      // Le bouclier d'abord : premier écouteur en capture sur window, avant ceux que la page posera ensuite.
      stopShield = shieldEvents(this.host, this.root, {
        keydown: (e) => this.onKey(e),
        pointerdown: (target) => this.keepAppLayers(target),
        release: () => this.layers.release(),
      });
      window.addEventListener("keydown", this.onWindowKeydown, true);
      layers = keepOnTop(this.host, this.root);
      // L'enregistreur en dernier : si le montage échoue, la page n'est jamais laissée avec nos crochets.
      // Partagé par toute la page : un widget recréé retrouve l'historique (console, réseau, étapes).
      this.recorder = acquireRecorder({
        console: options.console !== false,
        network: options.network !== false,
        steps: options.steps !== false,
        ignoreUrl: options.endpoint,
        exclude: this.host,
        mask: this.mask,
        keyLabels: this.t.keys,
      });
    } catch (error) {
      stopShield?.();
      layers?.destroy();
      window.removeEventListener("keydown", this.onWindowKeydown, true);
      this.host.remove();
      throw error;
    }
    this.stopShield = stopShield;
    this.stopTooltips = tooltips(this.root);
    this.layers = layers;
    // Retour mis de côté par le widget précédent (options changées, nouvel init) : repris tel quel.
    if (stash?.key === this.stashKey) {
      this.parked = stash.draft;
      this.parkedOwner = stash.owner;
      stash = null;
      // Un autre testeur dès le départ : le retour de l'ancien ne lui est jamais montré.
      const user = this.identity;
      if (user && user !== this.parkedOwner) this.dropParked();
      this.paintLauncher();
    }

    // Rapports restés en file (réseau coupé, serveur saturé) : renvoyés au démarrage, au retour du réseau, puis
    // toutes les 60 s.
    this.outbox = startOutbox({
      endpoint: options.endpoint,
      project: options.project,
      send: (report, screenshots, attempt) => this.sendQueued(report, screenshots, attempt),
      owner: () => this.accountId,
      allowed: (owner) => !owner || !this.login.required || owner === this.accountId,
      onSent: (result, report) => {
        if (this.destroyed) return;
        if (!this.isBusy() || this.state === "review") this.showToast(this.sentMessage(result, report), { url: result.url });
        this.options.onSubmitted?.(result, report);
      },
      onFailed: (error) => {
        if (!this.destroyed && (!this.isBusy() || this.state === "review")) this.showToast(this.t.queuedFailed, { tone: "pending" });
        this.options.onError?.(error);
      },
    });
    if (this.launcher || this.login.required) {
      this.mineTimer = setTimeout(() => {
        void this.login.check().then(() => {
          if (this.login.needed) return;
          void this.refreshBadge();
          void this.refreshReviewCount();
        });
      }, MINE_CHECK_DELAY_MS);
    }
    if (this.canReview) this.claimReview();
    // Recette en cours avant un changement de page : le panneau revient là où il en était, sans prendre le focus.
    if (this.reviewMemory.open) void this.showReview(false);
  }

  /** Cahier de recette demandé par l'app : la colonne est dans target.review. */
  private get canReview(): boolean {
    return this.options.review !== false && !!this.options.target?.review && typeof this.options.target.review === "object";
  }

  private get canMove(): boolean {
    return this.options.movable !== false;
  }

  private get position() {
    return this.options.position ?? "bottom-right";
  }

  private get stashKey() {
    return `${this.options.endpoint}\n${this.options.project}`;
  }

  // ---------------------------------------------------------------------------
  // API publique
  // ---------------------------------------------------------------------------

  open(mode: OpenMode = "select") {
    if (this.destroyed || this.state !== "idle") return;
    this.gestureAt = Date.now();
    // Le nom du compte, s'il n'est pas encore connu : le formulaire l'affiche dès qu'il arrive.
    void this.login.check();
    if (this.login.needed) {
      this.layers.sync();
      this.login.show(() => this.open(mode));
      return;
    }
    // Retiré par la page, ou une modale ouverte entre-temps : remis à sa place, au-dessus.
    this.layers.sync();
    const active = document.activeElement;
    // Le focus revient à l'élément de l'app ; ouvert au clavier depuis le lanceur, au lanceur.
    this.returnFocus = active === this.host ? this.launcher : active instanceof HTMLElement ? active : null;
    if (mode === "mine") {
      void this.showMine();
      return;
    }
    if (mode === "review") {
      if (this.canReview) void this.showReview();
      return;
    }
    // Un retour mis de côté passe avant tout : le testeur le reprend là où il l'avait laissé.
    if (this.parked) {
      this.draft = this.parked;
      this.parked = null;
      this.paintLauncher();
      this.setLauncherVisible(false);
      this.renderDialog();
      return;
    }
    // Le moteur de capture se charge pendant que le testeur choisit sa zone (ou parle).
    if (this.options.screenshot !== false) void preloadCapture();
    void this.refreshBadge();
    if (mode === "dictate" && this.options.dictation !== false) void this.startDictation();
    else if (mode === "page") void this.selectPage();
    else if (mode === "delayed") this.startCountdown();
    else this.startSelection();
  }

  close() {
    this.login.close();
    this.generation++;
    this.sendAbort?.abort();
    this.sendAbort = null;
    this.annotator?.cancel();
    this.annotator = null;
    // Micro coupé tout de suite, quoi qu'il arrive ensuite.
    this.dictation?.stop();
    this.dictation = null;
    this.adding = false;
    this.cleanupSelection?.();
    this.cleanupSelection = null;
    this.removeCaptureUi();
    this.removeDialog(true);
    if (this.review && !this.destroyed) {
      this.reviewMemory.open = false;
      this.saveReviewMemory();
    }
    this.closeReview();
    if (this.panel) leave(this.panel, true);
    this.panel = null;
    releaseDraft(this.draft);
    this.draft = null;
    this.state = "idle";
    this.setLauncherVisible(true);
    this.returnFocus?.focus?.();
    this.returnFocus = null;
    if (!this.destroyed) this.notifyIdle();
  }

  private notifyIdle() {
    for (const listener of Array.from(this.idleListeners)) listener();
  }

  /** Qui se sert du widget : le compte connecté, sinon l'utilisateur donné par l'app. "" : pas encore connu. */
  private get identity(): string {
    return identityOf(this.login.required ? this.login.user : this.user);
  }

  /** Empreinte du compte connecté, pour la file d'envoi. */
  private get accountId(): string | undefined {
    const account = this.login.required ? identityOf(this.login.user) : "";
    return account ? fingerprint(account) : undefined;
  }

  setUser(user: Reporter | undefined) {
    const before = this.identity;
    this.user = user;
    const after = this.identity;
    // Autre testeur : ni les tickets affichés ni les critères jugés ne sont les siens.
    if (this.canReview) this.claimReview(!!before && before !== after);
    // Un retour en attente d'une identité (session expirée) peut repartir.
    if (after && after !== before) void this.outbox.flush(true);
    // Déconnexion ou changement de compte (poste partagé) : le retour mis de côté, captures comprises, part avec
    // son auteur. Un widget remonté apprend son utilisateur après coup : le même testeur le garde.
    if (this.parked && after !== this.parkedOwner && (after || before)) {
      this.dropParked();
      this.paintLauncher();
    }
  }

  private dropParked() {
    releaseDraft(this.parked);
    this.parked = null;
    this.parkedOwner = "";
  }

  /** Sélection, capture, formulaire ou envoi en cours. */
  isBusy(): boolean {
    return this.state !== "idle" || this.login.shown;
  }

  /** Appelé à chaque retour au repos (formulaire fermé ou envoyé). Renvoie le désabonnement. */
  onIdle(listener: () => void): () => void {
    this.idleListeners.add(listener);
    return () => this.idleListeners.delete(listener);
  }

  destroy() {
    this.destroyed = true;
    this.login.destroy();
    this.idleListeners.clear();
    // Retour mis de côté : le prochain widget du même projet le reprend (update(), nouvel init).
    if (this.parked) {
      releaseDraft(stash?.draft);
      stash = { key: this.stashKey, draft: this.parked, owner: this.parkedOwner };
      this.parked = null;
    }
    this.close();
    clearTimeout(this.toastTimer);
    clearTimeout(this.mineTimer);
    window.removeEventListener("keydown", this.onWindowKeydown, true);
    this.stopMoveDock?.();
    this.stopShield();
    this.stopTooltips();
    this.layers.destroy();
    // L'enregistreur s'arrête quelques secondes plus tard, si aucun widget ne le reprend.
    this.recorder.stop();
    this.outbox.stop();
    this.host.remove();
  }

  // ---------------------------------------------------------------------------
  // Sélection : survol = élément, glisser = zone
  // ---------------------------------------------------------------------------

  private startSelection() {
    this.state = "selecting";
    this.setLauncherVisible(false);
    const t = this.t;

    const overlay = h("div", { class: "overlay", "data-testid": "snapticket-overlay" });
    const label = h("span", { class: "box-label" });
    const box = h("div", { class: "box", hidden: true }, label);
    // Capture ajoutée à un retour en cours : « Mes retours » n'a rien à faire ici.
    const mine =
      !this.unsupported.has("mine") &&
      !this.adding &&
      !this.draft?.review &&
      !this.dictation &&
      h(
        "button",
        {
          class: "btn small ghost",
          type: "button",
          onclick: () => {
            this.cleanupSelection?.();
            this.cleanupSelection = null;
            void this.showMine();
          },
        },
        icon(ICONS.list),
        t.mine,
      );
    // Le compteur est redemandé à chaque ouverture : il s'affiche dès que la réponse arrive.
    this.mineButton = mine || null;
    this.paintMineButton();
    const hint = h(
      "div",
      // Appuyer sur la barre ne prend pas le focus à l'app : son menu ouvert reste ouvert. Tab y mène toujours.
      { class: "hint", role: "toolbar", "aria-label": t.hint, onmousedown: keepFocus },
      h("span", {}, t.hint),
      h("kbd", {}, "Esc"),
      h("button", { class: "btn small", type: "button", onclick: () => void this.selectPage() }, t.wholePage),
      h(
        "button",
        { class: "btn small", type: "button", title: t.delayedHint, onclick: () => this.startCountdown() },
        icon(ICONS.timer),
        t.delayed(this.delay),
      ),
      mine,
      h("button", { class: "btn small ghost", type: "button", onclick: () => this.cancelSelection() }, t.cancel),
    );

    let start: { x: number; y: number } | null = null;
    // Le survol est traité une fois par image (requestAnimationFrame), et seulement si l'élément change.
    let frame = 0;
    let pending: { x: number; y: number } | null = null;
    let hovered: Element | null = null;

    const show = (rect: Rect, text: string, drawing: boolean) => {
      box.hidden = false;
      box.classList.toggle("drawing", drawing);
      // Position par transform : pas de recalcul de mise en page avant le prochain elementsFromPoint.
      Object.assign(box.style, {
        transform: `translate(${rect.x}px, ${rect.y}px)`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
      label.textContent = text;
      label.style.top = rect.y < 34 ? `${rect.height + 6}px` : "-30px";
    };

    const render = () => {
      frame = 0;
      const point = pending;
      if (!point) return;
      if (start) {
        const rect = rectBetween(start, point);
        if (rect.width >= CLICK_TOLERANCE || rect.height >= CLICK_TOLERANCE) {
          show(rect, t.areaLabel(Math.round(rect.width), Math.round(rect.height)), true);
        }
        return;
      }
      const el = this.elementAt(point.x, point.y);
      if (el === hovered) return;
      hovered = el;
      if (!el) {
        box.hidden = true;
        return;
      }
      show(rectOf(el), hoverLabel(el), false);
    };

    const onMove = (e: PointerEvent) => {
      pending = { x: e.clientX, y: e.clientY };
      if (!frame) frame = requestAnimationFrame(render);
    };
    // La page défile sous le calque (molette) : l'élément survolé a bougé, on le recalcule.
    const onScroll = () => {
      hovered = null;
      if (!frame) frame = requestAnimationFrame(render);
    };
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });

    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      start = { x: e.clientX, y: e.clientY };
      overlay.setPointerCapture?.(e.pointerId);
    };

    const onUp = (e: PointerEvent) => {
      if (!start) return;
      hovered = null;
      const rect = rectBetween(start, { x: e.clientX, y: e.clientY });
      start = null;
      if (rect.width < CLICK_TOLERANCE && rect.height < CLICK_TOLERANCE) {
        const el = this.elementAt(e.clientX, e.clientY);
        if (el) void this.finishSelection({ kind: "element", rect: rectOf(el), element: describeElement(el, this.mask) });
        return;
      }
      if (rect.width < MIN_AREA || rect.height < MIN_AREA) {
        box.hidden = true;
        return;
      }
      // Pour une zone, on note aussi l'élément sous son centre : c'est souvent lui qui pose problème.
      const center = this.elementAt(rect.x + rect.width / 2, rect.y + rect.height / 2);
      void this.finishSelection({
        kind: "area",
        rect,
        ...(center && { element: describeElement(center, this.mask) }),
      });
    };

    // Geste interrompu (appel entrant, défilement natif, capture perdue) : on oublie le point de départ.
    const onCancel = () => {
      if (!start) return;
      start = null;
      hovered = null;
      box.hidden = true;
    };

    overlay.addEventListener("pointermove", onMove);
    overlay.addEventListener("pointerdown", onDown);
    overlay.addEventListener("mousedown", keepFocus);
    overlay.addEventListener("pointerup", onUp);
    overlay.addEventListener("pointercancel", onCancel);
    overlay.addEventListener("lostpointercapture", onCancel);
    this.root.append(overlay, box, hint);
    // Le focus va à la barre seulement s'il n'est nulle part dans l'app (ou déjà chez nous) : un menu de l'app
    // qui se ferme sur blur reste ouvert pour être sélectionné.
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement || active === this.host) {
      hint.querySelector("button")?.focus({ preventScroll: true });
    }

    this.cleanupSelection = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll, { capture: true });
      overlay.remove();
      box.remove();
      hint.remove();
    };
  }

  /**
   * Sélection abandonnée (Échap, « Annuler ») : retour à la dictée ou au formulaire qui l'ont lancée, sans rien
   * perdre ; sinon, fermeture.
   */
  private cancelSelection() {
    this.generation++; // une capture en cours de rendu est jetée
    this.cleanupSelection?.();
    this.cleanupSelection = null;
    this.removeCaptureUi();
    if (this.dictation) {
      this.state = "dictating";
      this.dictation.setBusy(false);
    } else if (this.adding && this.draft) {
      this.adding = false;
      this.renderDialog();
    } else this.abandon();
  }

  /** Formulaire ou sélection abandonnés : un bug de recette ramène à son ticket. */
  private abandon() {
    const review = this.draft?.review;
    this.close();
    if (review && !this.destroyed) void this.showReview();
  }

  /** « Ajouter une capture » : le formulaire s'efface (le brouillon garde tout) le temps de la sélection. */
  private addCapture() {
    const draft = this.draft;
    if (this.state !== "editing" || !draft || draft.captures.length >= this.maxCaptures || this.annotating) return;
    this.adding = true;
    this.removeDialog();
    if (this.options.screenshot !== false) void preloadCapture();
    this.startSelection();
  }

  /** « Réduire » : le retour passe dans le lanceur ; le testeur navigue (autre page de l'app) et le rouvre. */
  private park() {
    if (this.state !== "editing" || !this.draft || this.annotating) return;
    this.parked = this.draft;
    this.parkedOwner = this.identity;
    if (this.draft.review) {
      this.reviewMemory.open = false;
      this.saveReviewMemory();
    }
    this.draft = null;
    this.removeDialog(true);
    this.state = "idle";
    this.setLauncherVisible(true);
    this.paintLauncher();
    // Le focus va au lanceur, qui porte désormais le retour : le clavier le retrouve là.
    (this.launcher ?? this.returnFocus)?.focus({ preventScroll: true });
    this.returnFocus = null;
    if (!this.destroyed) this.notifyIdle();
  }

  /** Élément de la page sous le pointeur, jusque dans les composants à shadow root, en ignorant les widgets. */
  private elementAt(x: number, y: number): Element | null {
    return deepElementAt(x, y, (el) => el === this.host || el.hasAttribute("data-snapticket"));
  }

  /**
   * Capture différée : calque et barre disparaissent, un décompte discret s'affiche, le testeur survole ou ouvre ce
   * qu'il veut montrer (info-bulle, sous-menu, :hover). À zéro, la page est capturée telle quelle. Échap annule.
   */
  private startCountdown() {
    this.cleanupSelection?.();
    this.cleanupSelection = null;
    this.state = "delayed";
    this.setLauncherVisible(false);
    let left = this.delay;
    const text = h("span", {}, this.t.countdown(left));
    // Hors de la capture (l'hôte en est exclu) et transparent au pointeur : il ne vole jamais le survol.
    const pill = h(
      "div",
      { class: `countdown pos-${this.position}`, role: "status", "aria-live": "polite", "data-testid": "snapticket-countdown" },
      h("span", { class: "countdown-ring", "aria-hidden": "true" }),
      text,
      h("kbd", {}, "Esc"),
    );
    // Le pointeur s'approche : le décompte passe au bord opposé, pour ne pas cacher ce qui est survolé.
    const dodge = (e: PointerEvent) => {
      const r = pill.getBoundingClientRect();
      if (e.clientX > r.left - 48 && e.clientX < r.right + 48 && e.clientY > r.top - 48 && e.clientY < r.bottom + 48) {
        pill.classList.toggle("flip");
      }
    };
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      left--;
      if (left > 0) {
        text.textContent = this.t.countdown(left);
        timer = setTimeout(tick, 1000);
        return;
      }
      void this.finishSelection(
        { kind: "page", rect: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight } },
        true,
      );
    };
    timer = setTimeout(tick, 1000);
    // La pastille de la dictée occupe déjà le coin : le décompte part au bord opposé.
    if (this.dictation) pill.classList.add("flip");
    window.addEventListener("pointermove", dodge, { capture: true, passive: true });
    this.root.append(pill);
    this.cleanupSelection = () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", dodge, { capture: true });
      pill.remove();
    };
  }

  /**
   * Appui dans le widget pendant la sélection, ou sur le lanceur : le navigateur va fermer les popovers de l'app
   * (light dismiss) que le testeur veut justement signaler. On les note pour les rouvrir.
   */
  private keepAppLayers(target: EventTarget) {
    // Lanceur, « Dicter », pastille de la dictée : le menu ouvert dans l'app reste ouvert, on veut le montrer.
    const onLauncher = !!this.dock && target instanceof Node && this.dock.contains(target);
    if (this.state === "selecting" || this.state === "delayed" || this.state === "dictating" || onLauncher) this.layers.keep();
  }

  private async selectPage() {
    await this.finishSelection({
      kind: "page",
      rect: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
    });
  }

  private async finishSelection(selection: Omit<Selection, "scroll">, delayed = false) {
    this.cleanupSelection?.();
    this.cleanupSelection = null;
    this.setLauncherVisible(false);
    this.state = "capturing";
    const generation = ++this.generation;

    const fullSelection: Selection = { ...selection, scroll: { x: window.scrollX, y: window.scrollY } };
    const pill = h("div", { class: "pill", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), this.t.capturing);
    this.captureUi = [pill];
    if (!delayed) {
      // Le calque empêche un clic pendant la capture d'atteindre la page (lancer une vidéo, suivre un lien...)
      // et la page de défiler : les zones masquées, mesurées au départ, restent à leur place.
      // Pas en capture différée : sous le pointeur, il ferait perdre le survol (info-bulle, :hover) à capturer.
      const shield = h("div", { class: "shield" });
      const block = (e: Event) => e.preventDefault();
      shield.addEventListener("wheel", block, { passive: false });
      shield.addEventListener("touchmove", block, { passive: false });
      this.captureUi.unshift(shield);
    }
    this.root.append(...this.captureUi);

    // Le clic qui a lancé la capture a pu fermer un popover de l'app (light dismiss) : rouvert avant la photo.
    if (this.layers.holding()) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (generation !== this.generation) return;
      this.layers.restore();
    }

    let screenshot: Screenshot | null = null;
    if (this.options.screenshot !== false) {
      // La capture télécharge images et polices par fetch : ce ne sont pas des erreurs de l'app.
      const resume = this.recorder.pause();
      try {
        screenshot = await captureViewport({
          exclude: this.host,
          mask: this.mask,
          highlight: selection.kind === "page" ? undefined : selection.rect,
          accent: this.accent(),
          layers: this.layers.order(),
        });
      } finally {
        resume();
      }
    }
    // Fermé, détruit ou remplacé par une autre capture pendant le rendu : on jette l'image.
    if (generation !== this.generation || this.state !== "capturing") {
      releaseScreenshot(screenshot);
      return;
    }
    this.removeCaptureUi();

    // Chaque capture garde son propre contexte : la page peut changer de l'une à l'autre.
    const title = clip(document.title, LIMITS.pageTitle);
    const draft = this.draft ?? this.newDraft();
    draft.captures.push({
      entry: {
        kind: fullSelection.kind,
        ...(fullSelection.element && { element: fullSelection.element }),
        area: fullSelection.rect,
        scroll: fullSelection.scroll,
        url: redactUrl(location.href),
        ...(title && { title }),
        at: new Date().toISOString(),
        ...(delayed && { delayed: true }),
      },
      caption: "",
      screenshot,
      include: screenshot !== null,
    });
    draft.current = draft.captures.length - 1;
    draft.environment ??= collectEnvironment(this.options.env, this.options.release);
    this.draft = draft;
    if (this.dictation) {
      // Pendant la dictée : la capture est rattachée à la phrase en cours, le testeur continue de parler.
      this.state = "dictating";
      this.dictation.captured(draft.current);
      return;
    }
    const added = this.adding;
    this.adding = false;
    this.renderDialog(added);
  }

  private newDraft(): Draft {
    return {
      id: uuid(),
      type: this.types[0]!.id,
      title: "",
      description: "",
      technical: true,
      reporter: loadReporter(),
      captures: [],
      current: 0,
      attempts: 0,
    };
  }

  // ---------------------------------------------------------------------------
  // Formulaire
  // ---------------------------------------------------------------------------

  /** Formulaire du brouillon. added : il revient d'un ajout de capture, le focus va à sa légende. */
  private renderDialog(added = false) {
    this.removeDialog();
    this.state = "editing";
    const t = this.t;
    const draft = this.draft!;
    const headingId = "snapticket-heading";

    const hasSeverity = () => this.types.find((type) => type.id === draft.type)?.severity === true;

    const severityChoice = h(
      "fieldset",
      {},
      h("legend", {}, t.severity),
      h(
        "div",
        { class: "choices" },
        ...SEVERITIES.map((severity) =>
          choice(
            "severity",
            severity,
            t.severities[severity],
            draft.severity === severity,
            () => {
              draft.severity = severity;
            },
            h("i", { class: `severity-dot ${severity}`, "aria-hidden": "true" }),
          ),
        ),
      ),
    );
    // Dans un bloc : Safari ne réduit jamais un fieldset sous la hauteur de sa légende.
    const severityField = h("div", { class: "severity", hidden: !hasSeverity() }, severityChoice);

    const typeField = h(
      "fieldset",
      {},
      h("legend", {}, t.type),
      h(
        "div",
        { class: "choices types" },
        ...this.types.map((type) =>
          choice(
            "type",
            type.id,
            type.label ?? t.types[type.id] ?? type.id,
            draft.type === type.id,
            () => {
              draft.type = type.id;
              reveal(severityField, hasSeverity());
              syncDescription();
            },
            Object.hasOwn(TYPE_ICONS, type.id) && icon(TYPE_ICONS[type.id]!),
          ),
        ),
      ),
    );

    const title = h("input", { class: "input title", name: "title", maxlength: 200, autocomplete: "off" });
    title.value = draft.title;
    // Retour dicté : le titre est facultatif tant que la dictée a du texte (le serveur fait la même règle).
    const syncTitle = () => {
      const optional = dictated(draft);
      title.placeholder = optional ? t.titleOptional : t.titlePlaceholder;
      title.setAttribute("aria-required", String(!optional));
      if (optional) title.removeAttribute("aria-invalid");
    };
    syncTitle();
    title.addEventListener("input", () => {
      draft.title = title.value;
      title.removeAttribute("aria-invalid");
    });

    const description = h("textarea", {
      class: "input",
      name: "description",
      maxlength: 5000,
    });
    const syncDescription = () => {
      description.placeholder = Object.hasOwn(t.descriptionPlaceholders, draft.type)
        ? t.descriptionPlaceholders[draft.type]!
        : t.descriptionPlaceholder;
    };
    syncDescription();
    description.value = draft.description;
    description.addEventListener("input", () => {
      draft.description = description.value;
    });

    const reporterRow = h("div", { class: "reporter-slot" });
    this.accountSlot = reporterRow;
    this.paintReporter(draft);

    // Le testeur voit ce qui part : le compte exact, et le détail s'il le demande.
    const technical = technicalChoice(t, this.recorder, draft.technical, (checked) => {
      draft.technical = checked;
    });

    const error = h("p", { class: "error", role: "alert", hidden: true });
    const sendButton = h("button", { class: "btn primary", type: "submit" }, ...sendLabel(t, draft));
    const picker =
      !draft.review && !this.unsupported.has("search")
        ? ticketPicker({
            t,
            chosen: draft.duplicate,
            search: (query, signal) => searchTickets(this.api, query, this.options.target, signal),
            unsupported: (error) => {
              if (!isUnsupported(error)) return false;
              this.unsupported.add("search");
              return true;
            },
            onGone: () => title.focus({ preventScroll: true }),
            onChange: (ticket) => {
              if (ticket) draft.duplicate = ticket;
              else delete draft.duplicate;
              error.hidden = true;
              sendButton.replaceChildren(...sendLabel(t, draft));
            },
          })
        : null;
    const limit = limitPill(t, (signal) => readLimit(this.quietApi, signal));
    const preview = this.renderCaptures(draft);
    const dictation = draft.dictation && this.renderDictation(draft.dictation, syncTitle);

    const form = h(
      "form",
      { novalidate: true },
      h(
        "div",
        { class: "columns" },
        preview.element,
        h(
          "div",
          { class: "fields" },
          picker?.element,
          !draft.review && typeField,
          h("label", { class: "field" }, h("span", {}, t.title), title),
          dictation,
          h("label", { class: "field" }, h("span", {}, t.description), description),
          severityField,
          reporterRow,
        ),
      ),
      technical.details,
      h(
        "div",
        { class: "actions" },
        // Dans le pied de la fenêtre, toujours visible : l'erreur ne se cache pas sous le défilement.
        error,
        technical.choice,
        h("button", { class: "btn", type: "button", onclick: () => this.abandon() }, t.cancel),
        sendButton,
      ),
    );
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      void this.submit();
    });

    const dialog = h(
      "div",
      {
        class: "dialog report",
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": headingId,
      },
      h(
        "header",
        {},
        h("span", { class: "badge", "aria-hidden": "true" }, icon(ICONS.report)),
        h(
          "div",
          { class: "heading" },
          h("h2", { id: headingId }, draft.review ? t.review.bugTitle(draft.review.ticket.key) : t.dialogTitle),
          h("p", { class: "subtitle" }, draft.review?.ticket.title ?? t.dialogSubtitle(location.pathname)),
        ),
        limit.element,
        // Réduire : le retour attend dans le lanceur, le temps d'aller capturer une autre page de l'app. Un seul
        // retour à la fois : pas de bouton si un autre attend déjà (bug signalé depuis la recette).
        !this.parked && h(
          "button",
          { class: "icon-btn", type: "button", "aria-label": t.minimize, title: t.minimizeHint, onclick: () => this.park() },
          icon(ICONS.minimize),
        ),
        h(
          "button",
          { class: "icon-btn", "data-motion": "close", type: "button", "aria-label": t.close, title: t.close, onclick: () => this.abandon() },
          icon(ICONS.close),
        ),
      ),
      form,
    );

    // Le clavier reste dans le widget : les raccourcis de la page ne se déclenchent pas pendant la saisie.
    for (const type of ["keydown", "keyup", "keypress"] as const) {
      dialog.addEventListener(type, (e) => {
        e.stopPropagation();
        if (type !== "keydown") return;
        const key = e as KeyboardEvent;
        if (inComposition(key)) return;
        if (key.key === "Escape") {
          key.preventDefault();
          if (this.state !== "sending") this.abandon(); // pas d'annulation accidentelle d'un envoi
        } else if (key.key === "Enter" && (key.metaKey || key.ctrlKey)) {
          key.preventDefault();
          void this.submit();
        } else if (key.key === "Tab") {
          trapFocus(key, dialog, this.root);
        }
      });
    }

    const backdrop = h("div", { class: "backdrop" }, dialog);
    this.root.append(backdrop);
    const stop = () => {
      picker?.stop();
      limit.stop();
    };
    this.dialog = { backdrop, dialog, sendButton, error, title, refreshPreview: preview.refresh, stop };
    // Retour d'un ajout de capture : sa légende ; sinon le titre, ou la dictée à relire s'il est déjà prérempli.
    const focus = added ? dialog.querySelector<HTMLElement>(".caption") : null;
    (focus ?? title).focus({ preventScroll: true });
  }

  /**
   * Captures du retour : vignettes (dès la deuxième), la capture choisie en grand avec sa légende et ses actions,
   * puis « Ajouter une capture ».
   */
  private renderCaptures(draft: Draft): { element: HTMLElement; refresh: () => void } {
    const t = this.t;
    const container = h("section", { class: "captures", "aria-label": t.captures });
    /** focus : sélecteur de l'élément qui reçoit le focus après le rendu (le bouton cliqué a disparu). */
    const render = (focus?: string) => {
      const count = draft.captures.length;
      draft.current = Math.max(0, Math.min(draft.current, count - 1));
      const capture = draft.captures[draft.current];
      const full = count >= this.maxCaptures;
      // Sans capture (dictée, captures supprimées), la colonne devient une grande zone pour en ajouter une.
      container.classList.toggle("none", count === 0);
      const strip =
        count > 1 &&
        h(
          "div",
          { class: "shots", role: "group", "aria-label": t.captures },
          ...draft.captures.map((item, i) =>
            h(
              "button",
              {
                class: "shot",
                type: "button",
                "aria-pressed": String(i === draft.current),
                "aria-label": `${t.captureN(i + 1, count)} · ${this.captureLabel(item.entry)}`,
                onclick: () => {
                  draft.current = i;
                  render(`.shot:nth-child(${i + 1})`);
                },
              },
              item.include && item.screenshot ? h("img", { src: item.screenshot.url, alt: "" }) : icon(ICONS.image),
              h("span", { class: "shot-num", "aria-hidden": "true" }, String(i + 1)),
            ),
          ),
        );
      const add = h(
        "button",
        {
          class: "btn small add",
          type: "button",
          // Désactivé sans quitter l'ordre de tabulation : le lecteur d'écran lit pourquoi.
          "aria-disabled": full ? "true" : null,
          "aria-describedby": "st-captures-count",
          onclick: () => this.addCapture(),
        },
        icon(ICONS.plus),
        t.addCapture,
      );
      container.replaceChildren(
        ...[
          strip,
          capture ? this.capturePreview(draft, capture, render) : h("p", { class: "preview empty" }, t.noCaptures),
          h(
            "div",
            { class: "captures-foot" },
            add,
            h("span", { id: "st-captures-count" }, full ? t.capturesFull(this.maxCaptures) : t.capturesCount(count, this.maxCaptures)),
          ),
        ].filter((el): el is HTMLElement => !!el),
      );
      if (focus) container.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    };
    render();
    return { element: container, refresh: () => render() };
  }

  private capturePreview(draft: Draft, capture: DraftCapture, render: (focus?: string) => void): HTMLElement {
    const t = this.t;
    const number = draft.current + 1;
    const shown = capture.include && capture.screenshot;
    const label = this.captureLabel(capture.entry);
    const actions = h(
      "div",
      { class: "preview-actions" },
      shown &&
        h(
          "button",
          { class: "btn small annotate", type: "button", onclick: () => void this.openAnnotator(capture) },
          icon(ICONS.pen),
          t.annotate,
        ),
      capture.screenshot &&
        h(
          "button",
          {
            // Image jointe : une icône suffit. Image retirée : le texte, pour qu'on sache la remettre.
            class: `btn small ghost toggle-image${capture.include ? " icon-only" : ""}`,
            type: "button",
            title: capture.include ? t.removeScreenshotHint : null,
            onclick: () => {
              capture.include = !capture.include;
              render(".toggle-image");
            },
          },
          capture.include && icon(ICONS.eyeOff),
          h("span", {}, capture.include ? t.removeScreenshot : t.restoreScreenshot),
        ),
      h(
        "button",
        {
          class: "btn small ghost danger icon-only",
          type: "button",
          title: t.deleteCapture,
          "aria-label": `${t.deleteCapture} (${t.captureN(number, draft.captures.length)})`,
          onclick: () => {
            releaseCapture(capture);
            draft.captures.splice(draft.captures.indexOf(capture), 1);
            render(".add");
          },
        },
        icon(ICONS.trash),
        h("span", {}, t.deleteCapture),
      ),
    );
    const image = shown && previewImage(capture.screenshot!, t.screenshot);
    // Raccourci à la souris ; au clavier, c'est le bouton « Annoter ».
    if (image) image.addEventListener("click", () => void this.openAnnotator(capture));
    const caption = h("input", {
      class: "input caption",
      maxlength: LIMITS.caption,
      autocomplete: "off",
      placeholder: t.captionPlaceholder,
      "aria-label": t.captionLabel(number),
    });
    caption.value = capture.caption;
    caption.addEventListener("input", () => {
      capture.caption = caption.value;
    });
    return h(
      "div",
      { class: "preview" },
      image || h("p", { class: "preview-note" }, capture.screenshot ? t.imageRemoved : t.noScreenshot),
      // Le sélecteur complet reste dans l'infobulle et dans le ticket.
      h(
        "div",
        { class: "preview-meta" },
        icon(ICONS.target),
        h("span", { title: capture.entry.element?.selector ?? label }, label),
        actions,
      ),
      caption,
    );
  }

  /** Transcription de la dictée, relue et corrigée par le testeur avant l'envoi. */
  private renderDictation(dictation: DraftDictation, changed: () => void): HTMLElement {
    const t = this.t;
    const text = h("textarea", { class: "input", name: "dictation", maxlength: LIMITS.transcript });
    text.value = dictation.transcript;
    text.addEventListener("input", () => {
      dictation.transcript = text.value;
      dictation.edited = true;
      changed();
    });
    const seconds = Math.round(dictation.durationMs / 1000);
    return h(
      "label",
      { class: "field" },
      h("span", {}, t.dictationField),
      text,
      h("small", { class: "field-note" }, t.dictationMeta(dictation.engine, `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`)),
    );
  }

  /** Qui envoie : le compte connecté, ou le nom et l'e-mail à remplir quand personne ne le dit. */
  private paintReporter(draft: Draft) {
    const account = this.login.user?.name ?? this.login.user?.email;
    // Connexion demandée mais compte pas encore connu : rien, plutôt que des champs que le serveur ignorerait.
    const ask = this.options.askReporter !== false && !this.login.required && !this.user?.email && !this.user?.name;
    const row = account ? this.renderAccount(account) : ask ? this.renderReporterFields(draft) : null;
    this.accountSlot?.replaceChildren(...(row ? [row] : []));
  }

  private renderAccount(name: string): HTMLElement {
    const t = this.t.login;
    return h(
      "p",
      { class: "account" },
      icon(ICONS.user),
      h("span", {}, t.as(name)),
      h(
        "button",
        {
          class: "link",
          type: "button",
          onclick: () => {
            this.login.logout();
            this.login.show();
          },
        },
        t.logout,
      ),
    );
  }

  private renderReporterFields(draft: Draft): HTMLElement {
    const t = this.t;
    const name = h("input", { class: "input", name: "name", autocomplete: "name", maxlength: 120 });
    name.value = draft.reporter.name ?? "";
    name.addEventListener("input", () => {
      draft.reporter.name = name.value;
    });
    const email = h("input", { class: "input", name: "email", type: "email", autocomplete: "email", maxlength: 200 });
    email.value = draft.reporter.email ?? "";
    email.addEventListener("input", () => {
      draft.reporter.email = email.value;
    });
    return h(
      "div",
      { class: "row" },
      h("label", { class: "field" }, h("span", {}, t.reporterName), name),
      h("label", { class: "field" }, h("span", {}, t.reporterEmail), email),
    );
  }

  /** Légende courte d'une capture, et sa page quand ce n'est pas celle d'où l'on envoie. */
  private captureLabel(entry: DraftCapture["entry"]): string {
    const t = this.t;
    const size = entry.area && t.areaLabel(Math.round(entry.area.width), Math.round(entry.area.height));
    const target = entry.element && elementName(entry.element);
    const label = entry.delayed
      ? t.delayedLabel
      : entry.kind === "page"
        ? t.pageLabel
        : entry.kind === "area"
          ? [size, target].filter(Boolean).join(" · ")
          : target
            ? `${t.elementLabel} · ${target}`
            : t.elementLabel;
    return entry.url === redactUrl(location.href) ? label : `${label} · ${pathOf(entry.url)}`;
  }

  // ---------------------------------------------------------------------------
  // Annotations (éditeur chargé à la demande)
  // ---------------------------------------------------------------------------

  private async openAnnotator(capture: DraftCapture) {
    const draft = this.draft;
    const dialog = this.dialog;
    if (!draft || !capture.screenshot || !dialog || this.state !== "editing" || this.annotating) return;
    this.annotating = true;
    dialog.backdrop.inert = true;
    const current = () => this.dialog === dialog && this.draft === draft && this.state === "editing" && draft.captures.includes(capture);
    // Déjà annotée : on repart de l'image d'origine et des formes, jamais de l'image déjà annotée.
    const original = capture.original;
    const base: Screenshot = original ? { ...original, url: URL.createObjectURL(original.blob) } : capture.screenshot;
    let kept = false;
    try {
      const { annotate } = await import("./annotate");
      if (!current()) return;
      const session = annotate({ root: this.root, screenshot: base, shapes: capture.shapes, t: this.t, nonce: this.nonce });
      this.annotator = session;
      const result = await session.result;
      if (!result) return;
      const { shapes, ...image } = result;
      if (!current()) {
        if (image.url !== base.url) releaseScreenshot(image);
        return;
      }
      if (!original) {
        // Première annotation : l'originale est gardée pour y revenir, son URL n'est plus affichée.
        capture.original = { blob: base.blob, width: base.width, height: base.height };
        releaseScreenshot(base);
        kept = true;
      } else releaseScreenshot(capture.screenshot);
      if (shapes.length) {
        capture.screenshot = image;
        capture.shapes = shapes;
      } else {
        // Toutes les formes effacées : retour à l'image d'origine (son URL de session devient la sienne).
        capture.screenshot = base;
        capture.original = undefined;
        capture.shapes = undefined;
        kept = true;
      }
      capture.include = true;
      dialog.refreshPreview();
    } catch (error) {
      if (current()) showError(dialog.error, this.t.annotateError);
      console.debug?.("[snapticket] annotations impossibles", error);
    } finally {
      if (original && !kept) URL.revokeObjectURL(base.url);
      this.annotating = false;
      this.annotator = null;
      if (this.dialog === dialog) {
        dialog.backdrop.inert = false;
        dialog.dialog.querySelector<HTMLElement>(".annotate")?.focus({ preventScroll: true });
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Dictée (module chargé à la demande)
  // ---------------------------------------------------------------------------

  /** « Dicter » : le testeur décrit à voix haute, capture ce qu'il montre, l'app reste utilisable. */
  private async startDictation() {
    this.state = "dictating";
    this.setLauncherVisible(false);
    this.draft = this.newDraft();
    const generation = this.generation;
    let dictate: typeof import("./dictation").dictate;
    try {
      ({ dictate } = await import("./dictation"));
    } catch (error) {
      console.debug?.("[snapticket] dictée indisponible", error);
      if (generation === this.generation) {
        this.close();
        this.showToast(this.t.dictationLoadError, { tone: "pending" });
      }
      return;
    }
    if (generation !== this.generation || this.state !== "dictating" || this.destroyed) return;
    this.dictation = dictate({
      ...this.dictationHost(),
      movable: this.canMove && `${this.options.project}:dictation`,
      captures: () => this.draft?.captures.length ?? 0,
      canCapture: () => !!this.draft && this.draft.captures.length < this.maxCaptures,
      addCapture: () => {
        if (this.state !== "dictating" || !this.dictation) return;
        this.dictation.setBusy(true);
        this.startSelection();
      },
      types: this.dictationTypes(),
      done: (result, next, type) => this.finishDictation(result, next, type),
      cancel: () => this.close(),
    });
  }

  /** Ce que toute dictée partage : un nouveau retour comme une réponse de recette. */
  private dictationHost() {
    const options = this.options.dictation || {};
    const lang = options.lang || dictationLang(this.locale);
    return {
      root: this.root,
      t: this.t,
      locale: this.locale,
      nonce: this.nonce,
      position: this.position,
      lang,
      cloud: options.cloud === true,
      engine: options.engine === "hub" || options.engine === "browser" ? options.engine : ("auto" as const),
      maxDurationMs: options.maxDurationMs,
      voice: () => this.voiceSupport(),
      askingLogin: () => this.login.shown,
      transcribe: async (wav: Uint8Array, signal: AbortSignal, live?: boolean) => {
        if (this.login.needed) {
          if (!live) this.askLogin();
          return { error: "login" as const };
        }
        try {
          return { text: await transcribeChunk(this.api, wav, lang, signal, live) };
        } catch (error) {
          if (error instanceof ApiError && error.status === 401 && error.message === LOGIN_REQUIRED) return { error: "login" as const };
          // Serveur occupé (503) ou réseau : on réessaie. Le reste (format, débit, délai) ne passera pas mieux.
          return { error: error instanceof ApiError && error.status !== 503 ? ("lost" as const) : ("retry" as const) };
        }
      },
    };
  }

  /** Dictée d'une réponse, dans le panneau de recette. Le texte revient au champ : rien n'est envoyé. */
  private dictateReply(slot: HTMLElement, end: (text?: string, failure?: string) => void): () => void {
    let session: DictationSession | undefined;
    let stopped = false;
    import("./dictation").then(
      ({ dictate }) => {
        if (stopped) return;
        session = dictate({
          ...this.dictationHost(),
          inline: slot,
          movable: false,
          captures: () => 0,
          canCapture: () => false,
          addCapture: () => {},
          types: [],
          done: (result) => end(result.transcript.trim()),
          cancel: () => end(),
        });
      },
      (error: unknown) => {
        console.debug?.("[snapticket] dictée indisponible", error);
        end(undefined, this.t.dictationLoadError);
      },
    );
    return () => {
      stopped = true;
      session?.stop();
    };
  }

  /**
   * Le serveur transcrit-il la dictée ? Demandé une fois par page. Une ancienne version qui ne connaît pas
   * l'action (400, 404, 405, 501) n'est plus redemandée ; une panne réseau, si.
   */
  private voiceSupport(): Promise<VoiceSupport | null> {
    if (this.unsupported.has("voice")) return Promise.resolve(null);
    this.voice ??= voiceSupport(this.api).catch((error: unknown) => {
      if (isUnsupported(error) || (error instanceof ApiError && error.status === 400)) this.unsupported.add("voice");
      this.voice = undefined;
      return null;
    });
    return this.voice;
  }

  /** Une dictée raconte le plus souvent un problème : « Bug » d'abord, s'il est proposé. */
  private dictationTypes() {
    const label = (type: (typeof this.types)[number]) => type.label ?? this.t.types[type.id] ?? type.id;
    return [...this.types]
      .sort((a, b) => Number(b.id === "bug") - Number(a.id === "bug"))
      .map((type) => ({ id: type.id, label: label(type), icon: Object.hasOwn(TYPE_ICONS, type.id) ? TYPE_ICONS[type.id] : undefined }));
  }

  /** Dictée terminée : le ticket est créé tout de suite, ou le formulaire s'ouvre, prérempli. */
  private finishDictation(result: DictationResult, next: "send" | "form", type?: string) {
    const draft = this.draft;
    if (!draft || this.state !== "dictating") return;
    this.dictation = null;
    const transcript = result.transcript.trim();
    if (transcript) {
      draft.dictation = {
        ...result,
        transcript,
        segments: result.segments.map(({ capture, ...segment }) => ({
          ...segment,
          ...(capture !== undefined && draft.captures[capture] && { capture: draft.captures[capture] }),
        })),
        edited: false,
      };
      // Titre laissé vide : la dictée suffit, l'agent de l'outil de tickets l'écrira.
      if (type) draft.type = type;
    }
    this.renderDialog();
    if (next === "send") void this.sendUnseen();
  }

  /** Envoi sans passer par le formulaire. Il est prêt derrière : un refus le montre, avec l'erreur et tout le retour. */
  private async sendUnseen() {
    const dialog = this.dialog!;
    dialog.backdrop.hidden = true;
    this.showToast(this.t.creating, { tone: "pending", sticky: true });
    const toast = this.toast;
    await this.submit();
    // Créé ou mis en file : un autre message l'a remplacé. Sinon (refus, fermeture), il s'en va.
    if (toast && this.toast === toast) leave(toast, true);
    if (this.dialog !== dialog) return;
    dialog.backdrop.hidden = false;
    // Connexion demandée par-dessus : elle garde le focus, et le rendra.
    if (!this.login.shown) dialog.sendButton.focus({ preventScroll: true });
  }

  // ---------------------------------------------------------------------------
  // Mes retours
  // ---------------------------------------------------------------------------

  /** Panneau « Mes retours », chargé à la demande. */
  private async showMine() {
    this.state = "mine";
    this.setLauncherVisible(false);
    const generation = this.generation;
    let minePanel: typeof import("./mine").minePanel;
    try {
      ({ minePanel } = await import("./mine"));
    } catch (error) {
      // Module introuvable (réseau coupé, nouveau déploiement) : on referme proprement.
      console.debug?.("[snapticket] « Mes retours » indisponible", error);
      if (generation === this.generation && this.state === "mine") {
        this.close();
        this.showToast(this.t.mineError, { tone: "pending" });
      }
      return;
    }
    if (generation !== this.generation || this.state !== "mine" || this.destroyed) return; // fermé entre-temps
    const panel = minePanel({
      t: this.t,
      locale: this.locale,
      root: this.root,
      nonce: this.nonce,
      load: () => listMine(this.api),
      validate: (id) => validateTicket(this.api, id),
      reopen: (id, message) => reopenTicket(this.api, id, message),
      onLoaded: (tickets) => this.setBadge(tickets),
      unsupported: (error) => {
        if (!isUnsupported(error)) return false;
        this.unsupported.add("mine");
        return true;
      },
      onClose: () => this.close(),
      onNew: () => {
        if (this.state !== "mine") return;
        if (this.panel) leave(this.panel, false);
        this.panel = null;
        if (this.options.screenshot !== false) void preloadCapture();
        this.startSelection();
      },
    });
    this.panel = panel.backdrop;
    this.reloadMine = panel.refresh;
    this.root.append(panel.backdrop);
    panel.focus();
  }

  /** Met à jour le point du lanceur, une fois après l'init puis à chaque ouverture. Silencieux en cas d'échec. */
  private async refreshBadge() {
    if (!this.launcher || this.destroyed || this.badgeLoading || this.unsupported.has("mine")) return;
    this.badgeLoading = true;
    try {
      const tickets = await listMine(this.quietApi);
      if (!this.destroyed) this.setBadge(tickets);
    } catch (error) {
      if (isUnsupported(error)) {
        this.unsupported.add("mine");
        this.mineButton?.remove();
      }
    } finally {
      this.badgeLoading = false;
    }
  }

  /** Compteur des tickets à valider sur le bouton « Mes retours » de la barre, s'il est affiché. */
  private paintMineButton() {
    const button = this.mineButton;
    if (!button) return;
    const waiting = this.toValidate;
    button.querySelector(".count")?.remove();
    if (waiting > 0) {
      button.append(h("span", { class: "count", "aria-hidden": "true" }, String(waiting)));
      button.setAttribute("aria-label", `${this.t.mine} (${this.t.toValidate(waiting)})`);
    } else {
      button.removeAttribute("aria-label");
    }
  }

  private setBadge(tickets: MyTicket[]) {
    this.toValidate = tickets.filter((ticket) => ticket.status === "to_validate").length;
    this.paintMineButton();
    this.paintLauncher();
  }

  /** Lanceur : « Signaler », ou « Reprendre » avec le nombre de captures d'un retour mis de côté ; point « à valider ». */
  private paintLauncher() {
    const t = this.t;
    const parked = this.parked;
    const shots = parked?.captures.length ?? 0;
    this.launcherText.textContent = parked ? t.resume : t.launcher;
    this.launcherCount.textContent = String(shots);
    this.launcherCount.hidden = !shots;
    const waiting = this.toValidate;
    this.launcherDot.hidden = waiting === 0;
    this.launcherDot.textContent = waiting > 9 ? "9+" : String(waiting);
    if (this.launcher) {
      if (waiting) setTip(this.launcher, t.toValidateHint(waiting));
      else clearTip(this.launcher);
    }
    const label = parked ? t.resumeLabel(shots) : t.launcher;
    this.launcher?.setAttribute("aria-label", waiting ? `${label} (${t.toValidate(waiting)})` : label);
    // Un seul retour à la fois : la dictée attend que celui-ci soit envoyé ou abandonné.
    if (this.dictateButton) this.dictateButton.hidden = !!parked;
  }

  private sentMessage(result: SubmitResult, report: SnapReport): string {
    if (report.duplicateOf) return this.t.commented(result.key);
    return report.review ? this.t.review.bugSent(result.key, result.agentNotified === true) : this.t.sent(result.key);
  }

  // ---------------------------------------------------------------------------
  // Recette : les tickets d'une colonne, vérifiés par le testeur
  // ---------------------------------------------------------------------------

  /** Panneau « Recette », chargé à la demande. L'app reste utilisable à côté. */
  private async showReview(focus = true) {
    this.state = "review";
    this.setLauncherVisible(false);
    const generation = this.generation;
    let reviewPanel: typeof import("./review").reviewPanel;
    try {
      ({ reviewPanel } = await import("./review"));
    } catch (error) {
      console.debug?.("[snapticket] recette indisponible", error);
      if (generation === this.generation && this.state === "review") {
        this.close();
        this.showToast(this.t.review.loadError, { tone: "pending" });
      }
      return;
    }
    if (generation !== this.generation || this.state !== "review" || this.destroyed) return; // fermé entre-temps
    const target = this.options.target;
    this.reviewMemory.open = true;
    this.saveReviewMemory();
    const panel = reviewPanel({
      movable: this.canMove,
      t: this.t,
      locale: this.locale,
      root: this.root,
      nonce: this.nonce,
      side: this.position.endsWith("left") ? "left" : "right",
      memory: this.reviewMemory,
      remember: () => this.saveReviewMemory(),
      load: (signal) => listReview(this.api, target, signal),
      detail: (id, signal) => getReview(this.api, target, id, signal),
      send: (action, input) => sendReview(this.api, target, action, input),
      onLoaded: (tickets) => this.setReviewCount(tickets),
      onBug: (ticket, criteria) => this.reportReviewBug(ticket, criteria),
      dictate: this.options.dictation === false ? undefined : (slot, end) => this.dictateReply(slot, end),
      explain: (error, ticket) => {
        const { needsIdentity, unavailable, gone, loadError } = this.t.review;
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return needsIdentity;
        if (!isUnsupported(error)) return loadError;
        return ticket ? gone : unavailable;
      },
      onClose: () => this.close(),
    });
    this.review = panel;
    this.host.toggleAttribute("data-reviewing", true); // les notifications se posent à côté du panneau
    this.panel = panel.element;
    this.root.append(panel.element);
    if (this.canMove) {
      const { element } = panel;
      this.stopMovePanel = movable({
        element,
        name: `${this.options.project}:review`,
        handle: "header",
        ignore: ".icon-btn",
        resize: { width: 300, height: 260 },
        // Écran étroit : le panneau est un bandeau en bas de l'écran.
        enabled: () => innerWidth > 560,
      });
    }
    if (focus) panel.focus();
  }

  private closeReview() {
    if (this.review) this.stopMovePanel?.();
    this.review?.destroy();
    this.review = null;
    this.host.removeAttribute("data-reviewing");
  }

  /** « Bug » depuis la recette : même parcours qu'un retour, mais il part en commentaire du ticket. */
  private reportReviewBug(ticket: ReviewTicket, criteria: CheckedCriterion[]) {
    if (this.state !== "review") return;
    this.closeReview();
    if (this.panel) leave(this.panel, false);
    this.panel = null;
    const type = this.types.find((item) => item.id === "bug") ?? this.types.find((item) => item.severity) ?? this.types[0]!;
    this.draft = { ...this.newDraft(), type: type.id, review: { ticket, criteria } };
    if (this.options.screenshot !== false) void preloadCapture();
    this.startSelection();
  }

  /** Compteur du bouton « Recette ». Silencieux en cas d'échec : le panneau, lui, explique. */
  private async refreshReviewCount() {
    if (!this.reviewButton || this.destroyed || this.state === "review") return;
    try {
      const { tickets } = await listReview(this.quietApi, this.options.target);
      if (!this.destroyed) this.setReviewCount(tickets);
    } catch {
      // Rien à afficher.
    }
  }

  private setReviewCount(tickets: ReviewTicket[]) {
    const waiting = tickets.filter(({ state }) => state === "pending" || state === "retest" || state === "answered").length;
    const count = this.reviewButton?.querySelector<HTMLElement>(".review-count");
    if (!count) return;
    const text = waiting > 99 ? "99+" : String(waiting);
    if (count.textContent !== text) {
      // Remplacé, pas réécrit : la pastille rebondit à chaque nouveau nombre.
      const next = count.cloneNode() as HTMLElement;
      next.textContent = text;
      count.replaceWith(next);
      next.hidden = waiting === 0;
    }
    const { title, toTest } = this.t.review;
    this.reviewButton!.setAttribute("aria-label", waiting ? `${title} (${toTest(waiting)})` : title);
  }

  /**
   * La mémoire de la recette appartient à un testeur, même après un rechargement : un autre repart de zéro. Un
   * utilisateur pas encore connu ne prouve rien : elle attend le nom suivant.
   */
  private claimReview(changed = false) {
    const user = this.identity;
    const owner = user ? fingerprint(user) : undefined;
    const memory = this.reviewMemory;
    if (changed || (owner && memory.owner && memory.owner !== owner)) {
      if (this.state === "review") this.close();
      Object.assign(memory, { checks: {}, drafts: undefined, ticket: undefined, open: false, owner });
      this.saveReviewMemory();
    } else if (owner && !memory.owner) memory.owner = owner;
  }

  private saveReviewMemory() {
    try {
      const { checks, owner } = this.reviewMemory;
      const key = `${REVIEW_STORAGE_KEY}:${this.options.project}`;
      const stored = parseReviewMemory(localStorage.getItem(key));
      if (stored.owner === owner) {
        // Un autre onglet a pu juger d'autres tickets entre-temps : ses avis restent, sauf où celui-ci a changé les siens.
        for (const id of new Set([...Object.keys(this.savedChecks), ...Object.keys(stored.checks)])) {
          if (checks[id] !== this.savedChecks[id]) continue;
          if (stored.checks[id]) checks[id] = stored.checks[id];
          else delete checks[id];
        }
      }
      this.savedChecks = { ...checks };
      sessionStorage.setItem(key, JSON.stringify(this.reviewMemory));
      localStorage.setItem(key, JSON.stringify({ checks, owner }));
    } catch {
      // Stockage indisponible : la mémoire vit le temps de la page.
    }
  }

  private removeCaptureUi() {
    for (const el of this.captureUi.splice(0)) el.remove();
  }

  private removeDialog(animate = false) {
    const current = this.dialog;
    this.dialog = null;
    current?.stop();
    if (current) leave(current.backdrop, animate);
  }

  // ---------------------------------------------------------------------------
  // Envoi
  // ---------------------------------------------------------------------------

  private async submit() {
    if (this.state !== "editing" || !this.draft || !this.dialog) return;
    const { sendButton, error, title } = this.dialog;
    const draft = this.draft;
    const t = this.t;

    if (!draft.title.trim() && !dictated(draft)) {
      showError(error, t.titleRequired);
      title.setAttribute("aria-invalid", "true");
      title.focus();
      return;
    }

    if (this.login.needed) {
      showError(error, t.login.expired);
      this.login.show();
      return;
    }

    const setSending = (sending: boolean) => {
      sendButton.disabled = sending;
      // aria-busy="true" (un attribut vide vaudrait false pour les lecteurs d'écran).
      if (sending) sendButton.setAttribute("aria-busy", "true");
      else sendButton.removeAttribute("aria-busy");
      if (sending) sendButton.replaceChildren(h("span", { class: "spinner", "aria-hidden": "true" }), t.sending);
      else sendButton.replaceChildren(...sendLabel(t, draft));
    };

    this.state = "sending";
    error.hidden = true;
    setSending(true);
    // Fermé (ou rouvert sur un autre brouillon) pendant une attente : ce résultat ne concerne plus personne.
    const stillSending = () => this.draft === draft && this.state === "sending";
    const abort = new AbortController();
    this.sendAbort = abort;
    const timer = setTimeout(() => abort.abort(new DOMException("Timeout", "TimeoutError")), SEND_TIMEOUT_MS);
    // Une image par capture qui la garde, dans l'ordre des captures.
    const screenshots = draft.captures.filter(hasImage).map((capture) => capture.screenshot!.blob);
    /** Rapport parti vers le serveur : seul un échec de l'envoi lui-même le met en file (pas beforeSend ni headers). */
    let sent: SnapReport | null = null;
    let session: string | null = null;

    try {
      let report: SnapReport | false = this.buildReport(draft);
      if (this.options.beforeSend) report = await this.options.beforeSend(report);
      if (!stillSending()) return;
      if (report === false) {
        this.state = "editing";
        setSending(false);
        return;
      }
      const headers = await this.requestHeaders();
      if (!stillSending()) return;
      session = headers.get(SESSION_HEADER);
      sent = report;
      const result = await sendReport({
        endpoint: this.options.endpoint,
        report,
        screenshots,
        attempt: ++draft.attempts,
        headers,
        credentials: this.options.credentials,
        signal: abort.signal,
      });
      if (!stillSending()) return;
      saveReporter(draft.reporter);
      // Bug de recette : retour au ticket, où le commentaire apparaît.
      if (draft.review) {
        delete this.reviewMemory.checks[draft.review.ticket.id];
        this.reviewMemory.sent = draft.review.ticket.id;
      }
      this.abandon();
      this.showToast(this.sentMessage(result, report), { url: result.url ?? (report.duplicateOf && draft.duplicate?.url) });
      this.options.onSubmitted?.(result, report);
    } catch (err) {
      if (!stillSending()) return; // fermé entre-temps
      // Réseau coupé, serveur saturé ou redémarré : le rapport attend dans le navigateur et repartira seul.
      const waitMs = err instanceof SubmitError ? err.retryInMs : undefined;
      if (sent && isRetryable(err) && (await this.outbox.add(sent, screenshots, draft.attempts, waitMs))) {
        if (!stillSending()) return;
        saveReporter(draft.reporter);
        this.abandon();
        this.showToast(waitMs ? t.limit.queued(minutes(waitMs)) : t.queued, { tone: "pending" });
        return;
      }
      if (!stillSending()) return;
      this.state = "editing";
      setSending(false);
      if (err instanceof SubmitError && err.status === 401 && err.message === LOGIN_REQUIRED) {
        // Reconnecté entre-temps (ou dans un autre onglet) : le retour repart avec la bonne session.
        if (this.login.expire(session)) return void this.submit();
        showError(error, t.login.expired);
        this.login.show();
        return;
      }
      const status = err instanceof SubmitError && err.status ? ` (${err.status})` : "";
      const gone = err instanceof SubmitError && err.status === 404 && (draft.review ? t.review.gone : draft.duplicate && t.targetGone);
      showError(error, waitMs ? t.limit.refused(minutes(waitMs)) : gone || `${t.error}${status}`);
      this.options.onError?.(err);
    } finally {
      clearTimeout(timer);
      if (this.sendAbort === abort) this.sendAbort = null;
    }
  }

  private buildReport(draft: Draft): SnapReport {
    const report: SnapReport = {
      version: 1,
      id: draft.id,
      project: this.options.project,
      type: draft.type,
      title: clip(draft.title.trim(), LIMITS.title),
      // La page de l'envoi (console, requêtes) ; chaque capture porte la sienne.
      page: { url: redactUrl(location.href), title: clip(document.title, LIMITS.pageTitle) },
      environment: draft.environment ?? collectEnvironment(this.options.env, this.options.release),
      // Présent même vide : le serveur s'y fie plutôt qu'à selection.
      captures: draft.captures.map((capture) => {
        const caption = capture.caption.replace(/\s+/g, " ").trim();
        return {
          ...capture.entry,
          ...(caption && { caption: clip(caption, LIMITS.caption) }),
          ...(capture.shapes?.length && { annotated: true }),
          hasImage: hasImage(capture),
        };
      }),
      createdAt: new Date().toISOString(),
    };
    const description = draft.description.trim();
    if (description) report.description = clip(description, LIMITS.description);
    const type = this.types.find((item) => item.id === draft.type);
    if (type?.severity && draft.severity) report.severity = draft.severity;
    // Copie de la capture 1, pour un serveur qui ne connaît pas encore captures.
    const first = draft.captures[0]?.entry;
    if (first?.area && first.scroll) {
      report.selection = { kind: first.kind, rect: first.area, scroll: first.scroll, ...(first.element && { element: first.element }) };
    }
    const dictation = draft.dictation && dictationOf(draft.dictation, draft.captures);
    if (dictation) report.dictation = dictation;

    const reporter = cleanReporter(this.user ?? draft.reporter);
    if (reporter) report.reporter = reporter;

    if (draft.technical) {
      const consoleEntries = this.recorder.console();
      const networkEntries = this.recorder.network();
      const steps = this.recorder.steps();
      if (consoleEntries.length) report.console = consoleEntries;
      if (networkEntries.length) report.network = networkEntries;
      if (steps.length) report.steps = steps;
    }
    const metadata = cleanMetadata(this.options.metadata?.());
    if (metadata) report.metadata = metadata;
    if (this.options.target) report.target = this.options.target;
    if (draft.review) {
      const { ticket, criteria } = draft.review;
      report.review = { ticketId: ticket.id, ...(criteria.length && { criteria }) };
    } else if (draft.duplicate) report.duplicateOf = { ticketId: draft.duplicate.id };
    return report;
  }

  /** En-têtes de l'option headers (réévalués à chaque appel : jeton frais). */
  private async userHeaders(): Promise<HeaderMap | undefined> {
    const own = typeof this.options.headers === "function" ? await this.options.headers() : this.options.headers;
    return { ...own, ...this.login.headers() };
  }

  /** Session absente ou expirée. true : une autre la remplace déjà, l'appel peut repartir. */
  private loginRequired(sent: string | null): boolean {
    if (this.login.expire(sent)) return true;
    this.askLogin();
    return false;
  }

  /** Demande de se connecter, si le testeur vient d'agir : ni au chargement, ni pour une requête de fond. */
  private askLogin() {
    if (!this.destroyed && this.state !== "idle" && Date.now() - this.gestureAt < GESTURE_MS) this.login.show();
  }

  private loginChanged() {
    if (this.destroyed || !this.login) return;
    if (this.draft && this.dialog) this.paintReporter(this.draft);
    if (this.login.needed) return;
    const account = this.identity;
    if (this.login.required && !account) return; // le nom suit (check)
    // Autre compte : ni le retour mis de côté ni les critères jugés ne sont les siens.
    if (this.canReview) this.claimReview();
    if (this.parked && this.parkedOwner && account && account !== this.parkedOwner) {
      this.dropParked();
      this.paintLauncher();
    }
    // Les retours refusés faute de connexion peuvent repartir, et les panneaux se remplir.
    void this.outbox?.flush(true);
    if (this.state === "mine") this.reloadMine?.();
    else if (this.state === "review") this.review?.refresh();
  }

  /** En-têtes de l'envoi : ceux de l'app, plus la clé du testeur. */
  private async requestHeaders(): Promise<Headers> {
    const headers = new Headers(await this.userHeaders());
    const key = testerKey();
    if (key) headers.set(KEY_HEADER, key);
    return headers;
  }

  /** Renvoi d'un rapport en file : mêmes en-têtes et mêmes règles que l'envoi direct. */
  private async sendQueued(report: SnapReport, screenshots: Blob[], attempt: number) {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(new DOMException("Timeout", "TimeoutError")), SEND_TIMEOUT_MS);
    try {
      return await sendReport({
        endpoint: this.options.endpoint,
        report,
        screenshots,
        attempt,
        headers: await this.requestHeaders(),
        credentials: this.options.credentials,
        signal: abort.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private showToast(message: string, options: { url?: string; tone?: "success" | "pending"; sticky?: boolean } = {}) {
    if (this.toast) leave(this.toast, false);
    clearTimeout(this.toastTimer);
    const link = safeUrl(options.url)
      ? h("a", { href: options.url, target: "_blank", rel: "noopener noreferrer" }, this.t.viewTicket)
      : null;
    const toast = h(
      "div",
      { class: `toast pos-${this.position}`, role: "status" },
      options.tone === "pending" ? h("span", { class: "dot pending" }) : h("span", { class: "dot" }, icon(ICONS.check)),
      h("span", {}, message),
      link,
      h(
        "button",
        { class: "icon-btn", "data-motion": "close", type: "button", "aria-label": this.t.close, onclick: () => leave(toast, true) },
        icon(ICONS.close),
      ),
    );
    this.root.append(toast);
    this.toast = toast;
    if (!options.sticky) this.toastTimer = setTimeout(() => leave(toast, true), TOAST_MS);
  }

  // ---------------------------------------------------------------------------
  // Divers
  // ---------------------------------------------------------------------------

  /** Clavier de la page (le bouclier traite celui du widget, avec la même logique et avant son clone). */
  private onWindowKeydown = (e: KeyboardEvent) => {
    if (!e.composedPath?.().includes(this.host)) this.onKey(e);
  };

  /** Raccourci, Échap et touches de défilement. Renvoie true si la touche est consommée (arrêtée ici). */
  private onKey(e: KeyboardEvent): boolean {
    if (this.login.shown) {
      if (e.key !== "Escape") return false;
      e.preventDefault();
      e.stopPropagation();
      this.login.close();
      return true;
    }
    // Le raccourci ne se déclenche pas pendant une saisie (champ de la page ou du formulaire) : Alt+Maj+S
    // tape un caractère sur macOS, et fermer le formulaire ferait perdre le brouillon.
    if (this.matchesHotkey?.(e) && !isEditable(e.composedPath?.()[0] ?? e.target)) {
      e.preventDefault();
      if (this.state === "idle") this.open();
      else if (!this.dictation) this.close(); // une dictée ne s'interrompt que par ses propres boutons
      return true;
    }
    // L'éditeur d'annotations traite Échap lui-même (abandon du texte en cours, puis fermeture de l'éditeur).
    // Pendant la dictée et la recette, l'app reste utilisable : son Échap lui appartient.
    // La recherche de ticket se ferme d'abord ; le formulaire, à l'Échap suivant.
    if (e.key === "Escape" && (e.composedPath?.()[0] as Element | undefined)?.closest?.(".finder")) return false;
    if (e.key === "Escape" && (this.annotating || this.state === "dictating" || this.state === "review")) return false;
    if (e.key === "Escape" && this.state !== "idle" && this.state !== "sending") {
      e.preventDefault();
      e.stopPropagation();
      // Ajout d'une capture (depuis le formulaire ou la dictée) : retour à ce qui l'a lancé.
      if ((this.adding || this.dictation) && /^(selecting|delayed|capturing)$/.test(this.state)) this.cancelSelection();
      else this.abandon();
      return true;
    }
    if (this.state === "capturing" && SCROLL_KEYS.has(e.key)) e.preventDefault();
    return false;
  }

  private setLauncherVisible(visible: boolean) {
    if (this.dock) this.dock.hidden = !visible;
    if (this.launcher) this.launcher.hidden = !visible;
  }

  private accent(): string {
    const value = getComputedStyle(this.host).getPropertyValue("--st-accent").trim();
    return value || this.options.accentColor || "#339be3";
  }
}

// -----------------------------------------------------------------------------

function choice(name: string, value: string, label: string, checked: boolean, onSelect: () => void, mark?: Element | false) {
  const input = h("input", { type: "radio", name, value });
  input.checked = checked;
  input.addEventListener("change", () => {
    if (input.checked) onSelect();
  });
  return h("label", { class: "choice" }, input, h("span", {}, mark, label));
}

const isMac = () => typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

/** « Envoyer » ou « Ajouter à APP-12 », et son raccourci clavier pour ceux qui le voient. */
const sendLabel = (t: Messages, draft: Draft): (string | HTMLElement)[] => [draft.duplicate ? t.addTo(draft.duplicate.key) : t.send, h("kbd", { "aria-hidden": "true" }, isMac() ? "⌘ ↵" : "Ctrl ↵")];

function rectBetween(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    width: Math.abs(a.x - b.x),
    height: Math.abs(a.y - b.y),
  };
}

function rectOf(el: Element): Rect {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}

/** "alt+shift+s", "mod+k"… mod = Cmd sur macOS, Ctrl ailleurs. Comparé sur e.code : indépendant du clavier. */
export function parseHotkey(spec: string): (e: KeyboardEvent) => boolean {
  const parts = spec.toLowerCase().split("+").map((part) => part.trim());
  const key = parts.pop() ?? "";
  const mac = isMac();
  const want = {
    alt: parts.includes("alt") || parts.includes("option"),
    shift: parts.includes("shift"),
    ctrl: parts.includes("ctrl") || (parts.includes("mod") && !mac),
    meta: parts.includes("meta") || parts.includes("cmd") || (parts.includes("mod") && mac),
  };
  const code = /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : /^[0-9]$/.test(key) ? `Digit${key}` : null;
  return (e) =>
    e.altKey === want.alt &&
    e.shiftKey === want.shift &&
    e.ctrlKey === want.ctrl &&
    e.metaKey === want.meta &&
    (code ? e.code === code : e.key.toLowerCase() === key);
}

/** Testeur mémorisé. La valeur stockée est revalidée : une autre version, ou un autre script, a pu l'écrire. */
function loadReporter(): Reporter {
  try {
    const raw = localStorage.getItem(REPORTER_STORAGE_KEY);
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const { name, email } = value as Record<string, unknown>;
    return {
      ...(typeof name === "string" && { name: clip(name, LIMITS.reporterName) }),
      ...(typeof email === "string" && { email: clip(email, LIMITS.reporterEmail) }),
    };
  } catch {
    return {};
  }
}

/** Mémoire du panneau de recette : l'onglet d'abord ; sinon les avis d'une visite précédente, un ticket commencé reste « En cours ». */
function loadReviewMemory(project: string): ReviewMemory & { open?: boolean } {
  try {
    const key = `${REVIEW_STORAGE_KEY}:${project}`;
    return parseReviewMemory(sessionStorage.getItem(key) ?? localStorage.getItem(key));
  } catch {
    return { checks: {} };
  }
}

/** Revalidée comme tout ce qui vient d'un stockage. */
function parseReviewMemory(saved: string | null): ReviewMemory & { open?: boolean } {
  try {
    const value = JSON.parse(saved ?? "null") as Record<string, unknown> | null;
    const checks = Object.entries(value?.checks ?? {}).filter(([, marks]) => typeof marks === "string" && /^[0-9a-z]{1,7}:[01-]{1,50}$/.test(marks));
    const text = (draft: unknown) => (typeof draft === "string" && draft ? draft.slice(0, 5000) : undefined);
    const drafts = Object.entries(value?.drafts ?? {})
      .slice(-50)
      .map(([id, draft]) => [id, { reply: text((draft as ReviewDraft | null)?.reply), question: text((draft as ReviewDraft | null)?.question) }]);
    return {
      checks: Object.fromEntries(checks.slice(-200)) as Record<string, string>,
      ...(drafts.length && { drafts: Object.fromEntries(drafts) as Record<string, ReviewDraft> }),
      ...(typeof value?.ticket === "string" && { ticket: value.ticket }),
      ...(typeof value?.owner === "string" && { owner: value.owner }),
      ...(value?.open === true && { open: true }),
    };
  } catch {
    return { checks: {} };
  }
}
type ReviewDraft = NonNullable<ReviewMemory["drafts"]>[string];

function saveReporter(reporter: Reporter) {
  const clean = cleanReporter(reporter);
  if (!clean) return;
  try {
    localStorage.setItem(REPORTER_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // Stockage indisponible (navigation privée…) : on redemandera.
  }
}

function cleanReporter(reporter: Reporter): Reporter | undefined {
  const name = typeof reporter.name === "string" ? clip(reporter.name.trim(), LIMITS.reporterName) : "";
  const email = typeof reporter.email === "string" ? clip(reporter.email.trim(), LIMITS.reporterEmail) : "";
  if (!name && !email) return undefined;
  return { ...(name && { name }), ...(email && { email }) };
}

/** Champ de saisie (y compris dans notre shadow root) : le raccourci clavier y est ignoré. */
function isEditable(target: EventTarget | null | undefined): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !["checkbox", "radio", "button", "submit", "reset", "range", "color", "file", "image"].includes(target.type);
  }
  return (target as HTMLElement).isContentEditable === true || target.closest('[contenteditable]:not([contenteditable="false"])') !== null;
}

const stopPropagation = (e: Event) => e.stopPropagation();
/** Appui sans prise de focus (mousedown annulé) : le bouton de l'app qui l'a garde, son menu ne se ferme pas. */
const keepFocus = (e: Event) => e.preventDefault();

/** Nom lisible d'un élément pour la légende : fichier source, sinon son texte, sinon la fin du sélecteur. */
export function elementName(el: ElementInfo): string {
  if (el.source) return el.source;
  const text = (el.ariaLabel ?? el.text)?.replace(/\s+/g, " ").trim();
  if (text) return `${el.tag} « ${text.length > 48 ? `${text.slice(0, 47)}…` : text} »`;
  // Dernier maillon, y compris après une frontière de shadow root (" >>> ").
  return el.selector.split(/\s+>{1,3}\s+/).pop() ?? el.tag;
}

/** Affiche le message d'erreur et rejoue son animation, même s'il était déjà visible. */
function showError(error: HTMLElement, message: string) {
  error.textContent = message;
  error.hidden = true;
  void error.offsetWidth;
  error.hidden = false;
}

/** Aperçu de la capture. Si la CSP de la page refuse les URL blob:, on se rabat sur une data URL. */
function previewImage(screenshot: Screenshot, alt: string): HTMLImageElement {
  const img = h("img", { src: screenshot.url, alt });
  img.addEventListener(
    "error",
    () => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === "string") img.src = reader.result;
      };
      reader.readAsDataURL(screenshot.blob);
    },
    { once: true },
  );
  return img;
}

function releaseScreenshot(screenshot: Screenshot | null | undefined) {
  if (screenshot) URL.revokeObjectURL(screenshot.url);
}

const releaseCapture = (capture: DraftCapture) => releaseScreenshot(capture.screenshot);
const releaseDraft = (draft: Draft | null | undefined) => draft?.captures.forEach(releaseCapture);

/** L'image de la capture part avec le rapport. */
const hasImage = (capture: DraftCapture) => capture.include && capture.screenshot !== null;

/** Chemin lisible d'une URL déjà nettoyée. */
function pathOf(url: string): string {
  try {
    const { pathname, search } = new URL(url);
    return pathname + search;
  } catch {
    return url;
  }
}

/** Langue de la dictée : celle du widget, précisée par celle du navigateur quand elles concordent (fr-CA). */
export function dictationLang(locale: Locale): string {
  const browser = typeof navigator === "undefined" ? "" : navigator.language || "";
  if (browser.toLowerCase().startsWith(`${locale}-`)) return browser;
  return locale === "fr" ? "fr-FR" : "en-US";
}

/** Le brouillon porte une dictée avec du texte : le titre devient facultatif. */
const dictated = (draft: Draft) => !!draft.dictation?.transcript.trim();

/** Durée bornée comme sur le serveur (une heure). */
const msOf = (ms: number) => Math.min(LIMITS.dictationMs, Math.max(0, Math.round(ms) || 0));

/** Dictée du rapport : les phrases citent leur capture par son index actuel (une capture supprimée n'est plus citée). */
function dictationOf(dictation: DraftDictation, captures: DraftCapture[]): Dictation | undefined {
  const transcript = clip(dictation.transcript.trim(), LIMITS.transcript);
  if (!transcript) return undefined;
  // Transcription corrigée : elle seule fait foi, les phrases d'origine ne lui correspondent plus.
  const segments = dictation.edited
    ? []
    : dictation.segments.slice(0, LIMITS.segments).map(({ atMs, text, capture }) => {
        const index = capture ? captures.indexOf(capture) : -1;
        return { atMs: msOf(atMs), text: clip(text, LIMITS.segment), ...(index >= 0 && { capture: index }) };
      });
  return {
    transcript,
    // BCP 47 seulement (fr-FR) : une langue mal écrite dans les options ne fait pas rejeter le retour.
    lang: dictation.lang.replace(/[^A-Za-z0-9-]/g, "-").slice(0, 50),
    engine: dictation.engine,
    durationMs: msOf(dictation.durationMs),
    ...(segments.length && { segments }),
  };
}

