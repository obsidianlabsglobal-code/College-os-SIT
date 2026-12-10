import { attendanceCharts } from "../../lib/attendance-insights";
import { db } from "../../lib/db";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { AttendanceBars, AttendanceDays, BandBar, CountBars, attendanceBands } from "../experience/charts";
import styles from "./attendance-charts.module.css";

/** Active students per class (section) in the college, for the office's and principal's class-size chart. */
async function studentsPerClass(scope: Scope) {
  return (await db.query<{ section: string; students: number }>(`SELECT s.name AS section,count(DISTINCT r.account_id)::int AS students
    FROM roster r JOIN membership m ON (m.institution_id,m.account_id,m.role)=(r.institution_id,r.account_id,'student') AND m.ended_at IS NULL
    JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE r.institution_id=$1 AND r.role='student' AND r.ended_at IS NULL AND o.retired_at IS NULL
      AND EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role IN ('admin','principal','hod') AND a.ended_at IS NULL)
    GROUP BY s.name ORDER BY s.name`, [scope.institution, scope.account])).rows;
}

/** The attendance charts for a home page: daily trend, students by band, and bars by class or subject. Real marks only. */
export async function AttendanceCharts({ current, timezone, heading = "Attendance at a glance" }: { current: Scope; timezone: string; heading?: string }) {
  const data = await attendanceCharts(current);
  if (!data) return null;
  const query = workspaceQuery(current);
  const leader = current.role === "hod" || current.role === "principal" || current.role === "admin";
  const sizes = current.role === "admin" || current.role === "principal" ? await studentsPerClass(current) : [];
  const anyMarks = data.days.length > 0 || data.bySubject.some(s => s.recorded > 0);
  const subjectRows = data.bySubject.filter(s => s.recorded > 0).sort((a, b) => a.label.localeCompare(b.label)).map(s => ({
    key: s.key, label: current.role === "student" ? s.label.split(" · ")[0] : s.label, present: s.present, recorded: s.recorded, target: s.target,
    detail: current.role === "student" ? `${s.recorded} ${s.recorded === 1 ? "class" : "classes"}` : `${s.students} ${s.students === 1 ? "student" : "students"}`,
    href: current.role === "faculty" ? `/courses/${s.key}?${query}` : undefined,
  }));
  return <section className={`panel ${styles.panel}`} aria-labelledby={`charts-${current.role}`}>
    <div className={styles.head}>
      <h2 id={`charts-${current.role}`}>{heading}</h2>
      <p className="meta">{current.role === "student" ? "Your own marked classes." : current.role === "faculty" ? "Classes you teach." :
        current.role === "hod" ? "Classes in your department." : "The whole college."} Hover or tap a bar for its exact numbers.</p>
    </div>
    {!anyMarks && <p className="empty-state">{current.role === "student"
      ? "No class of yours has been marked yet. Your charts appear here after your teachers take attendance."
      : "No attendance has been marked yet. These charts fill in as soon as teachers take attendance."}</p>}
    {anyMarks && <div className={styles.grid}>
      <div className={styles.wide}><AttendanceDays days={data.days} target={data.minimum} timezone={timezone}
        title={current.role === "student" ? "Your attendance, day by day" : "Attendance day by day, last two weeks"} /></div>
      {current.role !== "student" && <BandBar title="Students by attendance" unit="students" bands={attendanceBands(data.students, data.minimum)} />}
      {leader && data.byClass.length > 1 && <AttendanceBars title="By class" empty="No class marked yet."
        rows={data.byClass.map(c => ({ key: c.key, label: c.label, present: c.present, recorded: c.recorded, target: data.minimum,
          detail: `${c.students} ${c.students === 1 ? "student" : "students"}` }))} />}
      {current.role === "principal" && data.byDepartment.length > 1 && <AttendanceBars title="By department" empty="No department marked yet."
        rows={data.byDepartment.map(d => ({ key: d.key, label: d.label, present: d.present, recorded: d.recorded, target: data.minimum }))} />}
      <div className={styles.wide}><AttendanceBars title={current.role === "student" ? "Your attendance by subject" : "By subject"}
        empty="No subject marked yet." rows={subjectRows} /></div>
    </div>}
    {sizes.length > 0 && <CountBars title="Students who have joined, by class" unit="students"
      rows={sizes.map(s => ({ key: s.section, label: s.section, count: s.students }))} />}
  </section>;
}
