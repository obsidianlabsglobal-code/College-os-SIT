import Link from "next/link";
import { notFound } from "next/navigation";
import { seatingAction } from "../../../actions/exam-seating";
import { Chrome } from "../../../chrome";
import { DoneNotice } from "../../../done-notice";
import { ActionForm } from "../../../forms";
import { PageHeader } from "../../../page-header";
import { seatAt, seatingPlan, seatNumber, type SeatingPlan } from "../../../../lib/exam-seating";
import { localeDateFormat } from "../../../../lib/locale-format";
import { account, scope, workspaceQuery, workspaces, type Scope } from "../../../../lib/scope";
import styles from "../seating.module.css";

const done = { drafted: "Plan started. Add rooms next.", published: "Published. Students can now see their own seat, and those with a new or changed seat were told.",
  "published-same": "Published. Nobody's seat changed, so no student was told.", copied: "This is a changed copy. Students keep the published plan until you publish this one." };
const letter = (n: number) => String.fromCharCode(65 + n % 26) + (n >= 26 ? Math.floor(n / 26) : "");
const seatText = (perRow: number, seats: number[]) => seats.map(n => seatAt(perRow, n)).map(s => `${s.row}-${s.seat}`).join(", ");
type Room = SeatingPlan["rooms"][number];

export const metadata = { title: "Seating plan" };

export default async function SeatingPlanPage({ params, searchParams }: { params: Promise<{ plan: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ plan: id }, search, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(search.institution, search.role);
  const plan = await seatingPlan(current, id);
  if (!plan) notFound();
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const query = workspaceQuery(current);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone }), time = localeDateFormat({ timeStyle: "short", timeZone: timezone });
  const draft = plan.state === "draft", live = plan.state === "published" && !plan.over;
  const target = <><input type="hidden" name="plan" value={plan.id} /><input type="hidden" name="revision" value={plan.revision} /></>;
  const { block, warn } = plan.problems;
  const papers = [...new Map(plan.seats.map(s => [s.course_id, s.course])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const code = new Map(papers.map(([course], n) => [course, n]));
  const kept = plan.seats.filter(s => s.fixed);
  return <Chrome user={user} current={current} section="/exams"><div className={styles.page}>
    <PageHeader title="Seating plan" parent={{ href: `/exams/seating?${query}`, label: "Seating plans" }} context={`${when.format(plan.start)} – ${time.format(plan.finish)}`} />
    <DoneNotice done={search.done} messages={done} />
    <section className="panel stack" aria-labelledby="state-title">
      <div className="row spread"><h2 id="state-title">{draft ? "Before you publish" : live ? "How it stands" : "Status"}</h2>
        <span className={live && !block.length ? "tag" : "tag tag-attention"}>{draft ? "Draft" : plan.state === "withdrawn" ? "Withdrawn" : block.length && live ? "Published · needs a check" : "Published"}</span></div>
      {plan.state === "withdrawn" && <p>Withdrawn: {plan.withdraw_reason}. {plan.replaced_by && <Link href={`/exams/seating/${plan.replaced_by}?${query}`}>Open the newer plan</Link>}</p>}
      {plan.published && <p className="meta">Made by {plan.makers.join(", ")}. Checked and published by {plan.published} on {when.format(plan.published_at!)}.{plan.approval_note && ` Note: ${plan.approval_note}`}</p>}
      {(draft || live) && (block.length ? <><p><strong>{draft ? "To fix first" : "Something changed after this plan was published"}</strong></p><ul className={styles.reasons}>{block.map(b => <li key={b}>{b}</li>)}</ul></>
        : <p>{draft ? "Nothing stops this plan. Look through it, then have it published." : "Everything still matches the current records."}</p>)}
      {warn.length > 0 && (draft || live) && <details><summary>Good to know ({warn.length})</summary><ul className={styles.reasons}>{warn.map(w => <li key={w}>{w}</li>)}</ul></details>}
      {(live || (draft && plan.seats.length > 0)) && block.length > 0 && <><p className="meta">Bringing it up to date gives a free seat to anyone without one and takes out students or exams that left. Nobody else moves{live ? ", and only students with a new seat are told" : ""}.</p>
        <ActionForm action={seatingAction} context={current} operation="update" label="Bring it up to date" secondary>{target}</ActionForm></>}
      {live && plan.upcoming && (plan.replaced_by ? <Link className={styles.open} href={`/exams/seating/${plan.replaced_by}?${query}`}>Open the changed copy</Link>
        : <ActionForm action={seatingAction} context={current} operation="copy" label="Make a changed copy" secondary>{target}
          <p className="meta">To move rooms or seats, change a copy. To change only who looks after a room, use the room below. This plan stays in use until the copy is published.</p></ActionForm>)}
    </section>
    <section className="panel stack" aria-labelledby="exams-title">
      <h2 id="exams-title">Exams in this plan</h2>
      <ul className="items">{plan.sittings.map(s => <li key={s.id}>{s.name} <span className="meta">· {s.students} student{s.students === 1 ? "" : "s"}</span></li>)}</ul>
      {plan.open.length > 0 && <details><summary>Add exams at the same time ({plan.open.length})</summary>
        <ActionForm action={seatingAction} context={current} operation="add-exams" label="Add to this plan">{target}
          <fieldset><legend>Exams</legend>{plan.open.map(s => <label key={s.id} className={styles.check}><input type="checkbox" name="sittings" value={s.id} /> <span>{s.name} <span className="meta">· {s.students} students</span></span></label>)}</fieldset></ActionForm></details>}
    </section>
    <section className="panel stack" aria-labelledby="rooms-title">
      <h2 id="rooms-title">Rooms and invigilators</h2>
      {plan.rooms.length ? <ul className={styles.cards} data-wide>{plan.rooms.map(r => {
        const staff = plan.invigilators.filter(v => v.room_id === r.id), seated = plan.seats.filter(s => s.room_id === r.id).length;
        return <li key={r.id} className={styles.card}><h3>{r.name}</h3>
          <p className="meta">{r.location} · {r.rows_count} rows of {r.seats_per_row} · {r.rows_count * r.seats_per_row - r.unusable.length} seats in use{r.capacity ? ` of ${r.capacity} recorded` : ""}</p>
          <p>{seated} student{seated === 1 ? "" : "s"} · {staff.length ? `Invigilator${staff.length === 1 ? "" : "s"}: ${staff.map(s => s.name).join(", ")}` : "No invigilator yet"}</p>
          {seated > 0 && <Link href={`/exams/seating/${plan.id}/rooms/${r.id}?${query}`}>Room sheet for {r.name}</Link>}
          {(draft || live) && <details><summary>{draft ? "Choose invigilators" : "Change invigilators"}</summary><ActionForm action={seatingAction} context={current} operation={draft ? "invigilators" : "change-invigilators"} label={draft ? "Save invigilators" : "Change invigilators"} secondary>{target}
            <input type="hidden" name="room" value={r.id} />
            {staff.length > 0 && <fieldset><legend>In this room (untick to remove)</legend>{staff.map(s => <label key={s.id} className={styles.check}><input type="checkbox" name="people" value={s.id} defaultChecked /> {s.name}</label>)}</fieldset>}
            <label>Add a teacher<select name="people" defaultValue=""><option value="">Nobody else</option>{plan.faculty.filter(f => !staff.some(s => s.id === f.id)).map(f =>
              <option key={f.id} value={f.id} disabled={!!f.taken}>{f.name}{f.taken ? ` (${f.taken})` : ""}</option>)}</select></label>
            {live && <p className="meta">You can do this until the exam ends. The seats stay as they are, and a new invigilator is told.</p>}</ActionForm></details>}
          {draft && <><details><summary>Change rows and seats</summary><RoomForm current={current} target={target} room={r} /></details>
          <ActionForm action={seatingAction} context={current} operation="remove-room" label={`Remove ${r.name}`} secondary>{target}<input type="hidden" name="room" value={r.id} /></ActionForm></>}
        </li>; })}</ul> : <p className="empty-state">No rooms yet.</p>}
      {draft && <details open={!plan.rooms.length}><summary>Add a room</summary><RoomForm current={current} target={target}
        options={plan.options.filter(o => !plan.rooms.some(r => r.id === o.id))} /></details>}
    </section>
    {(draft || live) && <section className="panel stack" aria-labelledby="easy-title">
      <h2 id="easy-title">Students who need an easy-to-reach seat</h2>
      <p className="meta">Only the exam cell sees this. Do not write a reason anywhere. The mark stays for later exams until you take it away.</p>
      {plan.students.some(s => s.easy) ? <ul className="items">{plan.students.filter(s => s.easy).map(s => <li key={s.id} className="row spread"><span>{s.name} <span className="meta">· {s.section}</span></span>
        <ActionForm action={seatingAction} context={current} operation="easy" label="Take the mark away" secondary><input type="hidden" name="student" value={s.id} /><input type="hidden" name="needed" value="no" /></ActionForm></li>)}</ul>
        : <p className="meta">Nobody in this plan is marked.</p>}
      <ActionForm action={seatingAction} context={current} operation="easy" label="Mark this student" secondary><input type="hidden" name="needed" value="yes" />
        <label>Student<select name="student" required defaultValue=""><option value="" disabled>Choose</option>{plan.students.filter(s => !s.easy).map(s => <option key={s.id} value={s.id}>{s.name} · {s.section}</option>)}</select></label></ActionForm>
    </section>}
    <section className="panel stack" aria-labelledby="who-title">
      <h2 id="who-title">Who sits where</h2>
      {draft && plan.rooms.length > 0 && <><p className="meta">NEXUS keeps students writing the same paper apart: first side by side, then front and back, using as few of these rooms as it can.</p>
        <ActionForm action={seatingAction} context={current} operation="make" label={plan.seats.length ? "Make the whole seating again" : "Make the seating"}>{target}</ActionForm></>}
      {plan.seats.length ? <>
        <p>{plan.seats.length} student{plan.seats.length === 1 ? " has" : "s have"} a seat. Same paper side by side: <strong>{plan.beside}</strong> pair{plan.beside === 1 ? "" : "s"}. Same paper front and back: <strong>{plan.behind}</strong>.</p>
        <ul className={styles.key} aria-label="Papers">{papers.map(([course, name], n) => <li key={course}><strong>{letter(n)}</strong> {name}</li>)}</ul>
        {plan.rooms.filter(r => plan.seats.some(s => s.room_id === r.id)).map((r, n) => <details key={r.id} open={n === 0}><summary>{r.name}</summary><RoomPicture room={r} plan={plan} code={code} /></details>)}
        {draft && <details><summary>Move one student</summary><ActionForm action={seatingAction} context={current} operation="place" label="Move here" secondary>{target}
          <label>Student<select name="student" required defaultValue=""><option value="" disabled>Choose</option>{plan.students.map(s => <option key={s.id} value={s.id}>{s.name} · {s.section}</option>)}</select></label>
          <label>Room<select name="room" required defaultValue={plan.rooms.length === 1 ? plan.rooms[0].id : ""}><option value="" disabled>Choose</option>{plan.rooms.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
          <div className={styles.pair}><label>Row<input name="row" type="number" inputMode="numeric" min={1} max={40} required /></label><label>Seat<input name="seat" type="number" inputMode="numeric" min={1} max={40} required /></label></div>
          <p className="meta">If somebody already sits there, the two change places.</p></ActionForm></details>}
        {draft && kept.length > 0 && <details><summary>Seats set by hand ({kept.length})</summary><ul className="items">{kept.map(s => <li key={s.student_id} className="row spread"><span>{s.name} · row {s.row}, seat {s.seat}</span>
          <ActionForm action={seatingAction} context={current} operation="release" label="Let this seat change" secondary>{target}<input type="hidden" name="student" value={s.student_id} /></ActionForm></li>)}</ul></details>}
      </> : <p className="empty-state">{plan.rooms.length ? "The seating has not been made yet." : "Add a room first."}</p>}
    </section>
    {draft && <section className="panel stack" aria-labelledby="publish-title">
      <h2 id="publish-title">Check and publish</h2>
      {plan.mine && plan.others.length > 0 ? <p>You worked on it, so somebody else must look through this plan and publish it: {plan.others.slice(0, 6).map(o => o.name).join(", ")}{plan.others.length > 6 ? ` or ${plan.others.length - 6} more` : ""}.</p>
        : <ActionForm action={seatingAction} context={current} operation="publish" label="Approve and publish" submissionDisabled={block.length > 0}
          confirmation="Students will see their own room and seat, and invigilators will see their room list. Students with a new or changed seat get one alert each." confirmationTitle="Publish this seating plan?" confirmationLabel="Publish">{target}
          <p className="meta">{plan.mine ? "Nobody else can check this plan now, so your note is kept with it." : `Prepared by ${plan.makers.join(", ")}. Publish it only after you have looked through it.`}{block.length > 0 && " Fix the points at the top first."}</p>
          <label>{plan.mine ? "How you checked it" : "Note (optional)"}<input name="note" maxLength={500} required={plan.mine} /></label></ActionForm>}
    </section>}
    {(draft || (live && plan.upcoming)) && <section className="panel stack" aria-labelledby="end-title">
      <h2 id="end-title">{draft ? "Discard this draft" : "Withdraw this plan"}</h2>
      <details><summary>{draft ? "Discard it" : "Withdraw it"}</summary><ActionForm action={seatingAction} context={current} operation="withdraw" label={draft ? "Discard draft" : "Withdraw plan"} secondary>{target}
        {live && <p className="meta">Students will no longer see a seat, and each one is told. Until a new plan is started they see that they have no seat and should ask the exam office.</p>}<label>Reason<input name="reason" required maxLength={500} /></label></ActionForm></details>
    </section>}
  </div></Chrome>;
}

function RoomForm({ current, target, room, options }: { current: Scope; target: React.ReactNode; room?: Room; options?: SeatingPlan["options"] }) {
  return <ActionForm action={seatingAction} context={current} operation="room" label={room ? "Save rows and seats" : "Add this room"} secondary={!!room}>{target}
    {room ? <input type="hidden" name="room" value={room.id} /> : <label>Room<select name="room" required defaultValue=""><option value="" disabled>Choose</option>{options!.map(o =>
      <option key={o.id} value={o.id} disabled={!!o.taken}>{o.name} · {o.location}{o.capacity ? ` · ${o.capacity} seats` : ""}{o.taken ? ` (${o.taken})` : ""}</option>)}</select></label>}
    <div className={styles.pair}><label>Rows<input name="rows" type="number" inputMode="numeric" min={1} max={40} required defaultValue={room?.rows_count} /></label>
      <label>Seats in each row<input name="perRow" type="number" inputMode="numeric" min={1} max={40} required defaultValue={room?.seats_per_row} /></label></div>
    <label>Seats not used<input name="unusable" defaultValue={room ? seatText(room.seats_per_row, room.unusable) : ""} placeholder="2-3, 4-1" /><small>Row, then seat: 2-3 is row 2, seat 3.</small></label>
    <fieldset><legend>Easy-to-reach seats</legend>
      <label className={styles.check}><input type="checkbox" name="front" defaultChecked={!room} /> The front row</label>
      <label className={styles.check}><input type="checkbox" name="ends" /> The first and last seat of every row</label></fieldset>
    <label>Other easy-to-reach seats<input name="easy" defaultValue={room ? seatText(room.seats_per_row, room.easy) : ""} placeholder="3-1, 5-6" /></label>
  </ActionForm>;
}

function RoomPicture({ room, plan, code }: { room: Room; plan: SeatingPlan; code: Map<string, number> }) {
  const at = new Map(plan.seats.filter(s => s.room_id === room.id).map(s => [seatNumber(room.seats_per_row, s), s]));
  return <div className={styles.room} tabIndex={0} role="region" aria-label={`Seats in ${room.name}`}><p className={styles.front}>Front of the room</p>
    <table className={styles.grid}><thead><tr><th scope="col">Row</th>{Array.from({ length: room.seats_per_row }, (_, s) => <th key={s} scope="col">Seat {s + 1}</th>)}</tr></thead>
      <tbody>{Array.from({ length: room.rows_count }, (_, r) => <tr key={r}><th scope="row">{r + 1}</th>{Array.from({ length: room.seats_per_row }, (_, s) => {
        const n = seatNumber(room.seats_per_row, { row: r + 1, seat: s + 1 }), seat = at.get(n);
        return seat ? <td key={s} data-paper={code.get(seat.course_id)! % 4}><strong>{letter(code.get(seat.course_id)!)}</strong><span title={seat.name}>{seat.name}</span></td>
          : <td key={s} data-kind={room.unusable.includes(n) ? "closed" : "empty"}>{room.unusable.includes(n) ? "Not used" : "Empty"}</td>; })}</tr>)}</tbody></table></div>;
}
