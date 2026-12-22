import { expect, test, type Page } from "@playwright/test";
import { feedback, kpi, launcher, send, tickets } from "./helpers";

// Dictée vocale de bout en bout, avec une reconnaissance simulée (aucun micro en CI) : le test dicte par
// window.__speech, le widget fait le reste comme avec Chrome.

declare global {
  interface Window {
    __speech: { say(text: string, isFinal?: boolean): void; instances: number; stopped: boolean; aborted: boolean; local: boolean };
  }
}

/** Reconnaissance sur l'appareil disponible : le scénario Chrome récent. */
async function fakeSpeech(page: Page) {
  await page.addInitScript(() => {
    type Result = { transcript: string; isFinal: boolean };
    const state = { instances: 0, stopped: false, aborted: false, local: false, current: null as null | Fake };
    class Fake {
      static available = async () => "available";
      static install = async () => true;
      lang = "";
      continuous = false;
      interimResults = false;
      processLocally = false;
      onresult: ((event: unknown) => void) | null = null;
      onerror: ((event: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      results: Result[] = [];
      start() {
        state.instances++;
        state.local = this.processLocally;
        state.current = this;
      }
      stop() {
        state.stopped = true;
        setTimeout(() => this.onend?.(), 50);
      }
      abort() {
        state.aborted = true;
      }
    }
    Object.defineProperty(window, "SpeechRecognition", { value: Fake, configurable: true, writable: true });
    Object.defineProperty(window, "__speech", {
      value: {
        say(text: string, isFinal = true) {
          const r = state.current!;
          if (r.results.at(-1)?.isFinal === false) r.results.pop();
          r.results.push({ transcript: text, isFinal });
          r.onresult?.({ resultIndex: 0, results: r.results.map((x) => Object.assign([{ transcript: x.transcript }], { isFinal: x.isFinal })) });
        },
        get instances() {
          return state.instances;
        },
        get stopped() {
          return state.stopped;
        },
        get aborted() {
          return state.aborted;
        },
        get local() {
          return state.local;
        },
      },
    });
  });
}

const dictate = (page: Page) => page.getByRole("button", { name: "Dicter" });
const OPTIONAL_TITLE = "Facultatif : la dictée suffit";
const say = (page: Page, text: string, isFinal = true) => page.evaluate(([t, f]) => window.__speech.say(t as string, f as boolean), [text, isFinal]);
const pill = (page: Page) => page.getByRole("region", { name: "Dictée en cours" });
const ready = (page: Page) => page.getByRole("region", { name: "Dictée terminée" });

test.beforeEach(async ({ request }) => {
  await request.post("/__reset");
});

test("dicter, capturer pendant la dictée, terminer : le ticket a la dictée et la capture", async ({ page, request }) => {
  await fakeSpeech(page);
  await page.goto("/");
  await dictate(page).click();
  await expect(pill(page)).toBeVisible();
  await expect(pill(page).getByText("Dictée en cours")).toBeVisible();
  expect(await page.evaluate(() => window.__speech.local)).toBe(true);
  await expect(launcher(page)).toBeHidden();

  // L'app reste utilisable pendant la dictée.
  await page.getByLabel("E-mail").fill("camille@acme.test");
  await expect(page.getByLabel("E-mail")).toHaveValue("camille@acme.test");

  await say(page, "la masse salariale", false);
  await expect(pill(page)).toContainText("la masse salariale");
  await pill(page).getByRole("button", { name: "Ajouter une capture" }).click();
  await expect(page.getByTestId("snapticket-overlay")).toBeVisible();
  const card = (await kpi(page, "Masse salariale").boundingBox())!;
  await page.mouse.move(card.x + card.width / 2, card.y + card.height / 2);
  await page.mouse.click(card.x + card.width / 2, card.y + card.height / 2);
  await expect(page.getByTestId("snapticket-overlay")).toBeHidden();
  await expect(pill(page).getByRole("button", { name: "Terminer" })).toBeEnabled();
  expect(await page.evaluate(() => window.__speech.aborted)).toBe(false); // la reconnaissance a continué

  await say(page, "La masse salariale affiche NaN euros sur le tableau de bord.");
  await say(page, "Ça bloque la clôture du mois.");
  await pill(page).getByRole("button", { name: "Terminer" }).click();
  await expect(ready(page).getByText("1 capture jointe")).toBeVisible();
  await ready(page).getByRole("button", { name: "Relire" }).click();

  const dialog = feedback(page);
  await expect(dialog).toBeVisible();
  await expect(ready(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.__speech.stopped)).toBe(true);
  // Titre facultatif et laissé vide : la dictée suffit, l'agent l'écrira.
  await expect(dialog.getByPlaceholder(OPTIONAL_TITLE)).toHaveValue("");
  await expect(dialog.getByRole("radio", { name: "Bug" })).toBeChecked();
  const transcript = dialog.getByRole("textbox", { name: "Dictée (transcription, modifiable)" });
  await expect(transcript).toHaveValue("La masse salariale affiche NaN euros sur le tableau de bord. Ça bloque la clôture du mois.");
  await expect(dialog.locator(".preview img")).toBeVisible();

  await send(page);
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  const [ticket] = await tickets(request);
  expect(ticket!.dictation).toMatchObject({ lang: "fr-FR", engine: "local" });
  expect(ticket!.title).toBe("[Bug] Retour dicté · /"); // titre neutre, que l'agent réécrira
  expect(ticket!.dictation!.segments).toEqual([
    expect.objectContaining({ text: "La masse salariale affiche NaN euros sur le tableau de bord.", capture: 0 }),
    expect.objectContaining({ text: "Ça bloque la clôture du mois." }),
  ]);
  expect(ticket!.captures).toHaveLength(1);
  expect(ticket!.screenshots).toHaveLength(1);
  expect(ticket!.markdown).toContain("Dictée du testeur");
  expect(ticket!.markdown).toContain("Pas de description écrite");
});

test("tout à la voix : dicter, une capture après coup, « Créer le ticket », sans formulaire", async ({ page, request }) => {
  await fakeSpeech(page);
  await page.goto("/");
  await dictate(page).click();
  await expect(pill(page)).toBeVisible();
  // Écoute lancée : le widget a d'abord demandé au serveur s'il transcrit (non, ici).
  await expect(pill(page).getByText("Dictée en cours")).toBeVisible();
  await say(page, "Le menu des congés ne se ferme pas");
  await pill(page).getByRole("button", { name: "Terminer" }).click();
  await expect(ready(page).getByText("Sans capture")).toBeVisible();
  await ready(page).getByRole("button", { name: "Amélioration" }).click();
  await ready(page).getByRole("button", { name: "Ajouter une capture" }).click();
  await page.getByRole("button", { name: "Page entière" }).click();
  await expect(ready(page).getByText("1 capture jointe")).toBeVisible();
  await page.waitForTimeout(450); // un clic trop rapide, juste après « Terminer », est ignoré
  await ready(page).getByRole("button", { name: "Créer le ticket" }).click();
  await expect(feedback(page)).toBeHidden();
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  const [ticket] = await tickets(request);
  expect(ticket!.title).toBe("[Amélioration] Retour dicté · /");
  expect(ticket!.captures).toHaveLength(1);
  expect(ticket!.screenshots).toHaveLength(1);
  expect(ticket!.dictation!.transcript).toBe("Le menu des congés ne se ferme pas");
});

test("navigateur sans reconnaissance vocale : le bouton reste et conseille Chrome", async ({ page }) => {
  await page.addInitScript(() => {
    for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) {
      Object.defineProperty(window, name, { value: undefined, configurable: true, writable: true });
    }
  });
  await page.goto("/");
  await expect(dictate(page)).toBeVisible();
  await dictate(page).click();
  const alert = page.getByRole("alert");
  await expect(alert).toHaveText(
    "La dictée vocale n'est pas disponible dans ce navigateur. Ouvrez la page dans Google Chrome (ordinateur, version récente) pour l'utiliser.",
  );
  await page.getByRole("button", { name: "Fermer" }).click();
  await expect(alert).toHaveCount(0);
  await expect(launcher(page)).toBeVisible();
});
