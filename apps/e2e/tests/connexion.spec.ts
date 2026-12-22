import { expect, test, type Page } from "@playwright/test";
import { tickets } from "./helpers";

// Connexion avec Multica : la fenêtre, l'autorisation, puis les retours sous ce compte.
const signIn = (page: Page) => page.getByRole("dialog", { name: "Connectez-vous avec Multica" });

async function authorize(page: Page, choice = "Autoriser") {
  const opening = page.waitForEvent("popup");
  await signIn(page).getByRole("button", { name: "Se connecter avec Multica" }).click();
  const popup = await opening;
  await popup.getByRole("link", { name: choice, exact: true }).click();
  return popup;
}

test.beforeEach(async ({ page, request }) => {
  await request.post("/__reset");
  await page.goto("/connexion");
});

test("se connecte une fois, puis signale sous son compte Multica", async ({ page, request }) => {
  await page.getByRole("button", { name: "Signaler", exact: true }).click();
  await expect(signIn(page)).toBeVisible();
  const popup = await authorize(page);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(signIn(page)).toBeHidden();

  // La sélection demandée au départ reprend toute seule.
  await page.getByRole("button", { name: "Page entière" }).click();
  const form = page.getByRole("dialog", { name: "Nouveau retour" });
  await expect(form.getByText("Envoyé par Camille Martin")).toBeVisible();
  await form.getByRole("textbox", { name: "Titre" }).fill("Export vide");
  await form.getByRole("button", { name: "Envoyer" }).click();
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  expect((await tickets(request))[0]!.markdown).toContain("Camille Martin");

  // Après un rechargement : toujours connecté.
  await page.reload();
  await page.getByRole("button", { name: "Signaler", exact: true }).click();
  await expect(page.getByRole("button", { name: "Page entière" })).toBeVisible();
  await expect(signIn(page)).toBeHidden();
});

test("refus, compte sans accès, fenêtre fermée : le message dit quoi faire", async ({ page }) => {
  await page.getByRole("button", { name: "Signaler", exact: true }).click();
  await authorize(page, "Refuser");
  await expect(signIn(page).getByRole("alert")).toHaveText("Vous avez refusé l'autorisation dans Multica.");
  await authorize(page, "Autoriser sans accès");
  await expect(signIn(page).getByRole("alert")).toContainText("n'a pas accès à cet espace de travail");
  const opening = page.waitForEvent("popup");
  await signIn(page).getByRole("button", { name: "Se connecter avec Multica" }).click();
  await (await opening).close();
  await expect(signIn(page).getByRole("button", { name: "Se connecter avec Multica" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(signIn(page)).toBeHidden();
});

test("accès retiré pendant la saisie : on se reconnecte sans rien perdre", async ({ page, request }) => {
  await page.getByRole("button", { name: "Signaler", exact: true }).click();
  await authorize(page);
  await page.getByRole("button", { name: "Page entière" }).click();
  const form = page.getByRole("dialog", { name: "Nouveau retour" });
  await form.getByRole("textbox", { name: "Titre" }).fill("À ne pas perdre");
  await request.get("/__retirer");
  await form.getByRole("button", { name: "Envoyer" }).click();
  await expect(signIn(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form.getByRole("textbox", { name: "Titre" })).toHaveValue("À ne pas perdre");
  expect(await tickets(request)).toHaveLength(0);
});
