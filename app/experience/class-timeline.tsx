import Link from "next/link";
import { nextClass, timetable } from "../../lib/academic-day";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { Icon } from "./workspace-icon";
import { localeDateFormat } from "../../lib/locale-format";

export async function ClassTimeline({current, timezone, hasNext}: {current: Scope; timezone: string; /** Set by a page that already knows whether a class is coming up. */ hasNext?: boolean}) {
  const now = new Date();
  const day = new Intl.DateTimeFormat("sv-SE", {dateStyle:"short",timeZone:timezone}).format(now);
  const clock = localeDateFormat({timeStyle:"short",timeZone:timezone});
  const sessions = (await timetable(current,day,1)).filter(session => session.state !== "cancelled");
  const schedule = `/timetable?${workspaceQuery(current)}&day=${day}&view=day`;
  // No class today and none coming up: the class timetable has not been published yet.
  const unset = sessions.length === 0 && !(hasNext ?? await nextClass(current));
  return <section className="panel day-timeline" aria-label="Today's classes">
    <div className="row spread"><h2><Icon name="calendar" />Today’s classes</h2><Link href={`/timetable/grid?${workspaceQuery(current)}`}>My week</Link></div>
    {sessions.length === 0 ? <p className="meta">{unset ? "Your class timetable hasn’t been set up yet. Your HOD or the college office sets it up and publishes it." : "No classes today."}</p> :
      <ol>{sessions.map(session => <li key={session.id} data-state={session.state === "conducted" ? "recorded" : session.finish <= now ? "ended" : session.start <= now ? "live" : "upcoming"}>
        <time dateTime={session.start.toISOString()}>{clock.format(session.start)}</time>
        <div><Link href={`${schedule}&session=${session.id}#class-details`}>{session.course}</Link>
          <p className="meta">{session.room} · {session.state === "conducted" ? "Attendance recorded" :
            session.finish <= now ? "Ended" : session.start <= now ? "In progress" : "Upcoming"}</p>
          {session.substitute && <p className="meta">{session.substitute_id === current.account ? `You are covering for ${session.teacher}` : `Taken by ${session.substitute}`}</p>}</div>
      </li>)}</ol>}
  </section>;
}
