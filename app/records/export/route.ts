import { scope } from "../../../lib/scope";
import { executiveReport, facultyReport, officeExport, studentRecord } from "../../../lib/exports";
import { collegeDay } from "../../../lib/time-format";

// SA-022 / FC-028 / LE-019 / ID-012: private CSV downloads (own records, or the office's student and attendance exports). Other roles get 404.
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const current = await scope(query.get("institution"), query.get("role"));
  const body = current.role === "student" ? await studentRecord(current) : current.role === "faculty" ? await facultyReport(current)
    : current.role === "principal" ? await executiveReport(current, query.get("from") && query.get("to") ? { from: query.get("from")!, to: query.get("to")! } : undefined)
    : current.role === "admin" && (query.get("kind") === "students" || query.get("kind") === "attendance") ? await officeExport(current, query.get("kind") as "students" | "attendance") : null;
  if (body === null) return new Response(null, { status: 404 });
  const name = current.role === "admin" ? `office-${query.get("kind") === "attendance" ? "attendance" : "students"}`
    : { student: "academic-record", faculty: "teaching-report", principal: "executive-report" }[current.role as "student"];
  return new Response(body, { headers: {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${name}-${collegeDay()}.csv"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  } });
}
