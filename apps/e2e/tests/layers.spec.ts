import { expect, test, type Page } from "@playwright/test";
import { clickCenter, feedback, kpi, launcher, pick, report, send, tickets, TITLE } from "./helpers";

// Le widget par-dessus tout ce qu'une application pose sur sa page : fenêtre native (top layer), popover,
// menus fermés au clic extérieur, info-bulles au survol, modale qui piège le focus, bandeau à z-index
// maximal, plein écran, composants à Shadow DOM. Il doit rester utilisable sans rien fermer de l'app.

const overlay = (page: Page) => page.getByTestId("snapticket-overlay");

test.beforeEach(async ({ page, request }) => {
  await request.post("/__reset");
  await page.goto("/layers");
  await expect(launcher(page)).toBeVisible();
});

test("bandeau à z-index maximal sur le lanceur : le lanceur reste au-dessus et cliquable", async ({ page }) => {
  const box = (await launcher(page).boundingBox())!;
  const banner = (await page.getByTestId("cookie-banner").boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(banner.y); // le bandeau passe bien sous le lanceur
  const top = await page.evaluate(([x, y]) => document.elementFromPoint(x!, y!)?.localName, [
    box.x + box.width / 2,
    box.y + box.height / 2,
  ]);
  expect(top).toBe("snapticket-widget");
  await launcher(page).click(); // échoue si un autre élément intercepte le clic
  await expect(overlay(page)).toBeVisible();
});

test("fenêtre native (showModal) : le widget s'utilise par-dessus, la fenêtre reste ouverte", async ({ page, request }) => {
  await page.getByRole("button", { name: "Ouvrir la fenêtre" }).click();
  const dialog = page.locator("#native-dialog");
  await expect(dialog).toBeVisible();

  await pick(page, page.getByTestId("dialog-amount"));
  const title = feedback(page).getByPlaceholder(TITLE);
  await title.click();
  await page.keyboard.type("Le montant TTC est faux");
  await expect(title).toHaveValue("Le montant TTC est faux");
  await send(page);
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  await expect(dialog).toHaveAttribute("open", "");
  expect((await tickets(request))[0]!.markdown).toContain("Montant TTC");

  // Échap ferme la sélection du widget, pas la fenêtre de l'app.
  await launcher(page).click();
  await expect(overlay(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(overlay(page)).toBeHidden();
  await expect(dialog).toHaveAttribute("open", "");
});

test("popover natif : il reste ouvert pendant la sélection et se capture", async ({ page, request }) => {
  await page.getByRole("button", { name: "Menu natif" }).click();
  const item = page.getByRole("button", { name: "Archiver la liste" });
  await expect(item).toBeVisible();

  await launcher(page).click();
  await expect(overlay(page)).toBeVisible();
  await expect(item).toBeVisible();
  await clickCenter(page, item);
  await expect(feedback(page)).toBeVisible();
  await feedback(page).getByPlaceholder(TITLE).fill("Archiver ne fait rien");
  await send(page);
  expect((await tickets(request))[0]!.markdown).toContain("Archiver la liste");
});

test("menu de l'app fermé au clic extérieur ou au blur : « Signaler » ne le ferme pas", async ({ page, request }) => {
  await page.getByRole("button", { name: "Menu JS" }).click();
  const item = page.getByRole("menuitem", { name: "Supprimer la demande" });
  await expect(item).toBeVisible();

  await launcher(page).click();
  await expect(overlay(page)).toBeVisible();
  await expect(item).toBeVisible();
  await clickCenter(page, item);
  await expect(feedback(page)).toBeVisible();
  await feedback(page).getByPlaceholder(TITLE).fill("Supprimer ne demande pas de confirmation");
  await send(page);
  expect((await tickets(request))[0]!.markdown).toContain("Supprimer la demande");
});

test("modale de l'app qui piège le focus : on écrit dans le formulaire, la modale reste ouverte", async ({ page, request }) => {
  await page.getByRole("button", { name: "Modale JS" }).click();
  const modal = page.locator("#js-modal");
  await expect(page.locator("#modal-input")).toBeFocused();

  await pick(page, page.locator("#modal-input"));
  const title = feedback(page).getByPlaceholder(TITLE);
  await title.click();
  await page.keyboard.type("Le nom du client est perdu");
  await expect(title).toBeFocused();
  await expect(title).toHaveValue("Le nom du client est perdu");
  await page.keyboard.press("Tab"); // le focus reste dans le formulaire
  await expect(page.locator("#modal-input")).not.toBeFocused();
  await send(page);
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  await expect(modal).toBeVisible();
  expect((await tickets(request))[0]!.markdown).toContain("Nom du client");

  // Échap dans le widget ne ferme pas la modale de l'app (son écouteur est en capture sur document).
  await launcher(page).click();
  await page.keyboard.press("Escape");
  await expect(overlay(page)).toBeHidden();
  await expect(modal).toBeVisible();
});

test("info-bulle au survol : la capture différée la prend", async ({ page, request }) => {
  await launcher(page).click();
  await page.getByRole("button", { name: /Dans \d s/ }).click();
  await expect(overlay(page)).toBeHidden();
  // Pendant le décompte, le testeur survole ce qu'il veut montrer.
  const help = (await page.getByRole("button", { name: "Aide JS" }).boundingBox())!;
  await page.mouse.move(help.x + help.width / 2, help.y + help.height / 2);
  await expect(page.locator("#js-tip")).toBeVisible();

  await expect(feedback(page)).toBeVisible({ timeout: 12_000 });
  await expect(feedback(page).getByText(/capture différée/i)).toBeVisible();
  await feedback(page).getByPlaceholder(TITLE).fill("L'aide sur les congés est fausse");
  await send(page);
  expect((await tickets(request))[0]!.screenshot?.bytes).toBeGreaterThan(5_000);
});

test("plein écran : le widget reste visible et utilisable", async ({ page, request }) => {
  await page.getByRole("button", { name: "Plein écran" }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.id)).toBe("board");
  await expect(launcher(page)).toBeVisible();
  await pick(page, page.getByRole("heading", { name: "Composant web" }));
  await feedback(page).getByPlaceholder(TITLE).fill("Le titre est mal aligné en plein écran");
  await send(page);
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  expect(await page.evaluate(() => document.fullscreenElement?.id)).toBe("board");
  expect(await tickets(request)).toHaveLength(1);
});

test("composant à Shadow DOM : l'élément intérieur est désigné", async ({ page, request }) => {
  await pick(page, page.getByRole("button", { name: "Valider la commande" }));
  await feedback(page).getByPlaceholder(TITLE).fill("Valider la commande ne fait rien");
  await send(page);
  const markdown = (await tickets(request))[0]!.markdown;
  expect(markdown).toContain("Valider la commande");
  expect(markdown).toContain(">>>");
});

test.describe("historique console, réseau et étapes", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await expect(launcher(page)).toBeVisible();
  });

  test("conservé quand le widget est recréé", async ({ page, request }) => {
    await page.getByRole("button", { name: "Calculer les primes" }).click();
    await page.evaluate(() => {
      const w = window as unknown as { Snapticket: { init(options: object): unknown } };
      w.Snapticket.init({ endpoint: "/api/snapticket", project: "demo", env: "recette" });
    });
    await expect(launcher(page)).toHaveCount(1);
    await report(page, kpi(page, "Salariés"), "Le nombre de salariés est faux");
    const markdown = (await tickets(request))[0]!.markdown;
    expect(markdown).toContain("Cannot read properties of undefined");
    expect(markdown).toContain("« Calculer les primes »");
  });

  test("conservé après un rechargement complet de la page", async ({ page, request }) => {
    await page.getByRole("button", { name: "Charger les commandes" }).click();
    await page.getByRole("button", { name: "Calculer les primes" }).click();
    await page.reload();
    await expect(launcher(page)).toBeVisible();
    await report(page, kpi(page, "Salariés"), "Le nombre de salariés est faux");
    const markdown = (await tickets(request))[0]!.markdown;
    expect(markdown).toContain("Cannot read properties of undefined");
    expect(markdown).toContain("503");
    expect(markdown).toContain("« Calculer les primes »");
    expect(markdown).not.toContain("abc123");
  });
});
