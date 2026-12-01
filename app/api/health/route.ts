import { readQuery } from "../../../lib/db";
import { isReleaseRevision } from "../../../lib/release-revision";

export const dynamic = "force-dynamic";

export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  try {
    // A plain read, so it is tried again if a scale-to-zero database dropped the pooled connection (docs/DEPLOY_FREE.md).
    await readQuery("SELECT 1 FROM service_request LIMIT 1");
    const revision = process.env.NEXUS_BUILD_REVISION;
    return Response.json({ status: "ok", ...(isReleaseRevision(revision) ? { revision } : {}) }, { headers });
  } catch {
    return Response.json({ status: "unavailable" }, { status: 503, headers });
  }
}
