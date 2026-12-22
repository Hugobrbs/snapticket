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
  // Le compte dit déjà qui envoie : ni nom ni e-mail à remplir.
  await expect(form.getByLabel("Votre nom")).toHaveCount(0);
  await expect(form.getByLabel("Votre e-mail")).toHaveCount(0);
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

const form = (page: Page) => page.getByRole("dialog", { name: "Nouveau retour" });

test("changer de compte : le formulaire et le ticket portent le nouveau nom", async ({ page, request }) => {
  await page.getByRole("button", { name: "Signaler", exact: true }).click();
  await authorize(page);
  await page.getByRole("button", { name: "Page entière" }).click();
  await expect(form(page).getByText("Envoyé par Camille Martin")).toBeVisible();
  const closed = page.waitForRequest((r) => r.url().includes("action=logout"));
  await form(page).getByRole("button", { name: "Se déconnecter" }).click();
  expect((await closed).headers()["x-snapticket-session"]).toMatch(/^[\w-]{43}$/);
  await authorize(page, "Autoriser Louis");
  await expect(form(page).getByText("Envoyé par Louis Bernard")).toBeVisible();
  await expect(form(page).getByText("Camille")).toHaveCount(0);
  await form(page).getByRole("textbox", { name: "Titre" }).fill("Sous le bon nom");
  await form(page).getByRole("button", { name: "Envoyer" }).click();
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();
  expect((await tickets(request))[0]!.markdown).toContain("Louis Bernard");
});

test("deux onglets : la connexion de l'un vaut pour l'autre", async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto("/connexion");
  await other.getByRole("button", { name: "Signaler", exact: true }).click();
  await expect(signIn(other)).toBeVisible();
  await page.getByRole("button", { name: "Signaler", exact: true }).click();
  await authorize(page);
  await expect(signIn(other)).toBeHidden();
  await other.getByRole("button", { name: "Signaler", exact: true }).click();
  await other.getByRole("button", { name: "Page entière" }).click();
  await expect(form(other).getByText("Envoyé par Camille Martin")).toBeVisible();
});

test("« Mes retours » se remplit après la reconnexion", async ({ page, request }) => {
  await page.getByRole("button", { name: "Signaler", exact: true }).click();
  await authorize(page);
  await expect(page.getByRole("button", { name: "Page entière" })).toBeVisible();
  await request.get("/__retirer");
  await page.getByRole("button", { name: /^Mes retours/ }).click();
  await expect(signIn(page)).toBeVisible();
  await authorize(page, "Autoriser Louis");
  await expect(page.getByText("Aucun retour pour l'instant.")).toBeVisible();
});

test("une requête de fond refusée n'ouvre pas la connexion par-dessus la saisie", async ({ page, request }) => {
  await page.getByRole("button", { name: "Signaler", exact: true }).click();
  await authorize(page);
  await page.getByRole("button", { name: "Page entière" }).click();
  await form(page).getByRole("textbox", { name: "Titre" }).fill("Toujours en train d'écrire");
  await request.get("/__retirer");
  await page.reload();
  // Le compteur de « Mes retours » part quelques secondes après le chargement, formulaire ouvert.
  const refused = page.waitForResponse((r) => r.url().includes("action=mine") && r.status() === 401);
  await page.getByRole("button", { name: "Signaler", exact: true }).click();
  await refused;
  await page.waitForTimeout(300);
  await expect(signIn(page)).toBeHidden();
  await expect(page.getByRole("button", { name: "Page entière" })).toBeVisible();
});
