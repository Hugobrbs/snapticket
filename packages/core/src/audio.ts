// =============================================================================
// Micro → morceaux WAV, pour la dictée transcrite par le serveur. Chargé à la demande, avec la dictée.
// =============================================================================
//
// Le son est capté, ramené à 16 kHz mono, découpé là où le testeur se tait, puis encodé en WAV PCM 16 bits :
// le format que whisper.cpp lit tel quel, sans conversion. Tout reste en mémoire, le temps de l'envoi :
// rien dans IndexedDB ni dans la file hors ligne. Le sous-échantillonnage, le découpage et l'encodage sont
// des fonctions pures, testées sans micro.

/** Fréquence attendue par le serveur (Whisper). */
export const TARGET_RATE = 16_000;

/** Niveau RMS d'un bloc d'échantillons (de -1 à 1). */
export function rms(samples: Float32Array): number {
  if (!samples.length) return 0;
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / samples.length);
}

/** Niveau pour l'animation, de 0 à 1, sur une échelle en décibels : -60 dBFS (silence) à -12 dBFS (voix forte). */
export function levelOf(value: number): number {
  if (!(value > 0)) return 0;
  const db = 20 * Math.log10(value);
  return Math.min(1, Math.max(0, (db + 60) / 48));
}

/**
 * Sous-échantillonneur en continu (44,1 ou 48 kHz → 16 kHz) : chaque échantillon de sortie est la moyenne de
 * sa fenêtre dans le signal source. La moyenne coupe les aigus qui se replieraient dans la voix, sans filtre
 * plus coûteux ; la parole utile tient sous 8 kHz. La fenêtre suit la position exacte d'un bloc à l'autre :
 * aucune dérive sur une longue dictée.
 */
export function createResampler(fromRate: number, toRate = TARGET_RATE): (block: Float32Array) => Float32Array {
  const ratio = fromRate / toRate;
  let index = 0; // position absolue du prochain échantillon source
  let edge = ratio; // fin de la fenêtre en cours, en position source
  let sum = 0;
  let count = 0;
  let last = 0;
  return (block) => {
    const out: number[] = [];
    for (const sample of block) {
      while (index >= edge) {
        // Fenêtre vide (micro plus lent que 16 kHz) : on répète le dernier échantillon.
        last = count ? sum / count : last;
        out.push(last);
        sum = 0;
        count = 0;
        edge += ratio;
      }
      sum += sample;
      count++;
      index++;
    }
    return Float32Array.from(out);
  };
}

/** Tout un signal d'un coup (tests, et morceaux déjà en mémoire). */
export function downsample(samples: Float32Array, fromRate: number, toRate = TARGET_RATE): Float32Array {
  return createResampler(fromRate, toRate)(samples);
}

/** WAV PCM 16 bits, petit-boutiste, mono : en-tête de 44 octets puis les échantillons, bornés à [-1, 1]. */
export function encodeWav(samples: Float32Array, sampleRate = TARGET_RATE): Uint8Array {
  const out = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(out.buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i++) out[at + i] = value.charCodeAt(i);
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    view.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return out;
}

// -----------------------------------------------------------------------------
// Détection de la voix et découpage
// -----------------------------------------------------------------------------

export interface ChunkerOptions {
  sampleRate?: number;
  /** Trame d'analyse. Défaut : 20 ms. */
  frameMs?: number;
  /** Son gardé avant la voix détectée, pour ne pas couper la première syllabe. Défaut : 300 ms. */
  preRollMs?: number;
  /** Silence qui ferme un morceau. Défaut : 750 ms. */
  silenceMs?: number;
  /** Durée minimale d'un morceau fermé par un silence ordinaire. Défaut : 1 s. */
  minChunkMs?: number;
  /** Au-delà, le morceau se ferme à la première pause entre deux mots (100 ms). Défaut : 20 s. */
  softMaxMs?: number;
  /** Au-delà, le morceau est coupé de force, et le suivant commence aussitôt. Défaut : 25 s. */
  maxChunkMs?: number;
  /** Morceau ignoré s'il a moins de voix que cela (un clic, une toux). Défaut : 300 ms. */
  minVoiceMs?: number;
}

export type ChunkEvent =
  | { type: "speech"; speaking: boolean }
  | { type: "open"; startMs: number }
  | { type: "chunk"; samples: Float32Array; startMs: number; durationMs: number; voiceMs: number }
  | { type: "drop"; startMs: number };

/** Voix sous ce niveau (≈ -46 dBFS) : jamais retenue, même dans une pièce très calme. */
const MIN_VOICE_RMS = 0.005;
/** La voix dépasse le bruit de fond d'environ 10 dB. */
const NOISE_RATIO = 3;
/**
 * Bruit de fond : le plus faible niveau des 3 dernières secondes, par tranches de 200 ms. La parole retombe
 * toujours entre deux mots, le fond jamais : un ventilateur qui démarre est appris en 3 s, une voix qui dure
 * ne l'est pas. Les 3 premières secondes, le fond est plafonné : une dictée qui commence par la voix n'apprend
 * pas la voix comme fond.
 */
const NOISE_BLOCK_MS = 200;
const NOISE_WINDOW_MS = 3000;
const INITIAL_NOISE = 0.01;
/** Silence gardé en fin de morceau : Whisper reconnaît mieux une phrase qui retombe. */
const TAIL_MS = 300;
/** Après la voix, l'animation « parle » tient encore un instant : pas de clignotement entre deux mots. */
const HANGOVER_MS = 200;
/** Pause entre deux mots : assez pour couper un long morceau sans trancher une syllabe. */
const WORD_GAP_MS = 100;

/**
 * Découpe la parole en morceaux. Seuil adaptatif : la voix doit dépasser nettement le bruit de fond, suivi
 * par le minimum récent du niveau (voir NOISE_WINDOW_MS). Un morceau s'ouvre sur 3 trames de
 * voix parmi 5, avec le son qui précède ; il se ferme après un silence, à la première pause passé softMaxMs,
 * ou de force à maxChunkMs. Pure : aucune horloge, le temps est compté en échantillons.
 */
export function createChunker(options: ChunkerOptions = {}) {
  const rate = options.sampleRate ?? TARGET_RATE;
  const frameMs = options.frameMs ?? 20;
  const frameSize = Math.round((rate * frameMs) / 1000);
  const frames = (ms: number) => Math.max(1, Math.round(ms / frameMs));
  const preRollFrames = frames(options.preRollMs ?? 300);
  const silenceFrames = frames(options.silenceMs ?? 750);
  const minFrames = frames(options.minChunkMs ?? 1000);
  const softMaxFrames = frames(options.softMaxMs ?? 20_000);
  const maxFrames = frames(options.maxChunkMs ?? 25_000);
  const minVoiceFrames = frames(options.minVoiceMs ?? 300);
  const tailFrames = frames(TAIL_MS);
  const hangoverFrames = frames(HANGOVER_MS);
  const gapFrames = frames(WORD_GAP_MS);

  const carry = new Float32Array(frameSize);
  let carried = 0;
  let frameIndex = 0;
  const blockFrames = frames(NOISE_BLOCK_MS);
  const windowBlocks = Math.round(NOISE_WINDOW_MS / NOISE_BLOCK_MS);
  /** Minimum de chaque tranche récente ; la valeur de départ s'efface après NOISE_WINDOW_MS. */
  const minima: number[] = [INITIAL_NOISE];
  let blockMin = Infinity;
  let blockCount = 0;
  let speaking = false;
  let hangover = 0;
  /** Trames d'avant la voix, avec leur verdict. */
  let preRoll: Array<{ samples: Float32Array; voiced: boolean }> = [];
  let open: { frames: Float32Array[]; start: number; voiced: number; silence: number } | null = null;

  const msOf = (frame: number) => frame * frameMs;

  const close = (events: ChunkEvent[]) => {
    const chunk = open!;
    open = null;
    // Le silence final au-delà de TAIL_MS ne sert à rien : ni au serveur, ni au réseau.
    const extra = Math.max(0, chunk.silence - tailFrames);
    const kept = chunk.frames.slice(0, chunk.frames.length - extra);
    if (chunk.voiced < minVoiceFrames) {
      events.push({ type: "drop", startMs: msOf(chunk.start) });
      return;
    }
    const samples = new Float32Array(kept.length * frameSize);
    kept.forEach((frame, i) => samples.set(frame, i * frameSize));
    events.push({
      type: "chunk",
      samples,
      startMs: msOf(chunk.start),
      durationMs: msOf(kept.length),
      voiceMs: msOf(chunk.voiced),
    });
  };

  const frame = (samples: Float32Array, events: ChunkEvent[]) => {
    const energy = rms(samples);
    blockMin = Math.min(blockMin, energy);
    const noise = Math.min(blockMin, ...minima);
    if (++blockCount === blockFrames) {
      minima.push(blockMin);
      if (minima.length > windowBlocks) minima.shift();
      blockMin = Infinity;
      blockCount = 0;
    }
    const voiced = energy > Math.max(MIN_VOICE_RMS, noise * NOISE_RATIO);

    hangover = voiced ? hangoverFrames : Math.max(0, hangover - 1);
    if (hangover > 0 !== speaking) {
      speaking = hangover > 0;
      events.push({ type: "speech", speaking });
    }

    if (!open) {
      preRoll.push({ samples, voiced });
      if (preRoll.length > preRollFrames) preRoll.shift();
      const recent = preRoll.slice(-5).filter((f) => f.voiced).length;
      if (recent >= 3) {
        open = {
          frames: preRoll.map((f) => f.samples),
          start: frameIndex - preRoll.length + 1,
          voiced: preRoll.filter((f) => f.voiced).length,
          silence: 0,
        };
        preRoll = [];
        events.push({ type: "open", startMs: msOf(open.start) });
      }
      return;
    }

    open.frames.push(samples);
    if (voiced) {
      open.voiced++;
      open.silence = 0;
    } else open.silence++;
    const length = open.frames.length;
    if ((open.silence >= silenceFrames && length >= minFrames) || open.silence >= 2 * silenceFrames) close(events);
    else if (length >= softMaxFrames && open.silence >= gapFrames) close(events);
    else if (length >= maxFrames) {
      // Parole sans pause : coupée de force, la suite part dans un nouveau morceau, sans rien perdre.
      close(events);
      open = { frames: [], start: frameIndex + 1, voiced: 0, silence: 0 };
      events.push({ type: "open", startMs: msOf(open.start) });
    }
  };

  return {
    /** Échantillons à 16 kHz, dans l'ordre. Renvoie ce qui s'est passé pendant ce bloc. */
    push(samples: Float32Array): ChunkEvent[] {
      const events: ChunkEvent[] = [];
      let offset = 0;
      while (offset < samples.length) {
        const take = Math.min(frameSize - carried, samples.length - offset);
        carry.set(samples.subarray(offset, offset + take), carried);
        carried += take;
        offset += take;
        if (carried === frameSize) {
          frame(carry.slice(), events);
          frameIndex++;
          carried = 0;
        }
      }
      return events;
    },
    /** Le morceau en cours, sans le fermer : ce que le testeur est en train de dire. null : rien d'assez long. */
    peek(): Float32Array | null {
      if (!open || open.voiced < minVoiceFrames) return null;
      const kept = open.frames.slice(0, open.frames.length - Math.max(0, open.silence - tailFrames));
      const samples = new Float32Array(kept.length * frameSize);
      kept.forEach((frame, i) => samples.set(frame, i * frameSize));
      return samples;
    },
    /** « Terminer » : le morceau en cours part tel quel (s'il a assez de voix). */
    flush(): ChunkEvent[] {
      const events: ChunkEvent[] = [];
      if (open) {
        // Fermé sur place : le silence final n'est pas encore là, rien à retirer.
        open.silence = 0;
        close(events);
      }
      if (speaking) events.push({ type: "speech", speaking: (speaking = false) });
      hangover = 0;
      preRoll = [];
      return events;
    },
  };
}

// -----------------------------------------------------------------------------
// Micro
// -----------------------------------------------------------------------------

export interface CaptureHandlers {
  /** Niveau du micro, de 0 à 1, à chaque bloc (une dizaine de fois par seconde). */
  level(value: number): void;
  /** Voix détectée ou non (après un court délai), pour l'animation. */
  speaking(on: boolean): void;
  /** Un morceau commence (voix détectée) : startMs depuis le début de la capture. */
  open(startMs: number): void;
  /** Morceau fermé, prêt à partir. */
  chunk(chunk: { wav: Uint8Array; startMs: number; durationMs: number }): void;
  /** Le morceau ouvert n'avait pas assez de voix : rien à envoyer. */
  drop(startMs: number): void;
  /** Le micro s'est arrêté de lui-même (débranché, coupé par le système). */
  ended(): void;
}

export interface AudioCapture {
  /** Le morceau en cours, en WAV, sans le fermer (texte en direct). */
  peek(): Uint8Array | null;
  /** Ferme le morceau en cours : il part par chunk() (ou drop()) tout de suite. */
  flush(): void;
  /** Micro coupé, pistes libérées, contexte audio fermé. */
  stop(): void;
}

/** Attente maximale de AudioContext.resume() à l'ouverture du micro. */
const RESUME_WAIT_MS = 1000;

type AudioContextClass = typeof AudioContext;

function contextClass(): AudioContextClass | undefined {
  const scope = window as unknown as { AudioContext?: AudioContextClass; webkitAudioContext?: AudioContextClass };
  return scope.AudioContext ?? scope.webkitAudioContext;
}

/** Ce navigateur peut-il capter le micro ? (non : page en http, navigateur très ancien) */
export function audioSupported(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function" && !!contextClass();
}

/**
 * Ouvre le micro et découpe la parole. Rejette avec l'erreur de getUserMedia (NotAllowedError : refusé ;
 * NotFoundError : aucun micro). Le contexte audio garde la fréquence de l'appareil : une fréquence imposée
 * casse la capture dans certains navigateurs, on sous-échantillonne nous-mêmes.
 */
export async function startCapture(handlers: CaptureHandlers, options: { maxChunkMs?: number } = {}): Promise<AudioCapture> {
  const Context = contextClass();
  if (!navigator.mediaDevices?.getUserMedia || !Context) throw new DOMException("Capture audio indisponible", "NotSupportedError");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let context: AudioContext;
  try {
    context = new Context();
  } catch (error) {
    for (const track of stream.getTracks()) track.stop();
    throw error;
  }
  const source = context.createMediaStreamSource(stream);
  // ScriptProcessorNode plutôt qu'AudioWorklet : le traitement tourne ici, sans fichier de module à charger.
  // Un AudioWorklet demanderait une URL de module (blob: ou fichier servi), que la CSP de bien des apps en
  // recette refuse ; ScriptProcessorNode marche partout (Chrome, Edge, Firefox, Safari) et suffit pour 16 kHz.
  const processor = context.createScriptProcessor(4096, 1, 1);
  // Relié à la sortie par un gain nul : le nœud n'est appelé que s'il mène à la destination, et rien ne
  // doit s'entendre.
  const mute = context.createGain();
  mute.gain.value = 0;
  source.connect(processor);
  processor.connect(mute);
  mute.connect(context.destination);

  // Coupe de force un peu avant la limite du serveur, et jamais au-delà de 25 s.
  const maxChunkMs = Math.min(25_000, Math.max(2000, (options.maxChunkMs ?? 30_000) - 1000));
  const chunker = createChunker({ maxChunkMs, softMaxMs: Math.round(maxChunkMs * 0.8) });
  const resample = createResampler(context.sampleRate);
  const dispatch = (events: ChunkEvent[]) => {
    for (const event of events) {
      if (event.type === "speech") handlers.speaking(event.speaking);
      else if (event.type === "open") handlers.open(event.startMs);
      else if (event.type === "drop") handlers.drop(event.startMs);
      else handlers.chunk({ wav: encodeWav(event.samples), startMs: event.startMs, durationMs: event.durationMs });
    }
  };
  processor.onaudioprocess = (event) => {
    const input = event.inputBuffer.getChannelData(0);
    handlers.level(levelOf(rms(input)));
    dispatch(chunker.push(resample(input)));
  };

  const track = stream.getAudioTracks()[0];
  const onEnded = () => handlers.ended();
  track?.addEventListener("ended", onEnded);

  // Le navigateur peut créer le contexte suspendu (politique de lecture automatique) : on le relance.
  // Firefox laisse alors la promesse de resume() en attente tant qu'il bloque le son : on ne l'attend
  // qu'un instant, pour ne jamais rester sur « Préparation du micro », et le prochain geste du testeur
  // (clic, touche) relance le contexte.
  const resume = () => {
    if (context.state === "suspended") void context.resume().catch(() => {});
  };
  const gestures = ["pointerdown", "keydown"] as const;
  if (context.state === "suspended") {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      context.resume().catch(() => {}),
      new Promise<void>((done) => (timer = setTimeout(done, RESUME_WAIT_MS))),
    ]);
    clearTimeout(timer);
    if (context.state === "suspended") for (const type of gestures) window.addEventListener(type, resume, { capture: true });
  }

  let stopped = false;
  return {
    peek() {
      const samples = stopped ? null : chunker.peek();
      return samples && encodeWav(samples);
    },
    flush() {
      if (!stopped) dispatch(chunker.flush());
    },
    stop() {
      if (stopped) return;
      stopped = true;
      processor.onaudioprocess = null;
      track?.removeEventListener("ended", onEnded);
      for (const type of gestures) window.removeEventListener(type, resume, { capture: true });
      try {
        source.disconnect();
        processor.disconnect();
        mute.disconnect();
      } catch {
        // Déjà déconnectés.
      }
      for (const t of stream.getTracks()) t.stop();
      void context.close().catch(() => {});
    },
  };
}
