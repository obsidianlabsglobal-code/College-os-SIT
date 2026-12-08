import Link from "next/link";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { pendingStudentCount } from "../../lib/student-admission";
import { pendingStaffCount } from "../../lib/staff-join";
import { departmentInsights } from "../attendance/hod-attendance";
import { condonationQueue } from "../../lib/see-eligibility";
import { weeklyTimetablePublished } from "../../lib/timetable-grid";
import styles from "./boards.module.css";

type Task = { key: string; count?: number; title: string; detail: string; href: string; action: string };

/** Today for the HOD and the office: the daily decisions first (people waiting to join, classes not marked), each with its count
 * and one button, then the pages they set up every week. Counts come from the same queries as the pages they open. */
export async function NeedsYou({ current }: { current: Scope }) {
  const query = workspaceQuery(current);
  const [waiting, staff, insights, condonations, scheduled] = await Promise.all([pendingStudentCount(current), pendingStaffCount(current),
    current.role === "hod" ? departmentInsights(current) : null, condonationQueue(current), weeklyTimetablePublished(current.institution)]);
  const condoning = condonations.filter(c => c.state === "requested").length;
  const unmarked = insights?.unmarked.reduce((n, t) => n + t.classes.length, 0) ?? 0;
  const tasks: Task[] = [
    { key: "students", count: waiting, title: waiting ? `${waiting === 1 ? "student" : "students"} waiting to join` : "No student is waiting to join",
      detail: "Check each name and USN against the class list.", href: `/approvals/students?${query}`, action: waiting ? "Review students" : "Student approvals" },
    ...current.role === "admin" ? [{ key: "staff", count: staff, title: staff ? `staff ${staff === 1 ? "request" : "requests"} waiting` : "No staff request is waiting",
      detail: "Teachers and HODs who asked to join.", href: `/approvals/staff?${query}`, action: staff ? "Review staff" : "Staff approvals" }] : [],
    ...insights ? [scheduled
      ? { key: "unmarked", count: unmarked, title: unmarked ? `${unmarked === 1 ? "class" : "classes"} not marked today` : "No class is missing attendance today",
        detail: "Classes held so far today without an attendance record.", href: "#department-attendance", action: "See attendance" }
      : { key: "unmarked", title: "Missed attendance shows once the timetable is published",
        detail: "Until each class’s week is on the weekly timetable, NEXUS cannot tell which classes went unmarked.", href: `/timetable/grid?${query}`, action: "Open weekly timetable" }] : [],
    ...current.role === "hod" ? [{ key: "eligibility", count: condoning, title: condoning ? `condonation ${condoning === 1 ? "request" : "requests"} waiting` : "Exam eligibility",
      detail: "Review who can sit each semester-end exam, then freeze each course's list.", href: `/eligibility?${query}`, action: condoning ? "Review requests" : "Review eligibility" }] : [],
    ...insights && !scheduled ? [] : [{ key: "timetable", title: "Weekly timetable", detail: "Build each class’s week and publish it.", href: `/timetable/grid?${query}`, action: "Open timetable" }],
    { key: "subjects", title: "Class subjects", detail: "The subjects each class studies and who teaches them.", href: `/subjects?${query}`, action: "Set up subjects" },
    current.role === "hod"
      ? { key: "marks", title: "Internal marks", detail: "Marks teachers have entered for your department.", href: `/marks?${query}`, action: "See marks" }
      : { key: "health", title: "Pilot health", detail: "Who is waiting, who cannot sign in, and what is left to set up.", href: `/admin/pilot-health?${query}`, action: "Check pilot health" },
  ];
  return <section className="panel" aria-labelledby="needs-you-title">
    <h2 id="needs-you-title">Needs you today</h2>
    <ul className={styles.tasks}>{tasks.map(task => <li key={task.key} data-attention={task.count ? "" : undefined}>
      {/* With a count the title reads "3 students waiting to join"; the numeral is just set large. */}
      <strong>{task.count ? <><span className={styles.count}>{task.count}</span> </> : null}{task.title}</strong>
      <p className="meta">{task.detail}</p>
      <Link className={task.count ? "button" : "button secondary"} href={task.href}>{task.action}</Link>
    </li>)}</ul>
  </section>;
}
