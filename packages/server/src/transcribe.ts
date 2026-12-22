import { callSignal, json, readLimited, trimTrailingSlashes } from "./http";
import { clean } from "./schema";

// =============================================================================
// Dictée transcrite par le serveur (?action=voice, ?action=transcribe)
// =============================================================================
//
// Le widget découpe la parole en morceaux (WAV PCM 16 bits, mono, 16 kHz, 30 s au plus) et les envoie un
// par un. Le serveur vérifie chaque morceau, le confie au transcripteur (whisperServer : whisper.cpp à côté
// du hub) et ne renvoie que le texte. La dictée marche alors dans tous les navigateurs, sans modèle à
// télécharger chez le testeur.
//
// Le son n'est jamais gardé ni journalisé : il ne vit que le temps de la requête, et onError ne le reçoit
// jamais. Le texte rendu au widget repart ensuite dans le rapport comme une dictée ordinaire : non fiable,
// échappé, après l'avertissement anti-injection.

/**
 * Transcrit un morceau. audio : WAV déjà vérifié (PCM 16 bits, mono, 16 kHz). language : code ISO 639-1
 * (« fr », « en »), ou « auto ». signal : délai du handler (timeoutMs), à transmettre à l'appel réseau. live : aperçu d'un
 * passage encore en cours, bientôt remplacé.
 */
export type Transcriber = (input: { audio: Uint8Array; language: string; signal: AbortSignal; live?: boolean }) => Promise<string>;

export interface TranscriptionOptions {
  transcribe: Transcriber;
  /** Morceaux transcrits en même temps. Défaut : 2 (whisper-server en traite un à la fois). */
  maxConcurrent?: number;
  /** Morceaux en attente, lecture du corps comprise ; au-delà : 503 et le widget réessaie. Défaut : 8. */
  maxQueue?: number;
  /** Attente et transcription d'un morceau ; au-delà : 504. Défaut : 30 s. */
  timeoutMs?: number;
  /** Durée maximale d'un morceau, en ms (le widget coupe vers 25 s). Défaut : 30 000, entre 1 000 et 120 000. */
  maxChunkMs?: number;
  /**
   * Morceaux par IP et par projet, compteur à part (ni celui des rapports, ni celui des consultations) : une
   * dictée de 5 minutes en envoie une trentaine. Défaut : 200 par tranche de 10 minutes. false : pas de limite.
   */
  rateLimit?: { max: number; windowMs: number } | false;
  /**
   * Texte en direct : le widget envoie aussi le passage en cours, à mesure que le testeur parle. Ces aperçus ne
   * prennent qu'une place libre, jamais celle d'un passage terminé. false : le texte vient à la fin de chaque
   * passage (transcription lente, sans carte graphique). Défaut : true.
   */
  live?: boolean;
}

/** Format attendu : celui que whisper.cpp lit sans conversion. */
export const WAV_SAMPLE_RATE = 16_000;
/** Octets par milliseconde de son : 16 000 échantillons de 2 octets par seconde. */
const BYTES_PER_MS = (WAV_SAMPLE_RATE * 2) / 1000;
/** Texte renvoyé au widget : quelques phrases, jamais plus. */
export const MAX_TRANSCRIPT_CHARS = 2000;
export const DEFAULT_MAX_CHUNK_MS = 30_000;
export const DEFAULT_TRANSCRIBE_RATE = { max: 200, windowMs: 10 * 60_000 };
/** Aperçus en direct : un par seconde environ et par testeur, plusieurs testeurs pouvant partager une adresse. */
export const LIVE_RATE = { max: 400, windowMs: 60_000 };
/** En-tête de la langue du morceau (BCP 47) : le corps est du son brut, sans place pour un champ. */
export const LANG_HEADER = "x-snapticket-lang";
const WAV_TYPES = new Set(["audio/wav", "audio/x-wav", "audio/wave"]);

/** Taille maximale d'un morceau : en-tête, son de maxChunkMs, et un peu de marge pour d'autres blocs RIFF. */
export function maxWavBytes(maxChunkMs: number): number {
  return 44 + Math.ceil(maxChunkMs * BYTES_PER_MS) + 1024;
}

export type WavCheck = { ok: true; durationMs: number } | { ok: false; status: 400 | 413 | 415; error: string };

const malformed = (detail: string): WavCheck => ({ ok: false, status: 400, error: `Malformed WAV: ${detail}` });

/**
 * Vérifie un WAV octet par octet, sans rien décoder : RIFF/WAVE cohérent, bloc fmt PCM (1), mono, 16 kHz,
 * 16 bits, puis un bloc data non vide, entier et d'au plus maxChunkMs. 415 pour un autre format, 413 pour un
 * son trop long, 400 pour un fichier mal formé.
 */
export function checkWav(data: Uint8Array, maxChunkMs: number): WavCheck {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const tag = (at: number) => String.fromCharCode(data[at]!, data[at + 1]!, data[at + 2]!, data[at + 3]!);
  if (data.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") {
    return { ok: false, status: 415, error: "Audio must be WAV" };
  }
  // Taille déclarée exacte : rien de caché après le dernier bloc.
  if (view.getUint32(4, true) !== data.byteLength - 8) return malformed("RIFF size");
  let format = false;
  let offset = 12;
  // Quelques blocs au plus (fmt, data, peut-être LIST) : une suite sans fin de blocs vides est refusée.
  for (let chunks = 0; offset + 8 <= data.byteLength; chunks++) {
    if (chunks >= 16) return malformed("too many chunks");
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (size > data.byteLength - body) return malformed(`${id.trim()} chunk size`);
    if (id === "fmt ") {
      if (size < 16) return malformed("fmt chunk size");
      const codec = view.getUint16(body, true);
      const channels = view.getUint16(body + 2, true);
      const rate = view.getUint32(body + 4, true);
      const bits = view.getUint16(body + 14, true);
      if (codec !== 1 || channels !== 1 || rate !== WAV_SAMPLE_RATE || bits !== 16) {
        return { ok: false, status: 415, error: "Audio must be PCM 16-bit mono 16 kHz" };
      }
      if (view.getUint32(body + 8, true) !== WAV_SAMPLE_RATE * 2 || view.getUint16(body + 12, true) !== 2) {
        return malformed("byte rate");
      }
      format = true;
    } else if (id === "data") {
      if (!format) return malformed("data before fmt");
      if (size === 0 || size % 2 !== 0) return malformed("data size");
      const durationMs = size / BYTES_PER_MS;
      if (durationMs > maxChunkMs) return { ok: false, status: 413, error: "Audio too long" };
      return { ok: true, durationMs };
    }
    offset = body + size + (size % 2); // un bloc de taille impaire est suivi d'un octet de remplissage
  }
  return malformed("no data chunk");
}

/**
 * Langue de l'en-tête X-Snapticket-Lang (BCP 47, ex. « fr-FR ») réduite à ce que whisper attend (« fr »).
 * Absente : « auto ». Mal formée : null (400).
 */
export function transcriptionLanguage(value: string | null): string | null {
  if (value === null || value.trim() === "") return "auto";
  const lang = value.trim();
  if (lang.length > 35 || !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(lang)) return null;
  return lang.split("-")[0]!.toLowerCase();
}

// -----------------------------------------------------------------------------
// Places de transcription
// -----------------------------------------------------------------------------

export interface Slot {
  /** Attend son tour pour transcrire (file dans l'ordre d'arrivée). Rejette si signal est abandonné. */
  acquire(signal: AbortSignal): Promise<void>;
  /** Libère la place, quel que soit son état. Sans effet la deuxième fois. */
  release(): void;
}

/**
 * maxActive transcriptions en cours, et maxQueue morceaux en attente. La place est réservée avant de lire le
 * corps : la mémoire reste bornée à (maxActive + maxQueue) morceaux, même face à une rafale. Une réservation
 * refusée (null) devient un 503 immédiat, sans lire un octet de son.
 */
export function createSemaphore(maxActive: number, maxQueue: number) {
  let held = 0;
  let active = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    while (active < maxActive && queue.length) {
      active++;
      queue.shift()!();
    }
  };
  return {
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    },
    /** spare : seulement une place libre tout de suite, sans jamais passer devant un morceau qui attend. */
    reserve(spare = false): Slot | null {
      if (held >= (spare ? maxActive : maxActive + maxQueue)) return null;
      held++;
      let state: "reserved" | "waiting" | "active" | "released" = "reserved";
      let wake: (() => void) | undefined;
      return {
        acquire(signal) {
          return new Promise<void>((resolve, reject) => {
            if (state !== "reserved") return reject(new Error("place déjà utilisée"));
            if (signal.aborted) return reject(signal.reason);
            if (active < maxActive && queue.length === 0) {
              active++;
              state = "active";
              return resolve();
            }
            const onAbort = () => {
              const i = wake ? queue.indexOf(wake) : -1;
              if (i >= 0) queue.splice(i, 1);
              state = "reserved";
              reject(signal.reason);
            };
            wake = () => {
              signal.removeEventListener("abort", onAbort);
              state = "active";
              resolve();
            };
            state = "waiting";
            queue.push(wake);
            signal.addEventListener("abort", onAbort, { once: true });
          });
        },
        release() {
          if (state === "released") return;
          if (state === "active") active--;
          else if (state === "waiting" && wake) {
            const i = queue.indexOf(wake);
            if (i >= 0) queue.splice(i, 1);
          }
          state = "released";
          held--;
          next();
        },
      };
    },
  };
}

// -----------------------------------------------------------------------------
// Service ?action=transcribe
// -----------------------------------------------------------------------------

type OnError = (error: unknown, context: { project?: string; action?: string }) => void;

export interface TranscriptionService {
  maxChunkMs: number;
  /** Le projet, l'origine, le débit et l'identité sont déjà contrôlés par le handler. */
  handle(request: Request, project: string, cors: Record<string, string> | undefined, live?: boolean): Promise<Response>;
}

export function createTranscriptionService(options: TranscriptionOptions, onError: OnError): TranscriptionService {
  if (typeof options.transcribe !== "function") throw new Error("[snapticket] transcription.transcribe : fonction attendue");
  const maxConcurrent = options.maxConcurrent ?? 2;
  const maxQueue = options.maxQueue ?? 8;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const maxChunkMs = options.maxChunkMs ?? DEFAULT_MAX_CHUNK_MS;
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 64) {
    throw new Error("[snapticket] transcription.maxConcurrent : entier entre 1 et 64");
  }
  if (!Number.isInteger(maxQueue) || maxQueue < 0 || maxQueue > 1000) {
    throw new Error("[snapticket] transcription.maxQueue : entier entre 0 et 1000");
  }
  if (!(timeoutMs > 0)) throw new Error("[snapticket] transcription.timeoutMs doit être positif");
  if (!Number.isInteger(maxChunkMs) || maxChunkMs < 1000 || maxChunkMs > 120_000) {
    throw new Error("[snapticket] transcription.maxChunkMs : entier entre 1000 et 120000");
  }
  const slots = createSemaphore(maxConcurrent, maxQueue);
  const maxBytes = maxWavBytes(maxChunkMs);

  return {
    maxChunkMs,
    async handle(request, project, cors, live = false) {
      // Son brut seulement : ce type impose un préflight CORS, refusé hors des origines du projet.
      const type = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
      if (!WAV_TYPES.has(type)) return json({ error: "Content-Type must be audio/wav" }, 415, cors);
      const language = transcriptionLanguage(request.headers.get(LANG_HEADER));
      if (language === null) return json({ error: "Invalid X-Snapticket-Lang" }, 400, cors);
      if (Number(request.headers.get("content-length") ?? 0) > maxBytes) return json({ error: "Audio too large" }, 413, cors);

      const slot = slots.reserve(live);
      if (!slot) return json({ error: "Busy" }, 503, { ...cors, "Retry-After": "2" });
      try {
        const audio = await readLimited(request, maxBytes);
        if (!audio) return json({ error: "Audio too large" }, 413, cors);
        const wav = checkWav(audio, maxChunkMs);
        if (!wav.ok) return json({ error: wav.error }, wav.status, cors);

        // Délai : attente d'une place et transcription. Un transcripteur qui ignore le signal ne le dépasse pas.
        const controller = new AbortController();
        const timer = setTimeout(
          () => controller.abort(new DOMException(`transcription : délai de ${timeoutMs} ms dépassé`, "TimeoutError")),
          timeoutMs,
        );
        const timeout = new Promise<never>((_, reject) =>
          controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true }),
        );
        try {
          await Promise.race([slot.acquire(controller.signal), timeout]);
          const text = await Promise.race([
            Promise.resolve().then(() => options.transcribe({ audio, language, signal: controller.signal, live })),
            timeout,
          ]);
          if (typeof text !== "string") throw new Error("transcripteur : texte attendu");
          return json({ text: cut(clean(text).replace(/\s+/g, " ").trim(), MAX_TRANSCRIPT_CHARS) }, 200, cors);
        } catch (error) {
          if (controller.signal.aborted) return json({ error: "Transcription timed out" }, 504, cors);
          // L'erreur seule : jamais le son, ni rien qui en vienne.
          onError(error, { project, action: "transcribe" });
          return json({ error: "Transcription failed" }, 502, cors);
        } finally {
          clearTimeout(timer);
        }
      } finally {
        slot.release();
      }
    },
  };
}

const cut = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

// -----------------------------------------------------------------------------
// Hallucinations de Whisper
// -----------------------------------------------------------------------------
//
// Sur un silence ou un bruit, Whisper invente des phrases vues dans ses données d'entraînement (génériques de
// sous-titrage, fins de vidéo). Elles sont retirées phrase par phrase : un vrai passage qu'elles prolongent
// est gardé.

/** Phrase entière (normalisée) qui n'est presque jamais dite pendant une recette, et souvent inventée. */
const INVENTED = new Set([
  "merci",
  "merci beaucoup",
  "merci a tous",
  "merci d avoir regarde",
  "merci d avoir regarde cette video",
  "merci de votre attention",
  "merci de nous avoir regardes",
  "abonnez vous",
  "n oubliez pas de vous abonner",
  "sous titres",
  "sous titrage",
  "you",
  "thank you",
  "thank you very much",
  "thank you so much",
  "thanks for watching",
  "thank you for watching",
  "thank you so much for watching",
  "please subscribe",
  "like and subscribe",
  "subscribe to my channel",
  "bye",
  "bye bye",
]);

/**
 * Fragments qui trahissent un générique, où qu'ils soient dans la phrase. Assez précis pour qu'une recette
 * qui parle de sous-titres (« les sous-titres par défaut ») ne perde rien.
 */
const INVENTED_PARTS = [
  "amara org",
  "sous titres realises par",
  "sous titres realises para",
  "sous titres fait par",
  "sous titrage st 501",
  "sous titrage societe radio canada",
];

const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Une phrase inventée par Whisper sur un silence (FR ou EN), plutôt que dite par le testeur. */
export function isHallucination(sentence: string): boolean {
  const text = normalize(sentence);
  return INVENTED.has(text) || INVENTED_PARTS.some((part) => ` ${text} `.includes(` ${part} `));
}

/** Balises non vocales : [Musique], (rires), *applaudissements*, ♪. */
const NON_SPEECH = /\[[^\]]{0,40}\]|\([^)]{0,40}\)|\*[^*]{0,40}\*|[♪♫]+/g;

/**
 * Texte d'un morceau : balises non vocales et phrases inventées retirées, blancs réduits. Rien de lisible
 * (ponctuation seule) : chaîne vide.
 */
export function cleanTranscript(text: string): string {
  const stripped = clean(text)
    .replace(NON_SPEECH, " ")
    // « Amara.org » ne doit pas être coupé en deux phrases au point.
    .replace(/\.(?=org\b)/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const sentences = stripped.match(/[^.!?…]+[.!?…]*|[.!?…]+/g) ?? [];
  const kept = sentences.map((sentence) => sentence.trim()).filter((sentence) => sentence && !isHallucination(sentence));
  const result = kept.join(" ");
  return /[\p{L}\p{N}]/u.test(result) ? cut(result, MAX_TRANSCRIPT_CHARS) : "";
}

// -----------------------------------------------------------------------------
// whisper-server (whisper.cpp)
// -----------------------------------------------------------------------------

export interface WhisperServerOptions {
  /** URL de whisper-server : « http://whisper:8080 » (Docker Compose), « http://localhost:8080 » (même pod). */
  url: string;
  /** Délai d'un appel. Défaut : 60 s. Le handler impose en plus le sien (transcription.timeoutMs). */
  timeoutMs?: number;
  /** Amorce passée à Whisper : vocabulaire de l'app (noms d'écrans, de produits). Texte de l'opérateur. */
  prompt?: string;
  /** fetch à utiliser (tests, proxy). Défaut : fetch global. */
  fetch?: typeof fetch;
}

export class WhisperError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "WhisperError";
  }
}

/**
 * Transcripteur whisper-server : POST {url}/inference en multipart (file, language, response_format=json,
 * temperature=0.0, no_timestamps=true), puis { text } nettoyé des balises non vocales et des phrases
 * inventées sur un silence. Le WAV, déjà au format de Whisper, est lu sans conversion (pas de ffmpeg).
 */
export function whisperServer(options: WhisperServerOptions): Transcriber {
  let base: URL;
  try {
    base = new URL(trimTrailingSlashes(options.url));
  } catch {
    throw new Error("[snapticket] whisperServer : url invalide");
  }
  if (base.protocol !== "http:" && base.protocol !== "https:") throw new Error("[snapticket] whisperServer : url http(s) attendue");
  const endpoint = `${trimTrailingSlashes(options.url)}/inference`;
  const timeoutMs = options.timeoutMs ?? 60_000;
  const doFetch = options.fetch ?? fetch;
  return async ({ audio, language, signal }) => {
    const form = new FormData();
    form.append("file", new Blob([audio as BlobPart], { type: "audio/wav" }), "audio.wav");
    form.append("language", language || "auto");
    form.append("response_format", "json");
    form.append("temperature", "0.0");
    form.append("no_timestamps", "true");
    if (options.prompt?.trim()) form.append("prompt", options.prompt.trim());
    const res = await doFetch(endpoint, { method: "POST", body: form, signal: callSignal(timeoutMs, signal) });
    // Le corps d'une erreur n'est pas repris : rien de ce que renvoie le serveur ne finit dans les journaux.
    if (!res.ok) throw new WhisperError(`whisper-server : HTTP ${res.status}`, res.status);
    const body = (await res.json().catch(() => null)) as { text?: unknown } | null;
    if (typeof body?.text !== "string") throw new WhisperError("whisper-server : réponse sans texte");
    return cleanTranscript(body.text);
  };
}
