import { notFound } from "next/navigation";
import { z } from "zod";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { DoneNotice } from "../../done-notice";
import { ActionForm } from "../../forms";
import { sportOversightAction } from "../../actions/department-oversight";
import { sportOversight, studentsAwayForSport } from "../../../lib/sport-oversight";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { viewerLocale, localeDateFormat } from "../../../lib/locale-format";
import { EventMonths } from "../../experience/campus-extra-charts";

// DH-021: the HOD reviews sports activity for teams in their department's scope and sees who is away on a day.
const messages = { reviewed: "Marked as reviewed.", concern: "Concern recorded. The office, the coaches and the match official see it on the sports page." };
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date());

export const metadata = { title: "Department sports" };

export default async function DepartmentSports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["hod","faculty"].includes(current.role)) notFound();
  const picked = z.iso.date().safeParse(params.day);
  const day = picked.success ? picked.data : today();
  const [{ teams, activities }, away] = await Promise.all([sportOversight(current), studentsAwayForSport(current, day)]);
  const query = workspaceQuery(current);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const time = localeDateFormat({ timeStyle: "short", timeZone: "Asia/Kolkata" });
  return <Chrome user={user} current={current} section="/sports">
    <PageHeader title={current.role === "faculty" ? "Teaching and sports absences" : "Department sports"} parent={{ href: `/sports?${query}`, label: "Sports" }}
      context={current.role === "faculty" ? "Only your current learners with a match or approved travel overlapping a class you teach. These notices do not change attendance." : "Teams of your department, and open teams with your department's students selected. Reviews are recorded for the office and coaches; they do not change a fixture."} />
    <DoneNotice done={params.done} messages={messages} />

    <section className="panel stack" aria-labelledby="away-title">
      <h2 id="away-title">Students away for sports</h2>
      <form method="get" className="row" aria-label="Choose a day">
        {[...new URLSearchParams(query)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <label>Day<input type="date" name="day" defaultValue={day} required /></label>
        <button className="button secondary">Show this day</button>
      </form>
      <p className="meta">Matches and approved team travel on {day}, with the classes each student would miss, so teaching staff can plan.</p>
      {away.length ? <><ul className="items only-phone" aria-label="Students away cards">{away.map((row, index) => <li key={index}>
        <strong>{row.student}</strong> <span className="meta">{row.department} · {row.team}</span>
        <p>{row.activity === "match" ? "Match" : "Travel"}: {row.detail} · {when.format(new Date(row.starts_at))} – {when.format(new Date(row.ends_at))}</p>
        <p className="meta">{row.classes.length ? `Classes in this time: ${row.classes.map(c => `${c.title} at ${time.format(new Date(c.starts_at))}`).join(", ")}` : "No classes in this time"}</p>
      </li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Students away for sports">
        <caption>Matches and approved travel on {day}</caption>
        <thead><tr><th scope="col">Student and department</th><th scope="col">Team</th><th scope="col">Activity and time</th><th scope="col">Classes in this time</th></tr></thead>
        <tbody>{away.map((row,index)=><tr key={index}>
          <th scope="row"><p>{row.student}</p><p className="meta">{row.department}</p></th><td>{row.team}</td>
          <td>{row.activity === "match" ? "Match" : "Travel"}: {row.detail}<p className="meta">{when.format(new Date(row.starts_at))} – {when.format(new Date(row.ends_at))}</p></td>
          <td>{row.classes.length ? row.classes.map(c=>`${c.title} at ${time.format(new Date(c.starts_at))}`).join(", ") : "No classes in this time"}</td>
        </tr>)}</tbody>
      </table></div></> : <p className="empty-state">No students of your department are away for sports on this day.</p>}
    </section>

    {current.role === "hod" && <>
    {activities.length > 0 && <section className="panel stack" aria-labelledby="sports-calendar-title">
      <h2 id="sports-calendar-title">Fixtures and training by month</h2>
      <p className="meta">The same upcoming fixtures and training as the review list below. Tap a marked day to jump to it.</p>
      <EventMonths id="sports-day" title="Month calendar of fixtures and training" today={today()} locale={viewerLocale()}
        legend={[{ kind: "fixture", label: "Fixture", family: "sky" }, { kind: "training", label: "Training", family: "mint" }]}
        items={activities.map(a => ({ key: `${a.kind}-${a.id}-${a.department_id}`, kind: a.kind, family: a.kind === "fixture" ? "sky" as const : "mint" as const,
          day: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(a.starts_at)), time: time.format(new Date(a.starts_at)),
          title: a.title, detail: `${a.venue}${a.clashes.length ? ` · ${a.clashes.length === 1 ? "1 clash" : `${a.clashes.length} clashes`}` : ""}`,
          href: `#activity-${a.kind}-${a.id}-${a.department_id}` }))} />
    </section>}
    <section className="panel stack" aria-labelledby="review-title">
      <h2 id="review-title">Upcoming fixtures and training to review</h2>
      <p className="meta">Clashes list your department&apos;s selected players with a published class or exam at the same time.</p>
      {activities.length ? <ul className="items">{activities.map(activity => <li key={`${activity.kind}-${activity.id}-${activity.department_id}`} id={`activity-${activity.kind}-${activity.id}-${activity.department_id}`}>
        <article className="stack" aria-label={activity.title}>
          <div className="row spread"><h3>{activity.title}</h3><span className="tag">{activity.kind === "fixture" ? "Fixture" : "Training"}</span></div>
          <p className="meta">{activity.detail} · {when.format(new Date(activity.starts_at))} · {activity.venue} · {activity.department}</p>
          {activity.clashes.length ? <p><span className="tag tag-attention">{activity.clashes.length === 1 ? "1 clash" : `${activity.clashes.length} clashes`}</span>{" "}
            {activity.clashes.map(c => `${c.student} has ${c.kind === "exam" ? "an exam" : "a class"} (${c.title}) at ${time.format(new Date(c.starts_at))}`).join("; ")}</p>
            : <p className="meta">No class or exam clashes for your department&apos;s players.</p>}
          {activity.review ? <p><span className={activity.review.decision === "concern" ? "tag tag-attention" : "tag"}>{activity.review.decision === "concern" ? "Concern flagged" : "Reviewed"}</span>{" "}
            <span className="meta">by {activity.review.reviewer} · {when.format(new Date(activity.review.reviewed_at))}{activity.review.reason && ` · ${activity.review.reason}`}</span></p>
            : <p className="meta">Not reviewed yet</p>}
          <ActionForm action={sportOversightAction} context={current} operation="review" label="Save review" secondary>
            <input type="hidden" name="kind" value={activity.kind} /><input type="hidden" name="id" value={activity.id} />
            <input type="hidden" name="department" value={activity.department_id} /><input type="hidden" name="day" value={day} />
            <label>Review<select name="decision" defaultValue={activity.clashes.length ? "concern" : "reviewed"}>
              <option value="reviewed">Reviewed, no concern</option><option value="concern">Flag a concern</option></select></label>
            <label>Reason (needed for a concern)<input name="reason" maxLength={500} /></label>
          </ActionForm>
        </article></li>)}</ul> : <p className="empty-state">No upcoming fixtures or training for teams in your department&apos;s scope.</p>}
    </section>

    <section className="panel stack" aria-labelledby="teams-title">
      <h2 id="teams-title">Teams in your scope</h2>
      {teams.length ? <ul className="items">{teams.map(team => <li key={`${team.id}-${team.department_id}`}>
        <strong>{team.name}</strong> <span className="meta">{team.sport} · {team.team_department ?? "Open to all students"} · Coach: {team.coach ?? "not assigned"}</span>
        <p className="meta">{team.department} players: {team.members.length ? team.members.join(", ") : "none selected yet"}</p>
      </li>)}</ul> : <p className="empty-state">No teams in your department&apos;s scope.</p>}
    </section>
    </>}
  </Chrome>;
}
