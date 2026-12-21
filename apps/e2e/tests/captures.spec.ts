import { expect, test } from "@playwright/test";
import { feedback, kpi, launcher, pick, send, tickets, TITLE } from "./helpers";

// Plusieurs captures pour un même retour, sur deux pages de l'app (navigation sans rechargement) :
// légende, image retirée, mise de côté le temps de naviguer, puis un seul ticket avec tout le contexte.

test.beforeEach(async ({ page, request }) => {
  await request.post("/__reset");
  await page.goto("/");
  await expect(launcher(page)).toBeVisible();
});

test("deux captures sur deux pages, une légende, une image retirée : un ticket, les bonnes images", async ({ page, request }) => {
  await pick(page, kpi(page, "Masse salariale"));
  const dialog = feedback(page);
  await dialog.getByPlaceholder(TITLE).fill("Soldes et masse salariale incohérents");
  await dialog.getByRole("textbox", { name: "Légende de la capture 1" }).fill("La masse salariale affiche NaN");

  // Réduire : le retour attend dans le lanceur, le testeur va sur une autre page de l'app.
  await dialog.getByRole("button", { name: "Réduire" }).click();
  await expect(dialog).toBeHidden();
  const resume = page.getByRole("button", { name: "Reprendre le retour en cours (1 capture)" });
  await expect(resume).toBeVisible();
  await page.getByRole("link", { name: "Congés" }).click();
  await expect(page.getByTestId("leave-balance")).toBeVisible();
  await resume.click();
  await expect(dialog.getByPlaceholder(TITLE)).toHaveValue("Soldes et masse salariale incohérents");

  // Deuxième capture : la barre de sélection, Échap ramène au formulaire sans rien perdre.
  await dialog.getByRole("button", { name: "Ajouter une capture" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("snapticket-overlay")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "Légende de la capture 1" })).toHaveValue("La masse salariale affiche NaN");

  await dialog.getByRole("button", { name: "Ajouter une capture" }).click();
  await expect(page.getByTestId("snapticket-overlay")).toBeVisible();
  const balance = (await page.getByTestId("leave-balance").boundingBox())!;
  await page.mouse.move(balance.x + balance.width / 2, balance.y + balance.height / 2);
  await page.mouse.click(balance.x + balance.width / 2, balance.y + balance.height / 2);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: /^Capture \d sur 2/ })).toHaveCount(2);
  const caption = dialog.getByRole("textbox", { name: "Légende de la capture 2" });
  await expect(caption).toBeFocused();
  await caption.fill("Solde négatif");

  // Image de la capture 1 retirée : son contexte (page, élément, légende) part quand même.
  await dialog.getByRole("button", { name: /^Capture 1 sur 2/ }).click();
  await dialog.getByRole("button", { name: "Retirer l'image" }).click();
  await expect(dialog.getByText("Image retirée")).toBeVisible();

  await send(page);
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();

  const all = await tickets(request);
  expect(all).toHaveLength(1);
  const [ticket] = all;
  expect(ticket!.captures).toHaveLength(2);
  expect(ticket!.captures![0]).toMatchObject({ kind: "element", caption: "La masse salariale affiche NaN", hasImage: false });
  expect(ticket!.captures![0]!.url).not.toContain("vue=conges");
  expect(ticket!.captures![1]).toMatchObject({ caption: "Solde négatif", hasImage: true });
  expect(ticket!.captures![1]!.url).toContain("vue=conges");
  expect(ticket!.captures![1]!.title).toContain("Congés");
  expect(ticket!.screenshots).toHaveLength(1);
  expect(ticket!.screenshots[0]!.bytes).toBeGreaterThan(2_000);
  expect(ticket!.attempts).toEqual(["1"]);
  expect(ticket!.markdown).toContain("Solde négatif");
  expect(ticket!.markdown).toContain("La masse salariale affiche NaN");
});

test("le retour mis de côté survit à la navigation, pas au rechargement (rien n'est stocké)", async ({ page }) => {
  await pick(page, kpi(page, "Salariés"));
  await feedback(page).getByPlaceholder(TITLE).fill("Brouillon");
  await feedback(page).getByRole("button", { name: "Réduire" }).click();
  await page.getByRole("link", { name: "Congés" }).click();
  await page.goBack();
  await expect(page.getByRole("button", { name: /^Reprendre/ })).toBeVisible();
  await page.reload();
  await expect(launcher(page)).toBeVisible();
  await expect(page.getByRole("button", { name: /^Reprendre/ })).toHaveCount(0);
});
