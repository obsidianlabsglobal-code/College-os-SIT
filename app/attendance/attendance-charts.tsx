import { twelveHourFormat } from "../../lib/time-format";
import { attendanceCharts } from "../../lib/attendance-insights";
import { attendancePercentage, attendanceShare } from "../../lib/attendance-math";
import { db } from "../../lib/db";
import type { Scope } from "../../lib/scope";
import { subjectClosed } from "../../lib/semester-dates";
import { AttendanceBars, AttendanceDays, BandBar, attendanceBands } from "../experience/charts";
import { AttendanceHeat, Donut, GroupedBars, Treemap, HeldMarkedArea, KpiTiles, ShortageTrend, TeachingNetwork, TrendLine, type Kpi } from "../experience/design-charts";
import { classDays, teachingNetwork } from "../../lib/visual-insights";
import styles from "./attendance-charts.module.css";
import { workspaceQuery } from "../../lib/scope";

/** Active students per class (section) in the college, for the office's and principal's class-size chart. */
async function studentsPerClass(scope: Scope) {
  return (await db.query<{ section: string; students: number }>(`SELECT s.name AS section,count(DISTINCT r.account_id)::int AS students
    FROM roster r JOIN membership m ON (m.institution_id,m.account_id,m.role)=(r.institution_id,r.account_id,'student') AND m.ended_at IS NULL
    JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    WHERE r.institution_id=$1 AND r.role='student' AND r.ended_at IS NULL AND NOT ${subjectClosed("o")}
      AND EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role IN ('admin','principal','hod') AND a.ended_at IS NULL)
    GROUP BY s.name ORDER BY s.name`, [scope.institution, scope.account])).rows;
}

/** The attendance charts for a home page: daily trend, students by band, and bars by class or subject. Real marks only. */
export async function AttendanceCharts({ current, timezone, heading = "Attendance at a glance" }: { current: Scope; timezone: string; heading?: string }) {
  const data = await attendanceCharts(current);
  if (!data) return null;
  const leader = current.role === "hod" || current.role === "principal" || current.role === "admin";
  const [sizes, held, network] = await Promise.all([
    current.role === "admin" || current.role === "principal" ? studentsPerClass(current) : Promise.resolve([]),
    current.role === "student" ? Promise.resolve([]) : classDays(current),
    leader ? teachingNetwork(current) : Promise.resolve(null),
  ]);
  const weekLabel = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
  const daysPresent = data.days.reduce((n, d) => n + d.present, 0), daysRecorded = data.days.reduce((n, d) => n + d.recorded, 0);
  const heldTotal = held.reduce((n, d) => n + d.held, 0), markedTotal = held.reduce((n, d) => n + d.marked, 0);
  const lastShort = data.shortageWeeks.at(-1);
  const query = workspaceQuery(current);
  const readAt = twelveHourFormat("en-IN", { timeZone: timezone, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date());
  const kpis: Kpi[] = current.role === "student" ? [] : [
    ...(daysRecorded ? [{ label: "Present, last 14 days", value: attendanceShare(daysPresent, daysRecorded)!, suffix: "%", decimals: 1,
      trend: data.days.filter(d => d.recorded).map(d => 100 * d.present / d.recorded), family: "mint" as const, trendLabel: `Daily attendance: ${data.days.filter(d => d.recorded)
        .map(d => `${weekLabel(d.day)} ${attendancePercentage(d.present, d.recorded)}%`).join(", ")}` }] : []),
    ...(heldTotal ? [{ label: "Classes with attendance, 14 days", value: markedTotal, family: "sky" as const, trend: held.map(d => d.marked),
      trendLabel: `Classes marked per day: ${held.map(d => `${weekLabel(d.day)} ${d.marked}`).join(", ")}` },
      { label: "Held but not marked, 14 days", value: heldTotal - markedTotal, family: "apricot" as const, tone: heldTotal - markedTotal > 0 ? "low" as const : undefined,
        trend: held.map(d => d.held - d.marked), trendLabel: `Classes held without attendance per day: ${held.map(d => `${weekLabel(d.day)} ${d.held - d.marked}`).join(", ")}`,
        href: current.role === "faculty" ? `/attendance?institution=${current.institution}` : `/timetable?${query}`, hrefLabel: current.role === "faculty" ? "Take attendance" : "Open timetable" }] : []),
    ...(lastShort ? [{ label: `Students below ${data.minimum}% in a subject`, value: lastShort.below, family: "rose" as const, tone: lastShort.below > 0 ? "low" as const : undefined,
      trend: data.shortageWeeks.map(w => w.below), trendLabel: `Students below the minimum by week: ${data.shortageWeeks.map(w => `${weekLabel(w.week)} ${w.below}`).join(", ")}`,
      href: current.role === "principal" ? undefined : `/eligibility?${query}`, hrefLabel: "See who" }] : []),
  ];
  const trendPoints = data.weeks.map(w => ({ key: w.week, label: weekLabel(w.week), present: w.present, recorded: w.recorded }));
  const anyMarks = data.days.length > 0 || data.bySubject.some(s => s.recorded > 0);
  const subjectRows = data.bySubject.filter(s => s.recorded > 0).sort((a, b) => a.label.localeCompare(b.label)).map(s => ({
    key: s.key, label: current.role === "student" ? s.label.split(" · ")[0] : s.label, present: s.present, recorded: s.recorded, target: s.target,
    detail: current.role === "student" ? `${s.recorded} ${s.recorded === 1 ? "class" : "classes"}` : `${s.students} ${s.students === 1 ? "student" : "students"}`,
  }));
  return <section className={`panel ${styles.panel}`} aria-labelledby={`charts-${current.role}`}>
    <div className={styles.head}>
      <h2 id={`charts-${current.role}`}>{heading}</h2>
      <p className="meta">{current.role === "student" ? "Your own marked classes." : current.role === "faculty" ? "Classes you teach." :
        current.role === "hod" ? "Classes in your department." : "The whole college."} Hover or tap a bar for its exact numbers.</p>
      <p className={styles.source}>Source: attendance register and published timetable · read {readAt}</p>
    </div>
    {!anyMarks && <p className="empty-state">{current.role === "student"
      ? "No class of yours has been marked yet. Your charts appear here after your teachers take attendance."
      : "No attendance has been marked yet. These charts fill in as soon as teachers take attendance."}</p>}
    {kpis.length > 0 && <KpiTiles items={kpis} label={`${heading}: key numbers`} />}
    {anyMarks && <div className={styles.grid}>
      <div className={styles.wide}><AttendanceDays days={data.days} target={data.minimum} timezone={timezone}
        title={current.role === "student" ? "Your attendance, day by day" : "Attendance day by day, last two weeks"} /></div>
      {current.role !== "student" && <BandBar title="Students by attendance in all subjects together" unit="students" bands={attendanceBands(data.students, data.minimum)} />}
      {current.role !== "student" && <Donut title="Share of students in each band, all subjects together" unit={["student", "students"]}
        parts={attendanceBands(data.students, data.minimum).map(b => ({ label: b.label, count: b.count, tone: b.tone as "ok" | "warn" | "low" }))} />}
      {leader && data.byClass.length > 1 && <AttendanceBars title="By class" empty="No class marked yet."
        rows={data.byClass.map(c => ({ key: c.key, label: c.label, present: c.present, recorded: c.recorded, target: data.minimum,
          detail: `${c.students} ${c.students === 1 ? "student" : "students"}` }))} />}
      {current.role === "principal" && data.byDepartment.length > 1 && <AttendanceBars title="By department" empty="No department marked yet."
        rows={data.byDepartment.map(d => ({ key: d.key, label: d.label, present: d.present, recorded: d.recorded, target: data.minimum }))} />}
      <div className={styles.wide}><AttendanceBars title={current.role === "student" ? "Your attendance by subject" : "By subject"}
        empty="No subject marked yet." rows={subjectRows} /></div>
      {current.role === "student" && <div className={styles.wide}><AttendanceHeat title="Your attendance by subject and week" cells={data.subjectWeeks} /></div>}
      {leader && data.classWeeks.length > 0 && <div className={styles.wide}><AttendanceHeat title="Each class, week by week" rowLabel="Class" cells={data.classWeeks} /></div>}
      <TrendLine title={current.role === "student" ? "Your attendance, week by week" : "Attendance, week by week"} target={data.minimum} points={trendPoints} />
      {current.role !== "student" && <HeldMarkedArea title="Classes held and marked, last two weeks" days={held} timezone={timezone} />}
      {leader && <ShortageTrend title="Students below the minimum in a subject, week by week" weeks={data.shortageWeeks} target={data.minimum} />}
      {leader && <div className={styles.wide}><GroupedBars title="Each subject across classes" target={data.minimum} groups={data.subjectClasses} /></div>}
    </div>}
    {!anyMarks && current.role !== "student" && heldTotal > 0 && <HeldMarkedArea title="Classes held and marked, last two weeks" days={held} timezone={timezone} />}
    {network && <TeachingNetwork title="Who teaches which class" data={network} />}
    {sizes.length > 0 && <Treemap title="Students who have joined, by class" unit={["student", "students"]}
      items={sizes.map(s => ({ label: s.section, value: s.students }))} />}
  </section>;
}
