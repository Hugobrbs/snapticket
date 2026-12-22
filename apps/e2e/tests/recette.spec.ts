import { expect, test } from "@playwright/test";
import { feedback, kpi, launcher, pick, report, send, tickets, TITLE } from "./helpers";

// Parcours d'un testeur sur la page de démo, dans un vrai Chromium : sélection, capture, envoi,
// annotations, doublons, « Mes retours » et file hors ligne.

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

test("changer de type ne fait pas sauter la fenêtre, et garde le ticket proche ; les étapes jointes se lisent", async ({ page }) => {
  await report(page, kpi(page, "Masse salariale"), "La masse salariale affiche NaN");
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  await pick(page, kpi(page, "Masse salariale"));
  const dialog = feedback(page);
  await expect(page.locator(".similar")).toBeVisible();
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
      return { frames, closed: Math.min(...ends), opened: Math.max(...ends), severity: !severity.hidden, similar: !root.querySelector<HTMLElement>(".similar")!.hidden };
    }, type);
  for (const [type, severity] of [["idea", false], ["bug", true]] as const) {
    const seen = await watch(type);
    expect(seen.severity).toBe(severity);
    expect(seen.similar).toBe(true);
    expect(new Set(seen.frames).size).toBe(1);
    expect(seen.closed).toBeLessThanOrEqual(1);
    expect(seen.opened).toBeGreaterThan(40);
  }

  await expect(page.locator(".logs")).toBeHidden();
  await dialog.getByRole("button", { name: "Voir ce qui est joint au retour" }).click();
  await expect(page.locator(".log").first()).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Envoyer" })).toBeInViewport();
});

test("« Tickets proches » propose le ticket proche et le commente au lieu d'en créer un", async ({ page, request }) => {
  await report(page, kpi(page, "Masse salariale"), "La masse salariale affiche NaN");
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();

  // Écran bas : le formulaire défile, l'encadré ne doit pas être écrasé par la grille.
  await page.setViewportSize({ width: 1280, height: 640 });
  await pick(page, kpi(page, "Masse salariale"));
  const dialog = feedback(page);
  await dialog.getByPlaceholder(TITLE).fill("Masse salariale à NaN");
  await expect(dialog.getByText("C'est peut-être déjà signalé")).toBeVisible();
  await expect(dialog.getByText("La masse salariale affiche NaN")).toBeVisible();
  const box = page.locator(".similar");
  // Hors animations d'entrée : un élément encore décalé compterait comme du contenu qui dépasse.
  await box.evaluate((el) => Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)));
  const sizes = await box.evaluate((el: HTMLElement) => ({ height: el.offsetHeight, content: el.scrollHeight }));
  expect(sizes.height).toBeGreaterThanOrEqual(sizes.content); // rien de coupé
  expect(sizes.height).toBeGreaterThan(60);
  await dialog.getByRole("button", { name: "Ajouter à ce ticket" }).click();
  await expect(page.getByText("Ajouté au ticket DEMO-1")).toBeVisible();

  const list = await tickets(request);
  expect(list).toHaveLength(1);
  expect(list[0]!.comments).toHaveLength(1);
  expect(list[0]!.comments[0]).toContain("Masse salariale à NaN");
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
