import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

// Outils communs aux parcours de bout en bout.

export interface Ticket {
  id: string;
  key: string;
  /** report.project : clé de l'app (data-project ou snapticket.config.json). */
  project: string;
  /** Cible effective reçue par l'outil : celle du serveur, précisée par l'app. */
  target: Record<string, unknown> | null;
  title: string;
  status: string;
  markdown: string;
  comments: string[];
  screenshot: { type: string; bytes: number } | null;
  screenshots: Array<{ type: string; bytes: number }>;
  /** report.captures tel que reçu par le serveur. */
  captures: Array<{ kind: string; url: string; title?: string; caption?: string; hasImage: boolean; annotated?: boolean }> | null;
  dictation: { transcript: string; lang: string; engine: string; durationMs: number; segments?: Array<{ atMs: number; text: string; capture?: number }> } | null;
  /** En-têtes X-Snapticket-Attempt reçus pour ce rapport. */
  attempts: string[];
}

export const TITLE = "Le problème ou l'idée en une phrase";

export const launcher = (page: Page) => page.getByRole("button", { name: /^Signaler/ });
export const feedback = (page: Page) => page.getByRole("dialog", { name: "Nouveau retour" });
export const kpi = (page: Page, text: string) => page.locator(".card", { hasText: text });

export async function tickets(request: APIRequestContext): Promise<Ticket[]> {
  return (await request.get("/__tickets")).json();
}

/** Ouvre le widget et clique sur l'élément : le calque de sélection reçoit le clic, d'où la souris. */
export async function pick(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await launcher(page).click();
  await expect(page.getByTestId("snapticket-overlay")).toBeVisible();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(feedback(page)).toBeVisible();
}

export async function send(page: Page) {
  const dialog = feedback(page);
  const name = dialog.getByLabel("Votre nom");
  if (await name.isVisible()) await name.fill("Camille Recette");
  await dialog.getByRole("button", { name: "Envoyer" }).click();
  await expect(dialog).toBeHidden();
}

export async function report(page: Page, target: Locator, title: string) {
  await pick(page, target);
  await feedback(page).getByPlaceholder(TITLE).fill(title);
  await send(page);
}

/** Clic de souris au centre d'un élément : à travers le calque de sélection, qui reçoit le clic. */
export async function clickCenter(page: Page, target: Locator) {
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}
