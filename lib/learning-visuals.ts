import { z } from "zod";
import { db } from "./db";
import type { Scope } from "./scope";

// Design Bible rows 44 and 52, read-only: the student's own study minutes per goal per week, and the prerequisite chain of the
// courses they are on now. Both read only the caller's own records (study plan, roster) plus the catalog's course-level
// prerequisite links, which any active member already sees on the course catalog.
const today = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
const activeStudent = `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)`;

export type GoalWeek = { week: string; done: number; planned: number };
export type GoalTrend = { weeks: string[]; current: string; goals: { id: string; title: string; done: boolean; weeks: GoalWeek[] }[] };

/** Student only: minutes of study-plan time linked to each goal, per week (Monday start), from 7 weeks ago to next week. */
export async function goalTrend(scope: Scope): Promise<GoalTrend | null> {
  if (scope.role !== "student") return null;
  const { rows } = await db.query<{ id: string; title: string; done: boolean; week: string; current: string; done_minutes: number; planned_minutes: number }>(`
    WITH weeks AS (SELECT generate_series(date_trunc('week',${today}) - interval '7 weeks', date_trunc('week',${today}) + interval '1 week', interval '1 week')::date AS week),
    goals AS (SELECT g.id,g.title,g.done_at,g.created_at FROM learning_goal g
      WHERE g.institution_id=$1 AND g.student_id=$2 AND ${activeStudent}
        AND EXISTS (SELECT 1 FROM study_block x WHERE (x.institution_id,x.student_id,x.goal_id)=(g.institution_id,g.student_id,g.id) AND x.removed_at IS NULL
          AND x.day >= (SELECT min(week) FROM weeks) AND x.day < (SELECT max(week) FROM weeks) + 7)
      ORDER BY g.done_at IS NOT NULL,g.created_at DESC LIMIT 8)
    SELECT g.id,g.title,g.done_at IS NOT NULL AS done,to_char(w.week,'YYYY-MM-DD') AS week,
      to_char(date_trunc('week',${today}),'YYYY-MM-DD') AS current,
      coalesce(sum(b.minutes) FILTER (WHERE b.done_at IS NOT NULL),0)::int AS done_minutes,
      coalesce(sum(b.minutes) FILTER (WHERE b.done_at IS NULL),0)::int AS planned_minutes
    FROM goals g CROSS JOIN weeks w
    LEFT JOIN study_block b ON b.institution_id=$1 AND b.student_id=$2 AND b.goal_id=g.id AND b.removed_at IS NULL AND b.day >= w.week AND b.day < w.week + 7
    GROUP BY g.id,g.title,g.done_at,g.created_at,w.week ORDER BY g.done_at IS NOT NULL,g.created_at DESC,g.id,w.week`, [scope.institution, scope.account]);
  if (!rows.length) return null;
  const goals = new Map<string, GoalTrend["goals"][number]>();
  for (const r of rows) {
    const goal = goals.get(r.id) ?? { id: r.id, title: r.title, done: r.done, weeks: [] };
    goal.weeks.push({ week: r.week, done: r.done_minutes, planned: r.planned_minutes });
    goals.set(r.id, goal);
  }
  const list = [...goals.values()];
  return { weeks: list[0].weeks.map(w => w.week), current: rows[0].current, goals: list };
}

export type LadderStatus = "now" | "before" | "none";
export type PrerequisiteLadder = { offering: string; course_id: string; course: string;
  /** Lowest rung (foundation) first; the course itself is not a rung. */
  rungs: { depth: number; courses: { id: string; name: string; status: LadderStatus }[] }[] };

/**
 * Student only: for each course they are on now (or just the given offering), the chain of prerequisite courses the office
 * recorded, up to five steps back, and whether the student is on that course now, was on it before, or has no roster record of it.
 */
export async function prerequisiteLadders(scope: Scope, offering?: string): Promise<PrerequisiteLadder[]> {
  if (scope.role !== "student" || (offering !== undefined && !z.uuid().safeParse(offering).success)) return [];
  const { rows } = await db.query<{ offering: string; root: string; root_name: string; course: string; name: string; depth: number; status: LadderStatus }>(`
    WITH RECURSIVE mine AS (
      SELECT DISTINCT ON (o.course_id) o.id AS offering,o.course_id,c.name FROM roster r
      JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL AND ${activeStudent} AND ($3::uuid IS NULL OR o.id=$3)
      ORDER BY o.course_id,o.id),
    chain AS (
      SELECT m.course_id AS root,p.prerequisite_id AS course,1 AS depth,ARRAY[m.course_id,p.prerequisite_id] AS path
      FROM mine m JOIN course_prerequisite p ON p.institution_id=$1 AND p.course_id=m.course_id
      UNION ALL
      SELECT ch.root,p.prerequisite_id,ch.depth+1,ch.path || p.prerequisite_id
      FROM chain ch JOIN course_prerequisite p ON p.institution_id=$1 AND p.course_id=ch.course
      WHERE ch.depth < 5 AND NOT p.prerequisite_id = ANY(ch.path)),
    deepest AS (SELECT root,course,max(depth) AS depth FROM chain GROUP BY root,course)
    SELECT m.offering,m.course_id AS root,m.name AS root_name,d.course,c.name,d.depth,
      CASE WHEN EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
          WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND o.course_id=d.course AND r.ended_at IS NULL) THEN 'now'
        WHEN EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
          WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND o.course_id=d.course) THEN 'before'
        ELSE 'none' END AS status
    FROM deepest d JOIN mine m ON m.course_id=d.root JOIN course c ON c.institution_id=$1 AND c.id=d.course
    ORDER BY m.name,m.course_id,d.depth DESC,c.name`, [scope.institution, scope.account, offering ?? null]);
  const ladders = new Map<string, PrerequisiteLadder>();
  for (const r of rows) {
    const ladder = ladders.get(r.root) ?? { offering: r.offering, course_id: r.root, course: r.root_name, rungs: [] };
    let rung = ladder.rungs.find(x => x.depth === r.depth);
    if (!rung) ladder.rungs.push(rung = { depth: r.depth, courses: [] });
    rung.courses.push({ id: r.course, name: r.name, status: r.status });
    ladders.set(r.root, ladder);
  }
  return [...ladders.values()];
}
