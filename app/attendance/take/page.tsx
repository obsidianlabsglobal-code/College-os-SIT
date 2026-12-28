import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { nextClass, sessionDetail } from "../../../lib/academic-day";
import { offerings } from "../../../lib/assignments";
import { localeDateFormat } from "../../../lib/locale-format";
import { inRollOrder, pickClass, rollSheetHref } from "../../../lib/roll-entry";
import { waitingClasses } from "../../../lib/roll-sheet";
import { account, scope, workspaceQuery, workspaces } from "../../../lib/scope";
import { Chrome } from "../../chrome";
import { HeldClassForm } from "../held-class-form";
import { nextWaiting } from "../next-waiting";
import { RollSheet } from "../roll-sheet";
import styles from "./take.module.css";

export const metadata: Metadata = { title: "Take attendance" };

// /attendance/take: one tap from anywhere to the roll sheet. Without a class it opens the one going on now (or the only one
// waiting); when that is not certain, the teacher picks from the classes that wait. With ?session= it shows that class.
export default async function TakeAttendance({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const [user, current] = await Promise.all([account(), scope(params.institution, params.role)]);
  if (current.role !== "faculty") notFound();
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === "faculty")!.timezone;
  const { now, waiting } = await waitingClasses(current);
  const home = `/?${workspaceQuery(current)}`;
  const when = localeDateFormat({ weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: timezone });
  const clock = localeDateFormat({ hour: "numeric", minute: "2-digit", timeZone: timezone });

  if (!params.session) {
    const picked = params.view === "all" ? null : pickClass(waiting, now);
    if (picked) redirect(rollSheetHref(current, picked.id));
    const [upcoming, taught] = await Promise.all([waiting.length ? null : nextClass(current), offerings(current)]);
    const teaching = taught.filter(c => !c.retired);
    return <Chrome user={user} current={current} section="/timetable" title="Take attendance" onAction><div className={styles.page}>
      <header className={styles.head}><h1>Take attendance</h1>
        <p className="meta">{waiting.length ? "Choose the class. These have started in the last 7 days and still need attendance." : "No class is waiting for attendance."}</p></header>
      {waiting.length > 0 && <ul className={styles.list} aria-label="Classes waiting for attendance">{[...waiting].sort((a, b) => Number(b.finish > now) - Number(a.finish > now)).map(c => <li key={c.id}>
        <Link href={rollSheetHref(current, c.id)} data-live={c.finish > now || undefined}><span><strong>{c.course} · {c.section}</strong><small>{when.format(c.start)} · {c.room}</small></span>
          {c.finish > now && <span className={styles.now}>Now</span>}</Link></li>)}</ul>}
      {!waiting.length && <div className="empty-state stack"><p>{upcoming ? `Your next class is ${upcoming.course} · ${upcoming.section}, ${when.format(upcoming.start)}. Attendance opens when it starts.` : "You have no class coming up on the timetable."}</p></div>}
      {teaching.length > 0 && <details className={`panel ${styles.held}`} open={!waiting.length}>
        <summary>Class not listed? Record attendance for a class you held</summary>
        <HeldClassForm current={current} timezone={timezone} now={now} teaching={teaching} /></details>}
      <nav className={styles.links} aria-label="More"><Link href={home}>Today</Link><Link href={`/timetable?${workspaceQuery(current)}&view=day`}>Timetable</Link></nav>
    </div></Chrome>;
  }

  const id = z.uuid().safeParse(params.session);
  const detail = id.success ? await sessionDetail(current, id.data) : null;
  if (!detail) notFound();
  const { row, learners } = detail;
  const title = `${row.course} · ${row.section}`, others = waiting.filter(c => c.id !== row.id).length;
  const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: timezone }).format(row.start);
  const covered = row.substitute_id !== null && row.substitute_id !== current.account;
  const closed = row.state === "cancelled" ? `This class was cancelled${row.change_reason ? `: ${row.change_reason}` : ""}. There is no attendance to take.`
    : row.state === "draft" ? "This class is not published yet." : covered ? `${row.substitute} is covering this class and records its attendance.`
    : row.start > now ? "Attendance opens when the class starts." : !learners.length ? "No active students are on this class list yet. Your department head or the college office adds them." : null;
  return <Chrome user={user} current={current} section="/timetable" title="Take attendance" onAction><div className={`${styles.page} ${closed ? "" : styles.sheetPage}`}>
    <header className={styles.head}><h1>{title}</h1>
      <p className="meta"><time dateTime={row.start.toISOString()}>{when.format(row.start)}</time> to {clock.format(row.finish)} · {row.room}{row.substitute_id === current.account ? ` · You are covering for ${row.teacher}` : ""}</p>
      <nav className={styles.links} aria-label="Attendance"><Link href={home}>Today</Link>
        {others > 0 && <Link href={`${rollSheetHref(current)}&view=all`}>{others === 1 ? "1 other class waits" : `${others} other classes wait`}</Link>}</nav></header>
    {closed ? <p className="empty-state">{closed}</p>
      : <RollSheet key={row.id} current={{ institution: current.institution, account: current.account }} session={row.id} revision={row.revision} learners={inRollOrder(learners)}
        correction={row.state === "conducted"} title={title} when={when.format(row.start)} next={nextWaiting(current, waiting, row.id, now, timezone)}
        selfHref={rollSheetHref(current, row.id)} homeHref={home} detailsHref={`/timetable?${workspaceQuery(current)}&day=${day}&view=day&session=${row.id}#class-details`} />}
  </div></Chrome>;
}
