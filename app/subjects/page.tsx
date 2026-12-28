import { subjectHue } from "../../lib/areas";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { classSubjectAction } from "../actions/class-subjects";
import { account, scope, workspaceQuery, type Scope } from "../../lib/scope";
import { classSubjects, managedClasses, type ClassSubjects, type Subject } from "../../lib/class-subjects";
import { formats, viewerLocale } from "../../lib/locale-format";

// Class subjects: the office or the HOD sets up the real subjects of each class, and who teaches them.
// Phones get cards, laptops a table; one "Manage" panel per chosen subject holds every change.
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function TeacherPicks({ teachers, chosen = [] }: { teachers: ClassSubjects["teachers"]; chosen?: string[] }) {
  if (!teachers.length) return <p className="meta">No teachers have joined the college yet. You can add teachers to the subject once they do.</p>;
  return <fieldset className="pick-chips"><legend>Teachers</legend>
    {teachers.map(t => <label key={t.id}><input type="checkbox" name="teacher" value={t.id} defaultChecked={chosen.includes(t.id)} /> {t.name}{!t.own && <span className="meta"> · other class</span>}</label>)}
  </fieldset>;
}

function TeacherChips({ subject }: { subject: Subject }) {
  return subject.teachers.length
    ? <ul className="chip-list" aria-label={`Teachers of ${subject.name}`}>{subject.teachers.map(t => <li key={t.id} className="tag">{t.name}</li>)}</ul>
    : <span className="tag tag-attention">No teacher yet</span>;
}

function ClassList({ current, query, classes }: { current: Scope; query: string; classes: Awaited<ReturnType<typeof managedClasses>> }) {
  if (!classes.length) return <section className="panel empty-state stack" aria-labelledby="no-classes">
    <h2 id="no-classes">No classes yet</h2>
    <p>{current.role === "hod" ? "No class has a course of your department yet. Ask the college office to add your department’s classes in College setup." :
      "Add a section and its first course offering in College setup. The class then appears here for subjects."}</p>
    {current.role === "admin" && <p><Link className="button" href={`/admin?${query}&view=subjects#admin-catalog`}>Open College setup</Link></p>}
  </section>;
  const open = (id: string) => `/subjects?${query}&section=${id}`;
  return <section className="panel stack" aria-labelledby="classes-title">
    <div className="row spread"><h2 id="classes-title">Choose a class</h2>
      <Link className="button secondary" href={`/admin/semester?${query}`}>Move to the next semester</Link></div>
    <ul className="only-phone subject-cards">{classes.map(c => <li key={c.id}>
      <Link className="subject-card-link" href={open(c.id)}><strong>{c.name}</strong><span className="meta">{c.term}</span>
        <span className="meta">{plural(c.subjects, "subject")} · {plural(c.teachers, "teacher")} · {plural(c.students, "student")}</span></Link>
    </li>)}</ul>
    <div className="only-laptop table-scroll"><table>
      <caption className="sr-only">Classes and their subjects this term</caption>
      <thead><tr><th scope="col">Class</th><th scope="col">Term</th><th scope="col">Subjects</th><th scope="col">Teachers</th><th scope="col">Students</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
      <tbody>{classes.map(c => <tr key={c.id}><th scope="row">{c.name}</th><td>{c.term}</td><td>{c.subjects}</td><td>{c.teachers}</td><td>{c.students}</td>
        <td><Link className="table-action" href={open(c.id)} aria-label={`Open subjects of ${c.name}`}>Open</Link></td></tr>)}</tbody>
    </table></div>
  </section>;
}

function Manage({ current, data, subject, back }: { current: Scope; data: ClassSubjects; subject: Subject; back: string }) {
  const earlier = data.earlier.some(s => s.id === subject.id);
  return <section className="panel stack" id="manage" tabIndex={-1} aria-labelledby="manage-title">
    <p className="meta"><Link href={back}>Back to all subjects</Link></p>
    <h2 id="manage-title">{subject.name}{subject.code && <span className="tag">{subject.code}</span>}</h2>
    {subject.retired ? earlier ? <p className="meta">Retired in {data.earlier_term}. Its classes, attendance and marks stay readable.</p> : <>
      <p className="meta">Retired. Its classes, attendance and marks stay readable; it is not offered for new attendance or students.</p>
      <ActionForm action={classSubjectAction} context={current} operation="restore" label="Restore subject">
        <input type="hidden" name="offering" value={subject.id} />
      </ActionForm>
    </> : <>
      <p className="meta">{plural(subject.students, "student")} · {earlier ? `a subject of ${data.earlier_term}. Its class list no longer changes; its marks and exams go on.` : `every approved student of ${data.section.name} is on this subject automatically.`}</p>
      <h3>Who teaches it</h3>
      <ActionForm action={classSubjectAction} context={current} operation="teachers" label="Save teachers">
        <input type="hidden" name="offering" value={subject.id} />
        <TeacherPicks teachers={data.teachers} chosen={subject.teachers.map(t => t.id)} />
      </ActionForm>
      <details className="sheet"><summary className="touch">Rename or change the code</summary>
        <ActionForm action={classSubjectAction} context={current} operation="rename" label="Save name">
          <input type="hidden" name="offering" value={subject.id} />
          <label>Subject name<input name="name" required minLength={2} maxLength={120} defaultValue={subject.name} /></label>
          <label>Short code (optional)<input name="code" maxLength={16} defaultValue={subject.code ?? ""} placeholder="For example EE51" /></label>
          {subject.shared > 0 && <p className="meta">This name is also used by {plural(subject.shared, "other class", "other classes")}; renaming changes it there too. The old name is kept in the catalog history.</p>}
        </ActionForm>
      </details>
      <details className="sheet"><summary className="touch">Retire this subject</summary>
        <p className="meta">Use this for a subject that is no longer taught, such as the single “all subjects” entry once the real subjects are in. Nothing is deleted.</p>
        <ActionForm action={classSubjectAction} context={current} operation="retire" label="Retire subject" secondary
          confirmation={`Retire ${subject.name} for ${data.section.name}? Teachers stop seeing it for new attendance; its records stay readable.`}
          confirmationTitle="Retire subject" confirmationLabel="Retire">
          <input type="hidden" name="offering" value={subject.id} />
        </ActionForm>
      </details>
    </>}
  </section>;
}

export const metadata = { title: "Class subjects" };

export default async function ClassSubjectsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "admin" && current.role !== "hod") notFound();
  const query = workspaceQuery(current);
  const data = params.section ? await classSubjects(current, params.section) : null;
  const classes = data ? [] : await managedClasses(current);
  const header = <PageHeader title={data ? `${data.section.name} subjects` : "Class subjects"}
    parent={data ? { href: `/subjects?${query}`, label: "All classes" } : { href: `/?${query}`, label: "Today" }}
    context={data ? `${data.section.term_name}${data.department ? ` · ${data.department}` : ""}. Students of this class join every subject automatically.`
      : "Set up the real subjects each class studies this term and who teaches them. Students of the class join every subject automatically."} />;
  if (!data) return <Chrome user={user} current={current} section="/subjects">{header}
    {params.section && <p className="error" role="alert">That class is not one you manage. Choose one below.</p>}
    <ClassList current={current} query={query} classes={classes} />
  </Chrome>;

  const active = data.subjects.filter(s => !s.retired), retired = data.subjects.filter(s => s.retired);
  const chosen = [...data.subjects, ...data.earlier].find(s => s.id === params.subject);
  const starts = data.first_day && !data.started ? formats(viewerLocale(), "UTC").date(new Date(`${data.first_day}T00:00:00Z`)) : null;
  const base = `/subjects?${query}&section=${data.section.id}`;
  const manage = (s: Subject) => `${base}&subject=${s.id}#manage`;
  return <Chrome user={user} current={current} section="/subjects">{header}
    {active.length <= 1 && !data.subjects.some(x => x.retired) && <section className="panel nx-slab stack" aria-labelledby="first-steps">
      <h2 id="first-steps">Set up this class in three steps</h2>
      <ol className="steps">
        <li><strong>Add each subject</strong> this class studies this term, with its teachers.</li>
        <li><strong>Check the teachers</strong> on each subject. A teacher sees only the subjects they are on.</li>
        <li><strong>Retire the old single entry</strong>{active[0] ? ` (${active[0].name})` : ""} once the real subjects are in. Its attendance stays readable.</li>
      </ol>
    </section>}
    {starts && <p className="panel subject-note" role="note">{data.section.term_name} starts on {starts}. Until then the class studies its {data.earlier_term} subjects, listed at the end of this page.</p>}
    {!data.teachers.length && <p className="panel subject-note" role="note">No teachers have joined the college yet. Teachers ask to join with the staff join link; once the office approves them, they appear here.</p>}

    <section className="panel stack" aria-labelledby="subjects-title">
      <div className="row spread"><h2 id="subjects-title">{starts ? `Subjects of ${data.section.term_name}` : "Subjects this term"} ({active.length})</h2></div>
      <details className="sheet add-subject" open={!active.length || undefined}>
        <summary className="button">Add subject</summary>
        <ActionForm action={classSubjectAction} context={current} operation="add" label="Add subject">
          <input type="hidden" name="section" value={data.section.id} />
          <label>Subject name<input name="name" required minLength={2} maxLength={120} placeholder="For example Power Electronics" autoComplete="off" /></label>
          <label>Short code (optional)<input name="code" maxLength={16} placeholder="For example EE51" autoComplete="off" /></label>
          <TeacherPicks teachers={data.teachers} />
        </ActionForm>
      </details>
      {active.length ? <>
        <ul className="only-phone subject-cards">{active.map(s => <li key={s.id}>
          <div className="row spread"><strong className="nx-subject" data-hue={subjectHue(s.name)}>{s.name}</strong>{s.code && <span className="tag">{s.code}</span>}</div>
          <TeacherChips subject={s} />
          <p className="meta">{plural(s.students, "student")}</p>
          <Link className="button secondary" href={manage(s)} aria-label={`Manage ${s.name}`}>Manage</Link>
        </li>)}</ul>
        <div className="only-laptop table-scroll"><table>
          <caption className="sr-only">Subjects of {data.section.name} this term</caption>
          <thead><tr><th scope="col">Subject</th><th scope="col">Code</th><th scope="col">Teachers</th><th scope="col">Students</th><th scope="col"><span className="sr-only">Manage</span></th></tr></thead>
          <tbody>{active.map(s => <tr key={s.id}><th scope="row"><span className="nx-subject" data-hue={subjectHue(s.name)}>{s.name}</span></th><td>{s.code ?? "—"}</td><td><TeacherChips subject={s} /></td><td>{s.students}</td>
            <td><Link className="table-action" href={manage(s)} aria-label={`Manage ${s.name}`}>Manage</Link></td></tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No subjects yet. Use Add subject to add the first one.</p>}
    </section>

    {chosen && <Manage current={current} data={data} subject={chosen} back={base} />}

    {data.earlier.length > 0 && <section className="panel stack" aria-labelledby="earlier-title">
      <h2 id="earlier-title">Subjects of {data.earlier_term} ({data.earlier.length})</h2>
      <p className="meta">The term this class was moved from. Marks, corrections, exam eligibility and exams go on here, so you can still change who teaches a subject. <Link href={`/admin/semester?${query}&section=${data.section.id}`}>See the move</Link></p>
      <ul className="items">{data.earlier.map(s => <li key={s.id} className="row spread"><span>{s.name}{s.code && <> <span className="meta">{s.code}</span></>}{s.retired && <> <span className="tag">Retired</span></>}
        <br /><span className="meta">{s.teachers.length ? s.teachers.map(t => t.name).join(", ") : "No teacher"}</span></span>
        <Link className="table-action" href={manage(s)} aria-label={`Open ${s.name} of ${data.earlier_term}`}>Open</Link></li>)}</ul>
    </section>}

    {retired.length > 0 && <section className="panel stack" aria-labelledby="retired-title">
      <h2 id="retired-title">Retired subjects ({retired.length})</h2>
      <p className="meta">Not offered for new attendance or students. Their records stay readable.</p>
      <ul className="items">{retired.map(s => <li key={s.id} className="row spread"><span>{s.name}</span>
        <Link className="table-action" href={manage(s)} aria-label={`Open ${s.name}`}>Open</Link></li>)}</ul>
    </section>}
  </Chrome>;
}
