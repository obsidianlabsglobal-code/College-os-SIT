import Link from "next/link";
import { ActionForm } from "../forms";
import { degreeRecordAction } from "../actions/degree-records";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { activityCategories, internshipCategories, kindNames, myRecords, pointsOverview, reviewQueue, type Entry } from "../../lib/degree-records";
import { SegmentedBar } from "../experience/segmented-bar";
import { BandBar } from "../experience/charts";
import { viewerLocale } from "../../lib/locale-format";

const states: Record<string, { label: string; tone?: string }> = {
  submitted: { label: "Waiting to be checked", tone: "tag tag-attention" }, approved: { label: "Approved", tone: "tag" },
  returned: { label: "Sent back", tone: "tag tag-attention" },
};
const proofAccept = ".pdf,.jpg,.jpeg,.png,.doc,.docx";
const dates = (e: Pick<Entry, "started_on" | "ended_on">) => {
  const f = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString(viewerLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return e.ended_on && e.ended_on !== e.started_on ? `${f(e.started_on)} to ${f(e.ended_on)}` : f(e.started_on);
};

function EntryLine({ e, query }: { e: Entry; query: string }) {
  return <>
    <div className="row spread"><strong>{e.title}</strong><span className={states[e.state]?.tone ?? "tag"}>{states[e.state]?.label ?? e.state}</span></div>
    <p className="meta">{e.kind === "activity" ? e.category : kindNames[e.kind]}{e.organisation ? ` · ${e.organisation}` : ""}{e.guide ? ` · guide ${e.guide}` : ""}
      {" · "}{dates(e)}{e.hours ? ` · ${e.hours} hours` : ""}
      {e.kind === "activity" ? ` · ${e.state === "approved" ? `${e.points_awarded} points approved` : `${e.points_claimed} points claimed`}` : ""}</p>
    {e.details && <p className="meta">{e.details}</p>}
    {e.proof_filename && <p className="meta"><a href={`/degree-records/${e.id}?${query}`} download>Proof: {e.proof_filename}</a></p>}
    {e.decision_note && <p className="meta">{e.state === "returned" ? "To fix: " : "Note: "}{e.decision_note}{e.decided_by ? ` (${e.decided_by})` : ""}</p>}
  </>;
}

/** Activity points or internships and projects: the student's own record, or the checking queue and class overview for staff. */
export async function DegreeRecords({ current, group }: { current: Scope; group: "activity" | "internship" }) {
  const query = workspaceQuery(current);
  if (current.role === "student") {
    const mine = await myRecords(current, group);
    if (!mine) return null;
    const approved = mine.entries.filter(e => e.state === "approved");
    const awarded = approved.reduce((n, e) => n + (e.points_awarded ?? 0), 0);
    const waiting = mine.entries.filter(e => e.state === "submitted").reduce((n, e) => n + (e.points_claimed ?? 0), 0);
    return <>
      {group === "activity" ? <section className="panel stack" aria-labelledby="points-progress">
        <h2 id="points-progress">{awarded >= mine.target ? `Done: ${awarded} of ${mine.target} points` : `${awarded} of ${mine.target} points approved`}</h2>
        <SegmentedBar label="Your activity points" total={Math.max(mine.target, awarded + waiting)} rest="still needed"
          parts={[{ label: "approved", value: awarded, tone: 1 }, { label: "waiting to be checked", value: waiting, tone: 2 }]} />
        <p className="meta">VTU needs these points before your 8th-semester grade card and degree are released. Your teacher or class mentor checks each one.</p>
        <ActionForm action={degreeRecordAction} context={current} operation="target" label="Save my target" secondary>
          <label>I joined<select name="target" defaultValue={String(mine.target)}>
            <option value="100">In the 1st year (100 points)</option><option value="75">Through lateral entry (75 points)</option>
            <option value="50">By transfer into the 5th semester (50 points)</option></select></label>
        </ActionForm>
      </section> : <section className="panel stack" aria-labelledby="internship-progress">
        <h2 id="internship-progress">{approved.length ? `${approved.length} approved ${approved.length === 1 ? "record" : "records"}` : "No approved record yet"}</h2>
        <p className="meta">VTU&rsquo;s 2022 scheme counts the internship, the mini project and the final-year project as credits you must pass. Keep each one here with its certificate or report, so your teacher can check it.</p>
      </section>}

      <section className="panel stack" aria-labelledby="add-record">
        <h2 id="add-record">{group === "activity" ? "Add an activity" : "Add an internship or project"}</h2>
        <ActionForm action={degreeRecordAction} context={current} operation="add" label="Send for checking">
          {group === "activity" ? <input type="hidden" name="kind" value="activity" /> : <label>What is it<select name="kind" required defaultValue="internship">
            <option value="internship">Internship</option><option value="mini_project">Mini project</option><option value="project">Final-year project</option></select></label>}
          <label>{group === "activity" ? "Type of activity" : "Kind"}<select name="category" required defaultValue="">
            <option value="" disabled>Choose</option>{(group === "activity" ? activityCategories : internshipCategories).map(c => <option key={c}>{c}</option>)}</select></label>
          <label>{group === "activity" ? "What you did" : "Title"}<input name="title" required maxLength={160} /></label>
          <label>{group === "activity" ? "Organised by (optional)" : "Company or organisation"}<input name="organisation" maxLength={160} /></label>
          {group === "internship" && <label>Guide or mentor (optional)<input name="guide" maxLength={120} /></label>}
          <label>Start date<input type="date" name="started_on" required /></label>
          <label>End date (optional)<input type="date" name="ended_on" /></label>
          <label>Hours (optional)<input type="number" name="hours" min={1} max={2000} inputMode="numeric" /></label>
          {group === "activity" && <label>Points you are claiming<input type="number" name="points" min={1} max={100} required inputMode="numeric" /></label>}
          <label>Details (optional)<textarea name="details" maxLength={2000} rows={3} /></label>
          <label>{group === "activity" ? "Certificate or photo" : "Certificate, offer letter or report (optional)"} (PDF, JPG, PNG or Word, up to 4 MB)
            <input type="file" name="proof" accept={proofAccept} required={group === "activity"} /></label>
        </ActionForm>
      </section>

      <section className="panel stack" aria-labelledby="my-records">
        <h2 id="my-records">Your records</h2>
        {mine.entries.length ? <ul className="items">{mine.entries.map(e => <li key={e.id} id={`record-${e.id}`}><EntryLine e={e} query={query} />
          {(e.state === "submitted" || e.state === "returned") && <ActionForm action={degreeRecordAction} context={current} operation="withdraw" label="Take back" secondary>
            <input type="hidden" name="id" value={e.id} /></ActionForm>}
        </li>)}</ul> : <p className="empty-state">Nothing added yet.</p>}
      </section>
    </>;
  }

  const [queue, overview] = await Promise.all([reviewQueue(current, group), pointsOverview(current)]);
  if (!queue) return <p className="panel">This page is for students and the staff who check their records.</p>;
  const waiting = queue.filter(e => e.state === "submitted"), decided = queue.filter(e => e.state !== "submitted");
  const bands = group === "activity" ? [
    { label: "reached their target", count: overview.filter(s => s.awarded >= s.target).length, tone: "ok" as const },
    { label: "halfway or more", count: overview.filter(s => s.awarded < s.target && s.awarded >= s.target / 2).length, tone: "warn" as const },
    { label: "under halfway", count: overview.filter(s => s.awarded < s.target / 2).length, tone: "low" as const },
  ] : [
    { label: "with an approved internship", count: overview.filter(s => s.internships > 0).length, tone: "ok" as const },
    { label: "with only a project", count: overview.filter(s => !s.internships && s.projects > 0).length, tone: "warn" as const },
    { label: "with nothing approved yet", count: overview.filter(s => !s.internships && !s.projects).length, tone: "low" as const },
  ];
  return <>
    <section className="panel stack" aria-labelledby="to-check">
      <h2 id="to-check">{waiting.length ? `${waiting.length} waiting for you to check` : "Nothing waiting for you to check"}</h2>
      {waiting.length > 0 && <ul className="items">{waiting.map(e => <li key={e.id} id={`record-${e.id}`}>
        <p><strong>{e.student_name}</strong><span className="meta"> · {e.section ?? "no class"}</span></p>
        <EntryLine e={e} query={query} />
        <ActionForm action={degreeRecordAction} context={current} operation="decide" label="Save decision">
          <input type="hidden" name="id" value={e.id} />
          <label>Decision<select name="decision" required defaultValue="approve"><option value="approve">Approve</option><option value="return">Send back to fix</option></select></label>
          {e.kind === "activity" && <label>Points to award<input type="number" name="points" min={0} max={100} defaultValue={e.points_claimed ?? undefined} inputMode="numeric" /></label>}
          <label>Note to the student (needed when sending back)<input name="note" maxLength={500} /></label>
        </ActionForm>
      </li>)}</ul>}
    </section>
    <section className="panel stack" aria-labelledby="class-overview">
      <h2 id="class-overview">{group === "activity" ? "Students' activity points" : "Students' internships and projects"}</h2>
      {overview.length ? <>
        <BandBar title="Students by progress" unit="students" bands={bands} />
        <div className="table-scroll" role="region" aria-label="Students" tabIndex={0}><table>
          <thead><tr><th scope="col">Student</th><th scope="col">Class</th>{group === "activity" ? <><th scope="col">Points approved</th><th scope="col">Target</th></>
            : <><th scope="col">Internships</th><th scope="col">Projects</th></>}<th scope="col">Waiting</th></tr></thead>
          <tbody>{overview.map(s => <tr key={s.student}><th scope="row">{current.role === "hod" || current.role === "principal" ? <Link className="table-action" href={`/mentoring/record/${s.student}?${query}`}>{s.name}</Link> : s.name}</th><td>{s.section ?? "—"}</td>
            {group === "activity" ? <><td>{s.awarded}</td><td>{s.target}</td></> : <><td>{s.internships}</td><td>{s.projects}</td></>}<td>{s.waiting}</td></tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No students yet in the classes you teach or look after.</p>}
    </section>
    {decided.length > 0 && <section className="panel stack" aria-labelledby="recent-decisions">
      <h2 id="recent-decisions">Decided in the last 30 days</h2>
      <ul className="items">{decided.map(e => <li key={e.id}><p><strong>{e.student_name}</strong><span className="meta"> · {e.section ?? "no class"}</span></p><EntryLine e={e} query={query} /></li>)}</ul>
    </section>}
  </>;
}
