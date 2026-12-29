import Link from "next/link";
import { LabSafety } from "./lab-safety";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { prefill } from "../../lib/ask/prefill";
import { FilledNote } from "../search/filled-note";
import { operationsAction } from "../actions/operations";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { allocationOptions, bookings, busyTimes, equipmentMoves, equipmentStatus, holdings, holds, loans, operationChoices, releasedHolds, roomUse } from "../../lib/operations";
import { hasDuty, myLabs } from "../../lib/delegation";
import { maintenanceSchedule } from "../../lib/equipment-maintenance";
import { MaintenanceSchedule } from "./maintenance";
import { EquipmentRegister, EquipmentRequests } from "./equipment";
import { RecordHistory } from "../record-history";
import { recordHistories } from "../../lib/record-history";
import { equipmentLifecycle, equipmentRequests, requestableEquipment } from "../../lib/equipment";
import { localeDateFormat } from "../../lib/locale-format";
import { bookableRooms } from "../../lib/operations";
import { nextRequestStart, roomWeek } from "../../lib/facilities-week";
import { ResourceCards, SlotDrawer, WeekTrack } from "../experience/campus-ops-charts";
import { ConditionGrid } from "../experience/campus-extra-charts";
import { campusTwin } from "../../lib/campus-twin";
import { CampusTwin } from "../experience/campus3-charts";

const stateLabel: Record<string, string> = { requested: "Requested", approved: "Approved", declined: "Declined", cancelled: "Cancelled" };
const roomTypeLabel: Record<string, string> = { classroom: "Classroom", lab: "Lab", seminar_hall: "Seminar hall", auditorium: "Auditorium" };

export const metadata = { title: "Rooms, labs and library" };

export default async function Facilities({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const admin = current.role === "admin";
  const [booked, books, myLoans, use, choices, equipment, waiting, released, libraryDesk, labs] = await Promise.all([bookings(current), holdings(current, params.q ?? ""), loans(current), roomUse(current),
    operationChoices(current), equipmentStatus(current), holds(current), releasedHolds(current), hasDuty(current, "library"), current.role === "faculty" || current.role === "hod" ? myLabs(current) : []]);
  const moves = admin ? await equipmentMoves(current) : [];
  const twin = await campusTwin(current);
  const maintenance = await maintenanceSchedule(current);
  const [requestable, equipmentAsks, register, fitting] = await Promise.all([requestableEquipment(current), equipmentRequests(current), equipmentLifecycle(current),
    allocationOptions(current)]);
  // OP-016: the recorded steps of each booking, loan, equipment request and item the viewer may read.
  const [bookingSteps, loanSteps, requestSteps, itemSteps] = await Promise.all([recordHistories(current, "booking", booked.map(b => b.id)),
    recordHistories(current, "loan", myLoans.map(l => l.id)), recordHistories(current, "equipment_request", equipmentAsks.map(r => r.id)),
    recordHistories(current, "equipment", register.map(e => e.id))]);
  const asked = prefill(params, "book"), askedRoom = asked.asked ? choices.rooms.find(r => r.id === params.room)?.id : undefined;
  const check = params.room && params.date ? { room: params.room, date: params.date } : null;
  const busy = check ? await busyTimes(current, check).catch(() => null) : null;
  // OP-001/OP-008: requesters see room cards and, for the checked room, its week with a request drawer beside each free time.
  const requester = !admin && current.role !== "principal";
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const roomCards = requester ? await bookableRooms(current) : [];
  const weekRoom = check && busy !== null ? roomCards.find(r => r.id === check.room) : undefined;
  const week = weekRoom && check ? await roomWeek(current, weekRoom.id, check.date).catch(() => null) : null;
  const istLocal = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", dateStyle: "short", timeStyle: "short" }).format(d).replace(" ", "T");
  const soon = nextRequestStart();
  const time = localeDateFormat({ timeStyle: "short", timeZone: "Asia/Kolkata" });
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const query = workspaceQuery(current);
  return <Chrome user={user} current={current} section="/facilities">
    <PageHeader title="Rooms, labs and library" parent={{ href: `/?${query}`, label: "Today" }}
      context={admin ? "Decide room and lab requests, run the library and equipment desk, and see room use for the next seven days."
        : "Request a room or lab slot from the office, search the library, and see what you have borrowed."} />
    {(admin || libraryDesk || labs.length > 0) && <p><Link className="button secondary" href={`/facilities/desk?${query}`}>{admin ? "Lab and library desk" : "Open your desk duties"}</Link></p>}

    {!admin && current.role !== "principal" && <section className="panel stack" aria-labelledby="book-title">
      <h2 id="book-title">Request a room or lab</h2>
      <form className="form" aria-label="Check when a room is free">
        <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
        <label>Check room<select name="room" defaultValue={check?.room ?? askedRoom}>{choices.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label>On<input type="date" name="date" required defaultValue={check?.date ?? asked.date} /></label>
        <div><button className="button secondary">Show taken times</button></div>
      </form>
      {check && <div role="status" aria-label="Taken times">{busy === null ? <p>Choose a room and a valid date.</p> : !busy.length ? <p>Free all day.</p> :
        <><p>Taken (classes and approved bookings):</p><ul className="items">{busy.map((b, n) =>
          <li key={n}>{time.format(b.starts_at)} – {time.format(b.ends_at)} <span className="meta">· {b.kind === "class" ? "Class" : "Booked"}</span></li>)}</ul></>}</div>}
      <FilledNote show={asked.asked} button="Request booking" />
      <ActionForm key={JSON.stringify([asked, askedRoom])} action={operationsAction} context={current} operation="book" once label="Request booking">
        <label>Room or lab<select name="room" required defaultValue={asked.asked ? askedRoom ?? "" : undefined}>{asked.asked && <option value="" disabled>Choose</option>}{choices.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        <label>Purpose<input name="purpose" required maxLength={300} defaultValue={asked.purpose} /></label>
        <label>People expected<input type="number" name="attendance" min={1} max={5000} required defaultValue={asked.people} /></label>
        {current.role === "student" && <label>Supervising teacher<select name="supervisor" required defaultValue=""><option value="" disabled>Choose</option>
          {choices.teachers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
        <label>Starts<input type="datetime-local" name="start" required defaultValue={asked.date && `${asked.date}T${asked.time ?? "09:00"}`} />{asked.date && !asked.time && <span className="meta">You didn&apos;t say a time, so this starts at 9:00 am. Change it if you need another.</span>}</label>
        <label>Length in minutes<input type="number" name="minutes" min={15} max={600} defaultValue={asked.minutes ?? 60} required /></label>
      </ActionForm>
    </section>}

    {requester && roomCards.length > 0 && <section className="panel stack" aria-labelledby="week-title">
      <h2 id="week-title">{weekRoom ? `${weekRoom.name} this week` : "Rooms and labs you can request"}</h2>
      {week && <WeekTrack title={`Taken and free times from ${week[0].label}`} days={week} listTaken slot={(day, free) => {
        const starts = Math.max(+free.starts_at, soon), minutes = Math.floor((+free.ends_at - starts) / 60000);
        if (minutes < 15) return null;
        return <SlotDrawer summary={`Request ${time.format(new Date(starts))} – ${time.format(free.ends_at)}`}>
          <ActionForm action={operationsAction} context={current} operation="book" once label="Send this request">
            <input type="hidden" name="room" value={weekRoom!.id} /><input type="hidden" name="start" value={istLocal(new Date(starts))} />
            <p className="meta">{day.label}, from {time.format(new Date(starts))} in {weekRoom!.name}. The office decides it.</p>
            <label>What it is for<input name="purpose" required maxLength={300} /></label>
            <label>How many people<input type="number" name="attendance" min={1} max={5000} required /></label>
            {current.role === "student" && <label>Teacher who will supervise<select name="supervisor" required defaultValue=""><option value="" disabled>Choose</option>
              {choices.teachers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
            <label>How long (minutes)<input type="number" name="minutes" min={15} max={Math.min(600, minutes)} defaultValue={Math.min(60, minutes)} required /></label>
          </ActionForm>
        </SlotDrawer>;
      }} />}
      {week && <p className="meta">Taken means a class or an approved booking. Requests still waiting do not hold the room.</p>}
      <ResourceCards title={weekRoom ? "Other rooms and labs" : undefined} items={roomCards.slice(0, 24).map(r => ({ key: r.id, title: r.name, current: r.id === weekRoom?.id,
        href: `/facilities?${query}&room=${r.id}&date=${check?.date ?? today}#week-title`,
        lines: [r.location, r.capacity ? `${r.capacity} seats` : "Seats not recorded"], tag: r.id === weekRoom?.id ? "Shown above" : undefined }))} />
      {roomCards.length > 24 && <p className="meta">Showing 24 of {roomCards.length}. Use the room check above for the rest.</p>}
    </section>}

    {twin.length > 0 && <section className="panel stack" aria-labelledby="twin-title">
      <h2 id="twin-title">Rooms right now</h2>
      <CampusTwin title="Every room by location, in use or free" rooms={twin} />
    </section>}

    <LabSafety actor={current} rooms={choices.rooms} />

    <section className="panel stack" aria-labelledby="bookings-title">
      <h2 id="bookings-title">{admin ? "Booking requests" : "My bookings"}</h2>
      {(admin || current.role === "hod") && <p><Link href={`/facilities/labs?${query}`}>{admin ? "Department labs and lab allocation requests" : "Department laboratories"}</Link></p>}
      {booked.length ? <ul className="items">{booked.map(b => <li key={b.id} id={`item-${b.id}`}><article aria-label={`${b.room} · ${b.purpose}`} className="stack">
        <div className="row spread"><h3>{b.room}</h3><span className={b.state === "requested" ? "tag tag-attention" : "tag"}>{stateLabel[b.state]}</span></div>
        <p className="meta">{when.format(b.starts_at)} · {b.purpose} · {b.requester}{b.supervisor ? ` · supervised by ${b.supervisor}` : ""}
          {b.expected_attendance ? ` · ${b.expected_attendance} expected` : ""}</p>
        {b.requested_room && <p className="meta">Assigned by the office; you asked for {b.requested_room}.</p>}
        {b.endorse_reason && <p className="meta">Supervisor: {b.endorse_reason}</p>}
        {b.state === "requested" && b.awaiting_supervisor && <p className="meta">Waiting for the supervising teacher, then the office.</p>}
        {b.reason && <p className="meta">Decision: {b.reason}</p>}
        {b.supervising && b.state === "requested" && b.awaiting_supervisor && <ActionForm action={operationsAction} context={current} operation="endorse" label="Send to the office">
          <input type="hidden" name="booking" value={b.id} />
          <label>Your decision<select name="decision" defaultValue="endorsed"><option value="endorsed">Endorse</option><option value="declined">Decline</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm>}
        {admin && b.state === "requested" && (() => {
          // OP-009: rooms that satisfy the policy for this request; the office approves into one of them.
          const rooms = fitting.filter(r => r.booking === b.id);
          return <ActionForm action={operationsAction} context={current} operation="decide" label="Record decision">
          <input type="hidden" name="booking" value={b.id} />
          <label>Decision<select name="decision" defaultValue={rooms.length ? "approved" : "declined"}><option value="approved">Approve</option><option value="declined">Decline</option></select></label>
          {rooms.length ? <label>Room<select name="room" defaultValue={rooms[0].id}>{rooms.map(r => <option key={r.id} value={r.id}>
            {r.name}{r.capacity ? ` · ${r.capacity} seats` : ""}{r.room_type ? ` · ${roomTypeLabel[r.room_type]}` : ""}{r.requested ? " · requested" : ""}</option>)}</select></label>
            : <p className="meta">No room of the right type is free with enough recorded seats at this time.</p>}
          {rooms.length > 0 && !rooms[0].requested && <p className="meta">The room asked for does not fit; these rooms do.</p>}
          <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm>;
        })()}
        {b.mine && (b.state === "requested" || b.state === "approved") && b.starts_at > new Date() &&
          <ActionForm action={operationsAction} context={current} operation="cancel" label="Cancel booking" secondary><input type="hidden" name="booking" value={b.id} /></ActionForm>}
        <RecordHistory steps={bookingSteps.get(b.id)} />
      </article></li>)}</ul> : <p className="empty-state">No bookings.</p>}
    </section>

    <section className="panel stack" aria-labelledby="library-title">
      <h2 id="library-title">Library</h2>
      <form method="get" className="row"><input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
        <label>Search title or author<input type="search" name="q" maxLength={120} defaultValue={params.q ?? ""} /></label><button className="button secondary">Search</button></form>
      {books.length ? <ul className="items">{books.map(b => <li key={b.id}><article aria-label={b.title} className="stack">
        <div className="row spread"><span><strong>{b.title}</strong> · {b.author}</span>
          <span className="tag">{b.available} of {b.copies} available{b.out_of_use ? ` · ${b.out_of_use} out of use` : ""}{b.waiting ? ` · ${b.waiting} waiting` : ""}</span></div>
        {b.my_hold_ready && <p><span className="tag tag-attention">Ready to collect</span> A copy is kept for you at the library desk.</p>}
        {!admin && (b.my_hold ? <ActionForm action={operationsAction} context={current} operation="unhold" label="Cancel hold" secondary><input type="hidden" name="hold" value={b.my_hold} /></ActionForm>
          : b.available <= b.waiting && !b.on_loan && <ActionForm action={operationsAction} context={current} operation="hold" label="Place hold" secondary><input type="hidden" name="book" value={b.id} /></ActionForm>)}
      </article></li>)}</ul> : <p className="empty-state">No holdings match.</p>}
      {released.length > 0 && <div className="stack" role="group" id={waiting.length ? undefined : "my-holds"} aria-label="Holds the library released"><h3>Released by the library desk</h3>
        <ul className="items">{released.map(h => <li key={h.id} id={`item-${h.id}`}><strong>{h.title}</strong>
          <p className="meta">The copy is no longer kept for you. Reason: {h.reason}. If you still need it, place a hold again.</p></li>)}</ul></div>}
      {waiting.length > 0 && <div className="stack" role="group" id="my-holds" aria-label={admin ? "Holds waiting" : "My holds"}><h3>{admin ? "Holds waiting" : "My holds"}</h3>
        <ul className="items">{waiting.map(h => <li key={h.id} id={`item-${h.id}`} className="row spread"><span><strong>{h.title}</strong>{admin ? ` · ${h.member}` : ""}</span>
          {h.ready_at ? <span className="tag tag-attention">Ready to collect</span> : <span className="tag">{h.position === 1 ? "Next in line" : `Number ${h.position} in line`}</span>}</li>)}</ul>
        {!admin && waiting.some(h => h.ready_at) && <p className="meta">Collect it at the library desk. If you no longer need it, cancel the hold so the next person can have it.</p>}</div>}
      {admin && <details><summary>Add a holding</summary>
        <ActionForm action={operationsAction} context={current} operation="holding" label="Add to library">
          <label>Title<input name="title" required maxLength={200} /></label><label>Author<input name="author" required maxLength={160} /></label>
          <label>Copies<input type="number" name="copies" min={1} max={500} defaultValue={1} required /></label></ActionForm></details>}
    </section>

    <section className="panel stack" aria-labelledby="loans-title">
      <h2 id="loans-title">{admin ? "Loans and custody" : "My loans"}</h2>
      {admin && <details><summary>Issue a book or equipment</summary>
        <ActionForm action={operationsAction} context={current} operation="issue" label="Issue loan">
          <label>Item<select name="item" required>
            {books.map(b => <option key={b.id} value={`book:${b.id}`}>Book · {b.title}</option>)}
            {choices.equipment.map(e => <option key={e.id} value={`equipment:${e.id}`}>Equipment · {e.name}</option>)}</select></label>
          <label>Borrower<select name="borrower" required>{choices.people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
          <label>Due<input type="date" name="due" required /></label></ActionForm></details>}
      {myLoans.length ? <ul className="items">{myLoans.map(l => <li key={l.id} id={`item-${l.id}`}><article aria-label={`${l.item} · ${l.borrower}`} className="stack">
        <div className="row spread"><h3>{l.item}</h3><span className={l.overdue ? "tag tag-attention" : "tag"}>{l.returned_at ? `Returned · ${l.condition}` : l.overdue ? "Overdue" : `Due ${l.due_on}`}</span></div>
        <p className="meta">{l.kind === "book" ? "Book" : "Equipment"} · {l.borrower}</p>
        {l.renewable && <ActionForm action={operationsAction} context={current} operation="renew" label="Renew for 14 days" secondary><input type="hidden" name="loan" value={l.id} /></ActionForm>}
        {admin && !l.returned_at && <ActionForm action={operationsAction} context={current} operation="return" label="Record return" secondary>
          <input type="hidden" name="loan" value={l.id} />
          <label>Condition<select name="condition" defaultValue="good"><option value="good">Good</option><option value="damaged">Damaged</option><option value="lost">Lost</option></select></label>
        </ActionForm>}
        <RecordHistory steps={loanSteps.get(l.id)} />
      </article></li>)}</ul> : <p className="empty-state">No loans.</p>}
    </section>

    {equipment.length > 0 && <section className="panel stack" aria-labelledby="equipment-title">
      <h2 id="equipment-title">Equipment status</h2>
      <ConditionGrid title="Condition grid: every item by status" items={equipment} />
      <ul className="items">{equipment.map(e => <li key={e.id} className="row spread"><span><strong>{e.name}</strong> · {e.location}{e.last_condition ? ` · last returned ${e.last_condition}` : ""}</span>
        <span className={e.state === "available" || e.state === "on loan" ? "tag" : "tag tag-attention"}>{e.state === "available" ? "Available" : e.state === "overdue" ? `Overdue since ${e.due_on}`
          : e.state === "on loan" ? `On loan until ${e.due_on}` : e.state === "under repair" ? "Under repair" : e.state === "retired" ? "Retired" : "Disposed"}</span></li>)}</ul>
      {admin && <details><summary>Move equipment</summary>
        <ActionForm action={operationsAction} context={current} operation="move" label="Record new location">
          <label>Equipment<select name="item" required>{equipment.filter(e => e.state !== "retired" && e.state !== "disposed").map(e => <option key={e.id} value={e.id}>{e.name} · {e.location}</option>)}</select></label>
          <label>New location<input name="location" required maxLength={120} /></label>
          <label>Reason<input name="reason" required maxLength={300} /></label></ActionForm></details>}
      {moves.length > 0 && <div className="stack" role="group" aria-label="Recent moves"><h3>Recent moves</h3>
        <ul className="items">{moves.map(m => <li key={m.id}><strong>{m.item}</strong> · {m.from_location} → {m.to_location}
          <p className="meta">{when.format(m.moved_at)} · {m.moved_by} · {m.reason}</p></li>)}</ul></div>}
    </section>}
    <EquipmentRequests current={current} items={requestable} requests={equipmentAsks} teachers={choices.teachers} steps={requestSteps} />
    <EquipmentRegister current={current} items={register} steps={itemSteps} />
    <MaintenanceSchedule rows={maintenance} current={current} />
    {use.length > 0 && <section className="panel stack" aria-labelledby="use-title">
      <h2 id="use-title">Room use · next 7 days</h2>
      <div className="table-scroll"><table className="standings"><thead><tr><th scope="col">Room</th><th scope="col">Seats</th><th scope="col">Type</th><th scope="col">Class h</th><th scope="col">Booked h</th><th scope="col">Waiting</th></tr></thead>
        <tbody>{use.map(u => <tr key={u.room}><th scope="row">{u.room}</th><td>{u.seats ?? "—"}</td><td>{u.room_type ? roomTypeLabel[u.room_type] : "—"}</td>
          <td>{u.class_hours}</td><td>{u.booking_hours}</td><td>{u.requested}</td></tr>)}</tbody></table></div>
      {admin && <details><summary className="touch">Record a room’s seats and type</summary>
        <ActionForm action={operationsAction} context={current} operation="room-details" label="Save room details">
          <label>Room<select name="room" required defaultValue=""><option value="" disabled>Choose</option>{choices.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          <label>Seats<input type="number" name="capacity" min={1} max={5000} required /></label>
          <label>Type<select name="type" required defaultValue=""><option value="" disabled>Choose</option>
            {Object.entries(roomTypeLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        </ActionForm></details>}
    </section>}
  </Chrome>;
}
