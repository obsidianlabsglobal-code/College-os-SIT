import { attendanceSummary, changedClasses, nextClasses } from "./academic-day";
import { offerings, studentAssignmentSummaries } from "./assignments";
import { studentAttendancePlans } from "./attendance-insights";
import { attendancePercentage, attendanceStand } from "./attendance-math";
import { db } from "./db";
import { exams } from "./exams";
import { internalScore, ownMarks } from "./internal-marks";
import { learningGoals } from "./learning";
import { orMissing } from "./part-failure";
import { workspaceQuery, type Scope } from "./scope";
import { studentActions, type FollowUp } from "./student-actions";
import { groupByDue } from "./todo";
import { myResults } from "./vtu-results";

// My academics: one student's facts for each current subject on one page. Nothing is calculated here that another page owns; each
// figure is read from the function behind the page it links to, so the two can never disagree (tests/academic-snapshot.test.ts):
//   attendance and its plain answer  studentAttendancePlans (/timetable#attendance, the exam rule's count)
//   internal marks                   ownMarks and internalScore (/marks)
//   work                             studentAssignmentSummaries and groupByDue (/assignments)
//   next exam, next class            exams (/exams), nextClasses (/timetable)
//   planning target                  attendanceSummary (/timetable#attendance; the office sets it, not the student)
//   SGPA and CGPA, own goals         myResults (/results), learningGoals (/learning): typed by the student, shown apart

/**
 * What waits for the student in other records: an activity or internship record sent back to fix, a repair they reported that is marked
 * fixed but not confirmed (for the 14 days they can still reopen it), and which returned results they have marked as read. One query.
 */
export async function studentFollowUps(scope: Scope): Promise<FollowUp[]> {
  if (scope.role !== "student") return [];
  return (await db.query<FollowUp>(`SELECT f.* FROM (
      SELECT 'record' AS source,e.id,e.kind,e.title,e.decision_note AS note,e.decided_at AS at FROM student_record_entry e
        WHERE e.institution_id=$1 AND e.student_id=$2 AND e.state='returned'
      UNION ALL SELECT 'repair',k.id,k.kind,k.title,NULL,k.closed_at FROM case_record k
        WHERE k.institution_id=$1 AND k.opened_by=$2 AND k.kind='facility' AND k.state='resolved' AND k.confirmed_at IS NULL AND k.closed_at>clock_timestamp()-interval '14 days'
      UNION ALL SELECT 'read',n.entity_id,NULL,NULL,NULL,max(n.created_at) FROM notification n
        WHERE n.institution_id=$1 AND n.recipient_id=$2 AND n.kind='result' AND n.read_at IS NOT NULL GROUP BY n.entity_id) f
    WHERE EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ORDER BY f.at DESC,f.id`, [scope.institution, scope.account])).rows;
}

/** Everything My academics shows. Each source is read once for all subjects, so the number of queries does not grow with them. */
export async function academicSnapshot(scope: Scope, timezone: string, now = new Date()) {
  if (scope.role !== "student") return null;
  // The subjects are what the page is about. What cannot be read of the rest is named on the page (`missing`), never shown as a zero.
  const missing: string[] = [], or = <T,>(part: string, read: Promise<T>, instead: T, words: string) => orMissing(`academics.${part}`, read, instead, missing, words);
  const [courses, work, plans, marks, sittings, next, changes, followUps, recorded, results, goals] = await Promise.all([
    offerings(scope), or("assignments", studentAssignmentSummaries(scope), [], "your assignments"), or("attendance", studentAttendancePlans(scope), [], "your attendance"),
    or("marks", ownMarks(scope), [], "your internal marks"), or("exams", exams(scope), [], "your exams"), or("next-classes", nextClasses(scope), [], "your next classes"),
    or("changes", changedClasses(scope), [], "changed classes"), or("replies", studentFollowUps(scope), [], "replies to your requests"),
    or("targets", attendanceSummary(scope), [], "your attendance targets"), or("results", myResults(scope), null, "your results"), or("goals", learningGoals(scope), [], "your goals")]);
  // Subjects of the semester the class studies now. Those of an earlier semester stay on their own pages (exam eligibility, marks, exams).
  const current = courses.filter(c => !c.retired && c.phase === "current"), ids = new Set(current.map(c => c.id));
  const upcoming = sittings.filter(e => e.state === "published" && e.finish > now);
  const subjects = current.map(c => {
    const plan = plans.find(p => p.offering_id === c.id) ?? null, items = marks.find(m => m.offering_id === c.id)?.items ?? [];
    const due = groupByDue(work.filter(a => a.offering_id === c.id), now), target = recorded.find(r => r.offering_id === c.id);
    return { id: c.id, course: c.course, section: c.section, plan,
      percent: plan ? attendancePercentage(plan.present, plan.counted) : null,
      stand: plan ? attendanceStand(plan.present, plan.counted, plan.remaining, plan.minimum) : "none" as const,
      target: target?.source && target.source !== "College attendance minimum" ? { percent: target.target, source: target.source } : null,
      marks: { published: items.length, score: internalScore(items) },
      work: { posted: due.overdue.length + due.week.length + due.later.length + due.done.length, before: due.before.length, open: due.week.length + due.later.length, overdue: due.overdue.length, next: due.week[0] ?? due.later[0] ?? null },
      exam: upcoming.find(e => e.offering_id === c.id) ?? null, nextClass: next.find(s => s.offering_id === c.id) ?? null };
  });
  const due = groupByDue(work, now);
  return { missing, subjects, results, goals: goals.filter(g => !g.done_at),
    actions: studentActions({ now, timezone, query: workspaceQuery(scope), changes, assignments: work, exams: sittings, plans: plans.filter(p => ids.has(p.offering_id)), next, followUps }),
    summary: { below: subjects.filter(s => s.stand === "below").length, counted: subjects.filter(s => s.plan?.counted).length,
      open: due.week.length + due.later.length, overdue: due.overdue.length, exam: upcoming[0] ?? null } };
}
export type AcademicSnapshot = NonNullable<Awaited<ReturnType<typeof academicSnapshot>>>;
export type SubjectSnapshot = AcademicSnapshot["subjects"][number];
