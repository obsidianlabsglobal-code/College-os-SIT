import { attendanceMinimum } from "../../lib/attendance-insights";
import type { Scope } from "../../lib/scope";
import { ActionForm } from "../forms";
import { attendanceMinimumAction } from "../actions/attendance-insights";

/** Office, department head and principal: the college-wide attendance minimum. Subjects with their own planning target keep it. */
export async function AttendanceMinimumForm({ current }: { current: Scope }) {
  const minimum = await attendanceMinimum(current);
  return <section className="panel stack" aria-labelledby="attendance-minimum-title" id="attendance-minimum">
    <h2 id="attendance-minimum-title">Attendance minimum</h2>
    <p className="meta">{minimum.builtIn ? `${minimum.percent}% in each subject, the VTU 2022 rule (regulation 3.7), until the college sets its own.` : `${minimum.percent}%, set by the college.`} Students, mentors and the HOD see shortages against it. A subject with its own planning target uses that instead.</p>
    <ActionForm action={attendanceMinimumAction} context={current} label="Save minimum" secondary>
      <input type="hidden" name="revision" value={minimum.revision} />
      <label style={{ maxWidth: "12rem" }}>Minimum attendance (%)<input name="percent" type="number" inputMode="numeric" min={1} max={100} step={1} required defaultValue={minimum.percent} /></label>
    </ActionForm>
  </section>;
}
