import { expect, test } from "@playwright/test";
import { launcher, report, tickets } from "./helpers";

// Une app réglée par son snapticket.config.json (data-config), dans un vrai navigateur : le widget lit le
// fichier sur l'origine de la page, envoie sa cible avec chaque retour, et le serveur (entrée "*", appTarget)
// la fusionne sur la sienne.

test.beforeEach(async ({ request }) => {
  await request.post("/__reset");
});

test("le retour part avec la cible du snapticket.config.json, fusionnée par le serveur", async ({ page, request }) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto("/config");
  // Langue du fichier : interface en français.
  await expect(launcher(page)).toBeVisible();

  await report(page, page.getByTestId("export"), "L'export CSV renvoie un fichier vide");
  await expect(page.getByText("Ticket DEMO-1 créé")).toBeVisible();

  const [ticket] = await tickets(request);
  // Projet absent de la config du serveur : servi par l'entrée "*", sous sa vraie clé.
  expect(ticket!.project).toBe("app-fichier");
  expect(ticket!.target).toEqual({
    projectId: "2b7c4c1e-8d3f-4a6b-9f10-5e2d7a1c9b40",
    // routing fusionné type par type, puis champ par champ : labels du serveur, statut et priorité de l'app.
    routing: { bug: { labels: ["recette"], status: "backlog", priority: "high" } },
    reopenStatus: "todo",
  });
  expect(ticket!.markdown).toContain("recette"); // data-env de la balise, en plus du fichier
  expect(errors).toEqual([]);
});

test("un fichier de config d'une autre origine est refusé : pas de widget, une erreur claire", async ({ page, request }) => {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  let fetched = false;
  page.on("request", (req) => {
    if (req.url().includes("localhost") && req.url().endsWith("/snapticket.config.json")) fetched = true;
  });
  await page.goto("/config-cross");
  await expect.poll(() => errors.join("\n")).toContain("n'est pas l'origine de la page");
  expect(errors.join("\n")).toContain("Widget non chargé");
  await expect(launcher(page)).toHaveCount(0);
  expect(fetched).toBe(false);
  expect(await tickets(request)).toEqual([]);
});
