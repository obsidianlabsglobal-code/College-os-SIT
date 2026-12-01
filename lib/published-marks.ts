import type { Pool, PoolClient } from "pg";
import { db } from "./db";
import type { Scope } from "./scope";

// AD-014 / AGST-010: the one marks figure NEXUS can stand behind. It counts only the student's own published assignment
// results on the courses they are enrolled on now: for each assignment, the latest published revision of the grade. Marks
// still in draft, assignments with no published result, ended enrolments and other colleges are never counted. Every grade
// is a whole number from 0 to its assignment's maximum marks (lib/assignments.ts), and the maximum never changes once set,
// so the percentage below is well defined.
export type PublishedMarks = { results: number; courses: string[]; marks: number; max: number };

/** Plain rule text, shown on the scheme page and in the assistant. */
export const marksRule = "NEXUS adds up the student's published assignment results on the courses they are enrolled on now and divides that by those assignments' maximum marks. Marks not yet published are not counted.";

export async function publishedMarksOf(client: Pool | PoolClient, institution: string, student: string): Promise<PublishedMarks> {
  const { rows: [row] } = await client.query<PublishedMarks>(`SELECT count(*)::int AS results,
      coalesce(array_agg(DISTINCT c.name ORDER BY c.name) FILTER (WHERE c.name IS NOT NULL),'{}') AS courses,
      coalesce(sum(p.marks),0)::int AS marks,coalesce(sum(a.max_marks),0)::int AS max
    FROM assignment a
    JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
    JOIN submission s ON (s.institution_id,s.assignment_id,s.student_id)=(a.institution_id,a.id,$2)
    JOIN LATERAL (SELECT g.marks FROM grade g WHERE (g.institution_id,g.submission_id)=(s.institution_id,s.id) AND g.published_at IS NOT NULL
      ORDER BY g.revision DESC LIMIT 1) p ON true
    WHERE a.institution_id=$1 AND a.published_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m ON (m.institution_id,m.account_id,m.role)=(r.institution_id,r.account_id,r.role)
        WHERE (r.institution_id,r.offering_id,r.account_id)=(a.institution_id,a.offering_id,$2) AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL)`,
  [institution, student]);
  return row;
}

/** A student's own published marks. Anyone else, or a student without a current membership here, gets nothing. */
export async function ownPublishedMarks(scope: Scope): Promise<PublishedMarks | null> {
  if (scope.role !== "student") return null;
  const { rowCount } = await db.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL",
    [scope.institution, scope.account]);
  return rowCount ? publishedMarksOf(db, scope.institution, scope.account) : null;
}

/** Percentage rounded down to one decimal place, so a figure just under a minimum never reads as meeting it. */
export const marksPercent = (m: PublishedMarks) => m.max ? (Math.floor((1000 * m.marks) / m.max) / 10).toFixed(1) : null;

/** Exact comparison in whole numbers: marks / max >= minimum / 100. No published results means the minimum is not shown as met. */
export const meetsMinimum = (m: PublishedMarks, minimum: number) => m.max > 0 && 100 * m.marks >= minimum * m.max;

/** What was counted, in one plain phrase. */
export function countedPhrase(m: PublishedMarks) {
  if (!m.results) return "no published marks on current courses yet";
  return `${marksPercent(m)}%, ${m.marks} of ${m.max} marks from ${m.results} published result${m.results === 1 ? "" : "s"} in ${m.courses.length} current course${m.courses.length === 1 ? "" : "s"}`;
}
