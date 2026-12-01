import "./scripts/environment";
import { defineConfig } from "@playwright/test";

// Rehearses docs/DEMO_DEC2.md against a clean demo database (db:migrate, db:seed, db:seed-demo). Not part of CI: it changes the demo data.
for (const value of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) {
  if (!value || !["localhost", "127.0.0.1"].includes(new URL(value).hostname)) throw Error("Use a local demo database.");
}
const port = Number(process.env.NEXUS_DEMO_PORT ?? 3000);
const width = Number(process.env.NEXUS_DEMO_WIDTH ?? 390);
if (![390, 1366].includes(width) || !Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Use a documented demo viewport and a local nonprivileged port.");
const baseURL = `http://127.0.0.1:${port}`;
export default defineConfig({
  testDir: "tests/demo", testMatch: "*.rehearsal.ts", workers: 1, timeout: 120000,
  // The demo runs the development server, which compiles each page and action on first use (often over 5 s).
  expect: { timeout: 15000 },
  use: { baseURL, viewport: { width, height: width === 390 ? 844 : 768 }, serviceWorkers: "block", launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {} },
  webServer: { command: process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED === "true" ? `npm run dev -- --webpack --hostname 127.0.0.1 --port ${port}` : `npm run start -- --hostname 127.0.0.1 --port ${port}`, url: baseURL + "/api/health", reuseExistingServer: false, timeout: 120000 },
});
