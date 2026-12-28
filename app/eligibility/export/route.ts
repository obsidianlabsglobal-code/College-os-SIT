import { scope } from "../../../lib/scope";
import { eligibilitySheet } from "../../../lib/see-eligibility";
import { collegeDay } from "../../../lib/time-format";

// SA-016: the private CSV eligibility list of one course, for its department head or a teacher of it. Anyone else gets 404.
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const current = await scope(query.get("institution"), query.get("role"));
  const sheet = await eligibilitySheet(current, query.get("offering") ?? "");
  if (!sheet) return new Response(null, { status: 404 });
  return new Response(sheet.body, { headers: {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="exam-eligibility-${sheet.name}-${collegeDay()}.csv"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  } });
}
