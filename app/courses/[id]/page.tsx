import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { assignments, offerings, studentAssignmentSummaries } from "../../../lib/assignments";
import { workflow } from "../../actions/workflow";
import { dueGroup, dueIn } from "../../../lib/todo";
import styles from "./course.module.css";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { assignmentProgress } from "../../../lib/faculty";
import { isBelow } from "../../../lib/attendance-insights";
import { attendanceShare } from "../../../lib/attendance-math";
import { assignmentStatus, href } from "../../faculty/format";
import { ProgressLine } from "../../faculty/progress-line";
import { ActionForm } from "../../forms";
import { courseAction } from "../../actions/courses";
import { coursePlan, courseResources, deliverySessions } from "../../../lib/course-delivery";
import { projectTeams, unteamedStudents } from "../../../lib/teams";
import { planningAction } from "../../actions/planning";
import { learningAction } from "../../actions/learning";
import { savedResources } from "../../../lib/learning";
import { courseQuizzes } from "../../../lib/quizzes";
import { classRoster } from "../../../lib/class-roster";
import { classBatches } from "../../../lib/lab-batches";
import { timetableAction } from "../../timetable/actions";
import { quizAction } from "../../actions/quizzes";
import { QuizBuilder } from "./quiz-builder";
import { viewerLocale, localeDateFormat } from "../../../lib/locale-format";
import { documentAccept, documentHint } from "../../../lib/files";
import { PrerequisiteLadder, TopicCards } from "../../experience/learning-charts";
import { prerequisiteLadders } from "../../../lib/learning-visuals";
import { courseOutcomeMap } from "../../../lib/campus-extra";
import { TopicMap } from "../../experience/campus-extra-charts";

// cache(): the title and the page share one read of the course, with the same access check.
const open = cache(async (id: string, institution?: string, role?: string) => {
  if (!z.uuid().safeParse(id).success) notFound();
  const actor = await scope(institution, role), [course] = await offerings(actor, id);
  return course ? { actor, course } : notFound();
});
type Address = { params: Promise<{id: string}>; searchParams: Promise<{institution?: string; role?: string}> };
export async function generateMetadata({ params, searchParams }: Address) {
  const [{ id }, { institution, role }] = await Promise.all([params, searchParams]);
  return { title: (await open(id, institution, role).catch(() => null))?.course.course ?? "Course" };
}

export default async function CourseWorkspace({params, searchParams}: {
  params: Promise<{id: string}>;
  searchParams: Promise<{institution?: string; role?: string}>;
}) {
  const [{id}, selection, user] = await Promise.all([params, searchParams, account()]);
  const { actor, course } = await open(id, selection.institution, selection.role);
  const [work, progress, materials, plan, sessions, mine] = await Promise.all([
    assignments(actor, undefined, id),
    actor.role === "faculty" ? assignmentProgress(actor, { offering: id, limit: 200 }) : null,
    courseResources(actor, id), coursePlan(actor, id), deliverySessions(actor, id), studentAssignmentSummaries(actor),
  ]);
  const myWork = new Map(mine.map(row => [row.id, row]));
  const now = new Date();
  const projects = await projectTeams(actor, id);
  const saved = await savedResources(actor, materials.map(m => m.id));
  const available = await unteamedStudents(actor, id);
  const [quizzes, roster, split, [ladder], outcomes] = await Promise.all([courseQuizzes(actor, id), classRoster(actor, id), classBatches(actor, id), prerequisiteLadders(actor, id),
    courseOutcomeMap(actor, id)]);
  const rate = (m: { present: number; recorded: number }) => attendanceShare(m.present, m.recorded);
  const below = (m: { present: number; recorded: number }) => roster?.target != null && isBelow(m.present, m.recorded, roster.target);
  const members = roster ? [...roster.members].sort((a, b) => Number(below(b)) - Number(below(a)) || a.name.localeCompare(b.name)) : [];
  const day = new Intl.DateTimeFormat(viewerLocale(), { timeZone: course.timezone, dateStyle: "medium" });
  const batchName = (student: string) => split?.batches.find(b => b.id === split.placed[student])?.name ?? "No batch";
  // FC-003: a teacher moves a student between the section's lab batches; the office creates the batches.
  const placeForm = (m: { id: string; name: string }) => split && split.batches.length > 0 && <ActionForm action={timetableAction} context={actor} operation="batch-place" label={`Save batch for ${m.name}`} secondary>
    <input type="hidden" name="section" value={split.section} /><input type="hidden" name="student" value={m.id} />
    <label>Lab batch<select name="batch" defaultValue={split.placed[m.id] ?? "none"}><option value="none">No batch</option>
      {split.batches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
  </ActionForm>;
  const reviewLabel = { pending: "Awaiting review", accepted: "Accepted", changes_requested: "Changes requested" } as Record<string, string>;
  const teacher = actor.role === "faculty";
  const planState = { none: "No plan yet", draft: "Draft", submitted: "Awaiting department approval", approved: "Approved", returned: "Returned for changes" };
  const topicOf = new Map(plan?.items.map(item => [item.id, `${item.sequence}. ${item.topic}`]));
  const stats = new Map(progress?.rows.map(row => [row.id, row]));
  const query = workspaceQuery(actor);
  const date = localeDateFormat({timeZone:course.timezone, dateStyle:"medium", timeStyle:"short"});
  return <Chrome user={user} current={actor} title="Courses">
    <PageHeader title={course.course} context={`${course.section} · ${course.term} · ${course.scheme}`}
      parent={{href:`/overview?${query}#${teacher ? "my-courses" : "student-courses"}`,label:"My courses"}} />
    {/* Google Classroom splits a class into Stream, Classwork and People; here one page keeps every section and this bar jumps to each. */}
    <nav className={styles.sections} aria-label="Course sections">
      <a href="#classwork">Classwork <span>{work.length}</span></a>
      {roster && <a href="#class-title">People <span>{roster.members.length}</span></a>}
      <a href="#materials-title">Materials <span>{materials.length}</span></a>
      {(teacher || quizzes.length > 0) && <a href="#quizzes-title">Quizzes <span>{quizzes.length}</span></a>}
      {plan && (teacher || plan.state === "approved") && <a href="#plan-title">Plan</a>}
      {(teacher || projects.teams.length > 0) && <a href="#teams-title">{teacher ? "Teams" : "My team"}</a>}
      {teacher && <a href="#delivery-title">Delivery log</a>}
    </nav>
    <p className="row"><Link className="button secondary" href={`/courses/${id}/discussion?${query}`}>Course discussion</Link>
      {(teacher || actor.role === "student") && <Link className="button secondary" href={`/marks?${query}${teacher ? `&offering=${id}` : ""}`}>Internal marks</Link>}
      {(teacher || actor.role === "student") && <Link className="button secondary" href={`/marks/lab?${query}${teacher ? `&offering=${id}` : ""}`}>Lab record</Link>}
      {(teacher || actor.role === "hod") && <Link className="button secondary" href={`/courses/${id}/file?${query}`}>Course file</Link>}</p>
    <section className="panel" id="classwork" tabIndex={-1} aria-labelledby="classwork-title">
      <div className="row spread"><h2 id="classwork-title">Course assignments</h2>
        {progress && <Link href={href("/grading", query, { status: "all", offering: id })}>Check work for this course</Link>}</div>
      {teacher && <details className={styles.compose}><summary>New assignment</summary>
        <ActionForm action={workflow} context={actor} operation="create" once label="Create draft">
          <input type="hidden" name="offering" value={id} />
          <label>Title<input name="title" required maxLength={160} /></label>
          <label>Instructions<textarea name="description" required maxLength={10000} /></label>
          <label>Deadline ({course.timezone})<input name="deadline" type="datetime-local" required /></label>
          <label>Maximum marks<input name="marks" type="number" min={1} max={10000} required /></label>
          <label>Rubric (optional)<textarea name="rubric" maxLength={8000} /></label>
          <label>Attachment (optional: {documentHint})<input name="file" type="file" accept={documentAccept} /></label>
          <p className="meta">Saved as a draft only you can see. Publish it from the next page when students should get it.</p>
        </ActionForm>
      </details>}
      {work.length ? <ul className="items">{work.map(item => <li key={item.id}>
        <div className="row"><Link href={`/assignments/${item.id}?${query}`}>{item.title}</Link>
          {actor.role !== "student" && <span className="tag">{item.published_at ? "Published" : "Draft"}</span>}
          {(() => {
            const row = myWork.get(item.id);
            if (!row) return null;
            const group = dueGroup(row, now);
            return <span className={group === "overdue" || group === "week" ? "tag tag-attention" : "tag"}>
              {group === "done" ? (row.result_published_at ? "Marked" : "Submitted") : group === "overdue" ? "Missing" : group === "before" ? "Before you joined" : dueIn(row.deadline, now, row.timezone)}</span>;
          })()}</div>
        <p className="meta">Due {date.format(item.deadline)}</p>
        {(() => {
          const row = stats.get(item.id);
          if (!row) return null;
          if (!row.published_at) return <p className="meta">{assignmentStatus(row).detail}</p>;
          return <ProgressLine row={row} query={query} />;
        })()}
      </li>)}</ul> : <p className="empty-state">No assignments are available for this course.</p>}
      {progress?.truncated && <p className="meta">Evaluation progress is shown for the first {progress.rows.length} assignments. Use the evaluation queue for the rest.</p>}
    </section>

    {roster && <section className="panel stack" aria-labelledby="class-title">
      <h2 id="class-title">Class list</h2>
      <p className="meta">{members.length} student{members.length === 1 ? "" : "s"} · {roster.activity.conducted} class{roster.activity.conducted === 1 ? "" : "es"} recorded · {roster.activity.upcoming} upcoming
        {roster.activity.unrecorded > 0 && <> · <strong>{roster.activity.unrecorded} ended without attendance</strong></>}{roster.activity.cancelled > 0 && ` · ${roster.activity.cancelled} cancelled`}.
        {roster.target != null ? ` Students below the ${roster.target}% planning target are listed first.` : " Attendance uses each class's latest record."}
        {split && split.batches.length > 0 && ` Lab batches belong to the section, so a move applies to every lab course of ${course.section}.`}</p>
      {members.length ? <>
        <ul className="items only-phone">{members.map(m => <li key={m.id} className="row spread">
          <span><strong>{m.name}</strong>{m.usn && <span className="meta"> · {m.usn}</span>}<br /><span className="meta">{m.recorded ? `${m.present} of ${m.recorded} · ${rate(m)}%` : "No recorded classes"}</span></span>
          {below(m) && <span className="tag tag-attention">Below target</span>}
          {split && split.batches.length > 0 && <details><summary>Lab batch · {batchName(m.id)}</summary>{placeForm(m)}</details>}
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Class list with attendance">
          <thead><tr><th scope="col">Student</th><th scope="col">USN</th><th scope="col">Attended</th><th scope="col">Rate</th><th scope="col">Last attended</th>{split && split.batches.length > 0 && <th scope="col">Lab batch</th>}</tr></thead>
          <tbody>{members.map(m => <tr key={m.id}><td>{m.name}{below(m) && <> <span className="tag tag-attention">Below target</span></>}</td><td>{m.usn ?? "—"}</td>
            <td>{m.present} of {m.recorded}</td><td>{rate(m) === null ? "—" : `${rate(m)}%`}</td><td>{m.last_present ? day.format(m.last_present) : "—"}</td>
            {split && split.batches.length > 0 && <td><details><summary>{batchName(m.id)}</summary>{placeForm(m)}</details></td>}</tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No students on this course yet.</p>}
    </section>}

    <section className="panel stack" aria-labelledby="materials-title">
      <h2 id="materials-title">Course materials</h2>
      <p className="meta">{teacher ? "Students on this course download the latest version. Earlier versions stay available to teachers." : "The latest version published by your teacher."}</p>
      {materials.length ? <ul className="items">{materials.map(item => <li key={item.id}>
        <div className="row spread"><a href={`/resources/${item.id}?${query}`} download>{item.title}</a><span className="tag">Version {item.version}</span></div>
        <p className="meta">{item.filename} · updated {date.format(item.uploaded_at)}{item.note && ` · ${item.note}`}</p>
        {actor.role === "student" && (saved.has(item.id) ? <p className="meta">Saved to My learning</p>
          : <ActionForm action={learningAction} context={actor} operation="save" label={`Save ${item.title} to My learning`} secondary><input type="hidden" name="resource" value={item.id} /></ActionForm>)}
        {teacher && <details><summary>Upload a new version or withdraw</summary>
          {item.version > 1 && <p className="meta">Earlier: {Array.from({ length: item.version - 1 }, (_, n) => n + 1).map(v =>
            <a key={v} href={`/resources/${item.id}?${query}&version=${v}`} download>v{v} </a>)}</p>}
          <ActionForm action={courseAction} context={actor} operation="resource-revise" label="Publish new version">
            <input type="hidden" name="resource" value={item.id} />
            <label>What changed<input name="note" required maxLength={500} /></label>
            <label>File ({documentHint})<input name="file" type="file" accept={documentAccept} required /></label>
          </ActionForm>
          <ActionForm action={courseAction} context={actor} operation="resource-withdraw" label="Withdraw material" secondary>
            <input type="hidden" name="resource" value={item.id} />
          </ActionForm>
        </details>}
      </li>)}</ul> : <p className="empty-state">No course materials yet.</p>}
      {teacher && <details><summary>Add course material</summary>
        <ActionForm action={courseAction} context={actor} operation="resource-add" label="Publish material">
          <input type="hidden" name="offering" value={id} />
          <label>Title<input name="title" required maxLength={160} /></label>
          <label>Note (optional)<input name="note" maxLength={500} /></label>
          <label>File ({documentHint})<input name="file" type="file" accept={documentAccept} required /></label>
        </ActionForm>
      </details>}
    </section>

    {(teacher || quizzes.length > 0) && <section className="panel stack" aria-labelledby="quizzes-title">
      <h2 id="quizzes-title">Practice quizzes</h2>
      <p className="meta">{teacher ? "Multiple-choice practice with explanations. Students on this course see a quiz once you publish it. Scores stay private to each student and never become marks."
        : "Practice with explanations. Your score is private to you and is not a mark."}</p>
      {quizzes.length > 0 && <ul className="items">{quizzes.map(q => <li key={q.id} className="row spread">
        <span><Link href={`/courses/${id}/quizzes/${q.id}?${query}`}>{q.title}</Link> <span className="meta">· {q.questions} question{q.questions === 1 ? "" : "s"}</span></span>
        <span className="tag">{teacher ? (q.withdrawn_at ? "Withdrawn" : q.published_at ? `Published · ${q.students} student${q.students === 1 ? "" : "s"} tried it` : "Draft")
          : q.best === null ? "Not tried yet" : `Best ${q.best} of ${q.questions}`}</span>
      </li>)}</ul>}
      {teacher && <details><summary>Write a practice quiz</summary>
        <ActionForm action={quizAction} context={actor} operation="create" label="Save draft quiz">
          <input type="hidden" name="offering" value={id} />
          <label>Quiz title<input name="title" required maxLength={160} /></label>
          <QuizBuilder />
        </ActionForm>
      </details>}
    </section>}

    {plan && (teacher || plan.state === "approved") && <section className="panel stack" aria-labelledby="plan-title">
      <div className="row spread"><h2 id="plan-title">Course plan</h2><span className={plan.state === "returned" ? "tag tag-attention" : "tag"}>{planState[plan.state]}</span></div>
      {plan.decision_reason && teacher && <p className="meta">Department note: {plan.decision_reason}</p>}
      {plan.items.length ? <TopicCards items={plan.items} approved={plan.state === "approved"} /> : <p className="empty-state">No topics yet.</p>}
      {teacher && (plan.state === "none" || plan.state === "draft" || plan.state === "returned") && <>
        <ActionForm action={courseAction} context={actor} operation="plan-save" label="Save plan draft">
          <input type="hidden" name="offering" value={id} />
          <label>Topics, one per line, in teaching order<textarea name="topics" required rows={6} defaultValue={plan.items.map(item => item.topic).join("\n")} /></label>
        </ActionForm>
        {plan.state === "draft" && plan.items.length > 0 && <ActionForm action={courseAction} context={actor} operation="plan-submit" label="Send for department approval" secondary>
          <input type="hidden" name="offering" value={id} />
        </ActionForm>}
      </>}
    </section>}

    {/* Row 341: course outcomes, plan topics and materials of this course, from the records each section above already reads. */}
    {(outcomes.length > 0 || materials.length > 0 || (plan && (teacher || plan.state === "approved") && plan.items.length > 0)) && <section className="panel stack" aria-labelledby="topic-map-title">
      <h2 id="topic-map-title">Topic map</h2>
      <p className="meta">What this course should achieve, what is taught in order, and what to read, side by side.</p>
      <TopicMap title="Outcomes, plan topics and materials" note="The college's records do not yet link an outcome to a plan topic, or a material to a topic, so each column stands on its own. Concepts and tagged assignments come from the outcome; classes delivered come from the delivery log."
        columns={[
          { key: "outcomes", title: "Course outcomes", family: "lavender", empty: "No approved course outcomes yet. The teacher proposes them and the department head approves.",
            nodes: outcomes.map(o => ({ key: o.id, title: `${o.code} · ${o.statement}`, detail: o.assessments ? `${o.assessments} published ${o.assessments === 1 ? "assignment measures" : "assignments measure"} it` : "No published assignment tagged yet", chips: o.concepts })) },
          { key: "plan", title: "Plan topics", family: "sky", empty: plan && (teacher || plan.state === "approved") ? "No topics yet." : "Topics show here once the department approves the course plan.",
            nodes: plan && (teacher || plan.state === "approved") ? plan.items.map(item => ({ key: item.id, title: `${item.sequence}. ${item.topic}`,
              detail: item.delivered ? `${item.delivered} ${item.delivered === 1 ? "class" : "classes"} delivered` : "Not delivered yet" })) : [] },
          { key: "materials", title: "Materials", family: "mint", empty: "No course materials yet.",
            nodes: materials.map(item => ({ key: item.id, title: item.title, detail: `Version ${item.version} · download it under Course materials` })) },
        ]} />
    </section>}

    {ladder && <section className="panel stack" aria-labelledby="ladder-title">
      <h2 id="ladder-title">Courses that lead here</h2>
      <p className="meta">The earlier courses the college lists as needed before this one, from the foundation up, and whether each is on your record.</p>
      <PrerequisiteLadder ladder={ladder} />
    </section>}

    {(teacher || projects.teams.length > 0) && <section className="panel stack" aria-labelledby="teams-title">
      <h2 id="teams-title">{teacher ? "Project teams" : "My project team"}</h2>
      {projects.milestones.length > 0 && <p className="meta">Milestones: {projects.milestones.map(m => `${m.title} (due ${date.format(m.due_at)})`).join(" · ")}</p>}
      {projects.teams.map(team => <article key={team.id} aria-label={team.name} className="stack">
        <h3>{team.name}</h3><p className="meta">{team.members.map(m => m.name).join(", ")}</p>
        {projects.milestones.map(m => { const latest = team.evidence.find(e => e.milestone_id === m.id); return <div key={m.id} className="stack">
          <p><strong>{m.title}</strong> · {latest ? `${reviewLabel[latest.review]} · submitted by ${latest.submitted_by}` : "No evidence yet"}</p>
          {latest && <p className="meta">{latest.body}{latest.review_note && ` — Review: ${latest.review_note}`}</p>}
          {teacher && latest?.review === "pending" && <ActionForm action={planningAction} context={actor} operation="evidence-review" label="Record review">
            <input type="hidden" name="evidence" value={latest.id} />
            <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
              <option value="accepted">Accept</option><option value="changes_requested">Request changes</option></select></label>
            <label>Note<input name="note" required maxLength={1000} /></label></ActionForm>}
          {actor.role === "student" && latest?.review !== "accepted" && latest?.review !== "pending" && <ActionForm action={planningAction} context={actor} operation="evidence-submit" label={`Submit evidence for ${m.title}`}>
            <input type="hidden" name="milestone" value={m.id} /><label>Evidence<textarea name="body" required maxLength={4000} /></label></ActionForm>}
        </div>; })}
      </article>)}
      {teacher && <>
        {available.length > 0 && <details><summary>Form a team</summary>
          <ActionForm action={planningAction} context={actor} operation="team-create" label="Form team">
            <input type="hidden" name="offering" value={id} />
            <label>Team name<input name="name" required maxLength={80} /></label>
            <fieldset><legend>Students without a team</legend>{available.map(s => <label key={s.id}><input type="checkbox" name="students" value={s.id} /> {s.name}</label>)}</fieldset>
          </ActionForm></details>}
        <details><summary>Set a milestone</summary>
          <ActionForm action={planningAction} context={actor} operation="milestone-add" label="Set milestone">
            <input type="hidden" name="offering" value={id} />
            <label>Milestone<input name="title" required maxLength={160} /></label>
            <label>Due ({course.timezone})<input name="due" type="datetime-local" required /></label>
          </ActionForm></details>
      </>}
    </section>}

    {teacher && <section className="panel stack" aria-labelledby="delivery-title">
      <h2 id="delivery-title">Class delivery log</h2>
      <p className="meta">Record what each of your ended classes covered. Linking a topic counts it toward the approved plan.</p>
      {sessions.length ? <ul className="items">{sessions.map(session => <li key={session.id}>
        <p><strong>{date.format(session.start)}</strong>{session.summary ? ` · ${session.plan_item_id ? topicOf.get(session.plan_item_id) : "No plan topic"}` : " · Not recorded"}</p>
        {session.summary && <p className="meta">{session.summary}</p>}
        <details><summary>{session.summary ? "Correct this record" : "Record delivery"}</summary>
          <ActionForm action={courseAction} context={actor} operation="delivery" label="Save delivery record">
            <input type="hidden" name="session" value={session.id} />
            {plan?.state === "approved" && <label>Plan topic<select name="item" defaultValue={session.plan_item_id ?? ""}>
              <option value="">No plan topic</option>{plan.items.map(item => <option key={item.id} value={item.id}>{item.sequence}. {item.topic}</option>)}</select></label>}
            <label>What was covered<textarea name="summary" required maxLength={1000} defaultValue={session.summary ?? ""} /></label>
          </ActionForm>
        </details>
      </li>)}</ul> : <p className="empty-state">No ended classes yet.</p>}
    </section>}
  </Chrome>;
}
