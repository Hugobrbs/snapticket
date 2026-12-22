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

test("les boutons bougent d'un bloc : l'écart entre eux reste de 8 px, pendant et après", async ({ page }) => {
  await page.goto("/recette");
  await settled(page.locator("button.launcher"));
  const gaps = () =>
    page.locator(".dock").evaluate((dock) => {
      const boxes = Array.from(dock.querySelectorAll("button:not(.grip)"), (el) => el.getBoundingClientRect());
      return boxes.slice(1).map((box, i) => Math.round(box.left - boxes[i]!.right));
    });
  const box = (await page.locator("button.launcher").boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 15);
  await page.mouse.down();
  for (let i = 1; i <= 6; i++) {
    await page.mouse.move(box.x + 40 - i * 60, box.y + 15 - i * 45);
    expect(await gaps()).toEqual([8, 8]);
  }
  await page.mouse.up();
  await page.waitForTimeout(500);
  expect(await gaps()).toEqual([8, 8]);
});

test("recette ouverte puis fermée : « Signaler » reste à sa place", async ({ page, request }) => {
  await request.post("/__reset");
  await request.post("/__seed");
  await page.goto("/recette");
  const launcher = page.locator("button.launcher");
  await settled(launcher);
  const left = () => launcher.evaluate((el) => Math.round(el.getBoundingClientRect().left));
  const before = await left();
  await page.getByRole("button", { name: /^Recette/ }).click();
  await settled(page.locator(".review-panel"));
  await page.locator('.review-panel [data-motion="close"]').click();
  await settled(launcher);
  // Les styles du panneau sont arrivés avec lui : ils ne doivent rien changer au bouton.
  await page.waitForTimeout(2500);
  expect(await left()).toBe(before);
});

const ZOOMS = [
  { zoom: 0.8, old: false },
  { zoom: 1.25, old: false },
  { zoom: 0.8, old: true },
];
for (const { zoom, old } of ZOOMS) test(`app zoomée (html { zoom: ${zoom} })${old ? ", navigateur sans currentCSSZoom" : ""} : le panneau suit la souris au pixel près, et reste à l'écran`, async ({ page, request }) => {
  if (old) await page.addInitScript(() => delete (Element.prototype as { currentCSSZoom?: number }).currentCSSZoom);
  await request.post("/__reset");
  await request.post("/__seed");
  await page.goto("/recette");
  await page.addStyleTag({ content: `html { zoom: ${zoom} }` });
  await page.getByRole("button", { name: /^Recette/ }).click();
  const panel = page.locator(".review-panel");
  await settled(panel);
  const start = await panel.evaluate((el) => el.getBoundingClientRect().left);
  await dragBy(page, panel.locator("h2"), -300, 0);
  expect(Math.round((await panel.evaluate((el) => el.getBoundingClientRect().left)) - start)).toBe(-300);
  await dragBy(page, panel.locator("h2"), -2000, -2000);
  expect(await panel.evaluate((el) => el.getBoundingClientRect().left)).toBeGreaterThanOrEqual(0);
  // Jusqu'au bord de la fenêtre, pas au-delà : la souris simulée de Firefox n'y envoie plus rien.
  const title = (await panel.locator("h2").boundingBox())!;
  await dragBy(page, panel.locator("h2"), 1275 - (title.x + title.width / 2), 0);
  expect(await panel.evaluate((el) => innerWidth - el.getBoundingClientRect().right)).toBeCloseTo(8 * zoom, 0);
  // L'infobulle tombe sur son bouton, pas à côté.
  const close = panel.locator('[data-motion="close"]');
  await close.hover();
  const tip = page.locator(".tooltip");
  await expect(tip).toBeVisible();
  const [a, b] = await Promise.all([close, tip].map((el) => el.evaluate((node) => node.getBoundingClientRect().toJSON() as DOMRect)));
  expect(Math.abs(a!.left + a!.width / 2 - (b!.left + b!.width / 2))).toBeLessThan(b!.width / 2);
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
      // Juste avant l'affichage de chaque image, après le widget (son observateur est plus ancien) : c'est ce que
      // voit le testeur. Entre deux images, l'animation mesurée aurait déjà avancé, pas la place du panneau.
      const observer = new ResizeObserver(() => {
        const box = el.getBoundingClientRect();
        seen.push({ height: Math.round(box.height), bottom: Math.round(box.bottom) });
      });
      observer.observe(el);
      el.querySelector<HTMLElement>(".fold")!.click();
      await new Promise((done) => setTimeout(done, 700));
      observer.disconnect();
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
