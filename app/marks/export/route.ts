import { scope } from "../../../lib/scope";
import { marksSheet } from "../../../lib/internal-marks";
import { collegeDay } from "../../../lib/time-format";

// SA-015: a teacher's private CSV marks sheet for one course they teach (drafts are labelled). Anyone else gets 404.
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const current = await scope(query.get("institution"), query.get("role"));
  const sheet = await marksSheet(current, query.get("offering") ?? "");
  if (!sheet) return new Response(null, { status: 404 });
  return new Response(sheet.body, { headers: {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="internal-marks-${sheet.name}-${collegeDay()}.csv"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  } });
}
