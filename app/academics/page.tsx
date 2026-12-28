import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../chrome";
import { PageHeader } from "../page-header";
import { PartMissing } from "../part";
import { Provenance } from "../experience/ui-kit";
import { Icon } from "../experience/workspace-icon";
import { NeedsYou } from "../student/needs-you";
import { studentFacts } from "../../lib/student-facts";
import { academicSnapshot, type AcademicSnapshot, type SubjectSnapshot } from "../../lib/academic-snapshot";
import { formats, type Formats } from "../../lib/locale-format";
import { preferences } from "../../lib/preferences";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { dayWords, visibleActions } from "../../lib/student-actions";
import styles from "./academics.module.css";
import { dateFormat } from "../../lib/time-format";

// My academics: what needs the student, a short summary, then every current subject with its official figures, and what the student
// typed themselves kept apart. Each figure comes from the function behind the page it links to (lib/academic-snapshot.ts).
const FIRST = 6;
const classes = (n: number) => `${n} class${n === 1 ? "" : "es"}`;

export const metadata = { title: "My academics" };

export default async function Academics({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "student") notFound();
  const query = workspaceQuery(current), now = new Date();
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === "student")?.timezone ?? "UTC";
  const [data, chosen, facts] = await Promise.all([academicSnapshot(current, timezone, now), preferences(current), studentFacts(current, timezone)]);
  if (!data) notFound();
  const fmt = formats(chosen.locale, timezone), { actions, subjects, summary, missing } = data;
  const lost = (words: string) => missing.includes(words), unread = <strong data-kind="word">Not loaded</strong>;
  const { shown, more } = visibleActions(actions, FIRST);
  return <Chrome user={user} current={current} section="/academics">
    <PageHeader title="My academics" parent={{ href: `/?${query}`, label: "Today" }}
      context="Every subject you take now, in one place. Each figure is the same one you see on the page it links to." />
    <div className={styles.page}>
      <PartMissing what={missing} />
      <section id="needs-you" tabIndex={-1} className={`panel ${styles.needs}`} aria-labelledby="needs-you-title">
        <h2 id="needs-you-title"><Icon name="check" />What needs you</h2>
        {actions.length ? <>
          <NeedsYou items={shown} fmt={fmt} />
          {more > 0 && <details><summary>and {more} more</summary><NeedsYou items={actions.filter(a => !shown.includes(a))} fmt={fmt} compact /></details>}
        </> : !missing.length && <p className="empty-state">Nothing needs you right now. Changed classes, work that is due, exams and attendance to catch up on appear here.</p>}
      </section>

      <nav className="stat-tiles" aria-label="Academic summary">
        {summary.counted ? <a className="stat-tile" data-tone={summary.below ? "warning" : "success"} href="#subjects"><Icon name={summary.below ? "notice" : "check"} /><strong>{summary.below}</strong>
          <span>{summary.below === 1 ? "Subject" : "Subjects"} below the exam minimum, of {summary.counted} with attendance</span></a>
          : lost("your attendance") ? <a className="stat-tile" href="#subjects"><Icon name="clock" />{unread}<span>Your attendance</span></a>
          : <a className="stat-tile" href="#subjects"><Icon name="clock" /><strong data-kind="word">Not started</strong><span>Attendance begins when your teachers mark a class</span></a>}
        <Link className="stat-tile" href={`/assignments?${query}`}><Icon name="book" />{lost("your assignments") ? unread : <strong>{summary.open}</strong>}<span>Assignments to do</span></Link>
        <Link className="stat-tile" data-tone={summary.overdue ? "warning" : undefined} href={`/assignments?${query}#todo-overdue`}><Icon name="notice" />{lost("your assignments") ? unread : <strong>{summary.overdue}</strong>}<span>Overdue, not handed in</span></Link>
        <Link className="stat-tile" href={`/exams?${query}`}><Icon name="exam" />{lost("your exams") ? unread : <strong data-kind="word">{summary.exam ? dayWords(summary.exam.start, now, timezone) : "None yet"}</strong>}
          <span>{summary.exam ? `Next exam: ${summary.exam.course}` : lost("your exams") ? "Your next exam" : "No exam dates published"}</span></Link>
      </nav>

      <section className="panel" aria-labelledby="facts-title">
        <h2 id="facts-title"><Icon name="service" />Also yours</h2>
        <dl className={styles.facts}>{facts.map(fact => <div key={fact.key}><dt>{fact.label}</dt><dd><Link href={fact.href}>{fact.value}</Link><span className="meta">{fact.detail}</span></dd></div>)}</dl>
      </section>

      <section id="subjects" tabIndex={-1} className="panel" aria-labelledby="subjects-title">
        <h2 id="subjects-title"><Icon name="book" />Your subjects</h2>
        {subjects.length ? <>
          <p className="meta">Attendance is counted the way your exam eligibility counts it: absences excused by an approved exception or bus delay are left out.</p>
          <table className={styles.subjects} aria-label="Your subjects">
            <thead><tr><th scope="col">Subject</th><th scope="col">Attendance</th><th scope="col">Internal marks</th><th scope="col">Assignments</th><th scope="col">Next exam</th><th scope="col">Next class</th></tr></thead>
            <tbody>{subjects.map(s => <Subject key={s.id} s={s} query={query} fmt={fmt} now={now} timezone={timezone} />)}</tbody>
          </table>
          {subjects.some(s => s.plan?.can_ask_condonation || /condonation/i.test(s.plan?.advice ?? "")) && <p id="condonation" className="meta"><strong>What is condonation?</strong> The
            college can excuse a small attendance shortage when you had a good reason, such as illness, so that you can still write the exam. You ask for it, your department head
            looks at it first, and the principal decides. It is not automatic, so keep attending.</p>}
          <Provenance source="your college records" word="as of" time={fmt.time(now)} />
        </> : <p className="empty-state">You are not on any subject yet. Your HOD or the college office adds the subjects of your class.</p>}
      </section>

      <Own data={data} query={query} />
    </div>
  </Chrome>;
}

const standTag = { below: "tag tag-danger", edge: "tag tag-attention", ok: "tag" } as const;

function Subject({ s, query, fmt, now, timezone }: { s: SubjectSnapshot; query: string; fmt: Formats; now: Date; timezone: string }) {
  const { plan, marks, work, exam, nextClass } = s, score = marks.score;
  const day = (d: Date) => dateFormat("sv-SE", { dateStyle: "short", timeZone: timezone }).format(d);
  return <tr id={`subject-${s.id}`} tabIndex={-1}>
    <th scope="row"><Link href={`/courses/${s.id}?${query}`}>{s.course}</Link><span className="meta">{s.section}</span></th>
    <td data-label="Attendance">
      {plan?.counted ? <span className={styles.line}><Link href={`/timetable?${query}#attendance`}>{s.percent}% · {plan.present} of {classes(plan.counted)}</Link>
        {(s.stand === "below" || s.stand === "edge" || s.stand === "ok") && <span className={standTag[s.stand]}>{s.stand === "below" ? `Below ${plan.minimum}%` : s.stand === "edge" ? `Close to ${plan.minimum}%` : `At or above ${plan.minimum}%`}</span>}</span>
        : <Link href={`/timetable?${query}#attendance`}>No classes counted yet</Link>}
      {plan && plan.excused > 0 && <span className="meta">{plan.excused} excused absence{plan.excused === 1 ? "" : "s"} not counted</span>}
      <span className={s.stand === "below" || s.stand === "edge" ? styles.answer : "meta"}>{!plan || (!plan.counted && plan.remaining === null && plan.minimum !== null)
        ? "Your teacher marks attendance in class. Your HOD or the college office publishes the timetable." : plan.advice}</span>
      {plan?.can_ask_condonation && <Link href={`/eligibility?${query}`}>Ask for condonation</Link>}
      {s.target && <span className="meta">Planning target {s.target.percent}% · {s.target.source} (set by the college office; a goal, not the exam rule)</span>}
    </td>
    <td data-label="Internal marks">{!marks.published ? <span className="meta">Nothing published yet. Your teacher publishes these.</span>
      : <><Link href={`/marks?${query}`}>{score.counted ? `${score.scored} of ${score.max} (${score.percent}%)` : "Not marked for you yet"}</Link>
        <span className="meta">{score.weighted !== null && `Weighted ${score.weighted}% · `}{marks.published} assessment{marks.published === 1 ? "" : "s"} published</span></>}</td>
    <td data-label="Assignments">{!work.posted ? <span className="meta">None posted yet. Your teacher posts these.</span>
      : <><Link href={`/assignments?${query}${work.overdue ? "#todo-overdue" : ""}`}>{[work.open && `${work.open} to do`, work.overdue && `${work.overdue} overdue`].filter(Boolean).join(", ") || "All handed in"}</Link>
        {work.next && <span className="meta">Next due <time dateTime={work.next.deadline.toISOString()}>{fmt.dayMonth(work.next.deadline)}</time></span>}</>}</td>
    <td data-label="Next exam">{!exam ? <span className="meta">No date published yet. The college office publishes these.</span>
      : <><Link href={`/exams?${query}#exam-${exam.id}`}>{exam.title}</Link><span className="meta"><time dateTime={exam.start.toISOString()}>{fmt.dayMonth(exam.start)}</time> · {exam.room}</span></>}</td>
    <td data-label="Next class">{!nextClass ? <span className="meta">No class scheduled. Your HOD or the college office publishes the timetable.</span>
      : <><Link href={`/timetable?${query}&day=${day(nextClass.start)}&view=day&session=${nextClass.id}#class-details`}>{nextClass.start <= now ? "Now" : dayWords(nextClass.start, now, timezone)}</Link>
        <span className="meta"><time dateTime={nextClass.start.toISOString()}>{fmt.dayMonth(nextClass.start)}</time> · {nextClass.room}</span></>}</td>
  </tr>;
}

function Own({ data, query }: { data: AcademicSnapshot; query: string }) {
  const { results, goals } = data, latest = results?.semesters.at(-1);
  const goalDay = dateFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  return <section className={`panel ${styles.own}`} aria-labelledby="own-title">
    <h2 id="own-title"><Icon name="user" />Your own entries (not college records)</h2>
    <p className="meta">You typed these. Only you see your results, and the college does not check them. Your official grade card from VTU always decides.</p>
    <dl className={styles.figures}>
      <div><dt>CGPA</dt><dd>{results?.overall ? results.overall.cgpa.toFixed(2) : <span className="meta">No results added yet</span>}</dd></div>
      <div><dt>{latest ? `SGPA, semester ${latest.semester}` : "SGPA"}</dt><dd>{latest && latest.sgpa !== null ? latest.sgpa.toFixed(2) : <span className="meta">{latest ? "No credits entered" : "No results added yet"}</span>}</dd></div>
    </dl>
    <Link className={styles.more} href={`/results?${query}`}>{latest ? "Results and SGPA" : "Add your VTU results"} <span aria-hidden="true">→</span></Link>
    <h3>Your goals</h3>
    {goals.length ? <ul className="items">{goals.slice(0, 3).map(g => <li key={g.id}>{g.title}{g.target_on && <span className="meta"> · by {goalDay.format(new Date(`${g.target_on}T00:00:00Z`))}</span>}</li>)}</ul>
      : <p className="meta">You have not set a goal yet.</p>}
    <Link className={styles.more} href={`/learning?${query}`}>{goals.length > 3 ? `All ${goals.length} goals in My learning` : "My learning"} <span aria-hidden="true">→</span></Link>
  </section>;
}
