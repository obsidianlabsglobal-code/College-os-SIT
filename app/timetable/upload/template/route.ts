import { scope } from "../../../../lib/scope";
import { writeXlsx } from "../../../../lib/office-files";
import { uploadContext } from "../../../../lib/timetable-upload";
import { weekdays } from "../../../../lib/timetable-periods";

// The sample sheet for one class: its days and the college's periods across the top, a dropdown of the class's subject codes in
// each period, and the class's subjects and teachers listed underneath. Filled in and uploaded, it reads back as it was written.
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const current = await scope(query.get("institution"), query.get("role"));
  const ctx = await uploadContext(current, query.get("section") ?? "");
  if (!ctx) return new Response(null, { status: 404 });
  const time = (t: string) => { const [h, m] = t.split(":").map(Number); return `${h % 12 || 12}:${String(m).padStart(2, "0")}${h < 12 ? "am" : "pm"}`; };
  const header = ["Day", ...ctx.periods.map(p => `${p.label} ${time(p.start)} - ${time(p.end)}`)];
  const days = [1, 2, 3, 4, 5, 6].map(d => [weekdays[d], ...ctx.periods.map(p => p.kind === "break" ? p.label : "")]);
  const listStart = days.length + 4;
  const subjects = ctx.subjects.map(s => [s.code ?? s.name, s.name, s.teachers.map(t => t.name).join(" / ")]);
  const rows = [header, ...days, [], ["Course Code", "Course Title", "Faculty Name"], ...subjects];
  const last = String.fromCharCode(65 + ctx.periods.length);
  const source = subjects.length ? `$A$${listStart}:$A$${listStart + subjects.length - 1}` : null;
  const sheet = writeXlsx([
    { name: "Timetable", rows, bold: [0, days.length + 2], widths: [12, ...ctx.periods.map(p => p.kind === "break" ? 10 : 18)],
      lists: source ? [{ range: `B2:${last}${days.length + 1}`, source }] : [] },
    { name: "How to fill", rows: [["How to fill this sheet"],
      ["1. In each period, type the subject's code from the list under the timetable, or pick it from the dropdown."],
      ["2. A lab for two batches at once: write both with their batch, like  PE Lab (B1) / SS & DSP Lab (B2)."],
      ["3. A class longer than one period: merge its cells across those periods, or set its length when you check it."],
      ["4. Leave a period empty when there is no class. Keep the break columns as they are."],
      ["5. To name the teacher, add their initials in brackets, like  BEE501 (SNS), or list them under Faculty Name."],
      ["6. Save the file and upload it on College OS. Nothing changes until you check it and save."]], bold: [0], widths: [110] },
  ]);
  const name = ctx.sectionName.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "") || "class";
  return new Response(new Uint8Array(sheet), { headers: {
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="timetable-${name}.xlsx"`,
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "private, no-store",
  } });
}
