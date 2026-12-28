import Link from "next/link";
import { Chrome } from "../../chrome";
import { DoneNotice } from "../../done-notice";
import { ActionForm } from "../../forms";
import { PageHeader } from "../../page-header";
import { labRecordAction } from "../../actions/lab-records";
import { account, scope, workspaceQuery, type Scope } from "../../../lib/scope";
import { cellText } from "../../../lib/internal-marks";
import { labCourses, labTotal, type LabMark, type LabScheme, ownLab, teacherLab } from "../../../lib/lab-records";
import { GridKeys } from "../grid-keys";
import styles from "../marks.module.css";
import { SubjectChooser, ownFirst } from "../../experience/marks-kit";
import { classStatuses, type ClassStatus } from "../../../lib/marks-chooser";
import { SubjectSearch } from "../subject-search";

export const metadata = { title: "Lab records" };

// Lab records: teachers keep experiments and mark conduct, record and viva per lab batch; students see their own record.
export default async function LabRecords({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  const context = current.role === "faculty" ? "List the experiments for your lab course, then each week mark every student in a lab batch for conduct, record and viva."
    : current.role === "student" ? "Your marks for each lab experiment, as your teacher records them." : "Lab records are kept by the course's teachers and shown to its students.";
  return <Chrome user={user} current={current} section="/marks">
    <PageHeader title="Lab records" parent={{ href: `/marks?${query}`, label: "Internal marks" }} context={context} />
    <DoneNotice done={params.done} messages={{ experiment: "Experiment added." }} />
    {current.role === "faculty" && <TeacherLab current={current} query={query} offering={params.offering} experiment={params.experiment} batch={params.batch} />}
    {current.role === "student" && <StudentLab current={current} />}
  </Chrome>;
}

// The teacher's lab courses grouped by subject, own classes first, each with how many students are on it now.
function LabPicker({ courses, statuses, chosen, query }: { courses: Awaited<ReturnType<typeof labCourses>>; statuses: Map<string, ClassStatus>; chosen: string; query: string }) {
  const { groups, subjects } = ownFirst(courses.map(c => { const st = statuses.get(c.offering_id); return { own: !!st?.own, course: c.course, code: st?.code, chip: {
    key: c.offering_id, href: `/marks/lab?${query}&offering=${c.offering_id}`, name: `${c.course} · ${c.section}`, section: c.section, current: c.offering_id === chosen,
    lines: st ? [`${st.students} student${st.students === 1 ? "" : "s"}`] : undefined } }; }));
  return <nav aria-label="Your courses" className="panel stack">
    <h2>Choose a class</h2>
    <SubjectChooser id="lab-classes" groups={groups} search={<SubjectSearch target="lab-classes" total={subjects} />} />
  </nav>;
}

const schemeText = (s: LabScheme) => `conduct ${s.conduct_max}, record ${s.record_max}, viva ${s.viva_max}`;
const markText = (m: LabMark | null | undefined) => !m ? "Not marked" : m.absent ? "Absent" : `${(m.conduct ?? 0) + (m.record ?? 0) + (m.viva ?? 0)}`;

async function TeacherLab({ current, query, offering, experiment, batch }: { current: Scope; query: string; offering?: string; experiment?: string; batch?: string }) {
  const courses = await labCourses(current);
  if (!courses.length) return <section className="panel"><p className="empty-state">You are not teaching a course this term, so there is no lab record to keep.</p></section>;
  const chosen = courses.find(c => c.offering_id === offering) ?? courses[0];
  const lab = (await teacherLab(current, chosen.offering_id))!;
  const link = (extra: Record<string, string>) => `/marks/lab?${query}&${new URLSearchParams({ offering: chosen.offering_id, ...extra })}`;
  const label = `${chosen.course} · ${chosen.section}`;
  const selected = lab.experiments.find(e => e.id === experiment) ?? lab.experiments.at(-1);
  const group = lab.batches.find(b => b.id === batch);
  const marking = group ? lab.students.filter(s => s.batch_id === group.id) : lab.students;
  const per = lab.scheme.conduct_max + lab.scheme.record_max + lab.scheme.viva_max;
  return <>
    {courses.length > 1 && <LabPicker courses={courses} statuses={await classStatuses(current)} chosen={chosen.offering_id} query={query} />}

    <section className="panel stack" aria-labelledby="experiments-title">
      <h2 id="experiments-title">Experiments · {label}</h2>
      <p className="meta">Each experiment is out of {per}: {schemeText(lab.scheme)}.
        {!lab.scheme.confirmed && <> <span className="tag tag-attention">Default, not confirmed by the college</span></>}</p>
      {lab.experiments.length ? <ol className="stack">{lab.experiments.map(e => <li key={e.id} value={e.number}>
        {e.id === selected?.id ? <strong>{e.title}</strong> : <Link href={link({ experiment: e.id, ...(group ? { batch: group.id } : {}) })}>{e.title}</Link>}
        <span className="meta"> · marked for {lab.students.filter(s => s.marks[e.id]).length} of {lab.students.length}</span></li>)}</ol>
        : <p className="empty-state">No experiments yet. Add the first one, for example 1 · Verification of Ohm’s law.</p>}
      <details><summary>Add an experiment</summary>
        <ActionForm action={labRecordAction} context={current} operation="lab-experiment" label="Add experiment">
          <input type="hidden" name="offering" value={chosen.offering_id} />
          <label>Number<input name="number" type="number" inputMode="numeric" min={1} max={60} required defaultValue={(lab.experiments.at(-1)?.number ?? 0) + 1} /></label>
          <label>Title<input name="title" required maxLength={200} /></label>
        </ActionForm></details>
      <details><summary>Change maximum marks</summary>
        <ActionForm action={labRecordAction} context={current} operation="lab-scheme" label="Save maximums">
          <input type="hidden" name="offering" value={chosen.offering_id} />
          <label>Conduct out of<input name="conduct_max" type="number" inputMode="numeric" min={1} max={100} required defaultValue={lab.scheme.conduct_max} /></label>
          <label>Record out of<input name="record_max" type="number" inputMode="numeric" min={1} max={100} required defaultValue={lab.scheme.record_max} /></label>
          <label>Viva out of<input name="viva_max" type="number" inputMode="numeric" min={1} max={100} required defaultValue={lab.scheme.viva_max} /></label>
        </ActionForm></details>
    </section>

    {selected && <section className="panel stack" aria-labelledby="entry-title">
      <h2 id="entry-title">Experiment {selected.number}: {selected.title}</h2>
      {lab.batches.length > 0 && <nav aria-label="Lab batch"><ul className={styles.picker}>
        <li><Link href={link({ experiment: selected.id })} aria-current={!group ? "page" : undefined}>Whole class</Link></li>
        {lab.batches.map(b => <li key={b.id}><Link href={link({ experiment: selected.id, batch: b.id })} aria-current={group?.id === b.id ? "page" : undefined}>{b.name}</Link></li>)}</ul></nav>}
      {marking.length ? <ActionForm action={labRecordAction} context={current} operation="lab-marks" label={`Save marks for ${group?.name ?? "the class"}`}>
        <input type="hidden" name="experiment" value={selected.id} />
        <p className="meta" id="lab-hint">Conduct out of {lab.scheme.conduct_max}, record out of {lab.scheme.record_max}, viva out of {lab.scheme.viva_max}. Halves are allowed. Type AB for absent. Enter moves to the next box.</p>
        <GridKeys>
          <table className={styles.sheet} aria-label={`Experiment ${selected.number} marks for ${group?.name ?? label}`}>
            <thead><tr><th scope="col">USN</th><th scope="col">Student</th><th scope="col">Conduct</th><th scope="col">Record</th><th scope="col">Viva</th></tr></thead>
            <tbody>{marking.map(s => { const m = s.marks[selected.id]; return <tr key={s.id}>
              <td data-label="USN" className={styles.num}>{s.usn ?? "—"}</td>
              <th scope="row">{s.name}</th>
              {([["c", "conduct", "Conduct", lab.scheme.conduct_max], ["r", "record", "Record", lab.scheme.record_max], ["v", "viva", "Viva", lab.scheme.viva_max]] as const).map(([key, part, name, max]) =>
                <td key={key} className={styles.entry}><label><span className={styles.cellLabel}>{name} out of {max}</span>
                  <input className={styles.cell} name={`${key}:${s.id}`} data-cell defaultValue={m ? m.absent ? "AB" : cellText({ marks: m[part], absent: false }) : ""}
                    inputMode="decimal" autoComplete="off" maxLength={6} pattern="\s*(\d{1,3}(\.\d{1,2})?|[Aa][Bb]|[Aa][Bb][Ss][Ee][Nn][Tt])?\s*" aria-label={`${name} for ${s.name}, out of ${max}`} aria-describedby="lab-hint" /></label></td>)}
            </tr>; })}</tbody>
          </table>
        </GridKeys>
      </ActionForm> : <p className="empty-state">{group ? `No students of this course are in ${group.name}.` : "No students are on this course yet."}</p>}
    </section>}

    {lab.experiments.length > 0 && lab.students.length > 0 && <section className="panel stack" aria-labelledby="record-title">
      <h2 id="record-title">Class lab record</h2>
      <p className="meta">Each experiment out of {per}. The total counts only experiments marked for that student; absent counts as 0.</p>
      <div className={styles.scroll}>
        <table className={styles.sheet} aria-label={`Lab record for ${label}`}>
          <thead><tr><th scope="col">Student</th>{lab.experiments.map(e => <th key={e.id} scope="col" title={e.title}>Exp {e.number}</th>)}<th scope="col">Total</th></tr></thead>
          <tbody>{lab.students.map(s => { const t = labTotal(lab.scheme, lab.experiments.map(e => s.marks[e.id])); return <tr key={s.id}>
            <th scope="row">{s.name}</th>
            {lab.experiments.map(e => <td key={e.id} data-label={`Exp ${e.number}`} className={styles.num}>{markText(s.marks[e.id])}</td>)}
            <td data-label="Total" className={styles.num}><strong>{t.counted ? `${t.scored} of ${t.max}` : "Not marked"}</strong>{t.percent !== null && <span className="meta"> · {t.percent}%</span>}</td>
          </tr>; })}</tbody>
        </table>
      </div>
      <ActionForm action={labRecordAction} context={current} operation="lab-copy" label="Copy totals into internal marks" secondary
        confirmationTitle="Copy lab totals into internal marks?" confirmationLabel="Copy totals"
        confirmation="Each student's lab total is scaled to the approved Lab work component and saved as a draft internal assessment. Students see it only after you publish it on the internal marks page.">
        <input type="hidden" name="offering" value={chosen.offering_id} />
      </ActionForm>
      <p className="meta"><Link href={`/marks?${query}&offering=${chosen.offering_id}`}>Open internal marks for {label}</Link></p>
    </section>}
  </>;
}

async function StudentLab({ current }: { current: Scope }) {
  const courses = await ownLab(current);
  if (!courses.length) return <section className="panel"><p className="empty-state">None of your courses has lab experiments listed yet.</p></section>;
  return <div className={styles.courses}>{courses.map(c => {
    const t = labTotal(c.scheme, c.experiments.map(e => e.mark ?? undefined));
    return <section key={c.offering_id} className={styles.course} aria-labelledby={`lab-${c.offering_id}`}>
      <h2 id={`lab-${c.offering_id}`}>{c.course}</h2>
      <p className="meta">Total {t.counted ? `${t.scored} of ${t.max}${t.percent !== null ? ` (${t.percent}%)` : ""}` : "not marked yet"} · each experiment out of {c.scheme.conduct_max + c.scheme.record_max + c.scheme.viva_max}</p>
      <ul className={styles.components}>{c.experiments.map(e => <li key={e.id}>
        <div className={styles.head}><strong>{e.number}. {e.title}</strong><span className={styles.num}>{markText(e.mark)}</span></div>
        {e.mark && !e.mark.absent && <span className="meta">Conduct {e.mark.conduct ?? "—"} of {c.scheme.conduct_max} · record {e.mark.record ?? "—"} of {c.scheme.record_max} · viva {e.mark.viva ?? "—"} of {c.scheme.viva_max}</span>}
      </li>)}</ul>
    </section>;
  })}</div>;
}
