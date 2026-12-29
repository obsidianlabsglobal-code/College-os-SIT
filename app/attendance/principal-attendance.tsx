import { principalInsights } from "../../lib/attendance-insights";
import Link from "next/link";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { GroupTable } from "./hod-attendance";
import { AttendanceMinimumForm } from "./minimum-form";
import { percent, WeekTrend } from "./parts";

/** Principal: department attendance KPIs and the college's weekly trend, then the minimum they may change. */
export async function PrincipalAttendance({ current }: { current: Scope }) {
  const data = await principalInsights(current);
  if (!data) return null;
  return <>
    <section className="panel stack" aria-labelledby="principal-attendance-title" id="college-attendance">
      <h2 id="principal-attendance-title">Attendance across departments</h2>
      <p className="meta">From recorded classes. Students counted are those with at least one recorded class; a shortage is a student below the minimum in one or more subjects.</p>
      {data.college ? <>
        <dl className="metrics" aria-label="College attendance">
          <div><dt>Students with attendance</dt><dd>{data.college.students}</dd></div>
          <div><dt>Average attendance</dt><dd>{percent(data.college.present, data.college.recorded)}</dd></div>
          <div><dt>Students below the minimum in a subject</dt><dd>{data.college.shortage}</dd></div>
        </dl>
        <WeekTrend weeks={data.trend} label="College weekly attendance" />
        <GroupTable rows={data.departments} heading="Attendance by department" first="Department" />
      </> : <p className="empty-state">No attendance has been recorded yet.</p>}
      <p><Link className="button secondary" href={`/eligibility?${workspaceQuery(current)}`}>Attendance condonation requests</Link></p>
    </section>
    <AttendanceMinimumForm current={current} />
  </>;
}
