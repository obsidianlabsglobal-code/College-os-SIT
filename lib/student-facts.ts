import { assessmentHistory, studentAssignmentSummaries } from "./assignments";
import { cases } from "./cases";
import { requestNames, requests } from "./connected";
import { feeRecords, feeRupees } from "./fee-office";
import { ownMarks } from "./internal-marks";
import { standingWords } from "./labels";
import { localeDateFormat } from "./locale-format";
import { workspaceQuery, type Scope } from "./scope";
import { riderStop } from "./home-bus";
import { clockTime } from "./time-format";

// Five things a student asks for every week that live on five different pages: the bus stop, money due, the next deadline, the latest mark and where
// their request stands. Read through the functions behind those pages, once, for the ask box (lib/ask/more-answers.ts) and for My academics.

export type Mark = { course: string; name: string; marks: string; at: Date; internal: boolean };
/** Every mark published for the student now, newest first: internal marks of this semester's subjects and marked assignments. */
export async function publishedMarks(scope: Scope): Promise<Mark[]> {
  const [courses, history] = await Promise.all([ownMarks(scope), assessmentHistory(scope)]);
  return [...courses.filter(c => c.phase === "current").flatMap(c => c.items.map(m => ({ course: c.course, name: m.name, internal: true, at: m.published_at!,
    marks: m.absent ? "absent" : m.marks === null ? "not entered for you" : `${m.marks} of ${m.max_marks}` }))),
  ...history.filter(a => a.published_at && a.marks !== null).map(a => ({ course: a.course, name: a.title, internal: false, at: a.published_at!, marks: `${a.marks} of ${a.max_marks}` }))].sort((a, b) => +b.at - +a.at);
}

export type Sent = { title: string; at: Date; state: string; note: string | null; href: string; /** What the student wrote, for a request to the office. */ said?: string };
/** The student's own view says more while the request is open; an ended one has the words of every page (lib/labels.ts). */
const open: Record<string, string> = { submitted: "Sent. The office has not opened it yet", in_progress: "The office is working on it", open: "Sent. The office has not opened it yet", resolved: "Done" };
const stands = (state: string, takenBack: boolean) => !takenBack && open[state] || standingWords(state, takenBack);
const kinds: Record<string, string> = { enrollment_letter: requestNames.enrollment_letter, examinations: "Examinations", fees: "Fees", library: "Library", transport: "Transport", other: "Request" };
/** What the student sent to the office, newest first, with where it stands in plain words. */
export async function sentRequests(scope: Scope): Promise<Sent[]> {
  const [asked, letters] = await Promise.all([requests(scope), cases(scope, "letter")]);
  return [...asked.map(r => ({ title: kinds[r.category] ?? "Request", at: r.created_at, note: r.withdrawn ? null : r.outcome, href: "/requests", said: r.description, state: r.certificate_state === "issued" ? "Done. Your certificate is issued" : stands(r.status, r.withdrawn) })),
    ...letters.map(l => ({ title: l.title, at: l.created_at, note: l.withdrawn ? null : l.outcome, href: "/cases?kind=letter", state: stands(l.state, l.withdrawn) }))].sort((a, b) => +b.at - +a.at);
}

/** Approved fees that are not fully paid, earliest first. `known` is false when the office keeps no fee record for this student. */
export async function feesOwed(scope: Scope) {
  const all = await feeRecords(scope), open = all.filter(f => f.reconciled_paise < f.amount_paise).sort((a, b) => a.due_on.localeCompare(b.due_on));
  return { known: all.length > 0, all, open, paise: open.reduce((n, f) => n + f.amount_paise - f.reconciled_paise, 0) };
}

export type Fact = { key: "bus" | "fees" | "deadline" | "mark" | "request"; label: string; value: string; detail: string; href: string; /** There is no record yet, so the value only says so. */ empty?: boolean };
/** The five as short lines. An empty record says so. Nobody but a student gets any. */
export async function studentFacts(scope: Scope, timezone: string): Promise<Fact[]> {
  if (scope.role !== "student") return [];
  const [bus, fees, work, marks, sent] = await Promise.all([riderStop(scope), feesOwed(scope), studentAssignmentSummaries(scope), publishedMarks(scope), sentRequests(scope)]);
  const query = workspaceQuery(scope), day = localeDateFormat({ timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }), moment = localeDateFormat({ timeZone: timezone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const next = work.filter(a => a.accepting && !a.submitted)[0], [mark] = marks, [request] = sent, dueOn = (d: string) => day.format(new Date(`${d}T12:00:00Z`));
  const link = (path: string) => `${path}${path.includes("?") ? "&" : "?"}${query}`;
  return [
    { key: "bus", label: "Bus stop", empty: !bus, href: link("/transport"), value: bus ? `${bus.stop}${bus.pickup ? `, ${clockTime(bus.pickup)}` : ""}` : "No stop chosen", detail: bus ? `${bus.from === "list" ? `Bus ${bus.bus}` : bus.bus}${bus.pickup ? ", planned time" : ""}` : "Choose your bus and stop" },
    { key: "fees", label: "Money due", empty: !fees.known, href: link("/finance"), value: fees.open.length ? feeRupees(fees.paise) : fees.known ? "Nothing due" : "No fee record is kept here", detail: fees.open.length ? `${fees.open[0].label}, by ${dueOn(fees.open[0].due_on)}` : fees.known ? "Every fee recorded here is paid" : "Ask the college office" },
    { key: "deadline", label: "Next deadline", empty: !next, href: link(next ? `/assignments/${next.id}` : "/assignments"), value: next ? moment.format(next.deadline) : "Nothing to hand in", detail: next ? `${next.title}, ${next.course}` : "New work shows here" },
    { key: "mark", label: "Latest mark", empty: !mark, href: link(mark && !mark.internal ? "/history" : "/marks"), value: mark ? mark.marks : "None published yet", detail: mark ? `${mark.course}, ${mark.name}` : "Your teachers publish these" },
    { key: "request", label: "Your last request", empty: !request, href: link(request?.href ?? "/requests"), value: request ? request.state.replace(/\. .*$/, "") : "None sent", detail: request ? `${request.title}, sent ${moment.format(request.at)}` : "Ask the office for a letter or other help" },
  ];
}
