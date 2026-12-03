// One value per deployment, fixed at build time (next.config.ts inlines NEXUS_APP_VERSION into both the server and the
// browser bundles). "dev" on local and test builds, so a local server never asks anyone to update.
export const APP_VERSION = process.env.NEXUS_APP_VERSION || "dev";

/** True when the server answers with a different deployment than the one this page was built from. */
export function isNewVersion(running: string, served: unknown): boolean {
  return typeof served === "string" && served !== "" && served !== "dev" && running !== "dev" && served !== running;
}
