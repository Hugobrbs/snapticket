import { expect, test, type Page } from "@playwright/test";
import { tickets } from "./helpers";

// Cahier de recette : les tickets d'une colonne, leurs critères, valider, questionner l'agent, signaler un bug
// dans le ticket. Le serveur vérifie l'auteur (identité simulée) et garde les tickets en mémoire.

test.beforeEach(async ({ page, request }) => {
  await request.post("/__reset");
  await request.post("/__seed");
  await page.goto("/recette");
  await page.getByRole("button", { name: /^Recette/ }).click();
  await expect(panel(page).getByText("0 validé sur 3")).toBeVisible();
});

const panel = (page: Page) => page.locator(".review-panel");
const open = (page: Page, title: RegExp) => panel(page).getByRole("button", { name: title }).click();

test("valide un ticket après avoir jugé ses critères, l'app restant utilisable", async ({ page, request }) => {
  await open(page, /Le total du panier/);
  // Le panneau n'est pas modal : le bouton de l'app reçoit bien le clic.
  await page.getByTestId("export").click({ trial: true });
  await panel(page).getByRole("button", { name: "Conforme : Le total affiché est TTC", exact: true }).click();
  await expect(panel(page).getByText("En cours 1/2")).toBeVisible(); // commencé, pas encore jugé
  // Changement de page : le ticket et l'avis sont toujours là.
  await page.reload();
  await expect(panel(page).getByRole("button", { name: "Conforme : Le total affiché est TTC", exact: true })).toHaveAttribute("aria-pressed", "true");
  await panel(page).getByRole("button", { name: "Valider", exact: true }).click();
  await expect(panel(page).getByText("DEMO-42 validé, le commentaire est posté.")).toBeVisible();

  const ticket = (await tickets(request)).find((t) => t.key === "DEMO-42")!;
  expect(ticket.status).toBe("done");
  expect(ticket.comments[0]).toContain("**Validé en recette**");
  expect(ticket.comments[0]).toContain("- ✅ Le total affiché est TTC");
  await panel(page).getByRole("button", { name: "Retour à la liste" }).click();
  await expect(panel(page).getByText("1 validé sur 3")).toBeVisible();
});

test("pose une question, et affiche la réponse de l'agent", async ({ page, request }) => {
  await open(page, /Exporter les commandes/);
  await expect(panel(page).getByText("Export de la liste filtrée", { exact: true })).toBeVisible();
  await panel(page).getByRole("button", { name: "Question", exact: true }).click();
  await panel(page).getByRole("textbox", { name: "Votre question" }).fill("Et en anglais ?");
  await panel(page).getByRole("button", { name: "Envoyer" }).click();
  await expect(panel(page).getByText("Question envoyée à l'agent.")).toBeVisible();
  await expect(panel(page).locator(".bubble", { hasText: "Et en anglais ?" })).toBeInViewport();
  await expect(panel(page).getByText("En attente de la réponse")).toBeVisible();

  await request.post("/__reply/r1", { data: "Oui, **toujours** le point-virgule." });
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(panel(page).locator(".from-agent strong")).toHaveText("toujours");

  // La discussion continue sous la réponse, sans rouvrir de question.
  const answer = panel(page).getByRole("textbox", { name: /^Répondre à/ });
  await answer.fill("Et pour les dates ?");
  await answer.press("Enter");
  await expect(panel(page).getByText("Réponse envoyée à l'agent.")).toBeVisible();
  await expect(panel(page).locator(".bubble", { hasText: "Et pour les dates ?" })).toBeInViewport();
  await expect(answer).toBeHidden();
  await request.post("/__reply/r1", { data: "Au format ISO." });
  await page.waitForTimeout(1_000); // le panneau relit le ticket un instant après l'envoi
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(panel(page).getByText("Au format ISO.")).toBeVisible();
  await panel(page).getByRole("button", { name: "Retour à la liste" }).click();
  await expect(panel(page).getByRole("button", { name: /Réponse reçue/ })).toBeVisible();
});

test("signale un bug dans le ticket existant, avec capture, sans créer de ticket", async ({ page, request }) => {
  await open(page, /Exporter les commandes/);
  await panel(page).getByRole("button", { name: "Non conforme : Liste vide" }).click();
  await panel(page).getByRole("button", { name: "Bug", exact: true }).click();
  await page.getByTestId("export").click({ force: true }); // le calque de sélection reçoit le clic
  const dialog = page.getByRole("dialog", { name: "Bug sur DEMO-41" });
  await dialog.getByLabel("Titre").fill("Le bouton reste actif");
  await dialog.getByRole("button", { name: /Envoyer/ }).click();
  await expect(page.getByText("Bug ajouté à DEMO-41, l'agent est prévenu")).toBeVisible();
  await expect(panel(page).getByText("Bug signalé")).toBeVisible();

  const all = await tickets(request);
  expect(all).toHaveLength(3);
  const ticket = all.find((t) => t.key === "DEMO-41")!;
  expect(ticket.status).toBe("open");
  expect(ticket.comments).toHaveLength(1);
  expect(ticket.comments[0]).toContain("Le bouton reste actif");
  expect(ticket.comments[0]).toContain("- ❌ Liste vide");
});

test("la description se déplie et se replie en douceur", async ({ page }) => {
  await open(page, /Exporter les commandes/);
  const toggle = panel(page).getByRole("button", { name: "Description" });
  const content = panel(page).locator("#st-review-description");
  await expect(content).toBeHidden();
  /** Hauteurs pendant l'animation : elles passent par des valeurs intermédiaires, toujours dans le même sens. */
  const heights = () =>
    content.evaluate(async (el) => {
      const button = el.parentElement!.querySelector("button")!;
      button.click();
      const seen: number[] = [];
      for (const start = performance.now(); performance.now() - start < 600; await new Promise(requestAnimationFrame)) seen.push((el as HTMLElement).offsetHeight);
      return seen;
    });
  const opening = await heights();
  const full = Math.max(...opening);
  expect(full).toBeGreaterThan(20);
  expect(opening.some((height) => height > 0 && height < full)).toBe(true);
  expect(opening).toEqual([...opening].sort((a, b) => a - b));
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  const closing = await heights();
  expect(closing.some((height) => height > 0 && height < full)).toBe(true);
  expect(closing.at(-1)).toBe(0);
  await expect(content).toBeHidden();
});

