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

test("le panneau de recette se déplace par son en-tête sans changer de taille, réduit ou déplié", async ({ page, request }) => {
  await request.post("/__reset");
  await request.post("/__seed");
  await page.goto("/recette");
  await page.getByRole("button", { name: /^Recette/ }).click();
  const panel = page.locator(".review-panel");
  await settled(panel);
  const start = (await panel.boundingBox())!;
  await dragBy(page, panel.locator("h2"), -500, 20);
  const moved = (await panel.boundingBox())!;
  expect(Math.round(moved.x - start.x)).toBe(-500);
  expect(Math.round(moved.y - start.y)).toBe(20);
  expect([moved.width, moved.height]).toEqual([start.width, start.height]);

  // Jusqu'au bas de l'écran : il s'arrête au bord, à la même taille.
  await dragBy(page, panel.locator("h2"), 0, 300);
  const low = (await panel.boundingBox())!;
  expect([low.width, low.height]).toEqual([start.width, start.height]);
  expect(low.y + low.height).toBeLessThanOrEqual(page.viewportSize()!.height);

  await panel.locator(".fold").click();
  await expect(panel).not.toHaveClass(/folding/);
  await dragBy(page, panel.locator("h2"), 0, 2000);
  const folded = (await panel.boundingBox())!;
  expect(folded.y + folded.height).toBeLessThanOrEqual(page.viewportSize()!.height);
  await panel.locator(".fold").click();
  await expect.poll(async () => (await panel.boundingBox())!.height).toBe(start.height);
  const reopened = (await panel.boundingBox())!;
  expect(reopened.y + reopened.height).toBeLessThanOrEqual(page.viewportSize()!.height); // remonté en s'ouvrant

  await panel.getByRole("button", { name: "Déplacer" }).dblclick();
  expect(Math.round((await panel.boundingBox())!.x)).toBe(Math.round(start.x));
});

test("le panneau de recette s'étire par ses côtés et par le bas, et garde sa taille", async ({ page, request }) => {
  await request.post("/__reset");
  await request.post("/__seed");
  await page.goto("/recette");
  await page.getByRole("button", { name: /^Recette/ }).click();
  const panel = page.locator(".review-panel");
  await settled(panel);
  const start = (await panel.boundingBox())!;
  await dragBy(page, panel.locator(".edge-w"), -150, 60);
  const wide = (await panel.boundingBox())!;
  expect(Math.round(wide.width - start.width)).toBe(150);
  expect(wide.height).toBe(start.height);
  expect(Math.round(wide.x + wide.width)).toBe(Math.round(start.x + start.width)); // le bord opposé ne bouge pas
  await dragBy(page, panel.locator(".edge-sw"), 50, -200);
  const small = (await panel.boundingBox())!;
  expect([Math.round(small.width - start.width), Math.round(small.height - start.height), Math.round(small.y)]).toEqual([100, -200, Math.round(start.y)]);

  await dragBy(page, panel.locator("h2"), -300, 100); // déplacer garde la taille choisie
  const moved = (await panel.boundingBox())!;
  expect([moved.width, moved.height]).toEqual([small.width, small.height]);
  await page.reload();
  await settled(panel);
  expect(await panel.boundingBox()).toEqual(moved);
  await panel.getByRole("button", { name: "Déplacer" }).dblclick();
  await expect.poll(() => panel.boundingBox()).toEqual(start);
});

test("replier et déplier : la hauteur suit en douceur, sans saut ni sortie de l'écran", async ({ page, request }) => {
  await request.post("/__reset");
  await request.post("/__seed");
  await page.goto("/recette");
  await page.getByRole("button", { name: /^Recette/ }).click();
  const panel = page.locator(".review-panel");
  await settled(panel);
  const full = (await panel.boundingBox())!.height;
  const watch = () =>
    panel.evaluate(async (el) => {
      const seen: Array<{ height: number; bottom: number }> = [];
      el.querySelector<HTMLElement>(".fold")!.click();
      const start = performance.now();
      while (performance.now() - start < 700) {
        // Après l'affichage de l'image : c'est ce que voit le testeur.
        await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
        const box = el.getBoundingClientRect();
        seen.push({ height: Math.round(box.height), bottom: Math.round(box.bottom) });
      }
      return seen;
    });
  const closing = await watch();
  expect(closing[0]!.height).toBeGreaterThan(full * 0.5); // part de sa hauteur
  expect(closing.at(-1)!.height).toBeLessThan(90);
  expect(new Set(closing.map((frame) => frame.height)).size).toBeGreaterThan(4);
  await dragBy(page, panel.locator("h2"), 0, 500);
  const opening = await watch();
  expect(opening.at(-1)!.height).toBe(Math.round(full));
  expect(new Set(opening.map((frame) => frame.height)).size).toBeGreaterThan(4);
  // Déplié près du bas, il remonte à mesure qu'il s'ouvre.
  expect(Math.max(...opening.map((frame) => frame.bottom))).toBeLessThanOrEqual(page.viewportSize()!.height);
});
