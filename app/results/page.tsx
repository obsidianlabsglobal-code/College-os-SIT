import { subjectHue } from "../../lib/areas";
import Link from "next/link";
import { Chrome } from "../chrome";
import { PageHeader } from "../page-header";
import { ActionForm } from "../forms";
import { DoneNotice } from "../done-notice";
import { resultsAction } from "../actions/vtu-results";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { examTargets, myResults } from "../../lib/vtu-results";
import { CIE_MIN, GRADE_BANDS, SEE_MIN, TOTAL_MIN } from "../../lib/vtu-grades";
import { REGULATION_2022, REGULATION_2025, YEARS_ALLOWED } from "../../lib/vtu-progress";
import { AfterResults, Backlogs, NextYear, ReviewDates } from "./progress";
import marks from "../marks/marks.module.css";
import styles from "./results.module.css";

export const metadata = { title: "Results and SGPA" };

// VTU 2022 results: a student's own marks from the VTU results page, graded here, with SGPA, CGPA and the exam marks needed
// this term. Other roles see what the page is for.
export default async function Results({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  const [data, targets] = await Promise.all([myResults(current), examTargets(current)]);
  return <Chrome user={user} current={current} section="/results">
    <PageHeader title="Results and SGPA" parent={{ href: `/marks?${query}`, label: "Internal marks" }}
      context={data ? "Copy your marks from the VTU results page. You then see each grade, your SGPA and your CGPA (VTU 2022 rules). Only you can see this."
        : "Students keep their VTU results here and see their SGPA and CGPA. Only the student can see their own entries."} />
    <DoneNotice done={params.done} messages={{ saved: "Saved. Your grades and SGPA are updated.", removed: "Removed.",
      try: "Saved as your next try. The earlier one is kept.", date: "Saved.", marks: "Saved. Your grade and SGPA use the new marks." }} />
    {data && <>
      <Summary data={data} />
      <Backlogs items={data.backlogs} current={current} />
      <NextYear steps={data.years} subjects={data.semesters.reduce((n, s) => n + s.courses.length, 0)} />
      <ExamTargets targets={targets} query={query} />
      {data.semesters.length > 1 && <nav className="status-tabs" aria-label="Choose a semester">
        <Link href={`/results?${query}`} aria-current={!params.sem ? "page" : undefined}>All semesters</Link>
        {data.semesters.map(s => <Link key={s.semester} href={`/results?${query}&sem=${s.semester}`} aria-current={params.sem === String(s.semester) ? "page" : undefined}>Semester {s.semester}</Link>)}
      </nav>}
      {data.semesters.filter(s => !params.sem || String(s.semester) === params.sem).map(s => <section key={s.semester} className="panel stack" aria-labelledby={`sem-${s.semester}`}>
        <div className="row spread"><h2 id={`sem-${s.semester}`}>Semester {s.semester}</h2>
          <span className="tag">{s.sgpa !== null ? `SGPA ${s.sgpa.toFixed(2)} · ${s.credits} credits` : "No credits entered"}</span></div>
        <table className={`${marks.sheet} ${styles.sheet}`} aria-label={`Semester ${s.semester} results`}>
          <thead><tr><th scope="col">Subject</th><th scope="col">Credits</th><th scope="col">Internal</th><th scope="col">Exam</th><th scope="col">Total</th><th scope="col">Grade</th><th scope="col"><span className="sr-only">Remove</span></th></tr></thead>
          <tbody>{s.courses.map(c => <tr key={c.id}>
            <th scope="row"><span className="nx-subject" data-hue={subjectHue(c.course_name ?? c.course_code)}>{c.course_code}{c.course_name ? <span className="meta"> · {c.course_name}</span> : null}</span>
              {c.tries.length > 1 && <ul className={styles.tries} aria-label={`Every try at ${c.course_code}`}>{c.tries.map(t => <li key={t.id}>Try {t.attempt}: {t.internal_marks} + {t.external_marks ?? "absent"}{t.id === c.try_id ? ", counted" : ""}</li>)}</ul>}</th>
            <td data-label="Credits" className={marks.num}>{c.credits}</td>
            <td data-label="Internal" className={marks.num}>{c.internal_marks} / 50</td>
            <td data-label="Exam" className={marks.num}>{c.external_marks === null ? "Absent" : `${c.external_marks} / 50`}</td>
            <td data-label="Total" className={marks.num}>{c.total === null ? "—" : `${c.total} / 100`}</td>
            <td data-label="Grade" className={`${marks.num} ${styles.grade} ${c.passed ? "" : styles.fail}`}>{c.letter} ({c.points}){c.passed ? null : <span className={`meta ${styles.why}`}>{c.reason}</span>}</td>
            <td className="entry"><ActionForm action={resultsAction} context={current} operation="remove" label={c.tries.length > 1 ? `Remove try ${c.tries.at(-1)!.attempt}` : "Remove"} secondary>
              <input type="hidden" name="entry" value={c.tries.at(-1)!.id} /></ActionForm></td>
          </tr>)}</tbody>
        </table>
        {s.failed > 0 && <p className="meta">{s.failed} subject{s.failed === 1 ? "" : "s"} to clear. A failed subject counts as grade point 0 in this SGPA until you pass it.</p>}
      </section>)}
      <AfterResults data={data} current={current} chosen={params.subject} />
      <AddForm current={current} />
      <Rules />
    </>}
    {!data && <section className="panel"><p className="empty-state">Only students keep results here. Each student sees only their own.</p></section>}
  </Chrome>;
}

function Summary({ data }: { data: NonNullable<Awaited<ReturnType<typeof myResults>>> }) {
  if (!data.semesters.length) return <section className="panel stack"><h2>Your CGPA</h2>
    <p className="empty-state">Add your first subject below. Your SGPA and CGPA appear as soon as you do.</p></section>;
  const o = data.overall;
  return <section className="panel stack" aria-labelledby="summary-title">
    <h2 id="summary-title">Your CGPA</h2>
    <dl className={styles.figures}>
      <div><dt>CGPA</dt><dd>{o ? o.cgpa.toFixed(2) : "—"}</dd></div>
      <div><dt>Percentage</dt><dd>{o ? `${o.percent.toFixed(2)}%` : "—"}</dd></div>
      <div><dt>Credits counted</dt><dd>{o?.credits ?? 0}</dd></div>
      <div><dt>Subjects to clear</dt><dd>{data.backlogs.length}</dd></div>
    </dl>
    {o && <p className="meta">The percentage is the CGPA × 10. At this CGPA the class would be: <strong>{o.standing}</strong>. VTU needs a CGPA of at least 5.0 for the degree.</p>}
    <ReviewDates data={data} />
  </section>;
}

function ExamTargets({ targets, query }: { targets: Awaited<ReturnType<typeof examTargets>>; query: string }) {
  if (!targets.length) return null;
  return <section className="panel stack" aria-labelledby="targets-title">
    <h2 id="targets-title">Marks you need in this term&rsquo;s exam</h2>
    <p className="meta">From the internal marks your teachers have published so far, as a share of 50. Exam marks are out of 50 (the 100-mark paper halved).</p>
    <ul className="items">{targets.map(t => <li key={t.offering_id} className="stack">
      <strong>{t.course}</strong>
      {t.internal === null ? <span className="meta">No internal marks published yet.</span>
        : !t.eligible ? <span className={styles.fail}>Internal {t.internal} of 50 is below the {CIE_MIN} needed to sit the exam. <Link href={`/eligibility?${query}`}>Check eligibility</Link></span>
        : <><span>Internal {t.internal} of 50 · to pass you need <strong>{t.pass} of 50</strong> in the exam</span>
          <ul className={styles.targets} aria-label={`Exam marks needed for each grade in ${t.course}`}>{t.targets.filter((g, n) => !n || g.needed === null || g.needed !== t.targets[n - 1].needed).map(g =>
            <li key={g.letter}>{g.letter}: {g.needed === null ? "out of reach" : g.needed}</li>)}</ul></>}
    </li>)}</ul>
  </section>;
}

function AddForm({ current }: { current: Parameters<typeof ActionForm>[0]["context"] }) {
  return <section className="panel stack" aria-labelledby="add-title">
    <h2 id="add-title">Add or change a subject</h2>
    <p className="meta">Type the marks as shown on results.vtu.ac.in. Saving the same subject code in the same semester again replaces its first try. Wrote the exam again? Add that try under Subjects to clear.</p>
    <ActionForm action={resultsAction} context={current} operation="save" label="Save subject">
      <div className={styles.fields}>
        <label>Semester<select name="semester" required defaultValue="">
          <option value="" disabled>Choose</option>{[1, 2, 3, 4, 5, 6, 7, 8].map(n => <option key={n} value={n}>{n}</option>)}</select></label>
        <label>Subject code<input name="course_code" required maxLength={15} placeholder="BEE501" autoCapitalize="characters" /></label>
        <label>Subject name (optional)<input name="course_name" maxLength={140} /></label>
        <label>Credits<input name="credits" type="number" inputMode="decimal" min={0} max={20} step={0.5} required /></label>
        <label>Internal marks (of 50)<input name="internal_marks" type="number" inputMode="numeric" min={0} max={50} step={1} required /></label>
        <label>Exam marks (of 50)<input name="external_marks" type="number" inputMode="numeric" min={0} max={50} step={1} /></label>
      </div>
      <label className="row"><input type="checkbox" name="absent" value="yes" /> I was absent for this exam</label>
    </ActionForm>
  </section>;
}

function Rules() {
  return <details className="panel">
    <summary>How the grade is worked out (VTU 2022 rules)</summary>
    <ul>
      <li>To sit the exam: internal marks of at least {CIE_MIN} of 50 (regulation 4.2) and attendance of at least 85% in the subject (regulation 3.7).</li>
      <li>To pass: at least {SEE_MIN} of 50 in the exam (35%) and at least {TOTAL_MIN} of 100 in total (regulation 6.3).</li>
      <li>Grades by total: {GRADE_BANDS.map(b => `${b.letter} ${b.from}+ = ${b.points} points`).join(", ")}; below 40 is F = 0 points (regulation 6.2).</li>
      <li>SGPA = sum of (credits × grade points) ÷ total credits. CGPA weighs each semester&rsquo;s SGPA by its credits. Percentage = CGPA × 10 (regulations 6.6 and 6.7).</li>
      <li>Class: 70% and above first class with distinction, 60% first class, 50% second class, 40% pass class (regulation 6.8).</li>
      <li>A failed subject keeps its internal marks for the next exam (regulation 4.3). Internal marks of a laboratory are kept only until the end of that academic year (regulation 4.2).</li>
      <li>Each time you write or miss an exam after enough internal marks counts as one try (regulation 6.3).</li>
      <li>Time for the degree: {YEARS_ALLOWED.regular} years, or {YEARS_ALLOWED.lateral} if you joined in semester 3 (regulation 5.2).</li>
      <li>Subjects with 0 credits are graded but left out of SGPA and CGPA. Your official grade card from VTU always decides.</li>
      <li>Read them yourself: <a href={REGULATION_2022}>VTU B.E./B.Tech. regulations 2022</a>. If you were admitted in 2025-26 or later, the <a href={REGULATION_2025}>2025 regulations</a> are yours.</li>
    </ul>
  </details>;
}
