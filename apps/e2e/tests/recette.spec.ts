import { expect, test, type Page } from "@playwright/test";
import { feedback, kpi, launcher, pick, report, send, tickets, TITLE } from "./helpers";

// Parcours d'un testeur sur la page de démo, dans un vrai Chromium : sélection, capture, envoi,
// annotations, ajout à un ticket existant, « Mes retours » et file hors ligne.

test.beforeEach(async ({ page, request }) => {
  await request.post("/__reset");
  await page.goto("/");
  await expect(launcher(page)).toBeVisible();
});

test("un retour sur un élément crée un ticket complet, sans données sensibles", async ({ page, request }) => {
  await page.getByRole("button", { name: "Charger les commandes" }).click();
  await page.getByRole("button", { name: "Calculer les primes" }).click();
  await page.getByLabel("Mot de passe").fill("nouveau-secret-456");

  await report(page, kpi(page, "Masse salariale"), "La masse salariale affiche NaN €");
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();

  const [ticket] = await tickets(request);
  expect(ticket!.screenshot?.bytes).toBeGreaterThan(5_000);
  const markdown = ticket!.markdown;
  expect(markdown).toContain("src/components/Kpi.tsx:8");
  expect(markdown).toContain("Étapes avant le retour");
  expect(markdown).toContain("« Charger les commandes »");
  expect(markdown).toContain("« Mot de passe »");
  expect(markdown).toContain("503");
  expect(markdown).toContain("Cannot read properties of undefined");
  // Jeton d'URL, mot de passe (valeur initiale et saisie), IBAN masqué : rien ne part.
  for (const secret of ["abc123", "tres-secret-123", "nouveau-secret-456", "FR76"]) {
    expect(markdown).not.toContain(secret);
  }
});

test("les annotations sont fusionnées dans la capture envoyée", async ({ page, request }) => {
  await pick(page, page.getByTestId("leave-table"));
  const dialog = feedback(page);
  const preview = dialog.locator("img").first();
  const before = await preview.getAttribute("src");

  await dialog.getByRole("button", { name: "Annoter" }).click();
  await page.getByRole("button", { name: "Rectangle" }).click();
  const canvas = page.locator("canvas");
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 40);
  await page.mouse.down();
  await page.mouse.move(box.x + 220, box.y + 140, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("button", { name: "Terminer" }).click();

  await expect(canvas).toHaveCount(0);
  await expect(preview).not.toHaveAttribute("src", before!);
  await dialog.getByPlaceholder(TITLE).fill("Les dates de Louis sont inversées");
  await send(page);
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  expect((await tickets(request))[0]!.screenshot?.type).toBe("image/jpeg");
});

test("une annotation se déplace, se réoriente et s'efface avant l'envoi", async ({ page, request }) => {
  await pick(page, page.getByTestId("leave-table"));
  await feedback(page).getByRole("button", { name: "Annoter" }).click();
  const canvas = page.locator("canvas");
  // L'image s'ouvre avec un léger zoom : la mesurer avant la fin décalerait tous les gestes.
  await page.locator(".annot-frame").evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  const box = (await canvas.boundingBox())!;
  const drag = async (from: [number, number], to: [number, number]) => {
    await page.mouse.move(box.x + from[0], box.y + from[1]);
    await page.mouse.down();
    await page.mouse.move(box.x + to[0], box.y + to[1], { steps: 6 });
    await page.mouse.up();
  };
  const remove = page.getByRole("button", { name: "Supprimer l'annotation sélectionnée" });
  await expect(remove).toBeDisabled();

  await drag([40, 40], [200, 120]); // flèche, sélectionnée dès qu'elle est tracée
  await expect(remove).toBeEnabled();
  await expect(page.locator(".annot-hint")).toHaveClass(/shown/);
  await drag([120, 80], [160, 140]); // saisie par le milieu de son trait : déplacée de (40, 60)
  await drag([240, 180], [60, 200]); // pointe tirée : la flèche change d'orientation
  await page.keyboard.press("Delete");
  await expect(remove).toBeDisabled();
  await page.keyboard.press("ControlOrMeta+z"); // la flèche revient
  await page.getByRole("button", { name: "Terminer" }).click();

  await expect(canvas).toHaveCount(0);
  await feedback(page).getByPlaceholder(TITLE).fill("Les dates de Louis sont inversées");
  await send(page);
  expect((await tickets(request))[0]!.screenshot?.type).toBe("image/jpeg"); // annotée, donc réencodée
});

test("changer de type ne fait pas sauter la fenêtre, et garde le ticket choisi ; les étapes jointes se lisent", async ({ page }) => {
  await report(page, kpi(page, "Masse salariale"), "La masse salariale affiche NaN");
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  await pick(page, kpi(page, "Masse salariale"));
  const dialog = feedback(page);
  await choose(page, "masse", /DEMO-1/);
  await page.locator(".dialog").evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))));

  // Relevé à chaque image pendant le changement : la fenêtre ne bouge pas.
  const watch = (type: string) =>
    page.locator(".dialog").evaluate(async (el, type) => {
      const root = el.getRootNode() as ShadowRoot;
      const severity = root.querySelector<HTMLElement>(".severity")!;
      const frames: number[] = [];
      const snap = () => frames.push(Math.round(el.getBoundingClientRect().height));
      snap();
      root.querySelector<HTMLInputElement>(`input[value=${type}]`)!.click();
      // Aux deux bouts de l'animation, figée : le bloc part de rien ou finit à rien, sans reste qui sauterait.
      const [animation] = severity.getAnimations();
      const ends = [0, 319.9].map((at) => {
        animation!.currentTime = at;
        return severity.offsetHeight;
      });
      animation!.currentTime = 0;
      const start = performance.now();
      while (performance.now() - start < 1200) {
        await new Promise(requestAnimationFrame);
        snap();
      }
      return { frames, closed: Math.min(...ends), opened: Math.max(...ends), severity: !severity.hidden, chosen: !root.querySelector<HTMLElement>(".chosen")!.hidden };
    }, type);
  for (const [type, severity] of [["idea", false], ["bug", true]] as const) {
    const seen = await watch(type);
    expect(seen.severity).toBe(severity);
    expect(seen.chosen).toBe(true);
    expect(new Set(seen.frames).size).toBe(1);
    expect(seen.closed).toBeLessThanOrEqual(1);
    expect(seen.opened).toBeGreaterThan(40);
  }

  await expect(page.locator(".logs")).toBeHidden();
  await dialog.getByRole("button", { name: "Voir ce qui est joint au retour" }).click();
  await expect(page.locator(".log").first()).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Ajouter à DEMO-1" })).toBeInViewport();

  // À la souris, comme un testeur : Firefox perdait le choix quand le clic était rejoué dans le widget.
  await dialog.getByText("Idée", { exact: true }).click();
  await expect(page.locator("input[value=idea]")).toBeChecked();
  await expect(page.locator(".severity")).toBeHidden();
});

/** « Ajouter à un ticket existant » : cherche, puis choisit. */
async function choose(page: Page, query: string, name: RegExp) {
  const dialog = feedback(page);
  await dialog.getByRole("button", { name: "Ajouter à un ticket existant" }).click();
  await dialog.getByRole("combobox", { name: "Chercher un ticket" }).fill(query);
  await dialog.getByRole("option", { name }).click();
  await expect(page.locator(".chosen")).toBeVisible();
}

test("ajouter à un ticket existant : trouvé par son numéro ou son titre, et rien ne part avant l'envoi", async ({ page, request }) => {
  await report(page, kpi(page, "Masse salariale"), "La masse salariale affiche NaN");
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  await report(page, page.getByTestId("leave-table"), "Les dates de Louis sont inversées");
  await expect(page.getByText("Ticket DEMO-2 créé")).toBeVisible();

  // Écran bas : le formulaire défile, le bouton d'envoi reste accessible.
  await page.setViewportSize({ width: 1280, height: 640 });
  await pick(page, kpi(page, "Masse salariale"));
  const dialog = feedback(page);
  await dialog.getByRole("button", { name: "Ajouter à un ticket existant" }).click();
  const search = dialog.getByRole("combobox", { name: "Chercher un ticket" });
  await expect(search).toBeFocused();
  await search.fill("dates inversees"); // sans les accents
  await expect(dialog.getByRole("option")).toHaveText([/DEMO-2/]);
  await search.fill("1");
  await expect(dialog.getByRole("option")).toHaveText([/DEMO-1/]);
  await search.press("Escape"); // ferme la recherche, pas le formulaire
  await expect(search).toBeHidden();
  await dialog.getByRole("button", { name: "Ajouter à un ticket existant" }).click();
  await search.press("Enter"); // choisit, sans envoyer
  await expect(dialog.getByText("Votre retour sera ajouté à ce ticket")).toBeVisible();
  expect((await tickets(request))[0]!.comments).toHaveLength(0);

  await dialog.getByPlaceholder(TITLE).fill("Aussi à NaN en février");
  await dialog.getByRole("button", { name: "Ajouter à DEMO-1" }).click();
  await expect(page.getByText("Ajouté au ticket DEMO-1")).toBeVisible();
  const list = await tickets(request);
  expect(list).toHaveLength(2);
  expect(list[0]!.comments).toHaveLength(1);
  expect(list[0]!.comments[0]).toContain("Aussi à NaN en février");
});

test("le formulaire dit combien d'envois il reste", async ({ page }) => {
  let remaining = 3;
  await page.route("**/api/snapticket?*action=limits*", (route) => route.fulfill({ json: { reports: { max: 30, remaining, windowMs: 3600_000, resetInMs: 240_000 } } }));
  await pick(page, kpi(page, "Masse salariale"));
  await expect(feedback(page).getByText("3 envois restants")).toBeVisible();
  // Infobulle du widget : dès le survol, dans l'écran, et refermée en partant.
  const tooltip = page.locator(".tooltip");
  await feedback(page).getByText("3 envois restants").hover();
  await expect(tooltip).toBeVisible({ timeout: 300 });
  await expect(tooltip).toContainText("30 envois au plus par heure");
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await feedback(page).getByLabel("Titre").hover();
  await expect(tooltip).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(feedback(page)).toHaveCount(0); // sa fermeture est animée
  remaining = 0;
  await pick(page, kpi(page, "Masse salariale"));
  await expect(feedback(page).getByText("Limite atteinte, 4 min")).toBeVisible();
});

test("« Mes retours » : le testeur valide un ticket et en rouvre un autre", async ({ page, request }) => {
  await report(page, kpi(page, "Salariés"), "Le nombre de salariés est faux");
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  await report(page, page.getByTestId("leave-table"), "Les dates de Louis sont inversées");
  await expect(page.getByText("Ticket DEMO-2 créé")).toBeVisible();
  await request.post("/__status/1?s=to_validate");
  await request.post("/__status/2?s=to_validate");

  await launcher(page).click();
  const entry = page.getByRole("button", { name: /^Mes retours/ });
  await expect(entry).toContainText("2");
  await entry.click();

  const panel = page.getByRole("dialog", { name: "Mes retours" });
  const first = panel.locator(".ticket", { hasText: "Le nombre de salariés" });
  await first.getByRole("button", { name: "Valider" }).click();
  await expect(panel.getByText("Merci ! Ticket validé.")).toBeVisible();

  const second = panel.locator(".ticket", { hasText: "Les dates de Louis" });
  await second.getByRole("button", { name: "Toujours KO" }).click();
  await second.getByRole("textbox").fill("Toujours inversées pour Louis");
  await second.getByRole("button", { name: "Envoyer" }).click();
  await expect(panel.getByText("Ticket renvoyé en correction.")).toBeVisible();

  const [validated, reopened] = await tickets(request);
  expect(validated!.status).toBe("done");
  expect(reopened!.status).toBe("open");
  expect(reopened!.comments.at(-1)).toContain("Toujours inversées pour Louis");
});

test("hors ligne : le retour part dès que le réseau revient, une seule fois", async ({ page, request, context }) => {
  await pick(page, kpi(page, "Congés en attente"));
  await feedback(page).getByPlaceholder(TITLE).fill("Le compteur de congés ne bouge pas");
  await context.setOffline(true);
  await send(page);
  await expect(page.getByText("Envoyé dès que possible")).toBeVisible();
  expect(await tickets(request)).toHaveLength(0);

  await context.setOffline(false); // l'évènement « online » relance la file
  await expect.poll(async () => (await tickets(request)).length).toBe(1);

  // Rechargement : la file est relue au démarrage, rien ne doit repartir.
  await page.reload();
  await expect(launcher(page)).toBeVisible();
  await page.waitForTimeout(1_500);
  const list = await tickets(request);
  expect(list).toHaveLength(1);
  expect(list[0]!.title).toContain("Le compteur de congés ne bouge pas");
  // Premier essai perdu hors ligne : le serveur ne voit qu'un renvoi de la file, marqué comme tel. Son numéro
  // est 2, ou 3 si la relecture de la file au démarrage est tombée pendant la coupure (machine lente).
  expect(list[0]!.attempts).toHaveLength(1);
  expect(["2", "3"]).toContain(list[0]!.attempts[0]);
});
