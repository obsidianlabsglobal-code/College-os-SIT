import type { PoolClient } from "pg";
import { cache } from "react";
import { db } from "./db";
import type { Scope } from "./scope";

// Which semester a class's subject belongs to today, read from the view offering_semester (db/050): "current", "next" (its
// semester has not started) or "earlier" (the class moved on and the new semester has started; the records stay open).
// A class that was never moved has only "current" subjects, so nothing changes for it anywhere.

export type SemesterPhase = "current" | "next" | "earlier";

/** SQL: joins offering `o` to its semester as `w`. OFFSET 0 lets PostgreSQL plan the view by itself: joined into the reader's own query, its four
 * tables more than doubled the time spent on choosing a plan, on every page view (docs/operation-nexus-ascension/SPEED.md). */
export const semesterJoin = (o: string, w = "w") => `CROSS JOIN LATERAL (SELECT vw.section_id,vw.first_day,vw.last_day,vw.next_first_day,vw.phase FROM offering_semester vw
  WHERE (vw.institution_id,vw.offering_id)=(${o}.institution_id,${o}.id) OFFSET 0) ${w}`;
/** SQL: the phase of offering `o`, where a join is not handy. */
export const semesterPhase = (o: string) => `(SELECT sw.phase FROM offering_semester sw WHERE (sw.institution_id,sw.offering_id)=(${o}.institution_id,${o}.id))`;
/**
 * SQL: subject `o` is really closed. "Retire" ticked while a class is moved early marks its old subjects at once, though their classes go on
 * until the new semester's first day: until then they are still taught, and everything that asks "which subjects now" has to keep them.
 * A subject retired by hand on Class subjects is closed from that moment.
 */
export const subjectClosed = (o: string) => `(${o}.retired_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM semester_move rm JOIN institution ri ON ri.id=rm.institution_id
  WHERE rm.institution_id=${o}.institution_id AND rm.section_id=${o}.section_id AND rm.from_term_id=${o}.term_id AND rm.undone_at IS NULL AND ${o}.id=ANY(rm.retired)
    AND rm.first_day>(now() AT TIME ZONE ri.timezone)::date))`;
/** SQL order: this semester's subjects first, then the next, then earlier ones. */
export const phaseOrder = (phase: string) => `array_position(ARRAY['current','next','earlier'],${phase})`;

/**
 * The first college-local date from today on which a weekly class on `day` (1 Monday to 6 Saturday) starting at `time` can be held:
 * never a time already past today, and never before the first day of the subject's new semester.
 */
export async function firstClassDate(client: Pick<PoolClient, "query">, institution: string, offering: string, day: number, time: string) {
  const { rows: [next] } = await client.query<{ date: string }>(`SELECT to_char(d,'YYYY-MM-DD') AS date FROM institution i
    CROSS JOIN LATERAL (SELECT greatest((now() AT TIME ZONE i.timezone)::date,(SELECT w.first_day FROM offering_semester w
      WHERE w.institution_id=$1 AND w.offering_id=$4)) AS day) f
    CROSS JOIN LATERAL generate_series(f.day,f.day+7,interval '1 day') d
    WHERE i.id=$1 AND extract(isodow FROM d)=$2 AND d::date+$3::time > now() AT TIME ZONE i.timezone ORDER BY d LIMIT 1`, [institution, day, time, offering]);
  return next.date;
}

export type SemesterNote = { section: string; term: string; last_day: string; first_day: string; ended: boolean };
/**
 * For a student or a teacher whose class has been moved and whose new semester has not started: which class, when its classes end or
 * ended, and when the next semester starts. Empty when there is nothing to say. `unplaced`: a student whose class has started the new
 * semester without them, so an empty timetable is not read as a free day.
 */
export const semesterNotes = cache(async function semesterNotes(scope: Scope): Promise<{ notes: SemesterNote[]; unplaced: boolean }> {
  if (scope.role !== "student" && scope.role !== "faculty") return { notes: [], unplaced: false };
  const args = [scope.institution, scope.account, scope.role];
  const mine = `roster r JOIN membership m USING (institution_id,account_id,role) CROSS JOIN LATERAL (SELECT vw.section_id,vw.phase FROM offering_semester vw
      WHERE (vw.institution_id,vw.offering_id)=(r.institution_id,r.offering_id) OFFSET 0) w WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL`;
  const [{ rows: notes }, { rows: [placed] }] = await Promise.all([
    db.query<SemesterNote>(`SELECT s.name AS section,t.name AS term,to_char(mv.last_day,'YYYY-MM-DD') AS last_day,to_char(mv.first_day,'YYYY-MM-DD') AS first_day,
        mv.last_day < (now() AT TIME ZONE i.timezone)::date AS ended
      FROM semester_move mv JOIN institution i ON i.id=mv.institution_id JOIN section s ON (s.institution_id,s.id)=(mv.institution_id,mv.section_id)
      JOIN academic_term t ON (t.institution_id,t.id)=(mv.institution_id,mv.to_term_id)
      WHERE mv.institution_id=$1 AND mv.undone_at IS NULL AND mv.first_day > (now() AT TIME ZONE i.timezone)::date
        AND EXISTS (SELECT 1 FROM ${mine} AND w.section_id=mv.section_id AND (w.phase='next' OR $3='faculty')) ORDER BY mv.first_day,s.name`, args),
    scope.role === "student" ? db.query<{ any: boolean; here: boolean }>(`SELECT count(*)>0 AS any,coalesce(bool_or(w.phase<>'earlier'),false) AS here FROM ${mine}`, args)
      : { rows: [{ any: false, here: true }] },
  ]);
  return { notes, unplaced: placed.any && !placed.here };
});
