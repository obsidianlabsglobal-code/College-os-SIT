import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { Field } from "../../field";
import { ActionForm } from "../../forms";
import { decideStaffJoinAction } from "../../actions/onboarding";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { staffRequests, staffRoleName } from "../../../lib/staff-join";
import { localeDateFormat } from "../../../lib/locale-format";
import { pendingSubjectChoices } from "../../../lib/class-subjects";
import Link from "next/link";

export const metadata = { title: "Staff approvals" };

export default async function StaffApprovals({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "admin") notFound();
  const [requests, subjects] = await Promise.all([staffRequests(current), pendingSubjectChoices(current)]);
  const pending = requests.filter(r => r.state === "pending");
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const line = (r: (typeof requests)[number]) => [staffRoleName[r.role], r.name, r.designation, r.department, r.sections.length ? `teaches ${r.sections.join(", ")}` : null,
    r.mentor ? `mentor of ${r.mentor}` : null, r.email, r.phone].filter(Boolean).join(" · ");
  return <Chrome user={user} current={current} section="/approvals/staff">
    <PageHeader title="Staff approvals" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context="Faculty, HOD, principal and office staff who asked to join through a join link. Approve only people you know hold that role; approval gives them that access." />
    <section className="panel stack" aria-labelledby="pending-title">
      <h2 id="pending-title">Waiting for a decision ({pending.length})</h2>
      {pending.filter(r => r.role !== "faculty" || !r.sections.length).map(r => <div key={r.id} className="row spread"><span>{line(r)}</span>
        <ActionForm action={decideStaffJoinAction} context={current} label={`Approve ${r.name}`} secondary confirmationTitle={`Approve ${r.name}?`} confirmationLabel="Approve"
          confirmation={`${r.name} gets the ${staffRoleName[r.role]} role straight away. Approve only if you know they hold it.`}>
          <input type="hidden" name="decision" value="approved" /><input type="hidden" name="request" value={r.id} /></ActionForm></div>)}
      {pending.length ? <ActionForm action={decideStaffJoinAction} context={current} label="Approve selected"
        confirmation="Approve the selected people with the roles shown? They get that access straight away." confirmationTitle="Approve staff access" confirmationLabel="Approve">
        <input type="hidden" name="decision" value="approved" />
        <fieldset><legend>Select people</legend>{pending.map(r => <label key={r.id}><input type="checkbox" name="request" value={r.id} /> {line(r)}</label>)}</fieldset>
        {pending.some(r => r.role === "faculty" && r.sections.length > 0) && (subjects.length
          ? <fieldset className="pick-chips"><legend>Subjects they teach (optional)</legend>
            {subjects.map(s => <label key={s.id}><input type="checkbox" name="subject" value={s.id} /> {s.subject} · {s.section}</label>)}
            <p className="meta">Each selected teacher gets the ticked subjects of the classes they asked for. Leave all unticked to assign subjects later on <Link href={`/subjects?${workspaceQuery(current)}`}>Class subjects</Link>.</p>
          </fieldset>
          : <p className="meta">The classes these teachers asked for have no subjects yet. Approve them, then assign subjects on <Link href={`/subjects?${workspaceQuery(current)}`}>Class subjects</Link>.</p>)}
      </ActionForm> : <p className="empty-state">No requests are waiting.</p>}
      {pending.length > 0 && <details><summary>Reject selected with a reason</summary>
        <ActionForm action={decideStaffJoinAction} context={current} label="Reject selected">
          <input type="hidden" name="decision" value="rejected" />
          <fieldset><legend>Select people</legend>{pending.map(r => <label key={r.id}><input type="checkbox" name="request" value={r.id} /> {staffRoleName[r.role]} · {r.name} · {r.email}</label>)}</fieldset>
          <Field label="Reason they will see" name="reason" missing="Give a reason they will see." required maxLength={300} />
        </ActionForm></details>}
    </section>
    {requests.some(r => r.state !== "pending") && <section className="panel stack" aria-labelledby="decided-title">
      <h2 id="decided-title">Decided in the last 30 days</h2>
      <ul className="items">{requests.filter(r => r.state !== "pending").map(r => <li key={r.id}>{line(r)} · {r.state === "approved" ? "Approved" : `Rejected: ${r.reason}`} · asked {when.format(r.created_at)}</li>)}</ul>
    </section>}
  </Chrome>;
}
