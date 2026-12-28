import { readQuery } from "../../../lib/db";
import { recentFailures } from "../../../lib/part-failure";
import { isReleaseRevision } from "../../../lib/release-revision";

export const dynamic = "force-dynamic";

/**
 * "ok", "degraded" (the database answers, but a part of a page could not be read in the last 15 minutes: which part, a short code and how
 * often) or "unavailable" (503). `?strict=1` answers 503 for "degraded" too, for a monitor that only looks at the status.
 * docs/DEPLOY_FREE.md, "Know when something fails".
 */
export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  try {
    // A plain read, so it is tried again if a scale-to-zero database dropped the pooled connection (docs/DEPLOY_FREE.md).
    await readQuery("SELECT 1 FROM service_request LIMIT 1");
    const failed = await recentFailures((text, values) => readQuery(text, values));
    const revision = process.env.NEXUS_BUILD_REVISION, strict = new URL(request.url).searchParams.get("strict") === "1";
    return Response.json({ status: failed.length ? "degraded" : "ok", ...(isReleaseRevision(revision) ? { revision } : {}), ...(failed.length ? { failed } : {}) },
      { headers, status: failed.length && strict ? 503 : 200 });
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503, headers });
  }
}
