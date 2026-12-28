import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.e2e.ts",
  workers: 1,
  timeout: 60000,
  expect: { timeout: 8000 },
  use: {
    baseURL: "http://127.0.0.1:3000",
    // A press or a scroll on something that never comes fails by itself and names it, instead of using up the whole test without a word.
    actionTimeout: 30000,
    // The app-shell service worker would hide navigations from page.route; tests/app-shell.e2e.ts allows it explicitly.
    serviceWorkers: "block",
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  },
  webServer: {
    command: process.env.NEXUS_TRANSPORT_LOCAL_TEST === "1"
      ? "npm run dev -- --hostname 127.0.0.1" : "npm run start -- --hostname 127.0.0.1",
    url: "http://127.0.0.1:3000/api/health",
    reuseExistingServer: !process.env.CI,
    // FC-022: the built-in fictional index (lib/literature-index.ts), allowed only against the local test database. It never
    // contacts an outside service. A server started by hand for these tests needs the same setting.
    env: { NEXUS_LITERATURE_INDEX: "fixture" },
    timeout: 120000,
  },
});
