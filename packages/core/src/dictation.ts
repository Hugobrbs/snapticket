import type { AudioCapture, CaptureHandlers } from "./audio";
import { styles } from "./dictation-styles";
import { applyStyles, h, icon, ICONS, resize, setTip } from "./dom";
import type { Messages } from "./i18n";
import { movable } from "./move";
import type { Locale } from "./types";

// =============================================================================
// Dictée vocale : le testeur décrit le problème à voix haute, capture ce qu'il montre, et l'app reste utilisable
// pendant qu'il parle (une pastille dans un coin, rien qui bloque la page). Chargée à la demande.
//
// Transcription par le serveur de recette quand il la propose (?action=voice) : le son part par morceaux vers
// le serveur de l'équipe, qui renvoie le texte et ne garde rien. Elle marche dans tous les navigateurs, sans
// rien installer. Sinon, la reconnaissance du navigateur : sur l'appareil par défaut (SpeechRecognition,
// processLocally), sans service vocal ; le service en ligne du navigateur seulement si le projet l'autorise
// (cloud: true). Dans tous les cas, seul le texte entre dans le retour, jamais le son. Le micro est coupé à
// « Terminer », à « Annuler », à la fermeture du widget et quand la page s'en va.
// =============================================================================

// Textes propres à la dictée : chargés avec elle, pas dans le widget de base.
const fr = {
  title: "Dictée en cours",
  about: "Où va le son ?",
  preparing: "Préparation du micro…",
  listening: "Parlez : décrivez ce que vous faites et ce qui ne va pas.",
  listeningInline: "Parlez : vous relirez le texte avant de l'envoyer.",
  cloudNote: "La reconnaissance passe par le service en ligne du navigateur : il reçoit le son, seul le texte part dans le retour.",
  install: (lang: string) =>
    `La dictée se fait sur votre appareil. Téléchargez une fois le modèle vocal (${lang}) : rien n'est envoyé à un service vocal.`,
  download: "Télécharger le modèle",
  downloading: "Téléchargement du modèle vocal…",
  downloadOnce: "Une seule fois pour cette langue : ensuite, la dictée démarre tout de suite, même sans connexion.",
  downloadSlow: "C'est plus long que d'habitude. Vous pouvez annuler et écrire votre retour en attendant.",
  ready: "Dictée terminée",
  attached: (count: number) => (count ? `${count} capture${count > 1 ? "s" : ""} jointe${count > 1 ? "s" : ""}` : "Sans capture"),
  create: "Créer le ticket",
  review: "Relire",
  reviewHint: "Ouvrir le formulaire : corriger le texte, ajouter un titre, choisir un ticket existant",
  unsupported:
    "La dictée vocale n'est pas disponible dans ce navigateur. Ouvrez la page dans Google Chrome (ordinateur, version récente) pour l'utiliser.",
  denied: "Le micro est refusé pour ce site. Autorisez-le (icône à gauche de l'adresse), puis relancez la dictée.",
  noMic: "Aucun micro détecté. Branchez-en un ou vérifiez les réglages du son, puis relancez la dictée.",
  language: (lang: string) =>
    `La dictée sur l'appareil ne prend pas en charge la langue « ${lang} » dans ce navigateur. Écrivez votre retour, ou essayez avec Google Chrome à jour.`,
  installFailed: "Le modèle vocal n'a pas pu être téléchargé. Vérifiez la connexion et l'espace disque, puis réessayez.",
  network: "Le service de dictée est injoignable. Vérifiez la connexion, puis réessayez.",
  failed: "La dictée s'est arrêtée de façon inattendue. Ce qui a été dicté est gardé.",
  transcribing: "Transcription…",
  finishing: "Transcription des derniers mots…",
  hubNote:
    "Le son part vers le serveur de recette de votre équipe pour être transcrit, puis il est effacé : il n'est ni gardé ni joint au ticket.",
  lost: (count: number) => (count > 1 ? `${count} passages n'ont pas pu être transcrits.` : "Un passage n'a pas pu être transcrit."),
  hubUnavailable: "La transcription par le serveur de recette n'est pas disponible. Écrivez votre retour, ou réessayez plus tard.",
  noAudio: "Ce navigateur ne donne pas accès au micro sur cette page (une adresse en https est nécessaire). Écrivez votre retour.",
};
const en: typeof fr = {
  title: "Dictating",
  about: "Where does the audio go?",
  preparing: "Getting the microphone ready…",
  listening: "Speak: describe what you are doing and what goes wrong.",
  listeningInline: "Speak: you can check the text before sending it.",
  cloudNote: "Recognition uses the browser's online service: it receives the audio, only the text goes into the report.",
  install: (lang) => `Dictation runs on your device. Download the voice model (${lang}) once: nothing is sent to a speech service.`,
  download: "Download the model",
  downloading: "Downloading the voice model…",
  downloadOnce: "Only once for this language: after that, dictation starts right away, even offline.",
  downloadSlow: "This is taking longer than usual. You can cancel and type your report meanwhile.",
  ready: "Dictation finished",
  attached: (count) => (count ? `${count} screenshot${count > 1 ? "s" : ""} attached` : "No screenshot"),
  create: "Create the ticket",
  review: "Review",
  reviewHint: "Open the form: fix the text, add a title, pick an existing ticket",
  unsupported:
    "Voice dictation isn't available in this browser. Open the page in Google Chrome (desktop, recent version) to use it.",
  denied: "The microphone is blocked for this site. Allow it (icon left of the address bar), then start dictation again.",
  noMic: "No microphone found. Plug one in or check your sound settings, then start dictation again.",
  language: (lang) =>
    `On-device dictation doesn't support "${lang}" in this browser. Type your report, or try an up-to-date Google Chrome.`,
  installFailed: "The voice model couldn't be downloaded. Check your connection and disk space, then try again.",
  network: "The dictation service can't be reached. Check your connection, then try again.",
  failed: "Dictation stopped unexpectedly. What you dictated is kept.",
  transcribing: "Transcribing…",
  finishing: "Transcribing the last words…",
  hubNote: "The audio goes to your team's feedback server to be transcribed, then it is deleted: it is neither kept nor attached to the ticket.",
  lost: (count) => (count > 1 ? `${count} passages couldn't be transcribed.` : "One passage couldn't be transcribed."),
  hubUnavailable: "Transcription by the feedback server isn't available. Type your report, or try again later.",
  noAudio: "This browser doesn't give access to the microphone on this page (an https address is required). Type your report.",
};
const MESSAGES: Record<Locale, typeof fr> = { fr, en };

export type DictationMessages = typeof fr;

export interface DictationResult {
  transcript: string;
  lang: string;
  engine: "local" | "cloud" | "hub";
  durationMs: number;
  /** capture : index de la capture prise pendant la phrase. */
  segments: Array<{ atMs: number; text: string; capture?: number }>;
}

export interface DictationHost {
  root: ShadowRoot;
  /** Dictée dans un champ (réponse de recette) : la zone qui la reçoit, vidée par l'appelant. Sans capture ni question finale. */
  inline?: HTMLElement;
  t: Messages;
  locale: Locale;
  nonce?: string;
  position: string;
  /** Nom de la position mémorisée, ou false : la pastille reste dans son coin. */
  movable: string | false;
  lang: string;
  cloud: boolean;
  /** Qui transcrit : voir DictationOptions.engine. */
  engine: "auto" | "hub" | "browser";
  maxDurationMs?: number;
  /** Le serveur transcrit-il ? null : non (ou injoignable). */
  voice(): Promise<{ maxChunkMs: number; live?: boolean } | null>;
  /**
   * Un morceau WAV transcrit par le serveur. Ne rejette pas : retry pour une panne passagère (serveur occupé,
   * réseau), lost pour un refus qui ne passera pas mieux la fois suivante, login si le testeur doit se reconnecter :
   * le son attend. live : passage encore en cours.
   */
  transcribe(wav: Uint8Array, signal: AbortSignal, live?: boolean): Promise<{ text: string } | { error: "retry" | "lost" | "login" }>;
  /** Connexion demandée au testeur, à l'écran en ce moment. */
  askingLogin?(): boolean;
  /** Captures déjà prises. */
  captures(): number;
  canCapture(): boolean;
  /** Lance la sélection d'une capture : la reconnaissance continue pendant ce temps. */
  addCapture(): void;
  /** Types de retour proposés à la fin, le premier choisi. Vide : pas de choix. */
  types: Array<{ id: string; label: string; icon?: string }>;
  /** La suite, choisie après « Terminer » : créer le ticket tout de suite, ou ouvrir le formulaire. */
  done(result: DictationResult, next: "send" | "form", type?: string): void;
  /** « Annuler » ou « Fermer » : tout est abandonné. */
  cancel(): void;
}

export interface DictationSession {
  /** Capture prise : rattachée à la phrase en cours. */
  captured(index: number): void;
  /** Sélection en cours : les boutons attendent. */
  setBusy(busy: boolean): void;
  /** Coupe le micro et retire la pastille, sans suite (fermeture, destroy). */
  stop(): void;
}

/** Ce qu'on utilise de SpeechRecognition (Chrome, Edge) et de webkitSpeechRecognition (Safari). */
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onresult: ((event: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  /** Début et fin de parole détectés (Chrome, Safari) : animent le micro, rien de plus. */
  onspeechstart?: (() => void) | null;
  onspeechend?: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type Availability = "available" | "downloadable" | "downloading" | "unavailable";

/**
 * Modèle demandé : « dictation » (parole continue, un locuteur) ; « command » (phrases courtes) est le défaut
 * du navigateur, moins bon pour décrire un problème. Un navigateur qui ne connaît pas quality l'ignore.
 */
type Quality = "command" | "dictation" | "conversation";
interface ModelOptions {
  langs: string[];
  processLocally: boolean;
  quality?: Quality;
}

interface RecognitionClass {
  new (): Recognition;
  available?(options: ModelOptions): Promise<Availability>;
  install?(options: ModelOptions): Promise<boolean>;
}

/** Durée après laquelle le téléchargement du modèle est signalé comme long. */
const SLOW_DOWNLOAD_MS = 60_000;

export const DEFAULT_MAX_DURATION_MS = 5 * 60_000;
/** Après stop(), délai d'attente des derniers résultats avant de conclure quand même. */
const STOP_GRACE_MS = 1500;
/** Redémarrages automatiques tolérés sur cette fenêtre : au-delà, la reconnaissance est en échec. */
const RESTARTS = { max: 5, windowMs: 10_000 };
/** Morceaux envoyés en même temps : deux suffisent à suivre la parole sans charger le serveur. */
const MAX_SENDS = 2;
/** Nouvelles tentatives après un refus passager (503, réseau), espacées de 1, 2 puis 4 s. */
const RETRIES = 3;
/** Session expirée pendant la dictée : délai entre deux essais. */
const LOGIN_WAIT_MS = 1000;
const BACKOFF_MS = 1000;
/** Texte en direct : pause entre deux aperçus du passage en cours, et pause la plus longue si le serveur peine. */
const LIVE = { pauseMs: 350, maxPauseMs: 8000 };
/** « Terminer » : attente maximale des derniers textes, après quoi on conclut avec ce qu'on a. */
const FINISH_WAIT_MS = 30_000;

type Engine = DictationResult["engine"];
/** Suite au clic sur « Dicter » : démarrer, proposer le modèle vocal, ou expliquer ce qui manque. */
export type EnginePlan = { start: Engine } | { install: true; quality?: Quality } | { error: string };

/** Le navigateur peut-il capter le micro pour le serveur ? (non : page en http, navigateur très ancien) */
export function canRecord(): boolean {
  const scope = window as unknown as { AudioContext?: unknown; webkitAudioContext?: unknown };
  return typeof navigator.mediaDevices?.getUserMedia === "function" && !!(scope.AudioContext ?? scope.webkitAudioContext);
}

function classes(): { local?: RecognitionClass; any?: RecognitionClass } {
  const scope = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return { local: scope.SpeechRecognition, any: scope.SpeechRecognition ?? scope.webkitSpeechRecognition };
}

/**
 * Moteur de la dictée. Sur l'appareil s'il est disponible (ou téléchargeable) pour la langue ; sinon le service
 * en ligne du navigateur, seulement avec cloud ; sinon un message qui dit quoi faire.
 */
export async function planEngine(lang: string, cloud: boolean, m: DictationMessages): Promise<EnginePlan> {
  const { local, any } = classes();
  if (!any) return { error: m.unsupported };
  if (local && typeof local.available === "function") {
    const check = async (quality?: Quality): Promise<Availability> => {
      try {
        return await local.available!({ langs: [lang], processLocally: true, ...(quality && { quality }) });
      } catch {
        return "unavailable"; // langue invalide (SyntaxError) : comme une langue non prise en charge
      }
    };
    // Modèle de dictée d'abord ; à défaut, celui des commandes, qui reconnaît aussi une parole continue.
    let quality: Quality | undefined = "dictation";
    let status = await check(quality);
    if (status === "unavailable") {
      quality = undefined;
      status = await check();
    }
    if (status === "available") return { start: "local" };
    // « downloadable » couvre aussi un modèle déjà installé, que seul install() révèle : on le propose une fois.
    if (status === "downloadable" || status === "downloading") return { install: true, ...(quality && { quality }) };
    return cloud ? { start: "cloud" } : { error: m.language(lang) };
  }
  // Pas de reconnaissance sur l'appareil vérifiable (Safari, Chrome ancien) : en ligne, si le projet l'accepte.
  return cloud ? { start: "cloud" } : { error: m.unsupported };
}

/**
 * Un morceau de parole transcrit par le serveur. Le son reste en mémoire le temps de l'envoi, puis il est
 * oublié : rien dans IndexedDB ni dans la file hors ligne.
 */
interface Piece {
  /** Début du morceau, en ms depuis le début de la dictée. */
  atMs: number;
  /** open : la voix continue ; queued : prêt à partir ; sending ; done : texte reçu ; lost : abandonné. */
  state: "open" | "queued" | "sending" | "done" | "lost";
  text: string;
  /** Aperçu en direct, remplacé par text. */
  draft?: string;
  capture?: number;
  wav?: Uint8Array;
}

const clock = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

export function dictate(host: DictationHost): DictationSession {
  const { t, root, lang } = host;
  const m: DictationMessages = MESSAGES[host.locale] ?? MESSAGES.fr;
  applyStyles(root, styles, host.nonce);
  // 5 min par défaut, une heure au plus (plafond du serveur).
  const maxMs = Math.min(host.maxDurationMs && host.maxDurationMs > 0 ? host.maxDurationMs : DEFAULT_MAX_DURATION_MS, 3_600_000);
  const Class = classes();

  const panel = h("section", { class: host.inline ? "dictation inline" : `dictation pos-${host.position}`, role: "region", "aria-label": m.title, "data-movable": !!host.movable });
  (host.inline ?? root).append(panel);
  const stopMove =
    host.movable &&
    movable({
      element: panel,
      name: host.movable,
      handle: ".dict-head",
      ignore: ".tip",
    });

  let engine: Engine = "local";
  let recognition: Recognition | null = null;
  let closed = false;
  /** Le testeur veut que la reconnaissance tourne (redémarrée si elle s'arrête d'elle-même). */
  let listening = false;
  let finishing = false;
  let startedAt = 0;
  /** Fin de l'écoute : la durée ne compte pas le temps passé ensuite sur un message ou une question. */
  let endedAt: number | null = null;
  let ticker: ReturnType<typeof setInterval> | undefined;
  /** Chrono du téléchargement du modèle (le navigateur ne donne pas d'avancement). */
  let downloadTicker: ReturnType<typeof setInterval> | undefined;
  /** Modèle à installer, choisi par planEngine. */
  let quality: Quality | undefined;
  /** Fin de l'animation « voix détectée », faute de nouveau résultat. */
  let quietTimer: ReturnType<typeof setTimeout> | undefined;
  let grace: ReturnType<typeof setTimeout> | undefined;
  let restarts: number[] = [];
  /** Résultats définitifs déjà pris dans la session de reconnaissance courante. */
  let committed = 0;
  const segments: DictationResult["segments"] = [];
  let interim = "";
  /** Début de la phrase en cours, en ms depuis le début de la dictée. */
  let phraseAt: number | null = null;
  /** Capture prise pendant la phrase en cours : elle lui sera rattachée. */
  let pending: number | null = null;
  let busy = false;
  let concluded = false;
  /** Dictée terminée, en attente du choix de la suite. */
  let ready: DictationResult | null = null;
  let type = host.types[0]?.id;

  // Transcription par le serveur : morceaux de parole, dans l'ordre, du micro jusqu'au texte.
  let pieces: Piece[] = [];
  let capture: AudioCapture | null = null;
  let sends = new AbortController();
  let sendCount = 0;
  let lost = 0;
  /** Niveau du micro (0 à 1) : cible et valeur affichée, lissée d'une image à l'autre. */
  let level = 0;
  let shownLevel = 0;
  let frame = 0;
  const reducedMotion = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Éléments de l'état « écoute ».
  const text = h("p", { class: "dict-text" });
  const time = h("span", { class: "dict-time" }, "0:00");
  const captureButton = h(
    "button",
    { class: "btn small", type: "button", onclick: () => !busy && host.canCapture() && host.addCapture() },
    icon(ICONS.camera),
    t.addCapture,
  );

  const elapsed = () => (startedAt ? (endedAt ?? performance.now()) - startedAt : 0);
  /** Morceaux transcrits, et captures rattachées à un morceau sans texte (perdu, ou silence pour Whisper). */
  const hubSegments = (): DictationResult["segments"] =>
    pieces.flatMap((piece) => {
      // Passage perdu, ou pas revenu à temps : son aperçu vaut mieux que rien.
      const said = piece.state === "done" ? piece.text : piece.state === "lost" || concluded ? (piece.draft ?? "") : "";
      if (!said && piece.capture === undefined) return [];
      return [{ atMs: piece.atMs, text: said, ...(piece.capture !== undefined && { capture: piece.capture }) }];
    });
  const spoken = () => (engine === "hub" ? hubSegments() : segments);
  const transcript = () => spoken().map((segment) => segment.text).filter(Boolean).join(" ");
  /** Morceaux pas encore revenus du serveur. */
  const waiting = () => pieces.some((piece) => piece.state === "queued" || piece.state === "sending");
  let shownWords: string[] = [];
  const lostNote = h("p", { class: "dict-note dict-lost", role: "status", hidden: true });

  /**
   * Remplace le contenu de la pastille. Le focus suit s'il y était, s'il s'est perdu (le bouton « Dicter » a
   * disparu) ou si on le demande ; jamais pris à un champ de l'app où le testeur écrit.
   */
  const show = (focus: boolean, ...children: Array<HTMLElement | false>) => {
    const active = document.activeElement;
    const lost = !active || active === document.body || (active === root.host && !panel.contains(root.activeElement));
    const inside = panel.contains(root.activeElement);
    panel.classList.remove("listening");
    const fill = () => panel.replaceChildren(...children.filter((child): child is HTMLElement => !!child));
    if (host.inline) resize(panel, fill); // le fil de discussion s'ouvre en douceur
    else fill();
    if (inside || lost || focus) {
      (panel.querySelector<HTMLElement>(".btn.primary") ?? panel.querySelector<HTMLElement>(".btn"))?.focus({ preventScroll: true });
    }
  };
  const actions = (...buttons: Array<HTMLElement | false>) =>
    h("div", { class: "dict-actions" }, ...buttons.filter((button): button is HTMLElement => !!button));
  const button = (label: string, onclick: () => void, primary = false) =>
    h("button", { class: primary ? "btn small primary" : "btn small ghost", type: "button", onclick }, label);
  const cancelButton = () => button(t.cancel, cancel);

  const paintText = () => {
    const said = transcript();
    // Hub : ce qui se dit s'affiche en direct, puis le texte définitif le remplace, passage par passage. Sans
    // aperçu, « Transcription… » tant qu'un morceau est en route.
    const drafts = engine === "hub" && !concluded ? pieces.filter((p) => p.state !== "done" && p.state !== "lost" && p.draft).map((p) => p.draft) : [];
    const next = drafts.join(" ") || (engine === "hub" ? (waiting() ? m.transcribing : "") : interim);
    // Seuls les mots nouveaux apparaissent en fondu : ceux déjà lus ne bougent pas.
    const words = next.split(" ");
    let same = 0;
    while (same < words.length && words[same] === shownWords[same]) same++;
    shownWords = words;
    const fresh = words.slice(same).join(" ");
    const kept = words.slice(0, same).join(" ");
    text.replaceChildren(
      said,
      kept && h("span", { class: "interim" }, `${said ? " " : ""}${kept}`),
      fresh && h("span", { class: "interim fresh" }, `${said || kept ? " " : ""}${fresh}`),
    );
    if (!said && !next) text.append(h("span", { class: "dict-placeholder" }, host.inline ? m.listeningInline : m.listening));
    text.scrollTop = text.scrollHeight;
    lostNote.hidden = !lost;
    lostNote.textContent = lost ? m.lost(lost) : "";
  };
  const paintButtons = () => {
    captureButton.disabled = busy || !host.canCapture();
    panel.classList.toggle("busy", busy);
    for (const el of Array.from(panel.querySelectorAll<HTMLButtonElement>(".dict-actions button, .dict-type"))) {
      if (el !== captureButton) el.disabled = busy;
    }
  };

  // ---------------------------------------------------------------------------
  // États
  // ---------------------------------------------------------------------------

  const showWaiting = (message: string) =>
    show(false, h("p", { class: "dict-head", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), message), actions(cancelButton()));

  /**
   * Téléchargement du modèle : install() ne rapporte aucun avancement, seulement sa fin. On montre une barre
   * indéterminée, le temps écoulé, ce que ce téléchargement apporte, et, s'il dure, qu'on peut écrire en attendant.
   */
  const showDownloading = () => {
    const started = performance.now();
    const spent = h("span", { class: "dict-time" }, "0:00");
    const slow = h("p", { class: "dict-note dict-slow", hidden: true }, m.downloadSlow);
    show(
      false,
      h("p", { class: "dict-head", role: "status" }, h("strong", {}, m.downloading), spent),
      h("div", { class: "dict-progress", "aria-hidden": "true" }),
      h("p", { class: "dict-note" }, m.downloadOnce),
      slow,
      actions(cancelButton()),
    );
    clearInterval(downloadTicker);
    downloadTicker = setInterval(() => {
      const ms = performance.now() - started;
      spent.textContent = clock(ms);
      if (ms >= SLOW_DOWNLOAD_MS) slow.hidden = false;
    }, 1000);
  };

  const showInstall = () =>
    show(
      true,
      h("p", { class: "dict-message" }, m.install(lang)),
      actions(cancelButton(), button(m.download, () => void install(), true)),
    );

  /** Où va le son : une icône près du titre, le détail au survol, au focus ou au toucher. */
  const about = (note: string) =>
    h(
      "button",
      { class: "tip", type: "button", "aria-label": m.about, title: note },
      icon(ICONS.info),
    );

  const showListening = () => {
    show(
      false,
      h(
        "p",
        { class: "dict-head" },
        // Micro animé : ondes qui s'accélèrent quand la voix est détectée. Le point rouge reste l'indicateur
        // d'enregistrement, visible tant que le micro est ouvert.
        h("span", { class: "mic", "aria-hidden": "true" }, icon(ICONS.mic), h("span", { class: "rec-dot" })),
        h("strong", {}, m.title),
        engine === "hub" && about(m.hubNote),
        h("span", { class: "wave", "aria-hidden": "true" }, ...Array.from({ length: 5 }, () => h("i"))),
        time,
      ),
      text,
      engine === "hub" && lostNote,
      engine === "cloud" && h("p", { class: "dict-note" }, m.cloudNote),
      actions(!host.inline && captureButton, cancelButton(), button(t.done, finish, true)),
    );
    panel.classList.add("listening");
    paintText();
    paintButtons();
  };

  /** Hub, après « Terminer » : le micro est coupé, les derniers morceaux reviennent du serveur. */
  const showFinishing = () => {
    show(
      false,
      h("p", { class: "dict-head", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), h("strong", {}, m.finishing)),
      text,
      lostNote,
      actions(cancelButton()),
    );
    paintText();
  };

  /**
   * Voix détectée : le micro et l'onde s'animent plus fort. Sans nouveau résultat ni fin de parole signalée,
   * l'animation retombe d'elle-même. Reconnaissance du navigateur : le widget n'entend rien, il suit les
   * événements de la reconnaissance. Transcription par le serveur : la détection de la voix du module audio.
   */
  const hear = (ms = 1200) => {
    panel.classList.add("speaking");
    clearTimeout(quietTimer);
    quietTimer = setTimeout(() => panel.classList.remove("speaking"), ms);
  };
  const quiet = () => {
    clearTimeout(quietTimer);
    panel.classList.remove("speaking");
  };

  /** Échec : le message dit quoi faire. Ce qui a déjà été dicté peut encore partir dans le formulaire. */
  const showError = (message: string) => {
    const said = !!transcript() || waiting();
    show(
      true,
      h("p", { class: "dict-message dict-error", role: "alert" }, message),
      actions(button(t.close, cancel, !said), said && button(t.done, () => (engine === "hub" ? wrapUp() : conclude()), true)),
    );
  };

  /** Fin de la dictée : créer le ticket en un clic, ou passer par le formulaire. Une capture s'ajoute encore ici. */
  const showReady = (result: DictationResult) => {
    ready = result;
    const count = host.captures();
    const shownAt = performance.now();
    const next = (choice: "send" | "form") => () => {
      // Le second clic d'un double-clic sur « Terminer » ne doit pas créer le ticket sans qu'il soit lu.
      if (busy || (choice === "send" && performance.now() - shownAt < 400)) return;
      close();
      host.done(result, choice, type);
    };
    const kinds = host.types.map(({ id, label, icon: path }) =>
      h(
        "button",
        {
          class: "dict-type",
          type: "button",
          "data-type": id,
          "aria-pressed": String(id === type),
          onclick: () => {
            type = id;
            for (const kind of kinds) kind.setAttribute("aria-pressed", String(kind.dataset.type === id));
          },
        },
        path && icon(path),
        label,
      ),
    );
    const review = button(m.review, next("form"));
    setTip(review, m.reviewHint);
    panel.setAttribute("aria-label", m.ready);
    show(
      true,
      h("p", { class: "dict-head", role: "status" }, h("span", { class: "dict-ok", "aria-hidden": "true" }, icon(ICONS.check)), h("strong", {}, m.ready), time),
      text,
      kinds.length > 1 && h("div", { class: "dict-types", role: "group", "aria-label": t.type }, ...kinds),
      h("div", { class: "dict-attach" }, h("span", { class: count ? "some" : undefined }, m.attached(count)), captureButton),
      actions(cancelButton(), review, button(m.create, next("send"), true)),
    );
    paintText();
    paintButtons();
  };

  // ---------------------------------------------------------------------------
  // Reconnaissance
  // ---------------------------------------------------------------------------

  const commit = (chunk: string) => {
    const said = chunk.replace(/\s+/g, " ").trim();
    if (!said) return;
    segments.push({ atMs: phraseAt ?? elapsed(), text: said, ...(pending !== null && { capture: pending }) });
    pending = null;
    phraseAt = null;
  };

  const begin = () => {
    const Recognizer = engine === "local" ? Class.local : Class.any;
    if (!Recognizer || closed) return;
    const r = new Recognizer();
    r.lang = lang;
    r.continuous = true;
    r.interimResults = true;
    if (engine === "local") r.processLocally = true;
    committed = 0;
    r.onresult = (event) => {
      let next = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]!;
        const chunk = result[0]?.transcript ?? "";
        if (result.isFinal) {
          if (i >= committed) {
            if (phraseAt === null) phraseAt = elapsed();
            commit(chunk);
            committed = i + 1;
          }
        } else next += chunk;
      }
      interim = next.replace(/\s+/g, " ").trim();
      if (interim && phraseAt === null) phraseAt = elapsed();
      hear();
      paintText();
    };
    r.onspeechstart = () => hear(5000);
    r.onspeechend = quiet;
    r.onerror = (event) => {
      if (closed || event.error === "no-speech" || event.error === "aborted") return;
      if (event.error === "service-not-allowed" && engine === "local" && host.cloud) {
        // Modèle de l'appareil inutilisable (évincé) : le service en ligne prend le relais, si autorisé.
        engine = "cloud";
        showListening();
        return; // onend redémarre
      }
      fail(
        event.error === "not-allowed"
          ? m.denied
          : event.error === "audio-capture"
            ? m.noMic
            : event.error === "language-not-supported" || event.error === "service-not-allowed"
              ? m.language(lang)
              : event.error === "network"
                ? m.network
                : m.failed,
      );
    };
    r.onend = () => {
      if (recognition !== r || closed) return;
      recognition = null;
      if (finishing) conclude();
      else if (listening) {
        // Arrêt de lui-même (silence, coupure du service) : on relance, sans boucler sur une panne.
        const now = performance.now();
        restarts = restarts.filter((at) => now - at < RESTARTS.windowMs);
        restarts.push(now);
        if (restarts.length > RESTARTS.max) fail(m.failed);
        else begin();
      }
    };
    recognition = r;
    try {
      r.start();
    } catch {
      recognition = null;
      fail(m.failed);
    }
  };

  const startListening = (chosen: Engine) => {
    engine = chosen;
    listening = true;
    startedAt = performance.now();
    panel.classList.toggle("hub", engine === "hub");
    showListening();
    ticker = setInterval(() => {
      time.textContent = clock(elapsed());
      if (elapsed() >= maxMs) finish(); // durée maximale : la dictée se conclut d'elle-même
    }, 500);
    if (engine !== "hub") begin();
  };

  // ---------------------------------------------------------------------------
  // Transcription par le serveur
  // ---------------------------------------------------------------------------

  /** Niveau du micro → --st-level sur la pastille, lissé à chaque image : le micro et l'onde suivent la voix. */
  const paintLevel = () => {
    frame = 0;
    shownLevel += (level - shownLevel) * 0.35;
    if (Math.abs(level - shownLevel) < 0.005) shownLevel = level;
    panel.style.setProperty("--st-level", shownLevel.toFixed(3));
    if (shownLevel !== level) frame = requestAnimationFrame(paintLevel);
  };

  const pause = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        sends.signal.removeEventListener("abort", done);
        resolve();
      }
      sends.signal.addEventListener("abort", done);
    });

  /** Un morceau vers le serveur : réessayé sur un refus passager, puis abandonné (signalé discrètement). */
  const send = async (piece: Piece) => {
    const signal = sends.signal;
    for (let attempt = 0; ; attempt++) {
      const result = await host.transcribe(piece.wav!, signal).catch(() => ({ error: "retry" as const }));
      if (signal.aborted) return;
      if ("text" in result) {
        piece.text = result.text.replace(/\s+/g, " ").trim();
        piece.state = "done";
        break;
      }
      if (result.error === "login") {
        // Le son est gardé : il part dès la reconnexion. Refusée une fois la dictée finie, on n'attend plus.
        if (!finishing || host.askingLogin?.()) {
          attempt = -1;
          await pause(LOGIN_WAIT_MS);
          if (signal.aborted) return;
          continue;
        }
      }
      if (result.error !== "retry" || attempt >= RETRIES) {
        piece.state = "lost";
        lost++;
        break;
      }
      await pause(BACKOFF_MS * 2 ** attempt);
      if (signal.aborted) return;
    }
    piece.wav = undefined; // le son n'est plus utile : oublié
  };

  /** Envoie les morceaux prêts, dans l'ordre, deux au plus à la fois. */
  const pump = () => {
    while (sendCount < MAX_SENDS) {
      const piece = pieces.find((p) => p.state === "queued");
      if (!piece) return;
      piece.state = "sending";
      sendCount++;
      void send(piece).finally(() => {
        sendCount--;
        if (closed || concluded) return;
        paintText();
        if (finishing && !waiting()) conclude();
        else pump();
      });
    }
  };

  /** Morceau ouvert : le dernier, ou juste avant un repère de capture posé pendant qu'il parlait. */
  const openPiece = () => {
    for (let i = pieces.length - 1; i >= 0; i--) if (pieces[i]!.state === "open") return pieces[i];
    return undefined;
  };

  /**
   * Texte en direct : le passage en cours est transcrit encore et encore pendant que le testeur parle. Un seul
   * aperçu à la fois, et jamais pendant qu'un passage terminé attend son texte. Le rythme suit le serveur : il se
   * repose au moins autant qu'il a travaillé, et un refus espace les essais.
   */
  const preview = async () => {
    let pauseMs = LIVE.pauseMs;
    let last: Piece | undefined;
    let heard = 0;
    while (listening && !closed) {
      await pause(pauseMs);
      const piece = openPiece();
      if (!listening || closed || sendCount || !piece) continue;
      const wav = capture?.peek();
      if (!wav || (piece === last && wav.length === heard)) continue; // rien de nouveau depuis le dernier
      last = piece;
      heard = wav.length;
      const from = performance.now();
      const result = await host.transcribe(wav, sends.signal, true).catch(() => ({ error: "retry" as const }));
      if ("text" in result) {
        pauseMs = Math.min(LIVE.maxPauseMs, Math.max(LIVE.pauseMs, performance.now() - from));
        const said = result.text.replace(/\s+/g, " ").trim();
        if (said && !concluded) piece.draft = said;
        if (!closed && !concluded) paintText();
      } else pauseMs = Math.min(LIVE.maxPauseMs, Math.max(1000, pauseMs * 2));
    }
  };

  const handlers: CaptureHandlers = {
    level(value) {
      if (reducedMotion) return;
      level = value;
      if (!frame) frame = requestAnimationFrame(paintLevel);
    },
    speaking(on) {
      if (on) panel.classList.add("speaking");
      else quiet();
    },
    open(startMs) {
      pieces.push({ atMs: startMs, state: "open", text: "" });
    },
    chunk({ wav, startMs }) {
      const piece = openPiece() ?? pieces[pieces.push({ atMs: startMs, state: "open", text: "" }) - 1]!;
      piece.wav = wav;
      piece.state = "queued";
      pump();
      paintText();
    },
    drop() {
      // Trop peu de voix (un clic, une toux) : rien à envoyer. Une capture prise entre-temps reste.
      const piece = openPiece();
      if (!piece) return;
      if (piece.capture !== undefined) piece.state = "done";
      else pieces.splice(pieces.indexOf(piece), 1);
    },
    ended() {
      // Micro débranché ou coupé par le système : ce qui a été dit part quand même.
      if (!listening) return;
      capture?.flush();
      fail(m.noMic);
    },
  };

  async function startHub(voice: { maxChunkMs: number; live?: boolean }) {
    engine = "hub";
    let started: AudioCapture;
    try {
      const { startCapture } = await import("./audio");
      if (closed) return;
      sends = new AbortController();
      started = await startCapture(handlers, { maxChunkMs: voice.maxChunkMs });
    } catch (error) {
      if (closed) return;
      const name = (error as { name?: unknown } | null)?.name;
      if (name === "NotAllowedError" || name === "SecurityError") fail(m.denied);
      else if (name === "NotFoundError" || name === "OverconstrainedError" || name === "NotReadableError") fail(m.noMic);
      // Autre panne (contexte audio refusé, module introuvable) : la reconnaissance du navigateur, si permise.
      else if (host.engine === "auto") void planEngine(lang, host.cloud, m).then(follow);
      else fail(m.failed);
      return;
    }
    if (closed) {
      started.stop();
      return;
    }
    capture = started;
    startListening("hub");
    if (voice.live) void preview();
  }

  /** Hub, « Terminer » : le morceau en cours part, le micro se coupe, on attend les derniers textes (30 s au plus). */
  function wrapUp() {
    if (closed || concluded) return;
    finishing = true;
    capture?.flush();
    release();
    if (!waiting()) {
      conclude();
      return;
    }
    showFinishing();
    grace = setTimeout(conclude, FINISH_WAIT_MS);
  }

  async function install() {
    showDownloading();
    let ok = false;
    try {
      ok = (await Class.local?.install?.({ langs: [lang], processLocally: true, ...(quality && { quality }) })) === true;
    } catch {
      ok = false;
    }
    clearInterval(downloadTicker);
    if (closed) return;
    if (ok) startListening("local");
    else if (host.cloud) startListening("cloud");
    else fail(m.installFailed);
  }

  /** Micro coupé, minuteurs arrêtés. Les morceaux déjà partis continuent leur route (voir close). */
  function release() {
    listening = false;
    if (startedAt && endedAt === null) endedAt = performance.now();
    clearInterval(ticker);
    clearInterval(downloadTicker);
    clearTimeout(grace);
    quiet();
    const c = capture;
    capture = null;
    c?.stop();
    cancelAnimationFrame(frame);
    frame = 0;
    level = shownLevel = 0;
    panel.style.removeProperty("--st-level");
    const r = recognition;
    recognition = null;
    if (r) {
      r.onresult = r.onerror = r.onend = r.onspeechstart = r.onspeechend = null;
      try {
        r.abort();
      } catch {
        // Déjà arrêtée.
      }
    }
  }

  function fail(message: string) {
    if (closed) return;
    // Même pendant une sélection : le message s'affiche en entier (la pastille réduite le cacherait).
    busy = false;
    panel.classList.remove("busy");
    // Une phrase en cours d'écoute compte : elle a été prononcée.
    commit(interim);
    interim = "";
    release();
    showError(message);
  }

  /** « Terminer » : on laisse arriver les derniers résultats, puis on conclut. */
  function finish() {
    if (closed || finishing || busy) return;
    finishing = true;
    listening = false;
    clearInterval(ticker);
    if (engine === "hub") {
      wrapUp();
      return;
    }
    const r = recognition;
    if (!r) {
      conclude();
      return;
    }
    grace = setTimeout(conclude, STOP_GRACE_MS);
    try {
      r.stop();
    } catch {
      conclude();
    }
  }

  function conclude() {
    if (closed || concluded) return;
    concluded = true;
    commit(interim);
    interim = "";
    if (pending !== null) segments.push({ atMs: elapsed(), text: "", capture: pending });
    pending = null;
    // Hub : un morceau encore en route après l'attente est perdu ; ses envois s'arrêtent.
    sends.abort();
    const result: DictationResult = {
      transcript: transcript(),
      lang,
      engine,
      durationMs: Math.min(elapsed(), maxMs),
      segments: spoken().slice(),
    };
    release();
    // Rien d'entendu : le formulaire, où le testeur écrit. Dans un champ de recette, le texte y va directement.
    if (host.inline || !result.transcript.trim()) {
      close();
      host.done(result, "form", type);
    } else showReady(result);
  }

  function cancel() {
    close();
    host.cancel();
  }

  function close() {
    if (closed) return;
    release();
    sends.abort();
    pieces = [];
    closed = true;
    window.removeEventListener("pagehide", cancel);
    if (stopMove) stopMove();
    if (!host.inline) panel.remove();
  }

  /** Suite du plan : écoute, modèle vocal à proposer, ou message. */
  function follow(plan: EnginePlan) {
    if (closed) return;
    if ("start" in plan) startListening(plan.start);
    else if ("install" in plan) {
      quality = plan.quality;
      showInstall();
    } else showError(plan.error);
  }

  /**
   * Moteur : le serveur s'il transcrit (auto, hub), sinon le navigateur (auto, browser). Le conseil « prenez
   * Chrome » ne vient que si aucun des deux n'est possible.
   */
  async function choose() {
    if (host.engine !== "browser") {
      if (canRecord()) {
        const voice = await host.voice().catch(() => null);
        if (closed) return;
        if (voice) return void startHub(voice);
        if (host.engine === "hub") return showError(m.hubUnavailable);
      } else if (host.engine === "hub") return showError(m.noAudio);
    }
    follow(await planEngine(lang, host.cloud, m));
  }

  // La page s'en va : micro coupé tout de suite, dictée abandonnée.
  window.addEventListener("pagehide", cancel);
  showWaiting(m.preparing);
  void choose();

  return {
    captured(index) {
      if (closed) return;
      if (ready) {
        // Ajoutée après coup : jointe au retour, sans phrase attitrée.
        busy = false;
        showReady(ready);
        return;
      }
      if (engine === "hub") {
        // Pendant un morceau (ouvert ou en route) : il recevra la capture. Entre deux : le dernier, s'il a
        // du texte et pas déjà la sienne. Sinon, un repère à part.
        const last = pieces[pieces.length - 1];
        const live = last && last.state !== "done" && last.state !== "lost";
        if (last && last.capture === undefined && (live || (last.state === "done" && last.text))) last.capture = index;
        else pieces.push({ atMs: elapsed(), state: "done", text: "", capture: index });
      } else if (interim) {
        // Pendant une phrase : elle recevra la capture. Une capture déjà en attente garde sa place.
        if (pending !== null) segments.push({ atMs: elapsed(), text: "", capture: pending });
        pending = index;
      } else {
        // Entre deux phrases : la dernière, si elle n'a pas déjà la sienne.
        const last = segments[segments.length - 1];
        if (last && last.capture === undefined) last.capture = index;
        else segments.push({ atMs: elapsed(), text: "", capture: index });
      }
      busy = false;
      paintButtons();
    },
    setBusy(value) {
      busy = value;
      paintButtons();
    },
    stop: close,
  };
}
