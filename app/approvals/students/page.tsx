import { Framed, PageFrame } from "../../skeleton";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { decideJoinAction } from "../../actions/onboarding";
import { account, scope, workspaceQuery, type Scope } from "../../../lib/scope";
import { DECIDED_SHOWN, sectionRequests, studentApproverRoles } from "../../../lib/student-admission";
import { viewerLocale } from "../../../lib/locale-format";

export const metadata = { title: "Student approvals" };

export default async function StudentApprovals({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!studentApproverRoles.includes(current.role)) notFound();
  return <Chrome user={user} current={current} section="/approvals/students">
    <PageHeader title="Student approvals" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context={current.role === "faculty" ? "Students who asked to join the sections you teach or mentor. Check each name and USN against your class list before approving."
        : current.role === "hod" ? "Students who asked to join the sections of your department. Check each name and USN against the class list before approving."
        : "Every student who asked to join the college. Check each name and USN against the class list before approving."} />
    <Framed fallback={<PageFrame label="Loading students who asked to join" shape="table" />}><Shown current={current} /></Framed>
  </Chrome>;
}

async function Shown({ current }: { current: Scope }) {
  const requests = await sectionRequests(current);
  const pending = requests.filter(r => r.state === "pending");
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const earlier = (r: (typeof requests)[number]) => r.left_on && `${r.removed ? "Removed by the office" : "Left earlier"} on ${when.format(r.left_on)}`;
  return <>
    <section className="panel stack" aria-labelledby="pending-title">
      <h2 id="pending-title">Waiting for a decision ({pending.length})</h2>
      {pending.length > 1 && [...new Set(pending.map(r => r.section))].map(section => {
        const group = pending.filter(r => r.section === section), back = group.filter(r => r.left_on).length;
        return <ActionForm key={section} action={decideJoinAction} context={current} label={`Approve all ${group.length} in ${section}`} secondary
          confirmation={`Approve all ${group.length} waiting students of ${section}? Check the list below against your class list first.${back ? ` ${back} of them left or ${back === 1 ? "was" : "were"} removed before.` : ""}`}
          confirmationTitle="Approve the whole list" confirmationLabel={`Approve ${group.length}`}>
          <input type="hidden" name="decision" value="approved" />
          {group.map(r => <input key={r.id} type="hidden" name="request" value={r.id} />)}
        </ActionForm>;
      })}
      {pending.length ? <ActionForm action={decideJoinAction} context={current} label="Approve selected">
        <input type="hidden" name="decision" value="approved" />
        <fieldset><legend>Select students</legend>{pending.map(r => <label key={r.id}><input type="checkbox" name="request" value={r.id} />
          {r.name}{r.typed_name !== r.name && ` (typed as ${r.typed_name})`} · {r.usn} · {r.section} · semester {r.semester} · {r.email}{r.left_on && <> · <strong>{earlier(r)}</strong></>}</label>)}</fieldset>
      </ActionForm> : <p className="empty-state">No requests are waiting.</p>}
      {pending.length > 0 && <details><summary>Reject selected with a reason</summary>
        <ActionForm action={decideJoinAction} context={current} label="Reject selected">
          <input type="hidden" name="decision" value="rejected" />
          <fieldset><legend>Select students</legend>{pending.map(r => <label key={r.id}><input type="checkbox" name="request" value={r.id} /> {r.name} · {r.usn}</label>)}</fieldset>
          <label>Reason the student will see<input name="reason" required maxLength={300} /></label>
        </ActionForm></details>}
    </section>
    {requests.some(r => r.state !== "pending") && <section className="panel stack" aria-labelledby="decided-title">
      <h2 id="decided-title">Decided in the last 30 days</h2>
      {requests.length - pending.length >= DECIDED_SHOWN && <p className="meta">The newest {DECIDED_SHOWN} are listed.</p>}
      <ul className="items">{requests.filter(r => r.state !== "pending").map(r => <li key={r.id}>{r.name} · {r.usn} · {r.section} · {r.state === "approved" ? "Approved" : `Rejected: ${r.reason}`} · asked {when.format(r.created_at)}</li>)}</ul>
    </section>}
  </>;
}
