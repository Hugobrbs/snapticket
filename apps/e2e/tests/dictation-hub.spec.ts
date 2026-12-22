import { expect, test, type Page } from "@playwright/test";
import { feedback, send, tickets } from "./helpers";

// Dictée transcrite par le serveur, de bout en bout : le vrai module audio du widget (getUserMedia,
// AudioContext, découpage, WAV) et le vrai handler (contrôles, validation du WAV). Seuls le micro et
// whisper-server sont simulés : un oscillateur qui parle 1,5 s puis se tait 1 s, et « passage N ».

declare global {
  interface Window {
    /** Le widget a rendu le micro (piste arrêtée). */
    __micStopped?: boolean;
  }
}

/** Micro simulé : getUserMedia rend le flux d'un oscillateur, coupé et rouvert en rafales. */
async function fakeMicrophone(page: Page) {
  await page.addInitScript(() => {
    // Relevé pour le diagnostic : chaque contexte audio créé, et les blocs que reçoit le widget.
    const contexts: AudioContext[] = [];
    let blocks = 0;
    const Native = window.AudioContext;
    if (Native) {
      window.AudioContext = class extends Native {
        constructor(options?: AudioContextOptions) {
          super(options);
          contexts.push(this);
        }
      };
      const createScriptProcessor = Native.prototype.createScriptProcessor;
      Native.prototype.createScriptProcessor = function (...args: Parameters<AudioContext["createScriptProcessor"]>) {
        const node = createScriptProcessor.apply(this, args);
        node.addEventListener("audioprocess", () => blocks++);
        return node;
      };
    }
    (window as unknown as { __audioDebug: () => unknown }).__audioDebug = () => ({
      contexts: contexts.map((c) => ({ state: c.state, rate: c.sampleRate, time: Math.round(c.currentTime * 10) / 10 })),
      blocks,
    });
    const getUserMedia = async () => {
      const Context = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const context = new Context();
      // Pas d'attente : un navigateur qui bloque le son laisserait cette promesse en suspens.
      void context.resume().catch(() => {});
      const oscillator = context.createOscillator();
      oscillator.frequency.value = 220;
      const gain = context.createGain();
      gain.gain.value = 0;
      const output = context.createMediaStreamDestination();
      oscillator.connect(gain);
      gain.connect(output);
      oscillator.start();
      const start = context.currentTime + 0.3;
      for (let i = 0; i < 30; i++) {
        gain.gain.setValueAtTime(0.3, start + i * 2.5);
        gain.gain.setValueAtTime(0, start + i * 2.5 + 1.5);
      }
      const track = output.stream.getAudioTracks()[0]!;
      const stop = track.stop.bind(track);
      track.stop = () => {
        window.__micStopped = true;
        stop();
      };
      return output.stream;
    };
    Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
    // Aucune reconnaissance du navigateur : le serveur doit suffire.
    for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) {
      Object.defineProperty(window, name, { value: undefined, configurable: true, writable: true });
    }
  });
}

const pill = (page: Page) => page.getByRole("region", { name: "Dictée en cours" });

// Sans carte son, Firefox ne démarre aucun contexte audio (son horloge reste à 0), alors que Chromium en
// simule une. La CI Linux lui donne une sortie PulseAudio virtuelle ; les serveurs Windows n'en ont pas.
test.skip(
  ({ browserName }) => browserName === "firefox" && process.platform === "win32" && !!process.env.CI,
  "Firefox sans carte son (CI Windows) : aucun contexte audio ne démarre",
);

test.beforeEach(async ({ request }) => {
  await request.post("/__reset");
});

// En cas d'échec, l'état des contextes audio : de quoi savoir si le son circule.
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return;
  const debug = await page.evaluate(() => (window as unknown as { __audioDebug?: () => unknown }).__audioDebug?.()).catch(() => null);
  console.log(`[audio] ${testInfo.project.name} : ${JSON.stringify(debug)}`);
});

test("dictée transcrite par le serveur : passages au fil de la parole, Terminer, ticket avec la dictée", async ({ page, request }) => {
  await fakeMicrophone(page);
  await page.goto("/voice");
  await page.getByRole("button", { name: "Dicter" }).click();
  await expect(pill(page)).toBeVisible();
  // Où va le son : dans une infobulle, au survol.
  const about = page.locator(".tooltip");
  await expect(about).toBeHidden();
  await pill(page).getByRole("button", { name: "Où va le son ?" }).hover();
  await expect(about).toBeVisible();
  await expect(about).toContainText("Le son part vers le serveur de recette de votre équipe pour être transcrit");
  await expect(pill(page)).not.toContainText("Chrome");

  // Le texte arrive pendant que ça parle, puis chaque rafale devient un passage, dans l'ordre.
  await expect(pill(page).getByText("aperçu en direct")).toBeVisible({ timeout: 10_000 });
  await expect(pill(page)).toContainText("passage 1", { timeout: 10_000 });
  await expect(pill(page)).toContainText("passage 1 passage 2", { timeout: 10_000 });

  await pill(page).getByRole("button", { name: "Terminer" }).click();
  expect(await page.evaluate(() => window.__micStopped)).toBe(true); // micro rendu dès « Terminer »
  const ready = page.getByRole("region", { name: "Dictée terminée" });
  await expect(ready).toBeVisible({ timeout: 35_000 });
  await ready.getByRole("button", { name: "Relire" }).click();

  const dialog = feedback(page);
  await expect(dialog).toBeVisible();
  // Même disposition que « Signaler », même sans capture : la zone pour en ajouter une à gauche, le retour à droite.
  const left = (await dialog.getByRole("button", { name: "Ajouter une capture" }).boundingBox())!;
  const right = (await dialog.getByRole("textbox", { name: "Titre" }).boundingBox())!;
  expect(left.height).toBeGreaterThan(200);
  expect(left.x + left.width).toBeLessThan(right.x);
  const transcript = dialog.getByRole("textbox", { name: "Dictée (transcription, modifiable)" });
  await expect(transcript).toHaveValue(/^passage 1 passage 2/);
  await expect(dialog.getByText(/Transcrite par le serveur de recette/)).toBeVisible();
  const said = await transcript.inputValue();

  await send(page);
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  const [ticket] = await tickets(request);
  expect(ticket!.dictation).toMatchObject({ transcript: said, lang: "fr-FR", engine: "hub" });
  expect(ticket!.title).toBe("[Bug] Retour dicté · /voice");
  const segments = ticket!.dictation!.segments!;
  expect(segments.slice(0, 2).map((s) => s.text)).toEqual(["passage 1", "passage 2"]);
  // Début de chaque passage : une rafale toutes les 2,5 s, le premier peu après l'ouverture du micro.
  expect(segments[1]!.atMs - segments[0]!.atMs).toBeGreaterThan(1800);
  expect(segments[1]!.atMs - segments[0]!.atMs).toBeLessThan(3200);
  expect(ticket!.markdown).toContain("serveur de recette de l'équipe");

  // Le serveur a reçu de vrais WAV, découpés sur les silences : ~1,5 s de voix chacun, en français.
  const heard: Array<{ language: string; durationMs: number; rms: number }> = await (await request.get("/__voice")).json();
  const voiced = heard.filter((h) => h.rms >= 0.01);
  expect(voiced.length).toBeGreaterThanOrEqual(2);
  for (const chunk of voiced.slice(0, 2)) {
    expect(chunk.language).toBe("fr");
    expect(chunk.durationMs).toBeGreaterThan(1500);
    expect(chunk.durationMs).toBeLessThan(2600);
  }
});

test("Annuler pendant la dictée : micro coupé, aucun ticket", async ({ page, request }) => {
  await fakeMicrophone(page);
  await page.goto("/voice");
  await page.getByRole("button", { name: "Dicter" }).click();
  await expect(pill(page)).toContainText("passage 1", { timeout: 10_000 });
  await pill(page).getByRole("button", { name: "Annuler" }).click();
  await expect(pill(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.__micStopped)).toBe(true);
  expect(await tickets(request)).toEqual([]);
});

test("recette : la réponse à l'agent se dicte, se relit, puis part", async ({ page, request }) => {
  await fakeMicrophone(page);
  await request.post("/__seed");
  await request.post("/__reply/r1", { data: "Sur quelle page ?" });
  await page.goto("/recette");
  await page.getByRole("button", { name: /^Recette/ }).click();
  const panel = page.locator(".review-panel");
  await panel.getByRole("button", { name: /Exporter les commandes/ }).click();
  const field = panel.getByRole("textbox", { name: /^Répondre à/ });
  await expect(field).toBeVisible();
  await panel.getByRole("button", { name: "Dicter le message" }).click();
  await expect(pill(page)).toContainText("passage 1", { timeout: 10_000 });
  await expect(field).toBeHidden(); // la dictée prend la place du champ vide
  await pill(page).getByRole("button", { name: "Terminer" }).click();
  await expect(field).toHaveValue(/^passage 1/, { timeout: 35_000 });
  await expect(field).toBeFocused();
  expect(await page.evaluate(() => window.__micStopped)).toBe(true);
  const ticket = async () => (await tickets(request)).find((t) => t.title.includes("Exporter"))!;
  const before = (await ticket()).comments.length;
  await field.press("Enter");
  await expect(panel.getByText("Réponse envoyée à l'agent.")).toBeVisible();
  expect((await ticket()).comments).toHaveLength(before + 1);
  expect((await ticket()).comments.at(-1)).toContain("passage 1");
});
