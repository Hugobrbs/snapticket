import { afterEach, describe, expect, it, vi } from "vitest";
import { createChunker, createResampler, downsample, encodeWav, levelOf, rms, startCapture, type ChunkEvent } from "./audio";

// Signaux synthétiques : sinusoïdes pour la voix, bruit pseudo-aléatoire (déterministe) pour le fond.
const sine = (ms: number, frequency: number, amplitude: number, rate = 16_000) =>
  Float32Array.from({ length: Math.round((rate * ms) / 1000) }, (_, i) => amplitude * Math.sin((2 * Math.PI * frequency * i) / rate));

function noise(ms: number, amplitude: number, seed = 1, rate = 16_000) {
  let state = seed;
  return Float32Array.from({ length: Math.round((rate * ms) / 1000) }, () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return amplitude * ((state / 2147483648) * 2 - 1);
  });
}

/** Parole enchaînée : quatre syllabes par seconde (200 ms de voix), séparées par un creux de 50 ms à -22 dB. */
const speech = (ms: number, rate = 16_000) =>
  Float32Array.from({ length: Math.round((rate * ms) / 1000) }, (_, i) => {
    const t = i / rate;
    return (t % 0.25 < 0.2 ? 0.25 : 0.02) * Math.sin(2 * Math.PI * 180 * t);
  });

const join = (...parts: Float32Array[]) => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

/** Signal poussé par blocs de 1365 échantillons (≈ 4096 à 48 kHz), comme le fait le micro. */
function run(signal: Float32Array, options: Parameters<typeof createChunker>[0] = {}, flush = false) {
  const chunker = createChunker(options);
  const events: ChunkEvent[] = [];
  for (let at = 0; at < signal.length; at += 1365) events.push(...chunker.push(signal.subarray(at, at + 1365)));
  if (flush) events.push(...chunker.flush());
  return events;
}
const chunks = (events: ChunkEvent[]) => events.filter((e): e is Extract<ChunkEvent, { type: "chunk" }> => e.type === "chunk");

describe("niveau", () => {
  it("RMS, puis échelle en décibels de 0 à 1", () => {
    expect(rms(new Float32Array())).toBe(0);
    expect(rms(Float32Array.from([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
    expect(rms(sine(100, 440, 1))).toBeCloseTo(Math.SQRT1_2, 2);
    expect(levelOf(0)).toBe(0);
    expect(levelOf(0.001)).toBe(0); // -60 dBFS : silence
    expect(levelOf(10 ** (-36 / 20))).toBeCloseTo(0.5); // -36 dBFS : voix posée
    expect(levelOf(0.5)).toBe(1);
    expect(levelOf(Number.NaN)).toBe(0);
  });
});

describe("sous-échantillonnage", () => {
  it("48 kHz → 16 kHz : moyenne de chaque fenêtre de 3, la voix passe intacte", () => {
    const source = sine(1000, 440, 0.8, 48_000);
    const out = downsample(source, 48_000);
    expect(Math.abs(out.length - 16_000)).toBeLessThanOrEqual(1);
    // Chaque échantillon vaut la moyenne de sa fenêtre : la sinusoïde, prise au centre de la fenêtre.
    for (let i = 0; i < out.length; i += 97) {
      expect(out[i]).toBeCloseTo(0.8 * Math.sin((2 * Math.PI * 440 * (3 * i + 1)) / 48_000), 2);
    }
  });

  it("les aigus au-delà de 8 kHz sont atténués, pas repliés dans la voix", () => {
    const whistle = sine(500, 15_000, 0.8, 48_000);
    expect(rms(downsample(whistle, 48_000))).toBeLessThan(0.2 * rms(whistle));
  });

  it("44,1 kHz : fenêtres de 2 ou 3 échantillons, sans dérive d'un bloc à l'autre", () => {
    const source = sine(3000, 300, 0.5, 44_100);
    const whole = downsample(source, 44_100);
    expect(Math.abs(whole.length - 48_000)).toBeLessThanOrEqual(1);
    const stream = createResampler(44_100);
    const blocks: number[] = [];
    for (let at = 0; at < source.length; at += 4096) blocks.push(...stream(source.subarray(at, at + 4096)));
    expect(blocks).toEqual(Array.from(whole));
  });

  it("micro plus lent que 16 kHz : chaque échantillon est répété", () => {
    const out = downsample(Float32Array.from([0.1, 0.2, 0.3, 0.4]), 8000);
    expect(Array.from(out.slice(0, 6))).toEqual([0.1, 0.1, 0.2, 0.2, 0.3, 0.3].map(Math.fround));
  });
});

describe("WAV", () => {
  it("PCM 16 bits petit-boutiste, mono, 16 kHz : l'en-tête que le serveur vérifie", () => {
    const wav = encodeWav(Float32Array.from([0, 1, -1, 0.5, 2, -3]));
    const view = new DataView(wav.buffer);
    const text = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
    expect(wav.byteLength).toBe(44 + 12);
    expect(text(0)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(wav.byteLength - 8);
    expect(text(8)).toBe("WAVE");
    expect(text(12)).toBe("fmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1); // PCM
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint32(28, true)).toBe(32_000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(36)).toBe("data");
    expect(view.getUint32(40, true)).toBe(12);
    const samples = Array.from({ length: 6 }, (_, i) => view.getInt16(44 + i * 2, true));
    expect(samples).toEqual([0, 32767, -32768, 16383, 32767, -32768]); // bornés à [-1, 1]
  });
});

describe("découpage de la parole", () => {
  it("une phrase entre deux silences : un morceau, avec 300 ms avant la voix et la fin du silence retirée", () => {
    const signal = join(noise(500, 0.002), sine(1500, 220, 0.3), noise(1200, 0.002, 7));
    const events = run(signal);
    const [chunk, ...others] = chunks(events);
    expect(others).toEqual([]);
    // La voix commence à 500 ms ; le morceau, environ 300 ms plus tôt.
    expect(chunk!.startMs).toBeGreaterThanOrEqual(180);
    expect(chunk!.startMs).toBeLessThanOrEqual(260);
    expect(chunk!.voiceMs).toBe(1500);
    // Voix + 300 ms avant + 300 ms de silence gardés à la fin.
    expect(chunk!.durationMs).toBeGreaterThanOrEqual(2000);
    expect(chunk!.durationMs).toBeLessThanOrEqual(2200);
    expect(chunk!.samples.length).toBe(chunk!.durationMs * 16);
    // Les échantillons sont ceux du micro, sans retouche : le pré-roulement compris.
    const from = chunk!.startMs * 16;
    expect(Array.from(chunk!.samples.subarray(0, 50))).toEqual(Array.from(signal.subarray(from, from + 50)));
    expect(events.map((e) => e.type)).toEqual(["speech", "open", "speech", "chunk"]);
  });

  it("un clic ou une toux (moins de 300 ms de voix) : ignoré", () => {
    const events = run(join(noise(400, 0.002), sine(120, 220, 0.4), noise(2000, 0.002, 3)));
    expect(chunks(events)).toEqual([]);
    expect(events.some((e) => e.type === "drop")).toBe(true);
  });

  it("courte pause entre deux mots : le morceau continue ; pause de plus de 750 ms : il se ferme", () => {
    const speech = join(noise(300, 0.002), sine(800, 200, 0.3), noise(400, 0.002), sine(800, 240, 0.3), noise(1000, 0.002, 5));
    expect(chunks(run(speech))).toHaveLength(1);
    const two = join(noise(300, 0.002), sine(1200, 200, 0.3), noise(1000, 0.002), sine(1200, 240, 0.3), noise(1000, 0.002, 5));
    const [first, second] = chunks(run(two));
    expect(first!.voiceMs).toBe(1200);
    expect(second!.voiceMs).toBe(1200);
    expect(second!.startMs).toBeGreaterThan(first!.startMs + first!.durationMs);
  });

  it("seuil adaptatif : un fond bruyant (ventilateur) ne déclenche rien, la voix par-dessus si", () => {
    // Un son continu, sans aucun creux, finit par compter comme fond : c'est ce qui distingue un ventilateur
    // d'une voix.
    const fan = noise(3000, 0.03, 11);
    expect(chunks(run(fan))).toEqual([]);
    const voice = sine(1500, 220, 0.25);
    const over = join(fan, voice.map((v, i) => v + fan[i]!), noise(1200, 0.03, 13));
    const found = chunks(run(over));
    expect(found).toHaveLength(1);
    expect(found[0]!.voiceMs).toBeGreaterThanOrEqual(1400);
  });

  it("un ronflement continu qui démarre est appris comme fond en 3 s environ", () => {
    const hum = join(noise(1000, 0.002), sine(10_000, 100, 0.1));
    const found = chunks(run(hum));
    expect(found.length).toBeLessThanOrEqual(1);
    for (const chunk of found) expect(chunk.startMs + chunk.durationMs).toBeLessThan(5000);
  });

  it("parole sans pause : coupée au plus tard à 25 s, la suite part dans le morceau suivant sans trou", () => {
    const events = run(join(noise(200, 0.002), speech(31_000)), {}, true);
    const [first, second] = chunks(events);
    expect(first!.durationMs).toBe(25_000);
    expect(second!.startMs).toBe(first!.startMs + first!.durationMs);
    expect(first!.durationMs + second!.durationMs).toBeGreaterThanOrEqual(31_000);
  });

  it("au-delà de 20 s, le morceau se ferme à la première pause entre deux mots, pas entre deux syllabes", () => {
    const signal = join(noise(200, 0.002), speech(21_000), noise(150, 0.002), speech(2000), noise(1200, 0.002));
    const [first, second, ...others] = chunks(run(signal));
    expect(others).toEqual([]);
    // Fermé dans la pause de 21,2 s, pas dans un creux entre deux syllabes après 20 s.
    expect(first!.startMs + first!.durationMs).toBeGreaterThanOrEqual(21_200);
    expect(first!.startMs + first!.durationMs).toBeLessThanOrEqual(21_400);
    expect(second!.startMs).toBeGreaterThan(21_000);
  });

  it("flush (« Terminer ») : le morceau en cours part tel quel", () => {
    const chunker = createChunker();
    chunker.push(join(noise(300, 0.002), sine(900, 220, 0.3)));
    const events = chunker.flush();
    expect(events.map((e) => e.type)).toEqual(["chunk", "speech"]);
    expect(chunks(events)[0]!.voiceMs).toBe(900);
    expect(chunker.flush()).toEqual([]);
  });

  it("peek (texte en direct) : le morceau en cours, sans le fermer ni l'entamer", () => {
    const chunker = createChunker();
    expect(chunker.peek()).toBeNull();
    chunker.push(join(noise(300, 0.002), sine(200, 220, 0.3)));
    expect(chunker.peek()).toBeNull(); // trop court : un clic ou une toux
    chunker.push(sine(700, 220, 0.3));
    const heard = chunker.peek()!;
    expect(chunker.peek()).toEqual(heard);
    expect(chunks(chunker.flush())[0]!.samples).toEqual(heard);
    expect(chunker.peek()).toBeNull();
  });

  it("limites réglables : durée maximale et silence de fermeture", () => {
    const [first] = chunks(run(join(noise(200, 0.002), speech(6000)), { maxChunkMs: 4000, softMaxMs: 3000 }, true));
    expect(first!.durationMs).toBe(4000);
    const quick = run(join(noise(300, 0.002), sine(1200, 220, 0.3), noise(400, 0.002)), { silenceMs: 300 });
    expect(chunks(quick)).toHaveLength(1);
  });
});

describe("ouverture du micro", () => {
  /** Contexte audio de test : suspendu, et resume() ne répond jamais (Firefox quand il bloque le son). */
  class StuckContext {
    static last: StuckContext;
    state: AudioContextState = "suspended";
    sampleRate = 48_000;
    destination = {};
    resumes = 0;
    closed = false;
    constructor() {
      StuckContext.last = this;
    }
    resume() {
      this.resumes++;
      return new Promise<void>(() => {});
    }
    close() {
      this.closed = true;
      return Promise.resolve();
    }
    private node() {
      return { connect() {}, disconnect() {}, gain: { value: 1 }, onaudioprocess: null };
    }
    createMediaStreamSource() {
      return this.node();
    }
    createScriptProcessor() {
      return this.node();
    }
    createGain() {
      return this.node();
    }
  }

  const handlers = { level() {}, speaking() {}, open() {}, chunk() {}, drop() {}, ended() {} };

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("resume() qui ne répond pas : la capture démarre quand même, et le prochain geste relance le son", async () => {
    vi.useFakeTimers();
    const track = { stop: vi.fn(), addEventListener() {}, removeEventListener() {} };
    const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
    vi.stubGlobal("AudioContext", StuckContext);
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia: async () => stream }, configurable: true });

    const pending = startCapture(handlers);
    await vi.advanceTimersByTimeAsync(1000);
    const capture = await pending;
    const context = StuckContext.last;
    expect(context.resumes).toBe(1);

    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    window.dispatchEvent(new PointerEvent("pointerdown"));
    expect(context.resumes).toBe(3);

    capture.stop();
    window.dispatchEvent(new PointerEvent("pointerdown"));
    expect(context.resumes).toBe(3);
    expect(track.stop).toHaveBeenCalled();
    expect(context.closed).toBe(true);
  });
});
