import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../../../chrome";
import { DoneNotice } from "../../../done-notice";
import { ActionForm } from "../../../forms";
import { PageHeader } from "../../../page-header";
import { PrintButton } from "../../../mentoring/print-button";
import { courseFileAction } from "../../../actions/course-file";
import { courseFile } from "../../../../lib/course-file";
import { cieKinds } from "../../../../lib/cie";
import { ATTAIN_PERCENT } from "../../../../lib/outcomes";
import { account, scope, workspaceQuery } from "../../../../lib/scope";
import { viewerLocale } from "../../../../lib/locale-format";
import styles from "./file.module.css";

const planLabel = { none: "Not started", draft: "Draft", submitted: "Waiting for the department head", approved: "Approved", returned: "Returned for changes" } as const;

export const metadata = { title: "Course file" };

// Course file: the offering's lesson plan, delivery, materials, outcomes, CIE plan and marks in one printable record.
export default async function CourseFilePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ id }, selection, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(selection.institution, selection.role);
  const file = await courseFile(current, id);
  if (!file) notFound();
  const query = workspaceQuery(current);
  const day = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const { course, plan } = file;
  const covered = plan.items.filter(i => i.delivered > 0).length;
  const title = `${course.course} · ${course.section}`;
  return <Chrome user={user} current={current} section="/marks">
    <div className={styles.file}>
      <PageHeader title="Course file" parent={current.role === "faculty" ? { href: `/courses/${id}?${query}`, label: course.course } : { href: `/marks?${query}`, label: "Internal marks" }}
        context="A read-only record of this course gathered from its plan, classes, materials, outcomes and marks. Print it or save it as a PDF." />
      <DoneNotice done={selection.done} messages={{ signed: "Sign-off saved with today's date." }} />
      <p className={`row ${styles.noPrint}`}><PrintButton />{current.role === "faculty" && <Link className="button secondary" href={`/marks/lab?${query}&offering=${id}`}>Lab records</Link>}</p>

      <section className="panel stack" aria-labelledby="cf-course">
        <h2 id="cf-course">{title}</h2>
        <dl className={styles.facts}>
          <div><dt>Course code</dt><dd>{course.code ?? "Not set"}</dd></div>
          <div><dt>Credits</dt><dd>{course.credits ?? "Not set"}</dd></div>
          <div><dt>Term</dt><dd>{course.term}</dd></div>
          <div><dt>Department</dt><dd>{course.department}</dd></div>
          <div><dt>Class</dt><dd>{course.section}</dd></div>
          <div><dt>Teachers</dt><dd>{course.teachers.join(", ") || "None assigned"}</dd></div>
        </dl>
      </section>

      <section className="panel stack" aria-labelledby="cf-plan">
        <h2 id="cf-plan">Lesson plan</h2>
        <p className="meta">{planLabel[plan.state]}{plan.items.length ? ` · ${covered} of ${plan.items.length} topics taught` : ""}</p>
        {plan.items.length ? <table className={styles.table} aria-label="Lesson plan topics">
          <thead><tr><th scope="col">#</th><th scope="col">Topic</th><th scope="col">Classes</th></tr></thead>
          <tbody>{plan.items.map(i => <tr key={i.id}><td data-label="Number" className={styles.num}>{i.sequence}</td><th scope="row">{i.topic}</th>
            <td data-label="Classes" className={styles.num}>{i.delivered || "Not yet taught"}</td></tr>)}</tbody>
        </table> : <p className="empty-state">No lesson plan has been written yet.</p>}
      </section>

      <section className="panel stack" aria-labelledby="cf-delivery">
        <h2 id="cf-delivery">Delivery log</h2>
        {file.delivered.length ? <table className={styles.table} aria-label="Classes delivered">
          <thead><tr><th scope="col">Date</th><th scope="col">Topic</th><th scope="col">What was covered</th></tr></thead>
          <tbody>{file.delivered.map((d, n) => <tr key={n}><td data-label="Date" className={styles.num}>{day.format(d.start)}</td>
            <td data-label="Topic">{d.topic ?? "Not linked to the plan"}</td><td data-label="Covered">{d.summary}</td></tr>)}</tbody>
        </table> : <p className="empty-state">No classes have a delivery record yet.</p>}
      </section>

      <section className="panel stack" aria-labelledby="cf-materials">
        <h2 id="cf-materials">Course materials</h2>
        {file.resources.length ? <table className={styles.table} aria-label="Course materials">
          <thead><tr><th scope="col">Title</th><th scope="col">Version</th><th scope="col">Updated</th></tr></thead>
          <tbody>{file.resources.map(r => <tr key={r.id}><th scope="row">{r.title}</th><td data-label="Version" className={styles.num}>{r.version}</td>
            <td data-label="Updated" className={styles.num}>{day.format(r.uploaded_at)}</td></tr>)}</tbody>
        </table> : <p className="empty-state">No materials have been shared.</p>}
      </section>

      <section className="panel stack" aria-labelledby="cf-outcomes">
        <h2 id="cf-outcomes">Course outcomes and attainment</h2>
        {file.outcomes.length ? <table className={styles.table} aria-label="Course outcomes">
          <thead><tr><th scope="col">Outcome</th><th scope="col">Statement</th><th scope="col">Programme outcomes</th><th scope="col">Attainment</th></tr></thead>
          <tbody>{file.outcomes.map(o => { const a = file.attainment.find(x => x.code === o.code); return <tr key={o.code}>
            <th scope="row">{o.code}</th><td data-label="Statement">{o.statement}</td>
            <td data-label="Programme outcomes">{o.mapping.length ? o.mapping.map(m => `${m.code} (level ${m.level})`).join(", ") : "Not mapped"}</td>
            <td data-label="Attainment">{a ? `Level ${a.level} · ${a.attained} of ${a.assessed} students (${a.percent}%)` : "No published evidence yet"}</td></tr>; })}</tbody>
        </table> : <p className="empty-state">No approved course outcomes yet.</p>}
        {file.programme.length > 0 && <p className="meta">Programme outcome levels: {file.programme.map(p => `${p.code} ${p.level}`).join(" · ")}</p>}
        <p className="meta">A student attains an outcome at {ATTAIN_PERCENT}% of the marks on its tagged, published assessments.</p>
      </section>

      <section className="panel stack" aria-labelledby="cf-cie">
        <h2 id="cf-cie">Internal evaluation plan</h2>
        {file.cie ? <><p className="meta">Version {file.cie.version}, approved {file.cie.decided_at ? day.format(file.cie.decided_at) : ""}{file.cie.decider ? ` by ${file.cie.decider}` : ""}</p>
          <table className={styles.table} aria-label="Internal evaluation components">
            <thead><tr><th scope="col">Component</th><th scope="col">Kind</th><th scope="col">Out of</th><th scope="col">Weight</th></tr></thead>
            <tbody>{file.cie.components.map(c => <tr key={c.position}><th scope="row">{c.name}</th><td data-label="Kind">{cieKinds[c.kind]}</td>
              <td data-label="Out of" className={styles.num}>{c.max_marks}</td><td data-label="Weight" className={styles.num}>{c.weight}%</td></tr>)}</tbody>
          </table></> : <p className="empty-state">No approved internal evaluation plan yet.</p>}
      </section>

      <section className="panel stack" aria-labelledby="cf-marks">
        <h2 id="cf-marks">Internal marks</h2>
        {file.marks.length ? <table className={styles.table} aria-label="Internal assessments">
          <thead><tr><th scope="col">Assessment</th><th scope="col">Out of</th><th scope="col">Entered</th><th scope="col">Class average</th><th scope="col">Status</th></tr></thead>
          <tbody>{file.marks.map(m => <tr key={m.name}><th scope="row">{m.name}</th><td data-label="Out of" className={styles.num}>{m.max_marks}{m.weight ? ` · ${m.weight}%` : ""}</td>
            <td data-label="Entered" className={styles.num}>{m.entered}</td><td data-label="Class average" className={styles.num}>{m.average ?? "—"}</td>
            <td data-label="Status">{m.published ? "Published" : "Draft"}</td></tr>)}</tbody>
        </table> : <p className="empty-state">{current.role === "hod" ? "No internal marks have been published yet." : "No internal assessments yet."}</p>}
      </section>

      {file.experiments.length > 0 && <section className="panel stack" aria-labelledby="cf-lab">
        <h2 id="cf-lab">Lab experiments</h2>
        <table className={styles.table} aria-label="Lab experiments">
          <thead><tr><th scope="col">#</th><th scope="col">Experiment</th><th scope="col">Students marked</th></tr></thead>
          <tbody>{file.experiments.map(e => <tr key={e.number}><td data-label="Number" className={styles.num}>{e.number}</td><th scope="row">{e.title}</th>
            <td data-label="Students marked" className={styles.num}>{e.marked}</td></tr>)}</tbody>
        </table>
      </section>}

      <section className="panel stack" aria-labelledby="cf-signoff">
        <h2 id="cf-signoff">Department head sign-off</h2>
        {file.signoffs.length ? <ul className="stack">{file.signoffs.map(s => <li key={s.id} className={styles.signoff}>
          <p>{s.note}</p><p className="meta">{s.by} · {day.format(s.at)}</p></li>)}</ul>
          : <p className="empty-state">Not signed off yet.</p>}
        {file.can_sign && <div className={styles.noPrint}><ActionForm action={courseFileAction} context={current} label="Sign off with today's date"
          confirmationTitle="Sign off this course file?" confirmationLabel="Sign off" confirmation="Your note is saved with your name and today's date. It cannot be edited later; add a new note to update it.">
          <input type="hidden" name="offering" value={id} />
          <label>Sign-off note<textarea name="note" required maxLength={1000} rows={3} /></label>
        </ActionForm></div>}
      </section>
    </div>
  </Chrome>;
}
