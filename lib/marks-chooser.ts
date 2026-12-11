import { courseFileOfferings } from "./course-file";
import { db } from "./db";
import { teachingCourses } from "./internal-marks";
import type { Scope } from "./scope";

// Read-only status for the class chooser on /marks. The offerings come only from the existing scoped lists (the classes a
// teacher is rostered on, or the course files a department head may open), so nobody sees a class they could not open before.
// Teachers see drafts too; a department head sees published assessments only, as on the rest of the page.

export type ClassAssessment = { name: string; published: boolean; entered: number };
export type ClassStatus = {
  offering_id: string;
  code: string | null;
  /** The reader teaches this class on the timetable (not a class still waiting for its teacher to join), or is covering it. */
  own: boolean;
  /** Students on the class now. */
  students: number;
  assessments: ClassAssessment[];
  /** The latest time an assessment or a mark in it was saved (published only, for a department head). */
  updated: Date | null;
};

export async function classStatuses(scope: Scope): Promise<Map<string, ClassStatus>> {
  const ids = scope.role === "faculty" ? (await teachingCourses(scope)).map(c => c.offering_id)
    : scope.role === "hod" ? (await courseFileOfferings(scope)).map(c => c.offering_id) : [];
  if (!ids.length) return new Map();
  const published = scope.role === "hod";
  const [{ rows: classes }, { rows: assessments }] = await Promise.all([
    db.query<{ offering_id: string; code: string | null; own: boolean; students: number }>(`SELECT o.id AS offering_id,c.code,
        ($3::boolean IS FALSE AND EXISTS (SELECT 1 FROM class_session s WHERE s.institution_id=$1 AND s.offering_id=o.id AND s.state IN ('published','conducted')
          AND ((s.faculty_id=$2 AND s.teacher_pending IS NULL) OR EXISTS (SELECT 1 FROM class_substitution cs
            WHERE (cs.institution_id,cs.session_id)=(s.institution_id,s.id) AND cs.substitute_id=$2 AND cs.ended_at IS NULL)))) AS own,
        (SELECT count(DISTINCT sr.account_id)::int FROM roster sr JOIN membership sm USING (institution_id,account_id,role)
          WHERE sr.institution_id=$1 AND sr.offering_id=o.id AND sr.role='student' AND sr.ended_at IS NULL AND sm.ended_at IS NULL) AS students
      FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE o.institution_id=$1 AND o.id=ANY($4)`, [scope.institution, scope.account, published, ids]),
    db.query<{ offering_id: string; name: string; published: boolean; entered: number; updated: Date | null }>(`SELECT a.offering_id,a.name,
        a.published_at IS NOT NULL AS published,count(DISTINCT m.student_id)::int AS entered,
        greatest(max(m.recorded_at),a.published_at,CASE WHEN $2::boolean THEN NULL ELSE a.created_at END) AS updated
      FROM internal_assessment a LEFT JOIN internal_mark m ON (m.institution_id,m.assessment_id)=(a.institution_id,a.id)
        AND EXISTS (SELECT 1 FROM roster sr JOIN membership sm USING (institution_id,account_id,role)
          WHERE sr.institution_id=$1 AND sr.offering_id=a.offering_id AND sr.account_id=m.student_id AND sr.role='student' AND sr.ended_at IS NULL AND sm.ended_at IS NULL)
      WHERE a.institution_id=$1 AND a.offering_id=ANY($3) AND ($2::boolean IS FALSE OR a.published_at IS NOT NULL)
      GROUP BY a.institution_id,a.id ORDER BY a.held_on NULLS LAST,a.created_at`, [scope.institution, published, ids]),
  ]);
  return new Map(classes.map(c => {
    const mine = assessments.filter(a => a.offering_id === c.offering_id);
    const times = mine.flatMap(a => a.updated ? [new Date(a.updated).getTime()] : []);
    return [c.offering_id, { ...c, assessments: mine.map(({ name, published, entered }) => ({ name, published, entered })),
      updated: times.length ? new Date(Math.max(...times)) : null }];
  }));
}
