import type { ReactNode } from "react";
import type { LeaveRow } from "../../lib/staff-leave";
import { viewerLocale, localeDateFormat } from "../../lib/locale-format";
import styles from "./leave.module.css";

export const stateLabel: Record<LeaveRow["state"], string> = { pending: "Waiting for the department head", with_principal: "Waiting for the principal",
  approved: "Approved", declined: "Declined", withdrawn: "Taken back" };
export type Formatters = { day: (iso: string) => string; time: Intl.DateTimeFormat };
export function formatters(timezone: string): Formatters {
  const day = new Intl.DateTimeFormat(viewerLocale(), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return { day: iso => day.format(new Date(iso)), time: localeDateFormat({ weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: timezone }) };
}
const span = (l: LeaveRow, f: Formatters) => `${f.day(l.starts_on)}${l.ends_on !== l.starts_on ? ` – ${f.day(l.ends_on)}` : ""}${l.half_day ? " (half day)" : ""}`;
const days = (l: LeaveRow) => l.half_day ? "½ day" : `${(Date.parse(l.ends_on) - Date.parse(l.starts_on)) / 86400000 + 1} day${l.ends_on === l.starts_on ? "" : "s"}`;

export function LeaveCard({ leave, f, teacher, children }: { leave: LeaveRow; f: Formatters; teacher?: boolean; children?: ReactNode }) {
  return <li id={`item-${leave.id}`} className={styles.card} data-state={leave.state}>
    <h3>{teacher ? `${leave.teacher} · ` : ""}{leave.kind} · {span(leave, f)}</h3>
    <p><span className={leave.state === "declined" ? "tag tag-attention" : "tag"}>{stateLabel[leave.state]}</span> <span className="meta">{days(leave)}{leave.recorded_by_hod ? " · recorded by the department head" : ""}</span></p>
    <p className="meta">Reason: {leave.reason}</p>
    {leave.hod_note && <p className="meta">Department head: {leave.hod_note}</p>}
    {leave.principal_note && <p className="meta">Principal: {leave.principal_note}</p>}
    {leave.classes.length ? <><p className="meta">{leave.classes.length} class{leave.classes.length === 1 ? "" : "es"} in these dates:</p>
      <ul className={styles.classes}>{leave.classes.map(c => <li key={c.id}>{f.time.format(c.start)} · {c.course} · {c.section}
        {leave.state === "approved" ? ` · ${c.substitute ? `taken by ${c.substitute}` : c.state === "conducted" ? "held" : "no cover yet"}` : ""}</li>)}</ul></>
      : <p className="meta">No classes in these dates.</p>}
    {children}
  </li>;
}

