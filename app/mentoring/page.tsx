import { MentorDiscovery } from "./discovery";
import { MentorAttendance } from "../attendance/mentor-attendance";
import { MentorshipRequests } from "./requests";
import { ResumeReviewQueue } from "../careers/career-records";
import { notFound } from "next/navigation";
import Link from "next/link";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { courseAction } from "../actions/courses";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { mentorOptions, mentorships } from "../../lib/mentoring";
import { sharedReflections } from "../../lib/learning";
import { menteeBusDelays } from "../../lib/bus-delay";
import { viewerLocale, localeDateFormat } from "../../lib/locale-format";
import { internalScore, isLow, menteeMarks } from "../../lib/internal-marks";
import { mentorInsights } from "../../lib/attendance-insights";
import { EvidenceCard } from "../experience/campus3-charts";

export const metadata = { title: "Mentoring" };

export default async function Mentoring({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["student", "faculty", "admin"].includes(current.role)) notFound();
  const [pairs, options] = await Promise.all([mentorships(current), mentorOptions(current)]);
  const [reflections, delays] = await Promise.all([Promise.all(pairs.map(p => sharedReflections(current, p.student_id))),
    Promise.all(pairs.map(p => menteeBusDelays(current, p.student_id)))]);
  // Row 87: evidence per mentee from the mentor's own reads (published marks of their mentees; attendance of the sections they mentor).
  const [marks, insight] = current.role === "faculty" && pairs.length ? await Promise.all([menteeMarks(current), mentorInsights(current)]) : [[], []];
  const evidence = (student: string) => {
    const courses = marks.find(m => m.student_id === student)?.courses ?? [];
    const subjects = courses.flatMap(c => { const s = internalScore(c.items.filter(i => i.entered));
      return s.counted && s.max ? [{ key: c.offering_id, course: c.course, scored: s.scored, max: s.max, low: isLow(s.scored, s.max) }] : []; });
    return { subjects, weeks: insight.find(i => i.student === student)?.trend ?? null };
  };
  const day = new Intl.DateTimeFormat(viewerLocale(), { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  const clock = localeDateFormat({ timeStyle: "short", timeZone: "Asia/Kolkata" });
  const query = workspaceQuery(current);
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  return <Chrome user={user} current={current} section="/mentoring">
    <PageHeader title="Mentoring" parent={{ href: `/?${query}`, label: "Today" }}
      context={current.role === "admin" ? "Assign each student one current faculty mentor. Earlier pairings and their notes are kept."
        : current.role === "faculty" ? "Your current mentees. Goals and follow-ups you record are visible to the student."
        : "Your mentor’s goals and follow-ups. Mark a goal agreed once you have discussed it."} />
    <MentorAttendance current={current} />
    {current.role !== "admin" && <nav className="row" aria-label="Mentoring records">
      {current.role === "faculty" && <Link className="button secondary" href={`/mentoring/diary?${query}`}>Proctor diary</Link>}
      <Link className="button secondary" href={`/mentoring/ptm?${query}`}>Parent–teacher meetings</Link>
      <Link className="button secondary" href={`/cases/anti-ragging?${query}`}>Anti-ragging</Link>
    </nav>}
    {current.role === "faculty" && pairs.length > 0 && <p><Link className="button secondary" href={`/marks?${query}`}>Mentees’ internal marks</Link></p>}
    <MentorDiscovery current={current} selected={params.mentorPage} />
    <MentorshipRequests current={current} />
    <ResumeReviewQueue actor={current} />
    {options && <section className="panel stack" aria-labelledby="assign-title">
      <h2 id="assign-title">Assign a mentor to a whole class</h2>
      <ActionForm action={courseAction} context={current} operation="mentor-assign-class" label="Assign mentor to class">
        <label>Class<select name="section" required defaultValue=""><option value="" disabled>Choose a class</option>
          {options.sections.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Faculty mentor<select name="mentor" required defaultValue=""><option value="" disabled>Choose a faculty member</option>
          {options.faculty.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label><input type="checkbox" name="replace" /> Also replace students who already have a mentor</label>
        <p className="meta">Every approved student of the class gets this mentor. Earlier pairings and their notes are kept.</p>
      </ActionForm>
      <h3>Or one student</h3>
      <ActionForm action={courseAction} context={current} operation="mentor-assign" label="Assign mentor">
        <label>Student<select name="student" required defaultValue=""><option value="" disabled>Choose a student</option>
          {options.students.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Faculty mentor<select name="mentor" required defaultValue=""><option value="" disabled>Choose a faculty member</option>
          {options.faculty.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      </ActionForm>
      <h3>Current pairings</h3>
      {options.pairs.length ? <ul className="items">{options.pairs.map(p => <li key={p.id}>{p.student} · mentored by {p.mentor}</li>)}</ul> : <p className="empty-state">No mentors assigned yet.</p>}
    </section>}
    {current.role !== "admin" && (pairs.length ? pairs.map((pair, n) => <section key={pair.id} className="panel stack" aria-label={current.role === "faculty" ? pair.student : "Your mentor"}>
      <div className="row spread"><h2>{current.role === "faculty" ? pair.student : `Mentor: ${pair.mentor}`}</h2>
        <Link className="table-action" href={`/mentoring/record/${current.role === "faculty" ? pair.student_id : "me"}?${query}`}>{current.role === "faculty" ? "Open the record" : "Open my record"}</Link></div>
      <p className="meta">Since {when.format(pair.started_at)}</p>
      {current.role === "faculty" && <EvidenceCard name={pair.student} {...evidence(pair.student_id)} />}
      {pair.records.length ? <ul className="items">{pair.records.map(record => <li key={record.id}>
        <div className="row spread"><strong>{record.kind === "goal" ? "Goal" : "Follow-up"}</strong>
          {record.kind === "goal" && <span className={record.agreed_at ? "tag" : "tag tag-attention"}>{record.agreed_at ? `Agreed ${when.format(record.agreed_at)}` : "Not yet agreed"}</span>}</div>
        <p>{record.body}</p>
        <p className="meta">{when.format(record.created_at)}</p>
        {current.role === "student" && record.kind === "goal" && !record.agreed_at && <ActionForm action={courseAction} context={current} operation="goal-agree" label="Mark goal agreed" secondary>
          <input type="hidden" name="record" value={record.id} /></ActionForm>}
      </li>)}</ul> : <p className="empty-state">No goals or follow-ups yet.</p>}
      {current.role === "faculty" && reflections[n].length > 0 && <><h3>Reflections {pair.student} shared with you</h3>
        <ul className="items">{reflections[n].map(r => <li key={r.id}><p className="prose-text">{r.body}</p><p className="meta">{when.format(r.created_at)}</p></li>)}</ul></>}
      {current.role === "faculty" && delays[n].length > 0 && <><h3>Bus delays in the last two weeks</h3>
        <p className="meta">{pair.student} boarded a college bus that reported a delay on these days. Context only: attendance marks are unchanged.</p>
        <ul className="items">{delays[n].map(d => <li key={d.day}>{day.format(new Date(`${d.day}T00:00:00+05:30`))} · delay reported {clock.format(d.reported_at)}</li>)}</ul></>}
      {current.role === "faculty" && <ActionForm action={courseAction} context={current} operation="mentor-record" label="Save note">
        <input type="hidden" name="assignment" value={pair.id} />
        <label>Type<select name="kind" defaultValue="goal"><option value="goal">Goal</option><option value="followup">Follow-up</option></select></label>
        <label>Note<textarea name="body" required maxLength={1000} /></label>
      </ActionForm>}
    </section>) : <p className="panel">{current.role === "faculty" ? "No students are assigned to you for mentoring yet. The college office assigns mentees; they appear here with their attendance and goals." : "No mentor is assigned to you yet. The college office assigns one; you can still ask a teacher listed under Find a mentor."}</p>)}
  </Chrome>;
}
