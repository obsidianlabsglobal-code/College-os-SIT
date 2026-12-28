import { notFound } from "next/navigation";
import { seatingAction } from "../../../../../actions/exam-seating";
import { Chrome } from "../../../../../chrome";
import { ActionForm } from "../../../../../forms";
import { PrintButton } from "../../../../../mentoring/print-button";
import { PageHeader } from "../../../../../page-header";
import { roomSheet } from "../../../../../../lib/exam-seating";
import { localeDateFormat } from "../../../../../../lib/locale-format";
import { account, scope, workspaceQuery, workspaces } from "../../../../../../lib/scope";
import styles from "../../../seating.module.css";

export const metadata = { title: "Exam room sheet" };

export default async function RoomSheetPage({ params, searchParams }: { params: Promise<{ plan: string; room: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [ids, search, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(search.institution, search.role);
  const sheet = await roomSheet(current, ids.plan, ids.room);
  if (!sheet) notFound();
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const query = workspaceQuery(current);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone }), time = localeDateFormat({ timeStyle: "short", timeZone: timezone });
  const record = sheet.mine && sheet.open, absent = sheet.seats.filter(s => s.absent).length;
  const target = <><input type="hidden" name="plan" value={sheet.plan} /><input type="hidden" name="room" value={sheet.room_id} /></>;
  return <Chrome user={user} current={current} section="/exams"><div className={styles.page}>
    <PageHeader title={sheet.room} parent={{ href: sheet.cell ? `/exams/seating/${sheet.plan}?${query}` : `/exams/seating?${query}`, label: sheet.cell ? "Seating plan" : "Rooms you look after" }}
      context={`${when.format(sheet.start)} – ${time.format(sheet.finish)} · ${sheet.location}`} />
    <div className={`row ${styles.noPrint}`}><PrintButton label="Print room sheet" />{sheet.state !== "published" && <span className="tag tag-attention">{sheet.state === "draft" ? "Draft, not published" : "Withdrawn"}</span>}</div>
    <section className={`panel stack ${styles.printed}`} aria-labelledby="sheet-title">
      <h2 id="sheet-title">{sheet.room}: who sits where</h2>
      <p className="meta">{sheet.college} · {when.format(sheet.start)} – {time.format(sheet.finish)} · {sheet.invigilators.length ? `Invigilator${sheet.invigilators.length === 1 ? "" : "s"}: ${sheet.invigilators.join(", ")}` : "No invigilator yet"} · {sheet.seats.length} students{sheet.state !== "published" ? " · Not in use" : ""}</p>
      {sheet.mine && !sheet.open && <p className={`meta ${styles.noPrint}`}>You can mark absent students from one hour before the exam until a day after it ends.</p>}
      {absent > 0 && <p className={styles.noPrint}>{absent} marked absent.</p>}
      <table className={styles.sheet}><thead><tr><th scope="col">Row</th><th scope="col">Seat</th><th scope="col">Student</th><th scope="col">Section</th><th scope="col">Paper</th>
        <th scope="col" className={styles.sign}>Signature</th>{(record || absent > 0) && <th scope="col" className={styles.noPrint}>Attendance</th>}</tr></thead>
        <tbody>{sheet.seats.map(s => <tr key={s.student_id} data-absent={s.absent || undefined}><td className={styles.num} data-label="Row">{s.row}</td><td className={styles.num} data-label="Seat">{s.seat}</td>
          <td><strong>{s.name}</strong></td><td>{s.section}</td><td>{s.course}</td><td className={styles.sign} />
          {(record || absent > 0) && <td className={styles.noPrint}>{s.absent && <span className="tag tag-attention">Absent</span>}
            {record && <ActionForm action={seatingAction} context={current} operation={s.absent ? "present" : "absent"} label={s.absent ? `Mark ${s.name} present` : `Mark ${s.name} absent`} secondary>{target}<input type="hidden" name="student" value={s.student_id} /></ActionForm>}</td>}
        </tr>)}</tbody></table>
    </section>
    {(sheet.mine || sheet.notes.length > 0) && <section className={`panel stack ${styles.noPrint}`} aria-labelledby="notes-title">
      <h2 id="notes-title">Notes from the room</h2>
      {sheet.notes.length ? <ul className="items">{sheet.notes.map(n => <li key={n.id}>{n.note}<p className="meta">{n.by} · {when.format(n.recorded_at)}</p></li>)}</ul> : <p className="empty-state">No notes.</p>}
      {record && <ActionForm action={seatingAction} context={current} operation="incident" label="Add note">{target}
        <label>What happened<textarea name="note" rows={2} required maxLength={300} /><small>Short facts only, such as a late start or a power cut. The exam cell and you can read it. It cannot be changed later.</small></label></ActionForm>}
    </section>}
  </div></Chrome>;
}
