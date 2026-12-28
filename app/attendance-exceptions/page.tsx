import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { exceptionAction } from "../actions/attendance-exceptions";
import { recordOpened } from "../../lib/record-access";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { attendanceExceptions, exceptionKinds } from "../../lib/attendance-exceptions";
import { localeDateFormat } from "../../lib/locale-format";

const day = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });
const shown = (iso: string) => day.format(new Date(`${iso}T00:00:00+05:30`));
const stateLabel = { requested: "Awaiting the HOD", approved: "Approved", declined: "Declined" } as const;

export const metadata = { title: "Attendance exceptions" };

// SA-006 / SA-007: students ask for an attendance exception; an HOD of a department they study in decides.
export default async function AttendanceExceptions({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "student" && current.role !== "hod") notFound();
  const rows = await attendanceExceptions(current);
  await recordOpened(current, "attendance", rows.map(r => r.student_id));
  const student = current.role === "student";
  const query = workspaceQuery(current);
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date());
  return <Chrome user={user} current={current}>
    <PageHeader title="Attendance exceptions" parent={{ href: student ? `/timetable?${query}#attendance` : `/?${query}`, label: student ? "My attendance" : "Department" }}
      context={student ? "Ask for medical leave or official college duty to be excused. If the HOD approves, absences on those days do not count against your eligibility. Your recorded marks do not change."
        : "Students on your department's courses ask for days to be excused. Approving means absences on those days do not count against eligibility. Recorded marks do not change."} />

    {student && <section className="panel stack" aria-labelledby="ask-title">
      <h2 id="ask-title">Ask for an exception</h2>
      <ActionForm action={exceptionAction} context={current} operation="request" once label="Send to the HOD">
        <label>Reason type<select name="kind" required defaultValue="medical">{Object.entries(exceptionKinds).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label>First day<input name="from" type="date" required defaultValue={today} /></label>
        <label>Last day<input name="to" type="date" required defaultValue={today} /></label>
        <label>What happened (the HOD reads this)<textarea name="reason" required maxLength={500} /></label>
      </ActionForm>
      <p className="meta">Dates from the last 60 days or the next 30, at most 31 days. Keep any certificate; the HOD may ask for it.</p>
    </section>}

    <section className="panel stack" aria-labelledby="list-title">
      <h2 id="list-title">{student ? "Your requests" : "Requests from students"}</h2>
      {rows.length ? <ul className="items">{rows.map(r => <li key={r.id} id={`exception-${r.id}`} className="stack">
        <div className="row spread"><h3>{student ? exceptionKinds[r.kind] : `${r.student} · ${exceptionKinds[r.kind]}`}</h3>
          <span className={r.state === "requested" ? "tag tag-attention" : "tag"}>{stateLabel[r.state]}</span></div>
        <p className="meta">{r.starts_on === r.ends_on ? shown(r.starts_on) : `${shown(r.starts_on)} to ${shown(r.ends_on)}`}</p>
        <p>{r.reason}</p>
        {r.decision_reason && <p className="meta">{r.decided_by}: {r.decision_reason}</p>}
        {!student && r.state === "requested" && <ActionForm action={exceptionAction} context={current} operation="decide" label={`Record decision for ${r.student}`}>
          <input type="hidden" name="exception" value={r.id} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
            <option value="approve">Approve: excuse these days</option><option value="decline">Decline</option></select></label>
          <label>Reason the student will see<input name="reason" required maxLength={500} /></label>
        </ActionForm>}
      </li>)}</ul> : <p>{student ? "No requests yet." : "No requests waiting."}</p>}
      {student && <Link href={`/timetable?${query}#attendance`}>Back to my attendance</Link>}
    </section>
  </Chrome>;
}
