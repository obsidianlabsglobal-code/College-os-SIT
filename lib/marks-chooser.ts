import { courseFileOfferings } from "./course-file";
import { db } from "./db";
import { teachingCourses, type TeacherCourse } from "./internal-marks";
import type { Scope } from "./scope";

// Read-only status for the class chooser on /marks. The offerings come only from the existing scoped lists (the classes a
// teacher is rostered on, or the course files a department head may open), so nobody sees a class they could not open before.
// Teachers see drafts too; a department head sees published assessments only, as on the rest of the page.

export type ClassAssessment = { name: string; published: boolean; entered: number; max_marks: number };
export type ClassStatus = {
  offering_id: string;
  code: string | null;
  /** The reader teaches this class on the timetable (not a class still waiting for its teacher to join), or is covering it. */
  own: boolean;
  /** Students on the class now. */
  students: number;
  assessments: ClassAssessment[];
  /** The tests of the department's approved plan for internal marks, in order (lib/cie.ts). Teachers only. */
  plan: { name: string; max_marks: number }[];
  /** The latest time an assessment or a mark in it was saved (published only, for a department head). */
  updated: Date | null;
};

export async function classStatuses(scope: Scope): Promise<Map<string, ClassStatus>> {
  const ids = scope.role === "faculty" ? (await teachingCourses(scope)).map(c => c.offering_id)
    : scope.role === "hod" ? (await courseFileOfferings(scope)).map(c => c.offering_id) : [];
  if (!ids.length) return new Map();
  const published = scope.role === "hod";
  const [{ rows: classes }, { rows: assessments }] = await Promise.all([
    db.query<{ offering_id: string; code: string | null; own: boolean; students: number; plan: ClassStatus["plan"] }>(`SELECT o.id AS offering_id,c.code,
        ($3::boolean IS FALSE AND EXISTS (SELECT 1 FROM class_session s WHERE s.institution_id=$1 AND s.offering_id=o.id AND s.state IN ('published','conducted')
          AND ((s.faculty_id=$2 AND s.teacher_pending IS NULL) OR EXISTS (SELECT 1 FROM class_substitution cs
            WHERE (cs.institution_id,cs.session_id)=(s.institution_id,s.id) AND cs.substitute_id=$2 AND cs.ended_at IS NULL)))) AS own,
        (SELECT count(DISTINCT sr.account_id)::int FROM roster sr JOIN membership sm USING (institution_id,account_id,role)
          WHERE sr.institution_id=$1 AND sr.offering_id=o.id AND sr.role='student' AND sr.ended_at IS NULL AND sm.ended_at IS NULL) AS students,
        coalesce((SELECT json_agg(json_build_object('name',k.name,'max_marks',k.max_marks) ORDER BY k.position) FROM cie_plan p JOIN cie_component k ON (k.institution_id,k.plan_id)=(p.institution_id,p.id)
          WHERE p.institution_id=$1 AND p.offering_id=o.id AND p.state='approved' AND k.kind='written_test' AND $3::boolean IS FALSE),'[]') AS plan
      FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE o.institution_id=$1 AND o.id=ANY($4)`, [scope.institution, scope.account, published, ids]),
    db.query<{ offering_id: string; name: string; published: boolean; entered: number; max_marks: number; updated: Date | null }>(`SELECT a.offering_id,a.name,a.max_marks,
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
    return [c.offering_id, { ...c, assessments: mine.map(({ name, published, entered, max_marks }) => ({ name, published, entered, max_marks })),
      updated: times.length ? new Date(Math.max(...times)) : null }];
  }));
}

// "IA 1", "IA-1" and "ia1" are one test.
const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ""), same = (a: string, b: string) => plain(a) === plain(b);
/**
 * The class to open when the teacher named none: one with a test still being marked, then one of their own classes that lacks a test
 * another of their classes already has, then the one worked on last. Their timetable classes come before the rest of their list.
 */
export function likelyClass(courses: readonly TeacherCourse[], statuses: ReadonlyMap<string, ClassStatus>): TeacherCourse | undefined {
  const live = courses.filter(c => !c.retired && c.phase === "current"), own = live.filter(c => statuses.get(c.offering_id)?.own);
  const pool = own.length ? own : live.length ? live : courses;
  const at = (c: TeacherCourse) => statuses.get(c.offering_id)?.updated?.getTime() ?? 0, latest = (list: readonly TeacherCourse[]) => [...list].sort((a, b) => at(b) - at(a))[0];
  const marking = pool.filter(c => { const s = statuses.get(c.offering_id); return s?.assessments.some(a => !a.published && a.entered < s.students); });
  return latest(marking) ?? pool.find(c => missingTest(c.offering_id, pool, statuses)) ?? latest(pool.filter(c => at(c))) ?? pool[0];
}

/** The newest test another of these classes has and this one does not. */
function missingTest(offering: string, courses: readonly TeacherCourse[], statuses: ReadonlyMap<string, ClassStatus>) {
  const mine = statuses.get(offering)?.assessments ?? [];
  return courses.filter(c => c.offering_id !== offering).flatMap(c => statuses.get(c.offering_id)?.assessments.slice(-1) ?? []).find(a => !mine.some(m => same(m.name, a.name)));
}

/**
 * What a new test in this class is probably called and out of, and where the maximum comes from (`from`, words for the page). Only a start:
 * the teacher sees both and can change them. The name is the test another class had and this one did not, else the next in this class. The
 * maximum is that test's in this class's approved plan, else of this class's last test, else of the same test in the other class, else of the
 * plan's first test, else of the last test this teacher made anywhere.
 */
export function suggestedTest(offering: string, courses: readonly TeacherCourse[], statuses: ReadonlyMap<string, ClassStatus>): { name: string; max?: number; from?: string } {
  const other = missingTest(offering, courses, statuses), here = statuses.get(offering), last = here?.assessments.at(-1);
  if (other) {
    // The other class may be another subject: what this class's own plan or last test says about the maximum goes first.
    const own = here?.plan.find(c => same(c.name, other.name));
    return { name: other.name, ...own ? { max: own.max_marks, from: "as in the approved plan" } : last ? { max: last.max_marks, from: `as in ${last.name}` } : { max: other.max_marks, from: "as in your other class" } };
  }
  const number = last && /^(.*?)(\d{1,2})$/.exec(last.name.trim());
  const next = number ? `${number[1]}${Number(number[2]) + 1}` : "IA-1", name = here?.assessments.some(a => same(a.name, next)) ? "" : next;
  if (last) return { name, max: last.max_marks, from: `as in ${last.name}` };
  const planned = here?.plan.find(c => same(c.name, name)) ?? here?.plan[0];
  if (planned) return { name: planned.name, max: planned.max_marks, from: "as in the approved plan" };
  const before = [...statuses.values()].filter(s => s.assessments.length).sort((a, b) => (b.updated?.getTime() ?? 0) - (a.updated?.getTime() ?? 0))[0]?.assessments.at(-1);
  return before ? { name, max: before.max_marks, from: `as in ${before.name}, your last test` } : { name, max: undefined };
}
