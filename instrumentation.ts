/** Runs once when a server starts, before its first request: alerts queued by a request go out after its answer (lib/quick-alerts.ts). */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ after }, { startQuickAlerts }] = await Promise.all([import("next/server"), import("./lib/queued-work")]);
    startQuickAlerts(after);
  }
}

/** A page, action or route that failed as a whole: Next has logged it, this adds it to the count behind /api/health. The route's own pattern is
 * kept ("/courses/[id]"), never the address with its ids. */
export async function onRequestError(error: unknown, _request: unknown, context: { routePath?: string }) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { countFailure } = await import("./lib/part-failure");
  countFailure(`page${context.routePath ?? ""}`, error);
}
