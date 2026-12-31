import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { recordPeople } from "../../../lib/student-record-page";

export const metadata = { title: "One-page student record" };

/** A student goes to their own page. A mentor, a department head and the principal pick one of the students whose page they may open. */
export default async function RecordList({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role), query = workspaceQuery(current);
  if (current.role === "student") redirect(`/mentoring/record/me?${query}`);
  if (!["faculty", "hod", "principal"].includes(current.role)) notFound();
  const q = (params.q ?? "").trim().slice(0, 80), { rows, more } = await recordPeople(current, q);
  const whose = { faculty: "the students you mentor", hod: "the students of your department", principal: "the students of the college" }[current.role as string];
  return <Chrome user={user} current={current} section="/mentoring/record">
    <PageHeader title="Student record" context={`One page for each student, ready to print. Here are ${whose}.`} />
    <section className="panel stack" aria-labelledby="people-title">
      <h2 id="people-title">Choose a student</h2>
      {(rows.length > 8 || q) && <form method="get" className="row"><input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
        <label>{current.role === "principal" ? "Name" : "Name or USN"}<input type="search" name="q" maxLength={80} defaultValue={q} /></label><button className="button">Find</button></form>}
      {rows.length ? <ul className="items" aria-label="Students">{rows.map(s => <li key={s.id}>
        <Link className="table-action" href={`/mentoring/record/${encodeURIComponent(s.id)}?${query}`}>{s.name}</Link><span className="meta">{[s.usn, s.classes].filter(Boolean).map(t => ` · ${t}`).join("")}</span></li>)}</ul>
        : q ? <p className="empty-state">No student matches “{q}”.</p>
        : <p className="empty-state">{current.role === "faculty" ? "You mentor nobody yet. The college office gives you mentees or makes you a class mentor, and they appear here." : "No students yet. They appear here once they are approved into a class."}</p>}
      {more && <p className="meta">These are the first {rows.length}. Type a name to find another.</p>}
    </section>
  </Chrome>;
}
