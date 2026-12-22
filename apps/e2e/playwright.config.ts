import { defineConfig, devices } from "@playwright/test";

// Tests de bout en bout dans un vrai navigateur : capture, Shadow DOM, IndexedDB, fetch…
// tout ce que happy-dom ne reproduit pas. Prérequis : pnpm build (le widget est servi depuis dist).
/** E2E_PORT : deux navigateurs en parallèle, chacun son serveur. */
const port = Number(process.env.E2E_PORT ?? 4849);

export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1, // un seul serveur, remis à zéro avant chaque test
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  timeout: 30_000,
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    locale: "fr-FR",
    trace: "retain-on-failure",
  },
  // Les moteurs des trois grands navigateurs. En local : --project=chromium pour aller vite.
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    {
      name: "firefox",
      use: {
        ...devices["Desktop Firefox"],
        // Firefox laisse jouer le son d'une page qui capte le micro. Le micro simulé des tests de dictée
        // n'est pas une vraie capture : sans ces réglages, Firefox bloquerait son contexte audio.
        launchOptions: { firefoxUserPrefs: { "media.autoplay.default": 0, "media.autoplay.block-webaudio": false } },
      },
    },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: "node server.mjs",
    url: `http://127.0.0.1:${port}/`,
    env: { PORT: String(port) },
    reuseExistingServer: !process.env.CI,
  },
});
