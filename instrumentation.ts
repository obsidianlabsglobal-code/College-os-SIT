/** Runs once when a server starts, before its first request: alerts queued by a request go out after its answer (lib/quick-alerts.ts). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ after }, { startQuickAlerts }] = await Promise.all([import("next/server"), import("./lib/queued-work")]);
    startQuickAlerts(after);
  }
}
