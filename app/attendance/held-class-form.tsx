import { lastHour } from "../../lib/last-hour";
import type { Scope } from "../../lib/scope";
import { recordHeldClassAction } from "../actions/onboarding";
import { ActionForm } from "../forms";

/** "Record attendance for a class you held": the subject and times of one class that is not on the timetable. */
export function HeldClassForm({ current, timezone, now, teaching }: {
  current: Scope; timezone: string; now: Date; teaching: { id: string; course: string; section: string }[] }) {
  const today = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: timezone }).format(now);
  const hour = lastHour(now, timezone);
  return <ActionForm action={recordHeldClassAction} context={current} label="Open roll sheet">
    <label>Subject<select name="offering" required defaultValue={teaching.length === 1 ? teaching[0].id : ""}>
      <option value="" disabled>Choose the subject you taught</option>{teaching.map(c => <option key={c.id} value={c.id}>{c.course} · {c.section}</option>)}</select></label>
    <label>Date<input type="date" name="date" required defaultValue={hour.date} max={today} /></label>
    <label>Started at<input type="time" name="start" required defaultValue={hour.start} /></label>
    <label>Ended at<input type="time" name="end" required defaultValue={hour.end} /></label>
  </ActionForm>;
}
