import { expect, test, type Locator, type Page } from "@playwright/test";

/** Fin des animations d'entrée : la place mesurée est la vraie. Les animations sans fin (reflet, onde) ne comptent pas. */
const settled = async (el: Locator) => {
  await expect(el).toBeVisible();
  await el.evaluate((node) =>
    Promise.all(
      node
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    ),
  );
};
const dragBy = async (page: Page, handle: Locator, x: number, y: number) => {
  const box = (await handle.boundingBox())!;
  const from = [box.x + box.width / 2, box.y + box.height / 2] as const;
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + x, from[1] + y, { steps: 8 });
  await page.mouse.up();
};

test("les boutons se déplacent : pas de clic au relâchement, place gardée après rechargement, toujours à l'écran", async ({ page }) => {
  await page.goto("/");
  const launcher = page.locator("button.launcher");
  const dock = page.locator(".dock"); // le bouton survolé se soulève, pas son conteneur
  await settled(launcher);
  const before = (await dock.boundingBox())!;
  await dragBy(page, launcher, -400, -300);
  await expect(page.getByTestId("snapticket-overlay")).toHaveCount(0);
  await settled(launcher);
  const after = (await dock.boundingBox())!;
  expect(Math.round(after.x - before.x)).toBe(-400);
  expect(Math.round(after.y - before.y)).toBe(-300);

  await page.reload();
  await settled(launcher);
  expect(Math.round((await dock.boundingBox())!.x)).toBe(Math.round(after.x));

  await page.setViewportSize({ width: 420, height: 380 });
  // La page apprend sa nouvelle taille un instant après.
  await expect.poll(async () => (await dock.boundingBox())!.x).toBeGreaterThanOrEqual(0);
  expect((await dock.boundingBox())!.y).toBeGreaterThanOrEqual(0);

  // Un simple clic ouvre toujours la sélection.
  await launcher.click();
  await expect(page.getByTestId("snapticket-overlay")).toBeVisible();
});

test("le panneau de recette se déplace par son en-tête, réduit ou déplié", async ({ page, request }) => {
  await request.post("/__reset");
  await request.post("/__seed");
  await page.goto("/recette");
  await page.getByRole("button", { name: /^Recette/ }).click();
  const panel = page.locator(".review-panel");
  await settled(panel);
  const start = (await panel.boundingBox())!;
  await dragBy(page, panel.locator("h2"), -500, 120);
  const moved = (await panel.boundingBox())!;
  expect(Math.round(moved.x - start.x)).toBe(-500);
  expect(Math.round(moved.y - start.y)).toBe(120);
  expect(Math.round(moved.y + moved.height)).toBe(Math.round(start.y + start.height)); // rétrécit, sans sortir

  await panel.locator(".fold").click();
  await dragBy(page, panel.locator("h2"), 0, 2000);
  const folded = (await panel.boundingBox())!;
  expect(folded.y + folded.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await panel.locator(".fold").click();
  await expect.poll(async () => (await panel.boundingBox())!.height).toBeGreaterThanOrEqual(300);

  await panel.getByRole("button", { name: "Déplacer" }).dblclick();
  expect(Math.round((await panel.boundingBox())!.x)).toBe(Math.round(start.x));
});
