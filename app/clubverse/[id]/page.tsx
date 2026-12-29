import { CountBars } from "../../experience/charts";
import { DepartmentReplies } from "../../department-clubs/replies";
import { departmentClubAction } from "../../actions/department-oversight";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { z } from "zod";
import { Chrome } from "../../chrome";
import { PreparedMessage } from "../../experience/prepared-message";
import { clubEventMessage } from "../../../lib/prepared-message";
import { ExperienceHeading } from "../../experience/heading";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { clubActivityLabels } from "../../../lib/club-activity";
import { clubRecords } from "../../../lib/club-records";
import { ClubRecords } from "../records";
import { clubProjects } from "../../../lib/club-projects";
import { ClubProjects } from "../projects";
import { clubs, clubView } from "../../../lib/club-views";
import { clubFinance } from "../../../lib/club-finance";
import { ClubFinancePanel } from "../finance";
import { clubElections } from "../../../lib/club-elections";
import { governanceRecord, recognitionView } from "../../../lib/club-recognition";
import { ClubGovernance } from "../governance";
import { clubEventAnalytics, eventOperations } from "../../../lib/club-event-operations";
import { ClubEventOperations } from "../event-operations";
import { eventExtras } from "../../../lib/club-events";
import { clubNotices } from "../../../lib/club-notices";
import { clubTasks } from "../../../lib/club-tasks";
import { departmentReplyPage, clubDepartment, clubDepartmentRecords } from "../../../lib/club-departments";
import { departmentSwitches } from "../../../lib/active-departments";
import { ActionForm } from "../../forms";
import { clubEventAction } from "../../actions/club-events";
import { ClubForm, EventFields, stateText } from "../controls";
import { localeDateFormat } from "../../../lib/locale-format";
import { Funnel, Meter } from "../../experience/design-charts";
import { Checklist, EventHero, QrSheet, TermTimeline } from "../../experience/campus-life-charts";
import { checkinLink, checkinStates } from "../../../lib/club-checkin";

const actions: Record<string, readonly string[]> = {
  draft:["pending_approval","cancelled"], approved:["published","cancelled"], published:["registration_open","cancelled"],
  registration_open:["registration_closed","cancelled"], registration_closed:["in_progress","cancelled"], in_progress:["completed","cancelled"],
};
const eventLabels: Record<string,string> = {
  pending_approval:"Submit event for approval", approved:"Approve event", published:"Publish event",
  registration_open:"Open registration", registration_closed:"Close registration", in_progress:"Start event",
  completed:"Complete event", cancelled:"Cancel event",
};

// cache(): the title and the page share one read of the club, with the same access check.
const open = cache(async (id: string, institution?: string, role?: string, event?: string, page?: string) => {
  if (!z.uuid().safeParse(id).success) notFound();
  const current = await scope(institution, role);
  if (!["student","faculty","admin"].includes(current.role)) notFound();
  const selectedEvent = z.uuid().safeParse(event), selectedPage = z.coerce.number().int().min(0).max(200).safeParse(page ?? 0);
  const view = await clubView(current,id,selectedEvent.success ? { event:selectedEvent.data,page:selectedPage.success ? selectedPage.data : 0 } : undefined);
  return view ? { current,view } : notFound();
});
export async function generateMetadata({ params,searchParams }: { params: Promise<{ id:string }>; searchParams: Promise<Record<string,string | undefined>> }) {
  const [{ id },s] = await Promise.all([params,searchParams]);
  return { title: (await open(id,s.institution,s.role,s.participants,s.page).catch(() => null))?.view.club.name ?? "Club" };
}

export default async function ClubHome({ params,searchParams }: {
  params: Promise<{ id:string }>; searchParams: Promise<Record<string,string | undefined>>;
}) {
  const [{ id },selection,user] = await Promise.all([params,searchParams,account()]);
  const { current,view } = await open(id,selection.institution,selection.role,selection.participants,selection.page);
  const replyPage=departmentReplyPage.safeParse({note:selection.note,replyPage:selection.replyPage??1});
  const { club,member,lead,officer,events,people,grants,candidates,registrations,handovers,advisors } = view;
  const key = { club:id };
  const admin = current.role === "admin";
  const active = club.club_state === "active";
  const date = localeDateFormat({ dateStyle:"medium",timeStyle:"short",timeZone:club.timezone });
  const query = workspaceQuery(current);
  const [extras,notices,tasks,linked,departments,analytics,operations,elections,governance,recognition,finance,projects,partners,records,departmentRecords] = await Promise.all([eventExtras(current,id,events.map(event => event.id),officer),clubNotices(current,id),clubTasks(current,id),
    clubDepartment(current,id),admin ? departmentSwitches(current) : Promise.resolve([]),
    admin || officer ? clubEventAnalytics(current,id) : Promise.resolve(null), eventOperations(current,id,events.map(e=>e.id)), clubElections(current,id), governanceRecord(current,id),
    lead ? recognitionView(current) : Promise.resolve(null), admin || officer ? clubFinance(current,id) : Promise.resolve([]),
    clubProjects(current,id),officer ? clubs(current,"","").then(view=>view.recognized.filter(peer=>peer.id!==id)) : Promise.resolve([]),
    member || admin ? clubRecords(current,id) : Promise.resolve({meetings:[],archive:[],achievements:[],sources:[]}),
    clubDepartmentRecords(current,id,events.map(event => event.id),replyPage.success?replyPage.data:{})]);
  return <Chrome user={user} current={current} section="/clubverse">
    <ExperienceHeading title={club.name} context={club.template ? `${club.category} · ${club.template}` : club.category} parent={{ href:`/clubverse?${query}`,label:"CLUBVERSE" }} />
    <div className="grid">
      <div className="stack">
        <section className="panel stack">
          <div className="row"><h2>About this club</h2><span className="tag">{club.club_state}</span></div>
          <p className="prose-text">{club.purpose}</p>
          {club.affiliation && <p>Recognized professional affiliation: {club.affiliation}</p>}
          <div><h3>Membership and activities</h3><p className="prose-text">{club.rules}</p>
            <p className="meta">{club.audience === "campus" ? "Students and faculty" : club.audience} · {stateText(club.joining)}</p></div>
          {club.member_state && !admin && <p role="status">Membership · {stateText(club.member_state)}</p>}
          {!admin && active && !member && club.member_state !== "requested" && (club.joining !== "invitation" || club.member_state === "invited") &&
            <ClubForm current={current} operation="join" label={club.member_state === "invited" ? "Accept invitation" : club.joining === "open" ? "Join club" : "Request membership"} values={key} />}
          {member && !lead && <ClubForm current={current} operation="membership" label="Leave club" values={{ ...key,person:current.account,next:"ended" }} />}
          {advisors.length > 0 && <p>Faculty advisors: {advisors.map(advisor => advisor.name).join(", ")}</p>}
          {linked && <p className="meta">Departmental association · {linked.name}{linked.coordinator && ` · Faculty coordinator: ${linked.coordinator}`}</p>}
          {admin && <ActionForm action={clubEventAction} context={current} operation="department" label="Save department link" secondary>
            <input type="hidden" name="club" value={id} />
            <label>Department<select name="department" defaultValue={linked?.id ?? ""}><option value="">Not a departmental club</option>
              {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
          </ActionForm>}
          {admin && club.club_state !== "archived" && <ClubForm current={current} operation="club-state" label="Update club status" values={key}>
            <label>Club status<select name="next"><option value={active ? "suspended" : "active"}>{active ? "Suspend" : "Reactivate"}</option><option value="archived">Archive permanently</option></select></label>
          </ClubForm>}
        </section>
        {!replyPage.success && <section className="panel"><p className="error" role="alert">Invalid reply page. Choose a page from 1 to 10000.</p><Link href={`/clubverse/${id}?${query}`}>Return to the club</Link></section>}
        {replyPage.success && replyPage.data.note && !departmentRecords?.notes.some(n=>n.id===replyPage.data.note) && <p role="alert">The requested department note is unavailable.</p>}
        {replyPage.success && (!replyPage.data.note || departmentRecords?.notes.some(n=>n.id===replyPage.data.note)) && departmentRecords && departmentRecords.notes.length > 0 && <section className="panel stack" aria-labelledby="department-notes">
          <h2 id="department-notes">From the department</h2>
          <p className="meta">Notes and requests from the head of {linked?.name ?? "the linked department"} to the club leads.</p>
          <ul className="items">{departmentRecords.notes.map(note => <li key={note.id} id={`department-note-${note.id}`}>
            <strong>{note.kind === "request" ? "Request" : "Note"}</strong> <span className="meta">{note.author} · {date.format(note.created_at)}</span>
            <p className="prose-text">{note.body}</p>
            <DepartmentReplies note={note} current={current} base={`/clubverse/${id}`} page={replyPage.data}/>
            {officer && active && <details><summary>Reply to the department</summary>
              <ActionForm action={departmentClubAction} context={current} operation="reply" label="Send reply">
                <input type="hidden" name="club" value={id}/><input type="hidden" name="note" value={note.id}/>
                <label>Reply<textarea name="body" maxLength={1000} required/></label>
              </ActionForm>
            </details>}
          </li>)}</ul>
        </section>}
        {(notices.length > 0 || (officer && active)) && <section className="panel stack" aria-labelledby="club-notices">
          <h2 id="club-notices">Notices</h2>
          {!notices.length && <p className="empty-state">No current notices.</p>}
          <ul className="items">{notices.map(notice => <li key={notice.id}>
            <strong>{notice.title}</strong> <span className="meta">{notice.audience === "members" ? "Members" : "Everyone eligible"} · until {notice.expires_on} · {notice.author}</span>
            <p className="prose-text">{notice.body}</p>
            {officer && <ActionForm action={clubEventAction} context={current} operation="notice-withdraw" label="Withdraw notice" secondary>
              <input type="hidden" name="club" value={id} /><input type="hidden" name="notice" value={notice.id} /></ActionForm>}
          </li>)}</ul>
          {officer && active && <details><summary>Post a notice</summary>
            <ActionForm action={clubEventAction} context={current} operation="notice" label="Post notice">
              <input type="hidden" name="club" value={id} />
              <label>Title<input name="title" required maxLength={120} /></label>
              <label>Notice<textarea name="body" required maxLength={4000} /></label>
              <label>Who sees it<select name="audience"><option value="members">Club members</option><option value="eligible">Everyone eligible for the club</option></select></label>
              <label>Show until<input type="date" name="expires" required /></label>
            </ActionForm>
          </details>}
        </section>}
        {member && <section className="panel stack" aria-labelledby="club-tasks">
          <h2 id="club-tasks">Meeting decisions and tasks</h2>
          {!tasks.length && <p className="empty-state">No open tasks.</p>}
          <ul className="items">{tasks.map(task => <li key={task.id}>
            <strong>{task.decision}</strong> <span className="meta">{task.owner} · due {task.due_on}{task.overdue ? " · overdue" : ""}{task.done ? " · done" : ""} · decided {task.decided_on}{task.meeting&&` · ${task.meeting}`}</span>
            {!task.done && task.owner_id === current.account && <ActionForm action={clubEventAction} context={current} operation="task-done" label="Mark done" secondary>
              <input type="hidden" name="club" value={id} /><input type="hidden" name="task" value={task.id} /></ActionForm>}
          </li>)}</ul>
          {officer && active && <details><summary>Record a decision</summary>
            <ActionForm action={clubEventAction} context={current} operation="task" label="Add task">
              <input type="hidden" name="club" value={id} />
              <label>Meeting date<input type="date" name="decided" required /></label>
              {records.meetings.some(m=>m.minutes) && <label>Link to recorded minutes (optional)<select name="meeting">
                <option value="">No meeting record</option>{records.meetings.filter(m=>m.minutes).map(m=><option key={m.id} value={m.id}>{m.title} · {m.day}</option>)}
              </select></label>}
              <label>Decision<input name="decision" required maxLength={500} /></label>
              <label>Owner<select name="owner" required>{people.filter(p => p.state === "active").map(p => <option key={p.account_id} value={p.account_id}>{p.name}</option>)}</select></label>
              <label>Due<input type="date" name="due" required /></label>
            </ActionForm>
          </details>}
        </section>}
        <section className="panel stack">
          <h2>Events</h2>
          {analytics && <details><summary>Club event outcomes</summary><dl className="items">
            <dt>Completed events</dt><dd>{analytics.completed}</dd>
            <dt>Verified attendance</dt><dd>{analytics.verified} of {analytics.registered} registrations</dd>
            <dt>Completed community service events</dt><dd>{analytics.service}</dd>
            <dt>Published outcome reports</dt><dd>{analytics.reports}</dd>
          </dl>
          <Funnel title="From registration to verified attendance (completed events)" stages={[{ label:"registered",value:analytics.registered },
            { label:"attended (checked in or verified)",value:analytics.attended },{ label:"verified by an officer",value:analytics.verified }]} />
          <CountBars title="Members by how many events they attended" unit="members"
            rows={analytics.attendance.map(h => ({ key: String(h.events), label: h.events >= 5 ? "5 or more events" : `${h.events} ${h.events === 1 ? "event" : "events"}`, count: h.members }))} /></details>}
          {(() => { const now = new Date(); const next = events.filter(e => e.ends_at > now && e.published_at !== null && !["draft","cancelled","completed"].includes(e.state))
              .sort((a,b) => a.starts_at.getTime()-b.starts_at.getTime())[0];
            return next && <EventHero href={`#event-${next.id}`} title={next.title} starts={next.starts_at} ends={next.ends_at} timeZone={club.timezone}
              location={next.location} state={stateText(next.state)} taken={extras.get(next.id)?.taken ?? null} capacity={next.capacity} now={now} />; })()}
          {!events.length && <p className="empty-state">No events are available in this view.</p>}
          {events.map(event => {
            const values = { ...key,id:event.id,revision:event.revision };
            const transitions = officer ? actions[event.state] ?? [] : [];
            const available = admin && active && event.state === "pending_approval" && event.author_id !== current.account ? ["approved",...transitions] : transitions;
            const attendance = registrations.filter(registration => registration.event_id === event.id);
            return <article key={event.id} id={`event-${event.id}`} className="club-record stack">
              <div><h3>{event.title}</h3><span className="tag">{stateText(event.state)}</span></div>
              {officer && <Link href={`/clubverse/booking?${query}&event=${event.id}`}>Manage booking</Link>}
              {event.activity_kind !== "general" && <p className="meta">{clubActivityLabels[event.activity_kind]}</p>}
              <p>{event.location} · {date.format(event.starts_at)} – {date.format(event.ends_at)}</p>
              <p className="meta">Capacity {event.capacity} · {event.audience === "club" ? "Members only" : "Eligible students"}</p>
              {attendance.length > 0 && event.capacity > 0 && <Meter value={attendance.length} max={event.capacity} family={attendance.length >= event.capacity ? "apricot" : "lavender"}
                label={`${attendance.length} of ${event.capacity} places registered`} />}
              {(() => { const position = departmentRecords?.endorsements.get(event.id); return position && <p><span className={position.decision === "returned" ? "tag tag-attention" : "tag"}>
                {position.decision === "endorsed" ? "Endorsed by the department" : "Returned by the department"}</span>{" "}
                <span className="meta">{position.decided_by} · {date.format(new Date(position.decided_at))}{position.reason && ` · ${position.reason}`}</span></p>; })()}
              <p className="prose-text">{event.requirements}</p>
              {officer && active && ["published","registration_open","registration_closed"].includes(event.state) &&
                event.starts_at>new Date() && <PreparedMessage title="Event announcement" buttonLabel="Copy event announcement"
                  description={event.audience==="club" ? "Share only with club members. Check the published event before posting." :
                    "Share with the eligible student audience. Check the published event before posting."}
                  message={clubEventMessage({club:club.name,title:event.title,when:`${date.format(event.starts_at)} – ${date.format(event.ends_at)} · ${club.timezone}`,
                    venue:event.location,audience:event.audience==="club" ? "club":"institution",registrationOpen:event.state==="registration_open"})} />}
              {event.registered && <p>{event.verified ? "Participation verified" : "Registered · participation unverified"}</p>}
              {event.total != null && <p>{event.total} registered · {event.attended} verified participants</p>}
              {officer && event.checked_in != null && event.checked_in > 0 && <p className="meta">{event.checked_in} checked in with the QR code</p>}
              {officer && active && (checkinStates as readonly string[]).includes(event.state) && event.ends_at > new Date() && (() => {
                const link = checkinLink(current.institution,event.id);
                return <details><summary>Check-in QR code</summary>
                  {link ? <QrSheet link={link} title={event.title} registered={event.total ?? 0} checkedIn={event.checked_in ?? 0} verified={event.attended ?? 0}
                    window={`Check-in opens an hour before the start (${date.format(new Date(event.starts_at.getTime()-3600000))}) and closes when the event ends (${date.format(event.ends_at)}).`} />
                    : <p className="empty-state">The check-in code is unavailable on this server.</p>}
                </details>; })()}
              {(() => {
                const extra = extras.get(event.id);
                const ref = { club:id,event:event.id };
                const open = active && current.role === "student" && event.state === "registration_open" && new Date(event.starts_at) > new Date();
                const full = (extra?.taken ?? 0) >= event.capacity;
                const hidden = Object.entries(ref).map(([name,value]) => <input key={name} type="hidden" name={name} value={value} />);
                return <>
                  {extra?.my_place && <p role="status">On the waitlist · place {extra.my_place} of {extra.waiting}</p>}
                  {open && !event.registered && !extra?.my_place && !full && <ClubForm current={current} operation="register" label="Register for event" values={values} />}
                  {open && !event.registered && !extra?.my_place && full &&
                    <ActionForm action={clubEventAction} context={current} operation="waitlist" label="Join the waitlist">{hidden}<p className="meta">This event is full.</p></ActionForm>}
                  {active && current.role === "student" && (extra?.my_place || (event.registered && !event.verified && ["registration_open","registration_closed"].includes(event.state) && new Date(event.starts_at) > new Date())) &&
                    <ActionForm action={clubEventAction} context={current} operation="withdraw" label={extra?.my_place ? "Leave the waitlist" : "Give up my seat"} secondary>{hidden}</ActionForm>}
                  {active && current.role === "student" && event.registered && event.state === "completed" && !extra?.my_feedback &&
                    <ActionForm action={clubEventAction} context={current} operation="feedback" label="Send feedback">{hidden}
                      <label>How was it?<select name="rating" defaultValue="4">{[5,4,3,2,1].map(n => <option key={n} value={n}>{n} of 5</option>)}</select></label>
                      <label>What should change next time? (optional)<textarea name="comment" maxLength={1000} /></label>
                    </ActionForm>}
                  {extra?.my_feedback && <p className="meta">Thanks for your feedback.</p>}
                  {officer && (extra?.waiting ?? 0) > 0 && <p className="meta">{extra!.waiting} waiting</p>}
                  {officer && event.state === "completed" && <section aria-label={`Feedback for ${event.title}`}>
                    <p>{extra?.responses ? `Feedback · ${extra.responses} responses · average ${extra.average} of 5` : "No feedback yet"}</p>
                    {!!extra?.comments.length && <ul className="items">{extra.comments.map((comment,index) => <li key={index}>{comment}</li>)}</ul>}
                  </section>}
                </>;
              })()}
              <ClubEventOperations current={current} club={id} event={event.id} state={event.state} timezone={club.timezone}
                officer={officer} people={people} data={operations}/>
              {available.length > 0 && <ClubForm current={current} operation="event-state" label="Update event status" values={values}>
                <label>Next event status<select name="next">{available.map(next=><option key={next} value={next}>{eventLabels[next]}</option>)}</select></label>
              </ClubForm>}
              {officer && event.total > 0 && view.participantEvent !== event.id && <Link href={`/clubverse/${id}?${query}&participants=${event.id}#event-${event.id}`}>View participants</Link>}
              {officer && view.participantEvent === event.id && <details><summary>Participants and evidence</summary>
                <ul className="items">{attendance.map(person => <li key={person.account_id}>
                  <strong>{person.name}</strong> <span className="meta">{person.verified_at ? "Verified" : "Unverified"}{person.checked_in_at && ` · checked in ${date.format(person.checked_in_at)}`}</span>
                  {person.evidence && <p className="prose-text">{person.evidence}</p>}
                  {!person.verified_at && person.account_id !== current.account && ["in_progress","completed"].includes(event.state) &&
                    <ClubForm current={current} operation="verify" label="Verify participation" values={{ ...values,person:person.account_id }}>
                      <label>Attendance evidence<input name="note" required maxLength={2000}
                        defaultValue={person.checked_in_at ? `Checked in with the event QR code at ${date.format(person.checked_in_at)}` : undefined} /></label>
                    </ClubForm>}
                </li>)}</ul>
                <nav className="row" aria-label="Participant pages">
                  {view.participantPage>0 && <Link href={`/clubverse/${id}?${query}&participants=${event.id}&page=${view.participantPage-1}#event-${event.id}`}>Previous page</Link>}
                  {view.moreParticipants && <Link href={`/clubverse/${id}?${query}&participants=${event.id}&page=${view.participantPage+1}#event-${event.id}`}>Next page</Link>}
                </nav>
              </details>}
            </article>;
          })}
        </section>
      </div>
      <div className="stack">
        {member && <section className="panel"><h2>Member area</h2><p>Member events appear in Events. Registration and attendance are tracked separately.</p></section>}
        {officer && <section className="panel stack"><h2>Organizer console</h2><Link href={`/aura?${query}&club=${id}`}>Plan an event with AURA</Link>
          <ClubForm current={current} operation="event-draft" label="Save event draft" values={key}>
            <EventFields timezone={club.timezone} category={club.category_id} />
          </ClubForm>
        </section>}
        <ClubRecords current={current} club={id} officer={officer} member={member} data={records} timezone={club.timezone}/>
        <ClubProjects current={current} club={id} clubName={club.name} category={club.category_id} officer={officer} data={projects} partners={partners}/>
        <ClubFinancePanel current={current} club={id} officer={officer} records={finance}/>
        <ClubGovernance current={current} club={id} timezone={club.timezone} record={governance} data={elections}
          lead={lead} policyAllowsElections={recognition?.policy?.elections_allowed??false} people={people}/>
        {officer && <section className="panel stack"><h2>Membership management</h2>
          {candidates.length > 0 && <ClubForm current={current} operation="membership" label="Invite member" values={{ ...key,next:"invited" }}>
            <label>Invite person<select name="person">{candidates.map(person => <option key={person.account_id} value={person.account_id}>{person.name}</option>)}</select></label>
          </ClubForm>}
          <ul className="items">{people.map(person => <li key={person.account_id}>
            <strong>{person.name}</strong> · {person.state}
            {person.state === "requested" && <ClubForm current={current} operation="membership" label="Review membership" values={{ ...key,person:person.account_id }}>
              <label>Membership decision<select name="next"><option value="active">Approve membership</option><option value="declined">Decline request</option></select></label>
            </ClubForm>}
            {person.state === "active" && person.account_id !== current.account && person.account_id !== club.lead_id &&
              <ClubForm current={current} operation="membership" label="End membership" values={{ ...key,person:person.account_id,next:"ended" }} />}
          </li>)}</ul>
        </section>}
        {lead && <section className="panel stack"><h2>Officer grants</h2>
          {people.some(person => person.state === "active" && person.account_id !== current.account) &&
            <ClubForm current={current} operation="grant" label="Grant club role" values={key}>
              <label>Active member<select name="person">{people.filter(person => person.state === "active" && person.account_id !== current.account)
                .map(person => <option key={person.account_id} value={person.account_id}>{person.name}</option>)}</select></label>
              <label>Club role<select name="kind"><option value="officer">Officer</option><option value="advisor">Faculty advisor</option></select></label>
              <label>Officer term starts (optional)<input name="starts" type="date"/></label>
              <label>Officer term ends (optional)<input name="ends" type="date"/></label>
            </ClubForm>}
          <TermTimeline terms={grants.map(g => ({ id:g.id,name:g.name,kind:g.kind,from:g.valid_from,until:g.valid_until }))} now={new Date()} timeZone={club.timezone} />
          {grants.map(grant => <div key={grant.id}><p>{grant.name} · {grant.kind === "advisor" ? "Faculty advisor" : "Officer"}</p>
            {grant.valid_until && <p>{date.format(grant.valid_from)} – {date.format(grant.valid_until)} · {grant.valid_until<=new Date()?"Expired":grant.valid_from>new Date()?"Scheduled":"Current term"}</p>}
            <ClubForm current={current} operation="revoke" label="End club grant" values={{ ...key,grant:grant.id }} />
          </div>)}
        </section>}
        {(lead || admin) && <section className="panel stack"><h2>Leadership handover</h2>
          {lead && people.some(person => person.state === "active" && person.account_id !== current.account) && !handovers.some(item => !item.approved_at && !item.cancelled_at) &&
            <ClubForm current={current} operation="handover" label="Submit handover" values={key}>
              <label>Incoming lead<select name="person">{people.filter(person => person.state === "active" && person.account_id !== current.account)
                .map(person => <option key={person.account_id} value={person.account_id}>{person.name}</option>)}</select></label>
              <label>Handover documentation<textarea name="note" maxLength={4000} required /></label>
            </ClubForm>}
          {handovers.map(handover => <div key={handover.id} id={`item-${handover.id}`}>
            <h3>{handover.name} · {handover.approved_at ? "Approved" : handover.cancelled_at ? "Cancelled" : "Awaiting approval"}</h3>
            <Checklist title={`Handover checklist for ${handover.name}`} items={[
              { key:"incoming",label:"Incoming lead chosen",state:"done",detail:handover.name },
              { key:"notes",label:"Handover documentation written",state:handover.notes.trim() ? "done" : "missing",detail:handover.notes.trim() ? "Shown below" : undefined },
              { key:"office",label:"College office approval",state:handover.approved_at ? "done" : handover.cancelled_at ? "stopped" : "waiting",
                detail:handover.approved_at ? date.format(handover.approved_at) : handover.cancelled_at ? `Handover cancelled ${date.format(handover.cancelled_at)}` : "The office approves the transfer" },
              { key:"transfer",label:"Leadership moves to the incoming lead",state:handover.approved_at ? "done" : handover.cancelled_at ? "stopped" : "waiting" },
            ]} />
            <p className="prose-text">{handover.notes}</p>
            {admin && active && !handover.approved_at && !handover.cancelled_at && <ClubForm current={current} operation="approve-handover" label="Approve leadership transfer" values={{ ...key,id:handover.id }} />}
            {active && !handover.approved_at && !handover.cancelled_at && <ClubForm current={current} operation="cancel-handover" label="Cancel handover" values={{ ...key,id:handover.id }} />}
          </div>)}
        </section>}
      </div>
    </div>
  </Chrome>;
}
