import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaptureHandlers } from "./audio";

vi.mock("./capture", async () => {
  const { fakeScreenshot } = await import("./test-utils");
  return { captureViewport: vi.fn(async () => fakeScreenshot()), preloadCapture: vi.fn() };
});

// Micro simulé : le test pilote ce que le module audio annoncerait (morceaux, niveau, voix détectée).
const mic = vi.hoisted(() => ({
  handlers: null as CaptureHandlers | null,
  options: null as unknown,
  error: null as unknown,
  flush: vi.fn(),
  stop: vi.fn(),
  /** Son du passage en cours, pour le texte en direct. */
  open: null as Uint8Array | null,
}));
vi.mock("./audio", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./audio")>();
  return {
    ...actual,
    startCapture: vi.fn(async (handlers: CaptureHandlers, options: unknown) => {
      if (mic.error) throw mic.error;
      mic.handlers = handlers;
      mic.options = options;
      return { peek: () => mic.open, flush: () => mic.flush(), stop: () => mic.stop() };
    }),
  };
});

import { init } from "./index";
import { scriptOptions } from "./script";
import { $, button, callsTo, deferred, header, reportOf, routed, shadow, submitForm, wait } from "./test-utils";
import type { SnapticketInstance, SnapticketOptions } from "./types";

class FakeRecognition {
  static count = 0;
  static available = vi.fn(async () => "available");
  lang = "";
  continuous = false;
  interimResults = false;
  onresult = null;
  onerror = null;
  onend = null;
  constructor() {
    FakeRecognition.count++;
  }
  start() {}
  stop() {}
  abort() {}
}

const pill = () => shadow().querySelector<HTMLElement>(".dictation");
const VOICE = { transcription: true, sampleRate: 16000, maxChunkMs: 30000 };

let instance: SnapticketInstance | undefined;
let fetchMock: ReturnType<typeof routed>;
let voice: () => Response;
let transcribe: (wav: Uint8Array, init: RequestInit) => Promise<Response> | Response;
let live: (wav: Uint8Array) => Promise<Response> | Response;

function start(options: Partial<SnapticketOptions> = {}) {
  instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr", ...options });
  $<HTMLButtonElement>("button.dictate").click();
}
const recording = () => vi.waitFor(() => expect(mic.handlers).not.toBeNull());
/** Un passage : le module audio ouvre un morceau puis le ferme ; le premier octet dit quel passage. */
const speak = (n: number, startMs = n * 3000) => {
  mic.handlers!.open(startMs);
  mic.handlers!.chunk({ wav: new Uint8Array([n, 0, 0, 0]), startMs, durationMs: 2000 });
};
const said = () => $(".dict-text").textContent;

beforeEach(() => {
  document.body.innerHTML = `<main><h1>App</h1></main>`;
  localStorage.clear();
  Object.assign(mic, { handlers: null, options: null, error: null, open: null });
  mic.flush.mockReset();
  mic.stop.mockReset();
  FakeRecognition.count = 0;
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  vi.stubGlobal("AudioContext", class {});
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: vi.fn() } });
  voice = () => Response.json(VOICE);
  transcribe = (wav) => Response.json({ text: `passage ${wav[0]}` });
  live = (wav) => Response.json({ text: "le menu ne se ferme pas bien".split(" ").slice(0, wav.length).join(" ") });
  fetchMock = routed(
    () => Response.json({ id: "1", key: "APP-1" }, { status: 201 }),
    (url, init) => {
      const action = url.searchParams.get("action");
      if (action === "voice") return voice();
      if (action === "transcribe-live") return live(init.body as Uint8Array);
      if (action === "transcribe") return transcribe(init.body as Uint8Array, init);
      return Response.json({ error: "inconnu" }, { status: 404 });
    },
  );
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  instance?.destroy();
  instance = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "mediaDevices");
});

describe("dictée transcrite par le serveur", () => {
  it("auto : le serveur transcrit, le widget écoute le micro et affiche les passages au fil de l'eau", async () => {
    start();
    await recording();
    const [url, request] = callsTo(fetchMock, "voice")[0]!;
    expect(request.method).toBe("GET");
    expect(url).toContain("project=demo");
    expect(mic.options).toEqual({ maxChunkMs: 30000 });
    expect(FakeRecognition.count).toBe(0); // aucun service vocal du navigateur
    expect(pill()!.classList.contains("hub")).toBe(true);
    expect(pill()!.classList.contains("listening")).toBe(true);
    expect($(".tip").dataset.tip).toBe(
      "Le son part vers le serveur de recette de votre équipe pour être transcrit, puis il est effacé : il n'est ni gardé ni joint au ticket.",
    );

    speak(1);
    expect($(".dict-text .interim").textContent).toBe("Transcription…");
    await vi.waitFor(() => expect(said()).toBe("passage 1"));
    expect(shadow().querySelector(".dict-text .interim")).toBeNull();
    const [, sent] = callsTo(fetchMock, "transcribe")[0]!;
    expect(sent.method).toBe("POST");
    expect(header(sent, "content-type")).toBe("audio/wav");
    expect(header(sent, "x-snapticket-lang")).toBe("fr-FR");
    expect(header(sent, "x-snapticket-key")).toBeNull(); // le son n'est relié à personne
    expect(sent.body).toEqual(new Uint8Array([1, 0, 0, 0]));
  });

  it("en direct : le texte suit la parole, puis le passage terminé le remplace", async () => {
    voice = () => Response.json({ ...VOICE, live: true });
    transcribe = () => Response.json({ text: "Le menu ne se ferme pas." });
    start();
    await recording();
    mic.handlers!.open(0);
    mic.open = new Uint8Array(2);
    await vi.waitFor(() => expect(said()).toBe("le menu"), { timeout: 2000 });
    mic.open = new Uint8Array(4);
    await vi.waitFor(() => expect(said()).toBe("le menu ne se"), { timeout: 2000 });
    expect($(".dict-text .fresh").textContent).toBe(" ne se"); // seuls les mots nouveaux s'animent
    // Silence : rien de nouveau, rien à envoyer.
    const calls = callsTo(fetchMock, "transcribe-live").length;
    await wait(800);
    expect(callsTo(fetchMock, "transcribe-live")).toHaveLength(calls);
    mic.open = null;
    mic.handlers!.chunk({ wav: new Uint8Array(4), startMs: 0, durationMs: 2000 });
    expect(said()).toBe("le menu ne se"); // l'aperçu reste jusqu'au texte définitif
    await vi.waitFor(() => expect(said()).toBe("Le menu ne se ferme pas."));
    expect(shadow().querySelector(".interim")).toBeNull();
  });

  it("en direct : serveur occupé, les aperçus s'espacent ; passage perdu, l'aperçu reste", async () => {
    voice = () => Response.json({ ...VOICE, live: true });
    transcribe = () => Response.json({ error: "non" }, { status: 415 });
    start();
    await recording();
    mic.handlers!.open(0);
    mic.open = new Uint8Array(3);
    await vi.waitFor(() => expect(said()).toBe("le menu ne"), { timeout: 2000 });
    live = () => Response.json({ error: "Busy" }, { status: 503 });
    const calls = callsTo(fetchMock, "transcribe-live").length;
    mic.open = new Uint8Array(4);
    await vi.waitFor(() => expect(callsTo(fetchMock, "transcribe-live")).toHaveLength(calls + 1), { timeout: 2000 });
    mic.open = new Uint8Array(5);
    await wait(700);
    expect(callsTo(fetchMock, "transcribe-live")).toHaveLength(calls + 1);
    mic.open = null;
    mic.handlers!.chunk({ wav: new Uint8Array(5), startMs: 0, durationMs: 2000 });
    await vi.waitFor(() => expect($(".dict-lost").hidden).toBe(false));
    expect(said()).toBe("le menu ne");
  });

  it("serveur sans texte en direct (ancienne version) : aucun aperçu demandé", async () => {
    start();
    await recording();
    mic.handlers!.open(0);
    mic.open = new Uint8Array(3);
    await wait(500);
    expect(callsTo(fetchMock, "transcribe-live")).toHaveLength(0);
  });

  it("ordre de la parole gardé, deux envois au plus à la fois", async () => {
    const replies = [deferred<Response>(), deferred<Response>(), deferred<Response>()];
    transcribe = (wav) => replies[wav[0]! - 1]!.promise;
    start();
    await recording();
    speak(1);
    speak(2);
    speak(3);
    await vi.waitFor(() => expect(callsTo(fetchMock, "transcribe")).toHaveLength(2));
    replies[1]!.resolve(Response.json({ text: "deux" }));
    await vi.waitFor(() => expect(callsTo(fetchMock, "transcribe")).toHaveLength(3));
    expect(said()).toBe("deux Transcription…");
    replies[2]!.resolve(Response.json({ text: "trois" }));
    replies[0]!.resolve(Response.json({ text: "un" }));
    await vi.waitFor(() => expect(said()).toBe("un deux trois"));
  });

  it("serveur occupé ou réseau coupé : réessayé (1, 2, 4 s) ; après 3 essais, le passage est perdu, et signalé", async () => {
    let calls = 0;
    transcribe = (wav) => {
      calls++;
      if (wav[0] === 1 && calls === 1) return Response.json({ error: "Busy" }, { status: 503 });
      if (wav[0] === 2) throw new TypeError("Failed to fetch");
      if (wav[0] === 3) return Response.json({ error: "Audio must be WAV" }, { status: 415 });
      return Response.json({ text: `passage ${wav[0]}` });
    };
    start();
    await recording();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    speak(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toBe(2);
    expect(said()).toBe("passage 1");

    speak(2);
    await vi.advanceTimersByTimeAsync(1000 + 2000 + 4000);
    expect(calls).toBe(2 + 4); // un envoi et trois nouvelles tentatives
    expect($(".dict-lost").hidden).toBe(false);
    expect($(".dict-lost").textContent).toBe("Un passage n'a pas pu être transcrit.");
    expect(said()).toBe("passage 1");

    // Un refus qui ne passera pas mieux (format) : perdu tout de suite.
    speak(3);
    await vi.advanceTimersByTimeAsync(10);
    expect(calls).toBe(7);
    expect($(".dict-lost").textContent).toBe("2 passages n'ont pas pu être transcrits.");
  });

  it("capture pendant un passage, Terminer : le morceau en cours part, la dictée attend ses derniers mots", async () => {
    const last = deferred<Response>();
    transcribe = (wav) => (wav[0] === 2 ? last.promise : Response.json({ text: "Le total est faux." }));
    mic.flush.mockImplementation(() => mic.handlers!.chunk({ wav: new Uint8Array([2, 0]), startMs: 5000, durationMs: 1500 }));
    start();
    await recording();
    speak(1);
    await vi.waitFor(() => expect(said()).toBe("Le total est faux."));

    // Le testeur parle encore quand il prend la capture : elle va à ce passage.
    mic.handlers!.open(5000);
    button("Ajouter une capture")!.click();
    button("Page entière")!.click();
    await vi.waitFor(() => expect(pill()!.classList.contains("busy")).toBe(false));

    button("Terminer")!.click();
    expect(mic.flush).toHaveBeenCalledTimes(1);
    expect(mic.stop).toHaveBeenCalledTimes(1); // micro coupé tout de suite
    expect(shadow().querySelector(".rec-dot")).toBeNull();
    expect(pill()!.textContent).toContain("Transcription des derniers mots…");
    expect(shadow().querySelector(".dialog")).toBeNull();
    last.resolve(Response.json({ text: "Sur la page des congés." }));

    await vi.waitFor(() => expect(button("Relire")).not.toBeNull());
    button("Relire")!.click();
    await vi.waitFor(() => expect(shadow().querySelector(".dialog")).not.toBeNull());
    expect(pill()).toBeNull();
    const transcript = $<HTMLTextAreaElement>("textarea[name=dictation]");
    expect(transcript.value).toBe("Le total est faux. Sur la page des congés.");
    expect($(".field-note").textContent).toContain("Transcrite par le serveur de recette");

    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    const request = callsTo(fetchMock, null)[0]![1];
    const report = await reportOf(request);
    expect(report.dictation).toMatchObject({ transcript: transcript.value, lang: "fr-FR", engine: "hub" });
    expect(report.dictation.segments).toEqual([
      { atMs: 3000, text: "Le total est faux." },
      { atMs: 5000, text: "Sur la page des congés.", capture: 0 },
    ]);
    // Le rapport ne porte que du texte et la capture : jamais le son.
    expect([...new Set((request.body as FormData).keys())].sort()).toEqual(["report", "screenshot"]);
  });

  it("derniers mots trop longs à venir : conclu au bout de 30 s avec ce qui est revenu, l'envoi est abandonné", async () => {
    let pending: RequestInit | undefined;
    transcribe = (wav, init) => {
      if (wav[0] === 1) return Response.json({ text: "Le menu reste ouvert." });
      pending = init;
      return new Promise<Response>(() => {});
    };
    start();
    await recording();
    speak(1);
    await vi.waitFor(() => expect(said()).toBe("Le menu reste ouvert."));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    speak(2);
    await vi.advanceTimersByTimeAsync(0);
    button("Terminer")!.click();
    expect(pill()!.textContent).toContain("Transcription des derniers mots…");
    await vi.advanceTimersByTimeAsync(29_000);
    expect(pill()!.textContent).toContain("Transcription des derniers mots…");
    await vi.advanceTimersByTimeAsync(1000);
    expect(pill()!.textContent).toContain("Dictée terminée");
    expect(pending!.signal!.aborted).toBe(true);
    vi.useRealTimers();
    button("Relire")!.click();
    await vi.waitFor(() => expect(shadow().querySelector(".dialog")).not.toBeNull());
    expect($<HTMLTextAreaElement>("textarea[name=dictation]").value).toBe("Le menu reste ouvert.");
  });

  it("niveau du micro : --st-level suit la voix ; « parle » suit la détection de la voix", async () => {
    start();
    await recording();
    mic.handlers!.level(0.8);
    await vi.waitFor(() => expect(Number(pill()!.style.getPropertyValue("--st-level"))).toBeGreaterThan(0.5));
    mic.handlers!.speaking(true);
    expect(pill()!.classList.contains("speaking")).toBe(true);
    mic.handlers!.speaking(false);
    expect(pill()!.classList.contains("speaking")).toBe(false);
    mic.handlers!.level(0);
    await vi.waitFor(() => expect(Number(pill()!.style.getPropertyValue("--st-level"))).toBe(0));
  });

  it("mouvement réduit : pas de niveau animé", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), addEventListener() {}, removeEventListener() {} }));
    start();
    await recording();
    mic.handlers!.level(0.9);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(pill()!.style.getPropertyValue("--st-level")).toBe("");
  });

  it("Annuler : micro coupé, envois en cours abandonnés, rien de gardé", async () => {
    let pending: RequestInit | undefined;
    transcribe = (_wav, init) => {
      pending = init;
      return new Promise<Response>(() => {});
    };
    start();
    await recording();
    speak(1);
    await vi.waitFor(() => expect(pending).toBeDefined());
    button("Annuler")!.click();
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(pending!.signal!.aborted).toBe(true);
    expect(pill()).toBeNull();
    expect(Object.keys(localStorage).filter((key) => key !== "snapticket:key")).toEqual([]);
  });

  it("durée maximale : le morceau en cours part et la dictée se conclut d'elle-même", async () => {
    start({ dictation: { maxDurationMs: 300 } });
    await recording();
    speak(1);
    await vi.waitFor(() => expect(mic.stop).toHaveBeenCalled(), { timeout: 2000 });
    expect(mic.flush).toHaveBeenCalled();
    await vi.waitFor(() => expect(pill()!.textContent).toContain("Dictée terminée"));
  });
});

describe("dictée : choix du moteur", () => {
  it("serveur sans transcription (ou ancienne version) : la reconnaissance du navigateur, sans redemander", async () => {
    voice = () => Response.json({ error: "Unknown action" }, { status: 400 });
    start();
    await vi.waitFor(() => expect(FakeRecognition.count).toBe(1));
    expect(mic.handlers).toBeNull();
    expect(pill()!.classList.contains("hub")).toBe(false);
    button("Annuler")!.click();
    $<HTMLButtonElement>("button.dictate").click();
    await vi.waitFor(() => expect(FakeRecognition.count).toBe(2));
    expect(callsTo(fetchMock, "voice")).toHaveLength(1);

    instance!.destroy();
    voice = () => Response.json({ transcription: false });
    start();
    await vi.waitFor(() => expect(FakeRecognition.count).toBe(3));
  });

  it("engine: \"browser\" : le serveur n'est pas consulté", async () => {
    start({ dictation: { engine: "browser" } });
    await vi.waitFor(() => expect(FakeRecognition.count).toBe(1));
    expect(callsTo(fetchMock, "voice")).toHaveLength(0);
  });

  it("engine: \"hub\" : jamais le navigateur ; message clair si le serveur ne transcrit pas", async () => {
    voice = () => Response.json({ transcription: false });
    start({ dictation: { engine: "hub" } });
    await vi.waitFor(() => expect(pill()!.textContent).toContain("La transcription par le serveur de recette n'est pas disponible"));
    expect(FakeRecognition.count).toBe(0);
  });

  it("navigateur sans reconnaissance (Firefox) : le serveur transcrit, pas de conseil « Chrome »", async () => {
    vi.stubGlobal("SpeechRecognition", undefined);
    start();
    await recording();
    expect(pill()!.textContent).not.toContain("Chrome");
    instance!.destroy();

    // Ni serveur, ni reconnaissance : alors seulement, le conseil.
    voice = () => Response.json({ transcription: false });
    start();
    await vi.waitFor(() => expect(pill()!.textContent).toContain("Ouvrez la page dans Google Chrome"));
  });

  it("micro inaccessible à la page (http) : auto se replie sur le navigateur, hub l'explique", async () => {
    Reflect.deleteProperty(navigator, "mediaDevices");
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
    start();
    await vi.waitFor(() => expect(FakeRecognition.count).toBe(1));
    expect(callsTo(fetchMock, "voice")).toHaveLength(0);
    instance!.destroy();
    start({ dictation: { engine: "hub" } });
    await vi.waitFor(() => expect(pill()!.textContent).toContain("une adresse en https est nécessaire"));
  });

  it("micro refusé, micro absent : le message dit quoi faire ; autre panne : le navigateur prend le relais", async () => {
    mic.error = new DOMException("refusé", "NotAllowedError");
    start();
    await vi.waitFor(() => expect(pill()!.textContent).toContain("Le micro est refusé pour ce site"));
    instance!.destroy();

    mic.error = new DOMException("absent", "NotFoundError");
    start();
    await vi.waitFor(() => expect(pill()!.textContent).toContain("Aucun micro détecté"));
    instance!.destroy();

    mic.error = new DOMException("contexte audio", "NotSupportedError");
    start();
    await vi.waitFor(() => expect(FakeRecognition.count).toBe(1));
  });

  it("data-dictation-engine sur la balise", () => {
    const script = document.createElement("script");
    script.dataset.dictationEngine = "hub";
    expect(scriptOptions(script).dictation).toEqual({ engine: "hub" });
    script.dataset.dictationEngine = "whisper";
    expect(scriptOptions(script).dictation).toBeUndefined();
  });
});

describe("répondre à la voix dans la recette", () => {
  const agent = { id: "a1", author: "agent", name: "Robin", text: "Sur quelle page ?", createdAt: "" };
  const ticket = { id: "t1", key: "APP-1", title: "Export", state: "answered", statusLabel: "", updatedAt: "", description: "", criteria: [{ text: "Un CSV" }], messages: [agent] };
  const field = () => $<HTMLTextAreaElement>(".reply textarea");
  const mics = () => $<HTMLButtonElement>(".reply .voice");
  const inline = () => shadow().querySelector<HTMLElement>(".reply .dictation.inline");
  let sent: unknown[];

  beforeEach(async () => {
    sent = [];
    sessionStorage.clear();
    const inner = fetchMock;
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const action = new URL(input).searchParams.get("action");
      if (action === "review") return Response.json({ tickets: [ticket], truncated: false });
      if (action === "review-ticket") return Response.json({ ticket });
      if (action === "review-question") return sent.push(JSON.parse(String(init!.body))), Response.json({ id: "t1", agentNotified: true }, { status: 201 });
      return inner(input, init);
    });
    instance = init({ endpoint: "https://hub.test/v1", project: "demo", locale: "fr", target: { review: { status: "in_review" } } });
    instance.open("review");
    await vi.waitFor(() => $<HTMLElement>('[data-ticket="t1"]').click());
    await vi.waitFor(() => expect(mics()).toBeTruthy());
  });

  it("le texte dicté s'ajoute au champ, à relire : rien ne part tout seul", async () => {
    field().value = "Bonjour";
    field().dispatchEvent(new Event("input"));
    mics().click();
    await recording();
    expect(inline()).toBeTruthy();
    expect(button("Ajouter une capture")).toBeNull();
    speak(1);
    await vi.waitFor(() => expect(said()).toContain("passage 1"));
    button("Terminer")!.click();
    await vi.waitFor(() => expect(inline()).toBeNull());
    expect(field().value).toBe("Bonjour passage 1");
    expect(shadow().activeElement).toBe(field());
    expect(mic.stop).toHaveBeenCalled();
    expect(sent).toEqual([]);
    $<HTMLButtonElement>(".reply-send").click();
    await vi.waitFor(() => expect(sent).toEqual([expect.objectContaining({ message: "Bonjour passage 1", reply: true })]));
  });

  it("Échap annule la dictée, pas le ticket ; repli et fermeture coupent le micro", async () => {
    const dictate = async () => {
      mic.handlers = null;
      mic.stop.mockReset();
      mics().click();
      await recording();
    };
    await dictate();
    inline()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(inline()).toBeNull();
    expect(mic.stop).toHaveBeenCalledTimes(1);
    expect(field().value).toBe("");
    await dictate();
    $<HTMLElement>(".fold").click();
    expect(mic.stop).toHaveBeenCalledTimes(1);
    $<HTMLElement>(".fold").click();
    await dictate();
    instance!.close();
    expect(mic.stop).toHaveBeenCalledTimes(1);
  });

  it("un message arrivé pendant la dictée ne la coupe pas", async () => {
    mics().click();
    await recording();
    const panel = inline();
    ticket.messages.push({ ...agent, id: "a2", name: "Alix", text: "Et le mois ?" });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.waitFor(() => expect(shadow().querySelectorAll(".bubble")).toHaveLength(2));
    ticket.messages.pop();
    expect(inline()).toBe(panel);
    expect(mic.stop).not.toHaveBeenCalled();
    expect(field().placeholder).toBe("Répondre à Alix");
  });

  it("question : le micro est à côté d'Envoyer ; micro refusé : le message le dit, le champ revient", async () => {
    button("Question")!.click();
    mic.error = Object.assign(new Error("non"), { name: "NotAllowedError" });
    $<HTMLButtonElement>(".composer .voice").click();
    await vi.waitFor(() => expect(shadow().querySelector(".composer .dict-error")?.textContent).toContain("Le micro est refusé"));
    $<HTMLButtonElement>(".composer .dictation .btn").click();
    expect(shadow().querySelector(".composer .dictation")).toBeNull();
    expect($(".composer").classList.contains("dictating")).toBe(false);
  });
});

