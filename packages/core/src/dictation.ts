import { styles } from "./dictation-styles";
import { applyStyles, h, icon, ICONS } from "./dom";
import type { Messages } from "./i18n";
import type { Locale } from "./types";

// =============================================================================
// Dictée vocale : le testeur décrit le problème à voix haute, capture ce qu'il montre, et l'app reste utilisable
// pendant qu'il parle (une pastille dans un coin, rien qui bloque la page). Chargée à la demande.
//
// Reconnaissance sur l'appareil par défaut (SpeechRecognition, processLocally) : rien ne part vers un service
// vocal. Le service en ligne du navigateur seulement si le projet l'autorise (cloud: true). Aucun son n'est
// enregistré ni envoyé : seul le texte reconnu entre dans le retour. Le micro est coupé à « Terminer », à
// « Annuler », à la fermeture du widget et quand la page s'en va.
// =============================================================================

// Textes propres à la dictée : chargés avec elle, pas dans le widget de base.
const fr = {
  title: "Dictée en cours",
  preparing: "Préparation du micro…",
  listening: "Parlez : décrivez ce que vous faites et ce qui ne va pas.",
  cloudNote: "La reconnaissance passe par le service en ligne du navigateur : il reçoit le son, seul le texte part dans le retour.",
  install: (lang: string) =>
    `La dictée se fait sur votre appareil. Téléchargez une fois le modèle vocal (${lang}) : rien n'est envoyé à un service vocal.`,
  download: "Télécharger le modèle",
  downloading: "Téléchargement du modèle vocal…",
  downloadOnce: "Une seule fois pour cette langue : ensuite, la dictée démarre tout de suite, même sans connexion.",
  downloadSlow: "C'est plus long que d'habitude. Vous pouvez annuler et écrire votre retour en attendant.",
  ask: "Joindre une partie de l'écran ?",
  askArea: "Zone ou élément",
  askNone: "Sans capture",
  unsupported:
    "La dictée vocale n'est pas disponible dans ce navigateur. Ouvrez la page dans Google Chrome (ordinateur, version récente) pour l'utiliser.",
  denied: "Le micro est refusé pour ce site. Autorisez-le (icône à gauche de l'adresse), puis relancez la dictée.",
  noMic: "Aucun micro détecté. Branchez-en un ou vérifiez les réglages du son, puis relancez la dictée.",
  language: (lang: string) =>
    `La dictée sur l'appareil ne prend pas en charge la langue « ${lang} » dans ce navigateur. Écrivez votre retour, ou essayez avec Google Chrome à jour.`,
  installFailed: "Le modèle vocal n'a pas pu être téléchargé. Vérifiez la connexion et l'espace disque, puis réessayez.",
  network: "Le service de dictée est injoignable. Vérifiez la connexion, puis réessayez.",
  failed: "La dictée s'est arrêtée de façon inattendue. Ce qui a été dicté est gardé.",
};
const en: typeof fr = {
  title: "Dictating",
  preparing: "Getting the microphone ready…",
  listening: "Speak: describe what you are doing and what goes wrong.",
  cloudNote: "Recognition uses the browser's online service: it receives the audio, only the text goes into the report.",
  install: (lang) => `Dictation runs on your device. Download the voice model (${lang}) once: nothing is sent to a speech service.`,
  download: "Download the model",
  downloading: "Downloading the voice model…",
  downloadOnce: "Only once for this language: after that, dictation starts right away, even offline.",
  downloadSlow: "This is taking longer than usual. You can cancel and type your report meanwhile.",
  ask: "Attach part of the screen?",
  askArea: "Area or element",
  askNone: "No screenshot",
  unsupported:
    "Voice dictation isn't available in this browser. Open the page in Google Chrome (desktop, recent version) to use it.",
  denied: "The microphone is blocked for this site. Allow it (icon left of the address bar), then start dictation again.",
  noMic: "No microphone found. Plug one in or check your sound settings, then start dictation again.",
  language: (lang) =>
    `On-device dictation doesn't support "${lang}" in this browser. Type your report, or try an up-to-date Google Chrome.`,
  installFailed: "The voice model couldn't be downloaded. Check your connection and disk space, then try again.",
  network: "The dictation service can't be reached. Check your connection, then try again.",
  failed: "Dictation stopped unexpectedly. What you dictated is kept.",
};
const MESSAGES: Record<Locale, typeof fr> = { fr, en };

export type DictationMessages = typeof fr;

export interface DictationResult {
  transcript: string;
  lang: string;
  engine: "local" | "cloud";
  durationMs: number;
  /** capture : index de la capture prise pendant la phrase. */
  segments: Array<{ atMs: number; text: string; capture?: number }>;
}

export interface DictationHost {
  root: ShadowRoot;
  t: Messages;
  locale: Locale;
  nonce?: string;
  position: string;
  lang: string;
  cloud: boolean;
  maxDurationMs?: number;
  /** Captures déjà prises. */
  captures(): number;
  canCapture(): boolean;
  /** Lance la sélection d'une capture : la reconnaissance continue pendant ce temps. */
  addCapture(): void;
  /** « Terminer » : la suite (capture demandée après coup, ou formulaire directement). */
  done(result: DictationResult, next: "select" | "page" | "form"): void;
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

type Engine = DictationResult["engine"];
/** Suite au clic sur « Dicter » : démarrer, proposer le modèle vocal, ou expliquer ce qui manque. */
export type EnginePlan = { start: Engine } | { install: true; quality?: Quality } | { error: string };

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

  const panel = h("section", { class: `dictation pos-${host.position}`, role: "region", "aria-label": m.title });
  root.append(panel);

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
  const transcript = () => segments.map((segment) => segment.text).filter(Boolean).join(" ");

  /**
   * Remplace le contenu de la pastille. Le focus suit s'il y était, s'il s'est perdu (le bouton « Dicter » a
   * disparu) ou si on le demande ; jamais pris à un champ de l'app où le testeur écrit.
   */
  const show = (focus: boolean, ...children: Array<HTMLElement | false>) => {
    const active = document.activeElement;
    const lost = !active || active === document.body || (active === root.host && !panel.contains(root.activeElement));
    const inside = panel.contains(root.activeElement);
    panel.classList.remove("listening");
    panel.replaceChildren(...children.filter((child): child is HTMLElement => !!child));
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
    text.replaceChildren(said, interim && h("span", { class: "interim" }, `${said ? " " : ""}${interim}`));
    if (!said && !interim) text.append(h("span", { class: "dict-placeholder" }, m.listening));
    text.scrollTop = text.scrollHeight;
  };
  const paintButtons = () => {
    captureButton.disabled = busy || !host.canCapture();
    panel.classList.toggle("busy", busy);
    for (const el of Array.from(panel.querySelectorAll<HTMLButtonElement>(".dict-actions button"))) {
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
        h("span", { class: "wave", "aria-hidden": "true" }, ...Array.from({ length: 5 }, () => h("i"))),
        time,
      ),
      text,
      engine === "cloud" && h("p", { class: "dict-note" }, m.cloudNote),
      actions(captureButton, cancelButton(), button(t.done, finish, true)),
    );
    panel.classList.add("listening");
    paintText();
    paintButtons();
  };

  /**
   * Voix détectée : le micro et l'onde s'animent plus fort. Sans nouveau résultat ni fin de parole signalée,
   * l'animation retombe d'elle-même. Purement visuel : aucun son n'est analysé par le widget.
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
    const said = transcript();
    show(
      true,
      h("p", { class: "dict-message dict-error", role: "alert" }, message),
      actions(button(t.close, cancel, !said), !!said && button(t.done, () => conclude(), true)),
    );
  };

  /** Sans aucune capture : en joindre une maintenant ? Jamais imposé. */
  const showAsk = (result: DictationResult) => {
    const next = (choice: "select" | "page" | "form") => () => {
      close();
      host.done(result, choice);
    };
    show(
      true,
      h("p", { class: "dict-message" }, h("strong", {}, m.ask)),
      actions(
        button(m.askNone, next("form")),
        button(t.wholePage, next("page")),
        button(m.askArea, next("select"), true),
      ),
    );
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
    showListening();
    ticker = setInterval(() => {
      time.textContent = clock(elapsed());
      if (elapsed() >= maxMs) finish(); // durée maximale : la dictée se conclut d'elle-même
    }, 500);
    begin();
  };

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

  /** Micro coupé, minuteurs arrêtés. */
  const release = () => {
    listening = false;
    if (startedAt && endedAt === null) endedAt = performance.now();
    clearInterval(ticker);
    clearInterval(downloadTicker);
    clearTimeout(grace);
    quiet();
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
  };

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
    if (closed) return;
    commit(interim);
    interim = "";
    if (pending !== null) segments.push({ atMs: elapsed(), text: "", capture: pending });
    pending = null;
    const result: DictationResult = { transcript: transcript(), lang, engine, durationMs: Math.min(elapsed(), maxMs), segments: segments.slice() };
    release();
    if (host.captures() > 0) {
      close();
      host.done(result, "form");
    } else showAsk(result);
  }

  function cancel() {
    close();
    host.cancel();
  }

  function close() {
    if (closed) return;
    release();
    closed = true;
    window.removeEventListener("pagehide", cancel);
    panel.remove();
  }

  // La page s'en va : micro coupé tout de suite, dictée abandonnée.
  window.addEventListener("pagehide", cancel);
  showWaiting(m.preparing);
  void planEngine(lang, host.cloud, m).then((plan) => {
    if (closed) return;
    if ("start" in plan) startListening(plan.start);
    else if ("install" in plan) {
      quality = plan.quality;
      showInstall();
    }
    else showError(plan.error);
  });

  return {
    captured(index) {
      if (closed) return;
      if (interim) {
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
