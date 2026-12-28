import Link from "next/link";
import { DepartmentReplies } from "./replies";
import { notFound } from "next/navigation";
import { Chrome } from "../chrome";
import { PageHeader } from "../page-header";
import { DoneNotice } from "../done-notice";
import { ActionForm } from "../forms";
import { departmentClubAction } from "../actions/department-oversight";
import { departmentReplyPage, departmentClubCoordination } from "../../lib/club-departments";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { stateText } from "../clubverse/controls";
import { viewerLocale, localeDateFormat } from "../../lib/locale-format";
import { EventMonths, type Family } from "../experience/campus-extra-charts";

// DH-020: the HOD coordinates clubs the office linked to their department.
const palette: readonly Family[] = ["lavender", "sky", "mint", "apricot", "rose"];
const messages = { coordinator: "Faculty coordinator saved.", coordinator_cleared: "Faculty coordinator removed.", endorsed: "Event endorsed. The club leads see it on the club page.",
  returned: "Event returned with your reason. The club leads see it on the club page.", note: "Sent to the club leads." };

export const metadata = { title: "Department clubs" };

export default async function DepartmentClubs({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "hod") notFound();
  const replyPage=departmentReplyPage.safeParse({note:params.note,replyPage:params.replyPage??1});
  const { clubs, events, notes, teachers } = await departmentClubCoordination(current,replyPage.success?replyPage.data:{});
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  return <Chrome user={user} current={current} section="/">
    <PageHeader title="Department clubs" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context="Clubs the office has linked to your department. Your endorsement sits beside the club's own approvals; it does not approve or stop an event." />
    <DoneNotice done={params.done} messages={messages} />
    {!replyPage.success && <section className="panel"><p className="error" role="alert">Invalid reply page. Choose a page from 1 to 10000.</p><Link href={`/department-clubs?${workspaceQuery(current)}`}>Return to department clubs</Link></section>}
    {replyPage.success && replyPage.data.note && !notes.some(n=>n.id===replyPage.data.note) && <p role="alert">The requested department note is unavailable.</p>}
    {!clubs.length && <section className="panel"><p>No clubs are linked to your department yet. The office links a club from its club page.</p></section>}
    {events.length > 0 && <section className="panel stack" aria-labelledby="club-calendar-title">
      <h2 id="club-calendar-title">Department event calendar</h2>
      <p className="meta">Upcoming events of the clubs below, by month. Each club has its own colour; tap a marked day to jump to that day.</p>
      <EventMonths id="club-day" title="Month calendar of club events" today={new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date())} locale={viewerLocale()}
        legend={clubs.map((club, index) => ({ kind: club.id, label: club.name, family: palette[index % palette.length] }))}
        items={events.map(event => ({ key: event.id, kind: event.club_id, family: palette[Math.max(0, clubs.findIndex(c => c.id === event.club_id)) % palette.length],
          day: new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(event.starts_at)),
          time: localeDateFormat({ timeStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(event.starts_at)),
          title: event.title, detail: `${event.location} · ${stateText(event.state)}${event.endorsement ? "" : " · not yet endorsed"}`, href: `#event-${event.id}` }))} />
    </section>}
    {clubs.map(club => {
      const clubEvents = events.filter(event => event.club_id === club.id);
      const clubNotes = notes.filter(note => note.club_id === club.id);
      const options = teachers.filter(teacher => teacher.department_id === club.department_id);
      const active = club.state === "active";
      return <section key={club.id} id={`club-${club.id}`} className="panel stack" aria-labelledby={`club-title-${club.id}`}>
        <div className="row spread"><h2 id={`club-title-${club.id}`}>{club.name}</h2><span className={active ? "tag" : "tag tag-attention"}>{stateText(club.state)}</span></div>
        <p className="meta">{club.department} · {club.members} active members · Faculty coordinator: {club.coordinator ?? "not named"}</p>
        {!active && <p className="meta">The club is not active, so department actions are paused until the office reactivates it.</p>}
        {active && <details><summary>{club.coordinator ? "Change faculty coordinator" : "Name a faculty coordinator"}</summary>
          <ActionForm action={departmentClubAction} context={current} operation="coordinator" label="Save coordinator">
            <input type="hidden" name="club" value={club.id} />
            <label>Faculty coordinator<select name="teacher" defaultValue={club.coordinator_id ?? ""}>
              <option value="">No coordinator</option>
              {options.map(teacher => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}</select></label>
            <p className="meta">Only teachers currently teaching a course in {club.department} can be named.</p>
          </ActionForm>
        </details>}

        <h3>Upcoming events</h3>
        {!clubEvents.length && <p className="empty-state">No upcoming events submitted by this club.</p>}
        <ul className="items">{clubEvents.map(event => <li key={event.id} id={`event-${event.id}`}><article className="stack" aria-label={event.title}>
          <div className="row spread"><strong>{event.title}</strong><span className="tag">{stateText(event.state)}</span></div>
          <p className="meta">{event.location} · {when.format(new Date(event.starts_at))} – {when.format(new Date(event.ends_at))}</p>
          {event.endorsement ? <p><span className={event.endorsement.decision === "returned" ? "tag tag-attention" : "tag"}>{event.endorsement.decision === "endorsed" ? "Endorsed" : "Returned"}</span>{" "}
            <span className="meta">by {event.endorsement.decided_by} · {when.format(new Date(event.endorsement.decided_at))}{event.endorsement.reason && ` · ${event.endorsement.reason}`}</span></p>
            : <p className="meta">Not yet endorsed by the department</p>}
          {active && <ActionForm action={departmentClubAction} context={current} operation="endorse" label="Save department position" secondary>
            <input type="hidden" name="club" value={club.id} /><input type="hidden" name="event" value={event.id} />
            <label>Department position<select name="decision" defaultValue="endorsed"><option value="endorsed">Endorse</option><option value="returned">Return to the club</option></select></label>
            <label>Reason (needed to return)<input name="reason" maxLength={500} /></label>
          </ActionForm>}
        </article></li>)}</ul>

        <h3>Notes and requests to the club leads</h3>
        {active && <ActionForm action={departmentClubAction} context={current} operation="note" label="Send to club leads">
          <input type="hidden" name="club" value={club.id} />
          <label>Type<select name="kind" defaultValue="note"><option value="note">Note</option><option value="request">Request</option></select></label>
          <label>Message<textarea name="body" required maxLength={1000} /></label>
        </ActionForm>}
        {replyPage.success && (!replyPage.data.note || notes.some(n=>n.id===replyPage.data.note)) && (clubNotes.length ? <ul className="items">{clubNotes.map(note => <li key={note.id} id={`department-note-${note.id}`}>
          <strong>{note.kind === "request" ? "Request" : "Note"}</strong> <span className="meta">{note.author} · {when.format(new Date(note.created_at))}</span>
          <p className="prose-text">{note.body}</p>
          <DepartmentReplies note={note} current={current} base="/department-clubs" page={replyPage.data}/>
        </li>)}</ul> : <p className="meta">Nothing sent yet.</p>)}
      </section>;
    })}
  </Chrome>;
}
