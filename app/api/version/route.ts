import { APP_VERSION } from "../../../lib/app-version";

// Which deployment is live. No database read, so checking it never wakes a sleeping database.
export const dynamic = "force-dynamic";

export function GET() {
  return Response.json({ version: APP_VERSION }, { headers: { "Cache-Control": "no-store" } });
}
