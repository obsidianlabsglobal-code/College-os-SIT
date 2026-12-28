import { wallTime } from "../../../lib/time-format";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { DoneNotice } from "../../done-notice";
import { departmentLabAction } from "../../actions/department-labs";
import { account, scope, workspaceQuery, type Scope } from "../../../lib/scope";
import { departmentLabs, labAllocations, labOfferings, labResources, repeatLabels, type LabAllocation } from "../../../lib/department-labs";
import { localeDateFormat } from "../../../lib/locale-format";
import { ResourceCards, WeekTrack } from "../../experience/campus-ops-charts";

// DH-018: a head of department sees their labs' free and taken times and requests a lab for a course section; the office
// decides those requests here or one date at a time in the booking queue, and records which rooms are department labs.
const time = localeDateFormat({ timeStyle: "short", timeZone: "Asia/Kolkata" });
const dayName = localeDateFormat({ weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const dateTime = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
const shownDay = (iso: string) => dayName.format(new Date(`${iso}T12:00:00+05:30`));
const kinds = { class: "Class", exam: "Exam", booked: "Approved booking", event: "Event", requested: "Requested" } as const;
const states: Record<LabAllocation["state"], string> = { requested: "Waiting for the office", approved: "Approved", declined: "Declined",
  "partly approved": "Partly approved", cancelled: "Cancelled" };
const dateStates: Record<string, string> = { requested: "Waiting", approved: "Approved", declined: "Declined", cancelled: "Cancelled" };
const done = { requested: "Request sent to the office. Each date appears in the office's booking queue.", approved: "Every waiting date is approved.",
  declined: "Every waiting date is declined.", assigned: "Laboratory record saved." };

function Allocation({ row, admin, view, context }: { row: LabAllocation; admin: boolean; view: { date?: string; span: string }; context: Pick<Scope, "institution" | "role"> }) {
  return <li id={`allocation-${row.id}`}><article className="stack" aria-label={`${row.room} · ${row.course} · ${row.section}`}>
    <div className="row spread"><h3>{row.room} · {row.course} · {row.section}</h3>
      <span className={row.state === "requested" ? "tag tag-attention" : "tag"}>{states[row.state]}</span></div>
    <p className="meta">{repeatLabels[row.repeat]} · {row.first_on === row.last_on ? shownDay(row.first_on) : `${shownDay(row.first_on)} to ${shownDay(row.last_on)}`}
      {" "}at {wallTime(row.starts)} for {row.minutes} minutes · {row.purpose}{admin ? ` · ${row.department}, requested by ${row.requested_by}` : ""}</p>
    <p className="meta">{row.approved} approved · {row.requested_count} waiting · {row.declined} declined{row.cancelled ? ` · ${row.cancelled} cancelled` : ""}</p>
    <details><summary>Dates · {row.dates.length}</summary><ul className="items">{row.dates.map(d => <li key={d.id} className="row spread">
      <span>{dateTime.format(new Date(d.starts_at))}{d.reason && <span className="meta"> · {d.reason}</span>}</span>
      <span className={d.state === "requested" ? "tag tag-attention" : "tag"}>{dateStates[d.state] ?? d.state}</span></li>)}</ul></details>
    {admin && row.requested_count > 0 && <ActionForm action={departmentLabAction} context={context} operation="decide" label="Record decision for waiting dates">
      <input type="hidden" name="allocation" value={row.id} />
      {view.date && <input type="hidden" name="view_date" value={view.date} />}<input type="hidden" name="view_span" value={view.span} />
      <label>Decision<select name="decision" defaultValue="approved"><option value="approved">Approve every waiting date</option><option value="declined">Decline every waiting date</option></select></label>
      <label>Reason<input name="reason" required maxLength={500} /></label>
    </ActionForm>}
  </article></li>;
}

export const metadata = { title: "Department laboratories" };

export default async function Labs({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "hod" && current.role !== "admin") notFound();
  const hod = current.role === "hod";
  const query = workspaceQuery(current);
  const view = { date: z.iso.date().safeParse(params.date).data, span: params.span === "week" ? "week" : "day" };
  const [labs, allocations, offerings, resources] = await Promise.all([hod ? departmentLabs(current, { date: view.date, span: view.span }) : null,
    labAllocations(current), hod ? labOfferings(current) : [], hod ? null : labResources(current)]);
  const context: Pick<Scope, "institution" | "role"> = current;
  const viewFields = <>{view.date && <input type="hidden" name="view_date" value={view.date} />}<input type="hidden" name="view_span" value={view.span} /></>;
  return <Chrome user={user} current={current} section="/facilities">
    <PageHeader title="Department laboratories" parent={{ href: hod ? `/?${query}` : `/facilities?${query}`, label: hod ? "Department" : "Rooms, labs and library" }}
      context={hod ? "See when your department's labs are free, and ask the office to allocate a lab to a course section for one date, a date range or a weekly slot."
        : "Decide laboratory allocation requests from departments, and record which rooms and equipment are a department's labs."} />
    <DoneNotice done={params.done} messages={done} />

    {labs && <>
      <section className="panel stack" aria-labelledby="availability-title">
        <h2 id="availability-title">Availability</h2>
        <form method="get" className="row" aria-label="Choose a day or week">
          <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
          <label>From<input type="date" name="date" defaultValue={labs.date} required /></label>
          <label>Show<select name="span" defaultValue={labs.span}><option value="day">One day</option><option value="week">Seven days</option></select></label>
          <button className="button secondary">Show availability</button>
        </form>
        <p className="meta">Free times are between {wallTime(labs.opens)} and {wallTime(labs.closes)}. Classes, published exams, approved bookings and event bookings count as taken; requests still waiting for the office are listed but do not hold the lab.</p>
        {labs.rooms.length ? labs.rooms.map(room => <div key={room.id} className="stack" role="group" aria-label={room.name}>
          <h3>{room.name} <span className="meta">· {room.location}{room.capacity ? ` · ${room.capacity} seats` : ""} · {room.department}</span></h3>
          <WeekTrack title={labs.span === "week" ? "Seven days at a glance" : "The day at a glance"} days={labs.days.filter(d => d.room === room.id).map(d => ({
            date: d.date, label: shownDay(d.date), opens: new Date(`${d.date}T${labs.opens}:00+05:30`), closes: new Date(`${d.date}T${labs.closes}:00+05:30`),
            taken: d.taken, waiting: d.requested, free: d.free }))} />
          <ul className="items">{labs.days.filter(d => d.room === room.id).map(d => <li key={d.date} className="stack">
            <strong>{shownDay(d.date)}</strong>
            <p>{d.free.length ? <>Free {d.free.map(f => `${time.format(f.starts_at)} – ${time.format(f.ends_at)}`).join(", ")}</> : "No free time"}</p>
            {d.taken.length > 0 && <p className="meta">Taken: {d.taken.map(t => `${time.format(t.starts_at)} – ${time.format(t.ends_at)} ${kinds[t.kind].toLowerCase()}`).join(", ")}</p>}
            {d.requested.length > 0 && <p className="meta">Waiting for the office: {d.requested.map(t => `${time.format(t.starts_at)} – ${time.format(t.ends_at)}`).join(", ")}</p>}
          </li>)}</ul>
        </div>) : <p>The office has not recorded any lab rooms for your department yet.</p>}
      </section>

      {labs.equipment.length > 0 && <section className="panel stack" aria-labelledby="equipment-title">
        <h2 id="equipment-title">Lab equipment</h2>
        <ul className="items">{labs.equipment.map(e => <li key={e.id} className="row spread">
          <span><strong>{e.name}</strong> · {e.location}{e.service_due ? ` · service ${e.service_overdue ? "overdue since" : "due"} ${e.service_due}` : ""}</span>
          <span className={e.state === "overdue" || e.service_overdue ? "tag tag-attention" : "tag"}>{e.state === "available" ? "Available" : e.state === "overdue" ? `Loan overdue since ${e.due_on}` : `On loan until ${e.due_on}`}</span>
        </li>)}</ul>
      </section>}

      {labs.rooms.length > 0 && <section className="panel stack" aria-labelledby="request-title">
        <h2 id="request-title">Request a lab allocation</h2>
        <p className="meta">The office decides each request. A request that clashes with a class, exam or approved booking is refused before it is sent.</p>
        {offerings.length ? <ActionForm action={departmentLabAction} context={context} operation="request" label="Send to the office">
          {viewFields}
          <label>Laboratory<select name="room" required defaultValue=""><option value="" disabled>Choose</option>
            {labs.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          <label>Course section<select name="offering" required defaultValue=""><option value="" disabled>Choose</option>
            {offerings.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}</select></label>
          <label>Repeat<select name="repeat" defaultValue="weekly">{Object.entries(repeatLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label>First date<input type="date" name="first_on" required /></label>
          <label>Last date<input type="date" name="last_on" /><span className="meta">Leave empty for one date.</span></label>
          <label>Starts at<input type="time" name="starts" required defaultValue="10:00" /></label>
          <label>Length in minutes<input type="number" name="minutes" min={15} max={600} defaultValue={120} required /></label>
          <label>Purpose<input name="purpose" required maxLength={200} /></label>
        </ActionForm> : <p>Your department has no course sections yet.</p>}
      </section>}
    </>}

    {resources && <section className="panel stack" aria-labelledby="records-title">
      <h2 id="records-title">Department labs</h2>
      <p className="meta">A room or piece of equipment recorded for a department appears on that department head&apos;s laboratory page.</p>
      <ResourceCards title="Recorded labs" items={resources.resources.filter(r => r.department).map(r => ({ key: r.id, title: r.name,
        tag: r.kind === "room" ? "Room" : "Equipment", lines: [r.location, r.department!] }))} />
      <ActionForm action={departmentLabAction} context={context} operation="assign" label="Save laboratory record">
        {viewFields}
        <label>Room or equipment<select name="resource" required defaultValue=""><option value="" disabled>Choose</option>
          {resources.resources.map(r => <option key={r.id} value={r.id}>{r.kind === "room" ? "Room" : "Equipment"} · {r.name}{r.department ? ` (${r.department})` : ""}</option>)}</select></label>
        <label>Department<select name="department" defaultValue=""><option value="">Not a department lab</option>
          {resources.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
      </ActionForm>
    </section>}

    <section className="panel stack" aria-labelledby="allocations-title">
      <h2 id="allocations-title">{hod ? "Your department's requests" : "Lab allocation requests"}</h2>
      {!hod && <p className="meta">Each date is also in the <Link href={`/facilities?${query}`}>booking queue</Link>, where it can be decided on its own.</p>}
      {allocations.length ? <ul className="items">{allocations.map(row => <Allocation key={row.id} row={row} admin={!hod} view={view} context={context} />)}</ul>
        : <p className="empty-state">No lab allocation requests yet.</p>}
    </section>
  </Chrome>;
}
