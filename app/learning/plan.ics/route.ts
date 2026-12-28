import { scope } from "../../../lib/scope";
import { studyPlanCalendar } from "../../../lib/learning";
import { collegeDay } from "../../../lib/time-format";

// PL-004: download your own study plan as a calendar file (.ics). Other roles get 404.
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const current = await scope(query.get("institution"), query.get("role"));
  const body = await studyPlanCalendar(current);
  if (body === null) return new Response(null, { status: 404 });
  return new Response(body, { headers: {
    "Content-Type": "text/calendar; charset=utf-8",
    "Content-Disposition": `attachment; filename="study-plan-${collegeDay()}.ics"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  } });
}
