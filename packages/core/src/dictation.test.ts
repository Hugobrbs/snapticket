import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./capture", async () => {
  const { fakeScreenshot } = await import("./test-utils");
  return { captureViewport: vi.fn(async () => fakeScreenshot()), preloadCapture: vi.fn() };
});

import { init } from "./index";
import { $, button, callsTo, jsonBody, reportOf, routed, shadow, submitForm, type, wait } from "./test-utils";
import type { SnapticketInstance, SnapticketOptions } from "./types";
import { dictationLang } from "./widget";

// SpeechRecognition simulée : on pilote ses résultats, ses erreurs et ses arrêts.
type Availability = "available" | "downloadable" | "downloading" | "unavailable";

class FakeRecognition {
  static instances: FakeRecognition[] = [];
  static status: Availability = "available";
  static available = vi.fn(async (_options: unknown) => FakeRecognition.status);
  static install = vi.fn(async (_options: unknown) => true);

  lang = "";
  continuous = false;
  interimResults = false;
  processLocally = false;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  onspeechstart: (() => void) | null = null;
  onspeechend: (() => void) | null = null;
  started = false;
  aborted = false;
  stopped = false;
  private results: Array<{ transcript: string; isFinal: boolean }> = [];

  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
    setTimeout(() => this.onend?.(), 5);
  }
  abort() {
    this.aborted = true;
  }
  /** Résultat provisoire (remplace le précédent provisoire) ou définitif. */
  say(transcript: string, isFinal = true) {
    const last = this.results.at(-1);
    if (last && !last.isFinal) this.results.pop();
    this.results.push({ transcript, isFinal });
    const results = this.results.map(({ transcript, isFinal }) => Object.assign([{ transcript }], { isFinal }));
    this.onresult?.({ resultIndex: 0, results });
  }
  /** Fin de session d'elle-même (silence, coupure). */
  end() {
    this.onend?.();
  }
}

const current = () => FakeRecognition.instances.at(-1)!;
const pill = () => shadow().querySelector<HTMLElement>(".dictation");
const dictate = () => $<HTMLButtonElement>("button.dictate");

let instance: SnapticketInstance | undefined;
let fetchMock: ReturnType<typeof routed>;

function start(options: Partial<SnapticketOptions> = {}) {
  instance = init({ endpoint: "/api/snapticket", project: "demo", locale: "fr", ...options });
  dictate().click();
}
/** Écoute en cours : la pastille montre l'indicateur d'enregistrement. */
const listening = () => vi.waitFor(() => expect(shadow().querySelector(".rec-dot")).not.toBeNull());

beforeEach(() => {
  document.body.innerHTML = `<main><h1>App</h1><input id="app-field" /></main>`;
  localStorage.clear();
  FakeRecognition.instances = [];
  FakeRecognition.status = "available";
  FakeRecognition.available.mockClear();
  FakeRecognition.install.mockReset().mockResolvedValue(true);
  vi.stubGlobal("SpeechRecognition", FakeRecognition);
  fetchMock = routed(() => Response.json({ id: "1", key: "APP-1" }, { status: 201 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  instance?.destroy();
  instance = undefined;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("dictée : moteurs", () => {
  it("sur l'appareil par défaut : processLocally, langue du widget, résultats provisoires", async () => {
    start();
    await listening();
    expect(FakeRecognition.available).toHaveBeenCalledWith({ langs: ["fr-FR"], processLocally: true, quality: "dictation" });
    const r = current();
    expect(r).toMatchObject({ lang: "fr-FR", continuous: true, interimResults: true, processLocally: true, started: true });
    expect(pill()!.getAttribute("role")).toBe("region");
    expect(pill()!.textContent).toContain("Dictée en cours");
    expect(shadow().querySelector(".dict-note")).toBeNull(); // pas de mention du service en ligne
    // L'app reste utilisable : ni fond ni fenêtre modale.
    expect(shadow().querySelector(".backdrop")).toBeNull();
    expect($<HTMLButtonElement>("button.launcher").hidden).toBe(true);

    r.say("le bouton", false);
    expect($(".dict-text .interim").textContent).toBe("le bouton");
    r.say("Le bouton exporter ne répond pas.");
    expect($(".dict-text").textContent).toBe("Le bouton exporter ne répond pas.");
  });

  it("micro animé : pastille « écoute », voix détectée par les résultats et les débuts de parole", async () => {
    start();
    await listening();
    const r = current();
    expect(pill()!.classList.contains("listening")).toBe(true);
    expect(shadow().querySelector(".dictation .mic svg")).not.toBeNull();
    expect(shadow().querySelectorAll(".dictation .wave i")).toHaveLength(5);
    expect(pill()!.classList.contains("speaking")).toBe(false);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    r.say("le bouton", false);
    expect(pill()!.classList.contains("speaking")).toBe(true);
    vi.advanceTimersByTime(1300); // plus de résultat : l'animation retombe
    expect(pill()!.classList.contains("speaking")).toBe(false);

    r.onspeechstart!();
    expect(pill()!.classList.contains("speaking")).toBe(true);
    r.onspeechend!();
    expect(pill()!.classList.contains("speaking")).toBe(false);
    vi.useRealTimers();

    // Arrêt : plus d'écoute, ni de voix détectée.
    r.onspeechstart!();
    $<HTMLButtonElement>(".dictation .btn.ghost").click(); // Annuler
    expect(r.onspeechstart).toBeNull();
    expect(pill()?.classList.contains("speaking") ?? false).toBe(false);
  });

  it("modèle à télécharger : proposé une fois, puis l'écoute démarre", async () => {
    FakeRecognition.status = "downloadable";
    let finish!: (ok: boolean) => void;
    FakeRecognition.install.mockReturnValue(new Promise<boolean>((resolve) => (finish = resolve)));
    start();
    await vi.waitFor(() => expect(button("Télécharger le modèle")).not.toBeNull());
    expect(pill()!.textContent).toContain("rien n'est envoyé à un service vocal");
    expect(FakeRecognition.instances).toHaveLength(0);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    button("Télécharger le modèle")!.click();
    expect(FakeRecognition.install).toHaveBeenCalledWith({ langs: ["fr-FR"], processLocally: true, quality: "dictation" });
    // Le navigateur ne donne pas d'avancement : barre animée, temps écoulé, et ce que ce téléchargement apporte.
    expect(pill()!.textContent).toContain("Téléchargement du modèle vocal…");
    expect(shadow().querySelector(".dict-progress")).not.toBeNull();
    expect(pill()!.textContent).toContain("Une seule fois pour cette langue");
    expect($(".dict-head .dict-time").textContent).toBe("0:00");
    expect($<HTMLElement>(".dict-slow").hidden).toBe(true);
    vi.advanceTimersByTime(30_000);
    expect($(".dict-head .dict-time").textContent).toBe("0:30");
    expect($<HTMLElement>(".dict-slow").hidden).toBe(true);
    vi.advanceTimersByTime(31_000);
    expect($(".dict-head .dict-time").textContent).toBe("1:01");
    expect($<HTMLElement>(".dict-slow").hidden).toBe(false); // long : on peut annuler et écrire
    vi.useRealTimers();
    finish(true);
    await listening();
    expect(current().processLocally).toBe(true);
  });

  it("pas de modèle « dictée » pour la langue : celui par défaut du navigateur", async () => {
    FakeRecognition.status = "downloadable";
    FakeRecognition.available.mockImplementationOnce(async () => "unavailable"); // quality: "dictation"
    start();
    await vi.waitFor(() => expect(button("Télécharger le modèle")).not.toBeNull());
    expect(FakeRecognition.available).toHaveBeenLastCalledWith({ langs: ["fr-FR"], processLocally: true });
    button("Télécharger le modèle")!.click();
    expect(FakeRecognition.install).toHaveBeenCalledWith({ langs: ["fr-FR"], processLocally: true });
    await listening();
  });

  it("téléchargement refusé ou en échec : message, pas de repli silencieux vers le service en ligne", async () => {
    FakeRecognition.status = "downloadable";
    FakeRecognition.install.mockResolvedValue(false);
    start();
    await vi.waitFor(() => expect(button("Télécharger le modèle")).not.toBeNull());
    button("Télécharger le modèle")!.click();
    await vi.waitFor(() => expect($("[role=alert]").textContent).toContain("Le modèle vocal n'a pas pu être téléchargé"));
    expect(FakeRecognition.instances).toHaveLength(0);
  });

  it("langue indisponible sur l'appareil : message clair ; avec cloud, le service en ligne (signalé une fois)", async () => {
    FakeRecognition.status = "unavailable";
    start({ dictation: { lang: "eu-ES" } });
    await vi.waitFor(() => expect($("[role=alert]").textContent).toContain("ne prend pas en charge la langue « eu-ES »"));
    expect(FakeRecognition.instances).toHaveLength(0);
    button("Fermer")!.click();
    expect(pill()).toBeNull();
    expect($<HTMLButtonElement>("button.launcher").hidden).toBe(false);
    instance!.destroy();

    start({ dictation: { cloud: true, lang: "eu-ES" } });
    await listening();
    expect(current().processLocally).toBe(false);
    expect(current().lang).toBe("eu-ES");
    expect($(".dict-note").textContent).toContain("service en ligne du navigateur");
  });

  it("navigateur sans reconnaissance (Firefox) : le bouton reste, le clic conseille Chrome", async () => {
    vi.stubGlobal("SpeechRecognition", undefined);
    instance = init({ endpoint: "/x", project: "demo", locale: "fr" });
    expect(dictate().hidden).toBe(false);
    dictate().click();
    await vi.waitFor(() =>
      expect($("[role=alert]").textContent).toBe(
        "La dictée vocale n'est pas disponible dans ce navigateur. Ouvrez la page dans Google Chrome (ordinateur, version récente) pour l'utiliser.",
      ),
    );
    expect(shadow().activeElement).toBe(button("Fermer"));
  });

  it("Safari (webkitSpeechRecognition seul) : Chrome conseillé, sauf si le projet permet le service en ligne", async () => {
    vi.stubGlobal("SpeechRecognition", undefined);
    vi.stubGlobal("webkitSpeechRecognition", FakeRecognition);
    start();
    await vi.waitFor(() => expect($("[role=alert]").textContent).toContain("Google Chrome"));
    instance!.destroy();
    start({ dictation: { cloud: true } });
    await listening();
    expect(current().processLocally).toBe(false);
  });

  it("micro refusé, micro absent : le message dit quoi faire, le micro est coupé", async () => {
    start();
    await listening();
    current().onerror!({ error: "not-allowed" });
    expect($("[role=alert]").textContent).toContain("Le micro est refusé pour ce site");
    expect(current().aborted).toBe(true);
    expect(shadow().querySelector(".rec-dot")).toBeNull();
    instance!.destroy();

    start();
    await listening();
    current().onerror!({ error: "audio-capture" });
    expect($("[role=alert]").textContent).toContain("Aucun micro détecté");
  });

  it("silences et coupures : relancée d'elle-même, jusqu'à une limite", async () => {
    start();
    await listening();
    current().onerror!({ error: "no-speech" }); // ignoré
    current().end();
    expect(FakeRecognition.instances).toHaveLength(2);
    expect(current().started).toBe(true);
    for (let i = 0; i < 5; i++) current().end();
    expect($("[role=alert]").textContent).toContain("La dictée s'est arrêtée");
  });

  it("dictation: false : pas de bouton « Dicter »", () => {
    instance = init({ endpoint: "/x", project: "demo", dictation: false });
    expect(shadow().querySelector("button.dictate")).toBeNull();
    instance.open("dictate"); // sans dictée : la sélection habituelle
    expect(shadow().querySelector(".overlay")).not.toBeNull();
  });
});

describe("dictée : parcours", () => {
  it("capture pendant la dictée, Terminer : formulaire prérempli et dictée dans le rapport", async () => {
    start();
    await listening();
    const r = current();
    r.say("le bouton exporter", false);
    button("Ajouter une capture")!.click();
    // La reconnaissance continue pendant la sélection ; la pastille se réduit à son indicateur.
    expect(pill()!.classList.contains("busy")).toBe(true);
    expect(r.stopped || r.aborted).toBe(false);
    button("Page entière")!.click();
    await vi.waitFor(() => expect(pill()!.classList.contains("busy")).toBe(false));
    expect(shadow().querySelector(".dialog")).toBeNull();
    r.say("Le bouton exporter ne fait rien du tout quand on clique dessus depuis la page des congés.");
    r.say("Et le total est faux.");

    button("Terminer")!.click();
    expect(r.stopped).toBe(true);
    await vi.waitFor(() => expect(button("Relire")).not.toBeNull());
    button("Relire")!.click();
    await vi.waitFor(() => expect(shadow().querySelector(".dialog")).not.toBeNull());
    expect(pill()).toBeNull();
    // Titre laissé vide et facultatif : la dictée suffit, l'agent l'écrira.
    const title = $<HTMLInputElement>("input[name=title]");
    expect(title.value).toBe("");
    expect(title.placeholder).toBe("Facultatif : la dictée suffit");
    expect(title.getAttribute("aria-required")).toBe("false");
    expect(shadow().querySelector<HTMLInputElement>('input[name="type"][value="bug"]')!.checked).toBe(true);
    expect($<HTMLTextAreaElement>("textarea[name=description]").value).toBe("");
    const transcript = $<HTMLTextAreaElement>("textarea[name=dictation]");
    expect(transcript.value).toBe(
      "Le bouton exporter ne fait rien du tout quand on clique dessus depuis la page des congés. Et le total est faux.",
    );
    expect($(".field-note").textContent).toContain("Reconnue sur cet appareil");

    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    const request = callsTo(fetchMock, null)[0]![1];
    const report = await reportOf(request);
    expect(report.description).toBeUndefined();
    expect(report.captures).toHaveLength(1);
    expect(report.dictation).toMatchObject({ transcript: transcript.value, lang: "fr-FR", engine: "local" });
    expect(report.dictation.durationMs).toBeGreaterThanOrEqual(0);
    expect(report.dictation.segments).toEqual([
      expect.objectContaining({ text: expect.stringContaining("Le bouton exporter"), capture: 0 }),
      expect.objectContaining({ text: "Et le total est faux." }),
    ]);
    expect(report.dictation.segments[1].capture).toBeUndefined();
    expect((request.body as FormData).getAll("screenshot")).toHaveLength(1);
  });

  it("Échap pendant la sélection revient à la dictée, sans capture", async () => {
    start();
    await listening();
    button("Ajouter une capture")!.click();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(shadow().querySelector(".overlay")).toBeNull();
    expect(pill()!.classList.contains("busy")).toBe(false);
    expect(current().aborted).toBe(false);
    // Hors sélection, Échap appartient à l'app : la dictée continue.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(pill()).not.toBeNull();
  });

  it("« Relire » : le formulaire, sans capture imposée ; transcription corrigée = phrases retirées", async () => {
    start();
    await listening();
    current().say("Le menu ne se ferme pas");
    button("Terminer")!.click();
    await vi.waitFor(() => expect(pill()!.textContent).toContain("Dictée terminée"));
    expect(current().stopped).toBe(true);
    expect(shadow().querySelector(".rec-dot")).toBeNull(); // micro coupé pendant la question
    expect(pill()!.textContent).toContain("Sans capture");
    expect(callsTo(fetchMock, null)).toHaveLength(0); // rien ne part sans un clic
    button("Relire")!.click();
    await vi.waitFor(() => expect(shadow().querySelector(".dialog")).not.toBeNull());
    expect($(".preview.empty")).not.toBeNull();
    expect($<HTMLInputElement>("input[name=title]").value).toBe("");

    const transcript = $<HTMLTextAreaElement>("textarea[name=dictation]");
    transcript.value = "Le menu Actions ne se ferme pas.";
    transcript.dispatchEvent(new Event("input"));
    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    const report = await reportOf(callsTo(fetchMock, null)[0]![1]);
    expect(report.captures).toEqual([]);
    expect(report.title).toBe(""); // le serveur donnera un titre neutre, l'agent le réécrira
    expect(report.dictation.transcript).toBe("Le menu Actions ne se ferme pas.");
    expect(report.dictation.segments).toBeUndefined();
  });

  it("titre facultatif tant que la dictée a du texte ; dictée vidée : le titre redevient obligatoire", async () => {
    start();
    await listening();
    current().say("Le menu ne se ferme pas");
    button("Terminer")!.click();
    await vi.waitFor(() => expect(button("Relire")).not.toBeNull());
    button("Relire")!.click();
    await vi.waitFor(() => expect(shadow().querySelector(".dialog")).not.toBeNull());
    const title = $<HTMLInputElement>("input[name=title]");
    const transcript = $<HTMLTextAreaElement>("textarea[name=dictation]");

    transcript.value = "  ";
    transcript.dispatchEvent(new Event("input"));
    expect(title.placeholder).toBe("Le problème ou l'idée en une phrase");
    expect(title.getAttribute("aria-required")).toBe("true");
    submitForm();
    expect($(".dialog .error").textContent).toBe("Le titre est obligatoire.");
    expect(callsTo(fetchMock, null)).toHaveLength(0);

    transcript.value = "Le menu Actions ne se ferme pas.";
    transcript.dispatchEvent(new Event("input"));
    expect(title.placeholder).toBe("Facultatif : la dictée suffit");
    expect(title.hasAttribute("aria-invalid")).toBe(false);
    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    expect((await reportOf(callsTo(fetchMock, null)[0]![1])).title).toBe("");
  });

  it("retour dicté sans titre, ajouté à un ticket existant : la dictée part avec le retour", async () => {
    fetchMock = routed(
      () => Response.json({ id: "t1", key: "APP-1" }, { status: 201 }),
      (url) =>
        url.searchParams.get("action") === "search"
          ? Response.json({ matches: [{ id: "t1", key: "APP-1", title: "Menu bloqué", status: "open", createdAt: "2026-01-01T00:00:00Z" }] })
          : Response.json({ error: "inconnu" }, { status: 404 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    start();
    await listening();
    current().say("Le menu ne se ferme pas");
    button("Terminer")!.click();
    await vi.waitFor(() => expect(button("Relire")).not.toBeNull());
    button("Relire")!.click();
    await vi.waitFor(() => expect(button("Ajouter à un ticket existant")).not.toBeNull());
    button("Ajouter à un ticket existant")!.click();
    type($("input[name=ticket]"), "menu");
    await vi.waitFor(() => expect($(".finder-item")).not.toBeNull());
    $(".finder-item").click();
    submitForm();
    await vi.waitFor(() => expect(callsTo(fetchMock, null)).toHaveLength(1));
    expect(await reportOf(callsTo(fetchMock, null)[0]![1])).toMatchObject({ title: "", duplicateOf: { ticketId: "t1" }, dictation: { transcript: "Le menu ne se ferme pas" } });
  });

  it("« Créer le ticket » : le retour part sans formulaire, avec son type et une capture ajoutée après coup", async () => {
    start();
    await listening();
    current().say("Un bouton pour tout exporter");
    button("Terminer")!.click();
    await vi.waitFor(() => expect(button("Créer le ticket")).not.toBeNull());
    expect(shadow().querySelector('[data-type="bug"]')!.getAttribute("aria-pressed")).toBe("true");
    button("Créer le ticket")!.click(); // second clic d'un double-clic sur « Terminer »
    expect(pill()).not.toBeNull();
    button("Idée")!.click();
    // Capture abandonnée, puis prise : la fin de dictée est toujours là.
    button("Ajouter une capture")!.click();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(button("Créer le ticket")!.disabled).toBe(false);
    button("Ajouter une capture")!.click();
    button("Page entière")!.click();
    await vi.waitFor(() => expect(pill()!.textContent).toContain("1 capture jointe"));
    expect(shadow().querySelector('[data-type="idea"]')!.getAttribute("aria-pressed")).toBe("true");
    await wait(420);
    button("Créer le ticket")!.click();
    expect($(".toast").textContent).toContain("Création du ticket…");
    expect($(".backdrop").hidden).toBe(true);
    await vi.waitFor(() => expect($(".toast").textContent).toContain("APP-1"));
    await vi.waitFor(() => expect(shadow().querySelector(".dialog")).toBeNull());
    const report = await reportOf(callsTo(fetchMock, null)[0]![1]);
    expect(report).toMatchObject({ type: "idea", title: "", dictation: { transcript: "Un bouton pour tout exporter" } });
    expect(report.captures).toHaveLength(1);
  });

  it("« Créer le ticket » refusé par le serveur : le formulaire s'ouvre avec l'erreur et tout le retour", async () => {
    fetchMock = routed(() => Response.json({ error: "non" }, { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    start();
    await listening();
    current().say("Le menu ne se ferme pas");
    button("Terminer")!.click();
    await vi.waitFor(() => expect(button("Créer le ticket")).not.toBeNull());
    await wait(420);
    button("Créer le ticket")!.click();
    await vi.waitFor(() => expect($(".backdrop").hidden).toBe(false));
    expect($(".dialog .error").textContent).toContain("(400)");
    expect($<HTMLTextAreaElement>("textarea[name=dictation]").value).toBe("Le menu ne se ferme pas");
  });

  it("rien d'entendu : le formulaire, pour écrire", async () => {
    start();
    await listening();
    button("Terminer")!.click();
    await vi.waitFor(() => expect(shadow().querySelector(".dialog")).not.toBeNull());
    expect(callsTo(fetchMock, null)).toHaveLength(0);
  });

  it("durée maximale : la dictée se conclut d'elle-même", async () => {
    start({ dictation: { maxDurationMs: 300 } });
    await listening();
    current().say("Ça rame");
    await vi.waitFor(() => expect(current().stopped).toBe(true), { timeout: 2000 });
    await vi.waitFor(() => expect(pill()!.textContent).toContain("Dictée terminée"));
  });
});

describe("dictée : vie privée", () => {
  it("Annuler, destroy() et pagehide coupent le micro tout de suite", async () => {
    start();
    await listening();
    button("Annuler")!.click();
    expect(current().aborted).toBe(true);
    expect(pill()).toBeNull();
    expect($<HTMLButtonElement>("button.launcher").hidden).toBe(false);

    dictate().click();
    await listening();
    instance!.destroy();
    expect(current().aborted).toBe(true);

    start();
    await listening();
    window.dispatchEvent(new Event("pagehide"));
    expect(current().aborted).toBe(true);
    expect(pill()).toBeNull();
  });

  it("le focus d'un champ de l'app n'est jamais volé par la pastille", async () => {
    instance = init({ endpoint: "/x", project: "demo", locale: "fr" });
    instance.open("dictate");
    const field = document.getElementById("app-field") as HTMLInputElement;
    field.focus();
    await listening();
    expect(document.activeElement).toBe(field);
  });
});

describe("dictée : utilitaires", () => {
  it("langue : celle du navigateur si elle précise celle du widget, sinon la variante courante", () => {
    vi.spyOn(navigator, "language", "get").mockReturnValue("fr-CA");
    expect(dictationLang("fr")).toBe("fr-CA");
    expect(dictationLang("en")).toBe("en-US");
  });
});
