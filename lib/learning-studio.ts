import { db } from "./db";
import type { Scope } from "./scope";

// Bible row 347 (Learning Studio): live counts for the student's own learning tools, read with the same rules as the
// tools themselves: courses on an active student roster with an active membership, and only published, not withdrawn,
// explanations, guided questions and practice quizzes. Concepts are the student's own concept map.
export type StudioCourse = { offering: string; course: string; total: number; open: number };
export type LearningStudio = {
  courses: number; explanations: number;
  guided: { total: number; finished: number; inProgress: number; courses: StudioCourse[] };
  quizzes: { total: number; tried: number; courses: StudioCourse[] };
  concepts: { total: number; links: number };
};

const mine = `SELECT r.offering_id FROM roster r JOIN membership m USING (institution_id,account_id,role)
  WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL`;
const member = `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)`;

/** Student only; null for anyone else. Per-course rows list courses that have at least one live item, most still open first. */
export async function learningStudio(scope: Scope): Promise<LearningStudio | null> {
  if (scope.role !== "student") return null;
  const args = [scope.institution, scope.account];
  const [head, guided, quizzes] = await Promise.all([
    db.query<{ courses: number; explanations: number; concepts: number; links: number }>(`SELECT
        (SELECT count(*)::int FROM (${mine}) x) AS courses,
        (SELECT count(*)::int FROM concept_note n WHERE n.institution_id=$1 AND n.offering_id IN (${mine})
          AND n.published_at IS NOT NULL AND n.withdrawn_at IS NULL) AS explanations,
        (SELECT count(*)::int FROM concept k WHERE k.institution_id=$1 AND k.student_id=$2 AND k.removed_at IS NULL AND ${member}) AS concepts,
        (SELECT count(*)::int FROM concept_link l JOIN concept a ON (a.institution_id,a.id)=(l.institution_id,l.from_id) AND a.removed_at IS NULL
          JOIN concept b ON (b.institution_id,b.id)=(l.institution_id,l.to_id) AND b.removed_at IS NULL
          WHERE l.institution_id=$1 AND l.student_id=$2 AND ${member}) AS links`, args),
    db.query<StudioCourse & { finished: number; in_progress: number }>(`SELECT g.offering_id AS offering,c.name AS course,count(*)::int AS total,
        count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM guided_attempt a WHERE (a.institution_id,a.set_id)=(g.institution_id,g.id) AND a.student_id=$2))::int AS open,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM guided_attempt a WHERE (a.institution_id,a.set_id)=(g.institution_id,g.id) AND a.student_id=$2 AND a.finished_at IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM guided_attempt a WHERE (a.institution_id,a.set_id)=(g.institution_id,g.id) AND a.student_id=$2 AND a.finished_at IS NULL))::int AS finished,
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM guided_attempt a WHERE (a.institution_id,a.set_id)=(g.institution_id,g.id) AND a.student_id=$2 AND a.finished_at IS NULL))::int AS in_progress
      FROM guided_set g JOIN offering o ON (o.institution_id,o.id)=(g.institution_id,g.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE g.institution_id=$1 AND g.offering_id IN (${mine}) AND g.published_at IS NOT NULL AND g.withdrawn_at IS NULL
      GROUP BY g.offering_id,c.name ORDER BY open DESC,c.name,g.offering_id`, args),
    db.query<StudioCourse>(`SELECT q.offering_id AS offering,c.name AS course,count(*)::int AS total,
        count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM quiz_attempt a WHERE (a.institution_id,a.quiz_id)=(q.institution_id,q.id) AND a.student_id=$2))::int AS open
      FROM practice_quiz q JOIN offering o ON (o.institution_id,o.id)=(q.institution_id,q.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE q.institution_id=$1 AND q.offering_id IN (${mine}) AND q.published_at IS NOT NULL AND q.withdrawn_at IS NULL
      GROUP BY q.offering_id,c.name ORDER BY open DESC,c.name,q.offering_id`, args),
  ]);
  const h = head.rows[0];
  const sum = (rows: { total: number }[]) => rows.reduce((n, r) => n + r.total, 0);
  return {
    courses: h.courses, explanations: h.explanations,
    guided: { total: sum(guided.rows), finished: guided.rows.reduce((n, r) => n + r.finished, 0), inProgress: guided.rows.reduce((n, r) => n + r.in_progress, 0),
      courses: guided.rows.map(({ offering, course, total, open }) => ({ offering, course, total, open })) },
    quizzes: { total: sum(quizzes.rows), tried: sum(quizzes.rows) - quizzes.rows.reduce((n, r) => n + r.open, 0), courses: quizzes.rows },
    concepts: { total: h.concepts, links: h.links },
  };
}
