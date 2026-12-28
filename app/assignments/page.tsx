import { subjectHue } from "../../lib/areas";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { studentAssignmentSummaries } from "../../lib/assignments";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { dueGroupLabels, dueGroups, dueIn, groupByDue, type DueGroup } from "../../lib/todo";
import { formats } from "../../lib/locale-format";
import { preferences } from "../../lib/preferences";
import { Chrome } from "../chrome";
import { PageHeader } from "../page-header";
import styles from "./todo.module.css";

type Row = Awaited<ReturnType<typeof studentAssignmentSummaries>>[number];

const hints: Record<DueGroup, string> = {
  overdue: "The deadline passed without a submission. Talk to your teacher if you have a reason.",
  week: "Due in the next seven days, soonest first.",
  later: "Due after the next seven days.",
  done: "Submitted work. Marks appear once your teacher publishes them.",
  before: "Their deadlines had passed before you joined this class. You don't have to hand them in.",
};

export const metadata = { title: "To-do" };

// Student To-do (Google Classroom's To-do, Linear's "My issues"): every published assignment on the student's current
// rosters, grouped by due state with counts. Teachers have the evaluation queue instead.
export default async function ToDo({ searchParams }: { searchParams: Promise<{ institution?: string; role?: string; view?: string }> }) {
  const [selection, user] = await Promise.all([searchParams, account()]);
  const current = await scope(selection.institution, selection.role);
  const query = workspaceQuery(current);
  if (current.role === "faculty") redirect(`/grading?${query}`);
  if (current.role !== "student") notFound();
  const [rows, chosen] = await Promise.all([studentAssignmentSummaries(current), preferences(current)]);
  const now = new Date();
  const groups = groupByDue(rows, now), shown: readonly DueGroup[] = groups.before.length ? [...dueGroups, "before"] : dueGroups;
  const timezone = rows[0]?.timezone ?? "Asia/Kolkata";
  const fmt = formats(chosen.locale, timezone);
  const status = (row: Row, group: DueGroup) => group === "done" ? (row.result_published_at ? "Marked" : "Submitted")
    : group === "overdue" ? "Missing" : group === "before" ? "Not needed" : dueIn(row.deadline, now, row.timezone);
  const open = groups.overdue.length + groups.week.length + groups.later.length;
  const board = selection.view === "board";
  const card = (row: Row, group: DueGroup) => <li key={row.id} data-group={group}>
    <Link className={styles.title} href={`/assignments/${row.id}?${query}`}>{row.title}</Link>
    <p className={`nx-subject ${styles.meta}`} data-hue={subjectHue(row.course)}>{row.course} · {row.section}</p>
    <p className={styles.due}><span className={styles.tag} data-group={group}>{status(row, group)}</span>
      <time dateTime={row.deadline.toISOString()}>{fmt.dayMonth(row.deadline)}</time></p>
  </li>;

  const list = (group: DueGroup) => <>
    <ul className={`${styles.cards} only-phone`}>{groups[group].map(row => card(row, group))}</ul>
    <div className="table-scroll only-laptop"><table className={styles.table} aria-label={`${dueGroupLabels[group]} assignments`}>
      <thead><tr><th scope="col">Assignment</th><th scope="col">Course</th><th scope="col">Due</th><th scope="col">Status</th></tr></thead>
      <tbody>{groups[group].map(row => <tr key={row.id}>
        <th scope="row"><Link className={styles.title} href={`/assignments/${row.id}?${query}`}>{row.title}</Link></th>
        <td><span className="nx-subject" data-hue={subjectHue(row.course)}>{row.course} · {row.section}</span></td>
        <td><time dateTime={row.deadline.toISOString()}>{fmt.dayMonth(row.deadline)}</time></td>
        <td><span className={styles.tag} data-group={group}>{status(row, group)}</span></td>
      </tr>)}</tbody>
    </table></div>
  </>;

  return <Chrome user={user} current={current} section="/">
    <PageHeader title="To-do" context="Assignments from all your courses, by when they are due." parent={{ href: `/?${query}`, label: "Today" }} />
    <div className={styles.page}>
      <nav className={styles.summary} aria-label="To-do summary">
        {shown.map(group => <a key={group} href={`#todo-${group}`} data-group={group} data-empty={groups[group].length ? undefined : "true"}>
          <strong>{groups[group].length}</strong><span>{dueGroupLabels[group]}</span></a>)}
      </nav>
      {rows.length > 0 && <nav className={styles.views} aria-label="To-do view">
        <Link href={`/assignments?${query}`} aria-current={board ? undefined : "page"}>List</Link>
        <Link href={`/assignments?${query}&view=board`} aria-current={board ? "page" : undefined}>Board</Link>
      </nav>}
      {rows.length > 0 && board ? <div className={styles.board}>{shown.map(group =>
        <section key={group} id={`todo-${group}`} tabIndex={-1} className={styles.column} data-group={group} aria-labelledby={`board-${group}`}>
          <h2 id={`board-${group}`}>{dueGroupLabels[group]} <span className={styles.count}>{groups[group].length}</span></h2>
          {groups[group].length ? <ul className={styles.cards}>{groups[group].map(row => card(row, group))}</ul>
            : <p className={styles.meta}>{group === "done" ? "Work you submit moves here." : "Nothing here."}</p>}
        </section>)}</div> : !rows.length ? <section className={styles.panel} aria-label="Nothing assigned yet">
        <h2>Nothing assigned yet</h2>
        <p className={styles.meta}>When a teacher publishes an assignment in one of your courses, it appears here with its due date.</p>
      </section> : <>
        {!open && <p className={styles.caught} role="status">You&rsquo;re all caught up. Nothing is waiting for a submission.</p>}
        {(["overdue", "week", "later"] as const).filter(group => groups[group].length).map(group =>
          <section key={group} id={`todo-${group}`} tabIndex={-1} className={styles.panel} data-group={group} aria-labelledby={`todo-${group}-title`}>
            <h2 id={`todo-${group}-title`}>{dueGroupLabels[group]} <span className={styles.count}>{groups[group].length}</span></h2>
            <p className={styles.meta}>{hints[group]}</p>
            {list(group)}
          </section>)}
        <section id="todo-done" tabIndex={-1} className={styles.panel} aria-labelledby="todo-done-title">
          {groups.done.length ? <details>
            <summary><h2 id="todo-done-title">Done <span className={styles.count}>{groups.done.length}</span></h2></summary>
            <p className={styles.meta}>{hints.done} <Link href={`/marks?${query}`}>See internal marks</Link></p>
            {list("done")}
          </details> : <><h2 id="todo-done-title">Done <span className={styles.count}>0</span></h2>
            <p className={styles.meta}>Work you submit moves here.</p></>}
        </section>
        {groups.before.length > 0 && <section id="todo-before" tabIndex={-1} className={styles.panel} aria-labelledby="todo-before-title">
          <details>
            <summary><h2 id="todo-before-title">{dueGroupLabels.before} <span className={styles.count}>{groups.before.length}</span></h2></summary>
            <p className={styles.meta}>{hints.before}</p>
            {list("before")}
          </details>
        </section>}
      </>}
    </div>
  </Chrome>;
}
