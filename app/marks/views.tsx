import { BANDS, LOW_MARKS_PERCENT, cellText, internalScore, isLow, type DepartmentAssessment, type PublishedCourse, type TeacherCourse } from "../../lib/internal-marks";
import { viewerLocale } from "../../lib/locale-format";
import styles from "./marks.module.css";
import { Radar } from "../experience/design-charts";
import { familyFor } from "../experience/marks-kit";

// SA-015: read-only internal marks views. Every bar has its number printed beside it; low marks also carry the word "Low".
const day = () => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
const heldOn = (held: string | null) => held ? day().format(new Date(`${held}T12:00:00+05:30`)) : null;
const scoreOf = (c: PublishedCourse) => internalScore(c.items.filter(i => i.entered));

function Bar({ marks, max, absent }: { marks: number | null; max: number; absent: boolean }) {
  const low = isLow(marks, max);
  return <div className={styles.bar}>
    <span className={styles.track} aria-hidden="true"><span className={`${styles.fill} ${low ? styles.low : ""}`} style={{ width: `${absent ? 0 : 100 * (marks ?? 0) / max}%` }} /></span>
    <span className={styles.num}><strong>{absent ? "Absent" : marks}</strong> / {max}{low && <> · <span className="tag tag-attention">Low</span></>}</span>
  </div>;
}

/** Student: a summary across subjects, then each subject's published components. */
export function StudentView({ courses }: { courses: PublishedCourse[] }) {
  const marked = courses.filter(c => c.items.length);
  if (!marked.length) return <section className="panel"><p className="empty-state">No internal marks have been published yet. When a teacher publishes a test or assignment, your marks appear here.</p></section>;
  return <>
    <section className="panel stack" aria-labelledby="summary-title">
      <h2 id="summary-title">Summary across subjects</h2>
      <table className={styles.sheet} aria-label="Internal marks by subject">
        <thead><tr><th scope="col">Subject</th><th scope="col">Published</th><th scope="col">Total</th><th scope="col">Percent</th></tr></thead>
        <tbody>{courses.map(c => { const s = scoreOf(c); return <tr key={c.offering_id}>
          <th scope="row">{c.course}</th>
          <td data-label="Published" className={styles.num}>{c.items.length ? `${c.items.length} assessment${c.items.length === 1 ? "" : "s"}` : "None yet"}</td>
          <td data-label="Total" className={styles.num}>{s.counted ? `${s.scored} of ${s.max}` : "—"}</td>
          <td data-label="Percent" className={styles.num}>{s.percent !== null ? `${s.percent}%${s.weighted !== null ? ` (weighted ${s.weighted}%)` : ""}` : "—"}</td>
        </tr>; })}</tbody>
      </table>
      <p className="meta">Totals add up published marks only. Absent counts as 0. Weighted scores appear when the teacher has given every assessment a weight.</p>
      <Radar title="Your subjects at a glance (percent of internal marks)" axes={courses.map(c => ({ label: c.course, value: scoreOf(c).percent }))
        .filter((a): a is { label: string; value: number } => a.value !== null)} />
    </section>
    <section className="panel stack" aria-labelledby="subjects-title">
      <h2 id="subjects-title">By subject</h2>
      <div className={styles.courses}>{marked.map(c => { const s = scoreOf(c); return <article key={c.offering_id} className={styles.course} data-family={familyFor(c.course)} aria-label={`Internal marks for ${c.course}`}>
        <div><h3>{c.course}</h3><p className="meta">{c.section} · {c.term}{s.counted ? ` · ${s.scored} of ${s.max} (${s.percent}%)` : ""}</p></div>
        <ul className={styles.components}>{c.items.map(i => <li key={i.id}>
          <div className={styles.head}><strong>{i.name}</strong><span className="meta">{[heldOn(i.held_on), i.weight ? `${i.weight}% weight` : null].filter(Boolean).join(" · ")}</span></div>
          {i.entered ? <Bar marks={i.marks} max={i.max_marks} absent={i.absent} /> : <span className="meta">Not marked for you yet · out of {i.max_marks}</span>}
          {i.corrected && <span className="meta">Corrected on {day().format(i.corrected.at)}{i.corrected.reason ? `: ${i.corrected.reason}` : ""}</span>}
        </li>)}</ul>
      </article>; })}</div>
    </section>
  </>;
}

/** Mentor: each current mentee's published marks per subject, with low marks called out. */
export function MenteeView({ mentees }: { mentees: { student_id: string; name: string; usn: string | null; courses: PublishedCourse[] }[] }) {
  if (!mentees.length) return null;
  return <section className="panel stack" aria-labelledby="mentees-title">
    <h2 id="mentees-title">Your mentees’ internal marks</h2>
    <p className="meta">Published marks only. Marks below {LOW_MARKS_PERCENT}% of the maximum are marked Low.</p>
    <div className={styles.courses}>{mentees.map(m => { const lows = m.courses.flatMap(c => c.items.filter(i => i.entered && isLow(i.marks, i.max_marks)).map(i => ({ c, i })));
      return <article key={m.student_id} className={styles.course} aria-label={`Internal marks for ${m.name}`}>
        <div className="row spread"><h3>{m.name}</h3>{lows.length > 0 && <span className="tag tag-attention">{lows.length} low</span>}</div>
        {m.usn && <p className="meta">USN {m.usn}</p>}
        {m.courses.some(c => c.items.length) ? <ul className={styles.components}>{m.courses.filter(c => c.items.length).map(c => { const s = scoreOf(c); return <li key={c.offering_id}>
          <div className={styles.head}><strong>{c.course}</strong><span className="meta">{c.items.length} published</span></div>
          {s.counted ? <Bar marks={s.scored} max={s.max} absent={false} /> : <span className="meta">Not marked yet</span>}
          {c.items.filter(i => i.entered && isLow(i.marks, i.max_marks)).map(i => <span key={i.id} className="meta">{i.name}: {cellText(i)} of {i.max_marks}</span>)}
        </li>; })}</ul> : <p className="meta">No published marks yet.</p>}
      </article>; })}</div>
  </section>;
}

/** Department head: published averages and the spread of marks per assessment. No editing. */
export function DepartmentView({ courses }: { courses: (TeacherCourse & { assessments: DepartmentAssessment[] })[] }) {
  if (!courses.length) return <section className="panel"><p className="empty-state">No internal marks have been published in your department yet.</p></section>;
  return <section className="panel stack" aria-labelledby="department-title">
    <h2 id="department-title">Published internal marks by class and subject</h2>
    <p className="meta">Averages leave out absent students. Students who have left a course are not counted.</p>
    <div className={styles.courses}>{courses.flatMap(c => c.assessments.map(a => { const most = Math.max(1, ...a.bands);
      return <article key={a.id} className={styles.course} data-family={familyFor(c.course)} aria-label={`${a.name} for ${c.course} ${c.section}`}>
        <div><h3>{c.course} · {a.name}</h3><p className="meta">{c.section} · {c.term}{heldOn(a.held_on) ? ` · ${heldOn(a.held_on)}` : ""}</p></div>
        <p className={styles.num}><strong>{a.average !== null ? `Average ${a.average} of ${a.max_marks}` : "No marks yet"}</strong>
          <span className="meta"> · {a.entered} marked · {a.absent} absent</span></p>
        <ul className={styles.histogram} aria-label={`How ${a.name} marks are spread`}>{BANDS.map((b, i) => <li key={b}>
          <span>{b}</span>
          <span className={styles.track} aria-hidden="true"><span className={`${styles.fill} ${i === 0 ? styles.low : ""}`} style={{ width: `${100 * a.bands[i] / most}%` }} /></span>
          <span className={styles.count}>{a.bands[i]}<span className="sr-only"> student{a.bands[i] === 1 ? "" : "s"}</span></span>
        </li>)}</ul>
      </article>; }))}</div>
  </section>;
}
