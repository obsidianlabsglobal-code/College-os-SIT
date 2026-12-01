// One-off check (check/demo-dec2-fixes only). NEXUS_CHECK_SERVER: manual (started by the workflow, as the runbook does),
// webpack or turbopack (started here, like playwright.demo.config.ts).
import { defineConfig } from "@playwright/test";
import base from "./playwright.demo.config";

const mode = process.env.NEXUS_CHECK_SERVER ?? "manual";
const bundler = mode === "webpack" ? " --webpack" : "";
export default defineConfig({ ...base, testMatch: ["*.rehearsal.ts", "*.check.ts"],
  webServer: mode === "manual" ? undefined : { ...(base.webServer as object), command: `npm run dev --${bundler} --hostname 127.0.0.1 --port 3000` } as never });
