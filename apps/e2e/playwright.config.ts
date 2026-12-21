import { defineConfig, devices } from "@playwright/test";

// Tests de bout en bout dans un vrai navigateur : capture, Shadow DOM, IndexedDB, fetch…
// tout ce que happy-dom ne reproduit pas. Prérequis : pnpm build (le widget est servi depuis dist).
const port = 4849;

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
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "node server.mjs",
    url: `http://127.0.0.1:${port}/`,
    env: { PORT: String(port) },
    reuseExistingServer: !process.env.CI,
  },
});
