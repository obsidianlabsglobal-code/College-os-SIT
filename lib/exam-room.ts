// AD-029: the one rule for where a student writes an exam, so /exams, My academics, "What needs you", the calendar and AURA never
// disagree. With a published seating plan it is the student's own seat, never the room the exam was first given.

/** Shown in place of a room when the student's seat has to be looked up on Examinations. */
export const seeExaminations = "Room: see Examinations";
/** " in Hall 2, row 1, seat 3", or ". Room: see Examinations" when no room can be named. */
export const inRoom = (room: string) => room === seeExaminations ? `. ${room}` : ` in ${room}`;

/**
 * SQL: LATERAL subquery with one row, the student's own place for the published sitting `e`. The arguments are SQL expressions, never input.
 * status 'ready': a seat in the published plan (room, location, row_no, seat_no are set).
 * status 'changing': a plan exists or existed, and the office is working on a new one (a draft, or the exam moved to another time).
 * status 'none': a plan was published for this exam and this student has no seat in it, or it was withdrawn and nothing replaces it yet.
 * status NULL: no plan was ever published for this student's exam, so the exam's own room stands (also once the exam is over).
 */
export const ownSeat = (e: string, student: string) => `(SELECT CASE WHEN here.room IS NOT NULL THEN 'ready'
      WHEN upper(${e}.slot)<=clock_timestamp() OR NOT (seated.once OR plan.live) THEN NULL
      WHEN plan.moved OR (plan.draft AND NOT plan.live) THEN 'changing' ELSE 'none' END AS status,here.room,here.location,here.row_no,here.seat_no
    FROM (SELECT coalesce(bool_or(q.live),false) AS live,coalesce(bool_or(q.live AND q.slot<>${e}.slot),false) AS moved,coalesce(bool_or(q.state='draft'),false) AS draft
        FROM exam_seating_sitting x JOIN exam_seating_plan q ON (q.institution_id,q.id)=(x.institution_id,x.plan_id) WHERE (x.institution_id,x.sitting_id)=(${e}.institution_id,${e}.id)) plan
      CROSS JOIN (SELECT EXISTS (SELECT 1 FROM exam_seat s JOIN exam_seating_plan q ON (q.institution_id,q.id)=(s.institution_id,s.plan_id) AND q.published_at IS NOT NULL
        WHERE s.institution_id=${e}.institution_id AND s.sitting_id=${e}.id AND s.student_id=${student}) AS once) seated
      LEFT JOIN (SELECT cr.name AS room,cr.location,s.row_no,s.seat_no FROM exam_seat s JOIN campus_resource cr ON (cr.institution_id,cr.id)=(s.institution_id,s.room_id)
        WHERE s.institution_id=${e}.institution_id AND s.sitting_id=${e}.id AND s.student_id=${student} AND s.live AND s.slot=${e}.slot) here ON true)`;
/** SQL: the words for the room, from an `ownSeat` row named `seat` and the exam's own room. */
export const seatRoom = (seat: string, original: string) => `CASE WHEN ${seat}.status='ready' THEN ${seat}.room||', row '||${seat}.row_no||', seat '||${seat}.seat_no
  WHEN ${seat}.status IS NOT NULL THEN '${seeExaminations}' ELSE ${original} END`;
