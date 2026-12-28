import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { phaseOrder, semesterJoin } from "./semester-dates";
import { hasDuty, holdsDuty } from "./delegation";
import { ownSeat, seatRoom } from "./exam-room";
import { studentName } from "./student-name";

// SA-015 / SA-016 / AD-009 / AD-029 / LE-008: the office (admin, or an exam-cell delegate) drafts and publishes examination sittings with a room
// and an invigilator. Publication checks the section, room and invigilator against published exams (database
// exclusion constraints), classes and confirmed bookings. Readers see only published sittings in their scope.
const unavailable = () => new WorkflowError("This sitting is unavailable or has already changed.");
const wall = z.iso.datetime({ local: true, precision: -1 }).refine(v => !v.endsWith("Z"));
const draftInput = z.object({
  offering: z.uuid(), kind: z.enum(["internal", "external"]), title: z.string().trim().min(1).max(160),
  start: wall, end: wall, room: z.uuid(), invigilator: z.string().min(1).max(100), source: z.string().trim().max(300).optional(),
}).refine(v => v.kind === "internal" || !!v.source, { message: "Enter the official source for an external examination." });

// The office, or a staff member holding the exam-cell duty (AD-019).
async function requireAdmin(client: PoolClient, scope: Scope) {
  if (!(await hasDuty(scope, "exam_cell", client))) throw unavailable();
}

export function draftExam(scope: Scope, raw: unknown) {
  const input = draftInput.parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO exam_sitting
      (institution_id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,source,created_by)
      SELECT o.institution_id,o.id,o.section_id,$3,$4,tstzrange($5::timestamp AT TIME ZONE i.timezone,$6::timestamp AT TIME ZONE i.timezone,'[)'),
        room.id,$8,$9,$10
      FROM offering o JOIN institution i ON i.id=o.institution_id
      JOIN campus_resource room ON room.institution_id=o.institution_id AND room.id=$7 AND room.kind='room'
      JOIN membership f ON f.institution_id=o.institution_id AND f.account_id=$8 AND f.role='faculty' AND f.ended_at IS NULL
      WHERE o.institution_id=$1 AND o.id=$2 AND $6::timestamp > $5::timestamp AND $5::timestamp AT TIME ZONE i.timezone > clock_timestamp()
      RETURNING id`, [scope.institution, input.offering, input.kind, input.title, input.start, input.end, input.room, input.invigilator,
      input.source || null, scope.account]);
    if (!row) throw new WorkflowError("Choose a future time, a room and a current faculty invigilator.");
    await audit(client, scope, row.id, "exam.drafted", 1);
    return row.id;
  });
}

// A published or about-to-publish sitting must not clash with a class (room, invigilator or section) or a confirmed booking.
async function sittingClash(client: PoolClient, institution: string, exam: string) {
  const { rows: [clash] } = await client.query<{ what: string }>(`SELECT CASE
        WHEN cs.room_id=e.room_id THEN 'The room has a class at this time.'
        WHEN cs.faculty_id=e.invigilator_id THEN 'The invigilator teaches a class at this time.'
        ELSE 'The section has a class at this time.' END AS what
      FROM exam_sitting e JOIN class_session cs ON cs.institution_id=e.institution_id AND cs.state IN ('published','conducted') AND cs.slot && e.slot
        AND (cs.room_id=e.room_id OR cs.faculty_id=e.invigilator_id OR cs.section_id=e.section_id)
      WHERE e.institution_id=$1 AND e.id=$2
      UNION ALL SELECT 'A confirmed booking holds the room at this time.' FROM exam_sitting e JOIN resource_booking b
        ON b.institution_id=e.institution_id AND b.resource_id=e.room_id AND b.state='confirmed' AND b.slot && e.slot WHERE e.institution_id=$1 AND e.id=$2
      UNION ALL SELECT CASE WHEN x.room_id=e.room_id THEN 'A published seating plan uses the room at this time.' ELSE 'The invigilator looks after a room in a published seating plan at this time.' END
        FROM exam_sitting e JOIN (SELECT institution_id,plan_id,slot,room_id,NULL AS account_id FROM exam_seating_room WHERE institution_id=$1 AND live
          UNION ALL SELECT institution_id,plan_id,slot,NULL,account_id FROM exam_seating_invigilator WHERE institution_id=$1 AND live) x
          ON x.institution_id=e.institution_id AND x.slot && e.slot AND (x.room_id=e.room_id OR x.account_id=e.invigilator_id)
        WHERE e.institution_id=$1 AND e.id=$2 AND NOT EXISTS (SELECT 1 FROM exam_seating_sitting own WHERE (own.institution_id,own.plan_id,own.sitting_id)=(e.institution_id,x.plan_id,e.id))
      LIMIT 1`, [institution, exam]);
  return clash?.what ?? null;
}
// Published sittings are kept apart by database exclusion constraints; name what clashed.
function overlap(error: unknown) {
  const constraint = (error as { code?: string; constraint?: string });
  if (constraint.code !== "23P01") return error;
  const subject = { exam_section_overlap: "section", exam_room_overlap: "room", exam_invigilator_overlap: "invigilator" }[constraint.constraint ?? ""] ?? "schedule";
  return new WorkflowError(`The ${subject} already has a published examination at this time.`);
}

export function publishExam(scope: Scope, raw: unknown) {
  const input = z.object({ exam: z.uuid(), revision: z.number().int().min(1) }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`exam-schedule:${scope.institution}`]);
    const { rows: [exam] } = await client.query<{ state: string; revision: number; future: boolean }>(
      "SELECT state,revision,lower(slot)>clock_timestamp() AS future FROM exam_sitting WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, input.exam]);
    if (!exam || exam.state !== "draft" || !exam.future) throw unavailable();
    if (exam.revision !== input.revision) throw new WorkflowError("This sitting changed. Refresh before publishing.");
    const clash = await sittingClash(client, scope.institution, input.exam);
    if (clash) throw new WorkflowError(clash);
    try {
      await client.query("UPDATE exam_sitting SET state='published',published_at=clock_timestamp(),revision=revision+1 WHERE institution_id=$1 AND id=$2",
        [scope.institution, input.exam]);
    } catch (error) {
      throw overlap(error);
    }
    await audit(client, scope, input.exam, "exam.published", exam.revision + 1);
  });
}

// AGFT-007: the exam cell changes a published, upcoming sitting's invigilator or time (for example on approving a teacher's
// swap or reschedule request). The sitting must still be at the revision the caller saw, and the same clash checks as
// publication apply, so a refused change leaves everything as it was.
const changeInput = z.object({ exam: z.uuid(), revision: z.number().int().min(1), reason: z.string().trim().min(1).max(500),
  invigilator: z.string().min(1).max(100).optional(), start: wall.optional(), end: wall.optional() })
  .refine(v => !!v.invigilator || !!v.start, { message: "Choose a new invigilator or a new time." })
  .refine(v => !v.start === !v.end && (!v.start || v.end! > v.start), { message: "Choose a start and a later end." });
export async function changeSitting(scope: Scope, raw: unknown) {
  const input = changeInput.parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`exam-schedule:${scope.institution}`]);
    const { rows: [exam] } = await client.query<{ state: string; revision: number; future: boolean }>(
      "SELECT state,revision,lower(slot)>clock_timestamp() AS future FROM exam_sitting WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, input.exam]);
    if (!exam || exam.state !== "published" || !exam.future) throw unavailable();
    if (exam.revision !== input.revision) throw new WorkflowError("This sitting changed. Refresh before saving.");
    if (input.invigilator && !(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE",
      [scope.institution, input.invigilator])).rowCount) throw new WorkflowError("Choose a current faculty invigilator.");
    try {
      const { rowCount } = await client.query(`UPDATE exam_sitting e SET invigilator_id=coalesce($3,e.invigilator_id),
          slot=CASE WHEN $4::timestamp IS NULL THEN e.slot ELSE tstzrange($4::timestamp AT TIME ZONE i.timezone,$5::timestamp AT TIME ZONE i.timezone,'[)') END,
          change_reason=$6,revision=e.revision+1
        FROM institution i WHERE i.id=e.institution_id AND e.institution_id=$1 AND e.id=$2
          AND ($4::timestamp IS NULL OR $4::timestamp AT TIME ZONE i.timezone > clock_timestamp())`,
      [scope.institution, input.exam, input.invigilator ?? null, input.start ?? null, input.end ?? null, input.reason]);
      if (!rowCount) throw new WorkflowError("Choose a future time.");
    } catch (error) {
      throw overlap(error);
    }
    const clash = await sittingClash(client, scope.institution, input.exam);
    if (clash) throw new WorkflowError(clash);
    await audit(client, scope, input.exam, "exam.changed", exam.revision + 1);
    return exam.revision + 1;
  });
}

export function cancelExam(scope: Scope, raw: unknown) {
  const input = z.object({ exam: z.uuid(), reason: z.string().trim().min(1).max(500) }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    const { rows: [exam] } = await client.query<{ state: string; revision: number }>(
      "SELECT state,revision FROM exam_sitting WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, input.exam]);
    if (!exam || exam.state === "cancelled") throw unavailable();
    await client.query("UPDATE exam_sitting SET state='cancelled',change_reason=$3,revision=revision+1 WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.exam, input.reason]);
    await audit(client, scope, input.exam, "exam.cancelled", exam.revision + 1);
  });
}

export type Sitting = { id: string; offering_id: string; kind: "internal" | "external"; title: string; course: string; section: string; start: Date; finish: Date;
  room: string; invigilator: string; invigilator_id: string; source: string | null; state: "draft" | "published" | "cancelled";
  change_reason: string | null; revision: number; enrolled: number; capacity: number | null };

const member = `EXISTS (SELECT 1 FROM membership x WHERE x.institution_id=e.institution_id AND x.account_id=$2 AND x.role=$3 AND x.ended_at IS NULL)`;
const roster = (role: string) => `EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(e.institution_id,e.offering_id)
  AND r.account_id=$2 AND r.role='${role}' AND r.ended_at IS NULL)`;
const visible = `${member} AND CASE WHEN ${holdsDuty("exam_cell")} THEN true ELSE CASE $3
  WHEN 'principal' THEN e.state<>'draft'
  WHEN 'student' THEN e.state<>'draft' AND ${roster("student")}
  WHEN 'faculty' THEN e.state<>'draft' AND (e.invigilator_id=$2 OR ${roster("faculty")})
  WHEN 'hod' THEN e.state<>'draft' AND EXISTS (SELECT 1 FROM membership h WHERE h.institution_id=e.institution_id AND h.account_id=$2
    AND h.role='hod' AND h.department_id=c.department_id AND h.ended_at IS NULL)
  ELSE false END END`;

/** The sittings this person may see. For a student `room` is their own place under a published seating plan (lib/exam-room.ts). */
export async function exams(scope: Scope) {
  const student = scope.role === "student";
  return (await db.query<Sitting>(`SELECT e.id,e.offering_id,e.kind,e.title,c.name AS course,(SELECT s.name FROM section s WHERE (s.institution_id,s.id)=(e.institution_id,e.section_id)) AS section,
      lower(e.slot) AS start,upper(e.slot) AS finish,${student ? seatRoom("seat", "room.name") : "room.name"} AS room,(SELECT u.name FROM "user" u WHERE u.id=e.invigilator_id) AS invigilator,e.invigilator_id,e.source,e.state,e.change_reason,e.revision,room.capacity,
      (SELECT count(*)::int FROM roster r WHERE (r.institution_id,r.offering_id)=(e.institution_id,e.offering_id) AND r.role='student' AND r.ended_at IS NULL) AS enrolled
    FROM exam_sitting e JOIN offering o ON (o.institution_id,o.id)=(e.institution_id,e.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN campus_resource room ON (room.institution_id,room.id)=(e.institution_id,e.room_id)
    ${student ? `LEFT JOIN LATERAL (SELECT * FROM ${ownSeat("e", "$2")} own OFFSET 0) seat ON e.state='published'` : ""}
    WHERE e.institution_id=$1 AND ${visible} AND upper(e.slot) > clock_timestamp()-interval '30 days'
    ORDER BY lower(e.slot),e.id LIMIT 200`, [scope.institution, scope.account, scope.role])).rows;
}

/** LE-008: unresolved operational issues on upcoming published sittings, recomputed from current records. */
export function examIssues(rows: Sitting[], invigilatorsActive: Set<string>) {
  const now = Date.now();
  return rows.filter(e => e.state === "published" && e.start.getTime() > now).flatMap(e => [
    ...(!invigilatorsActive.has(e.invigilator_id) ? [{ exam: e, issue: "Invigilator no longer holds a faculty post" }] : []),
    ...(e.capacity !== null && e.enrolled > e.capacity ? [{ exam: e, issue: `Room seats ${e.capacity}; ${e.enrolled} students enrolled` }] : []),
  ]);
}

export async function examOptions(scope: Scope) {
  if (!(await hasDuty(scope, "exam_cell"))) return null;
  const [offerings, rooms, faculty] = await Promise.all([
    db.query<{ id: string; label: string }>(`SELECT o.id,c.name||' · '||s.name||' · '||t.name AS label FROM offering o
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
      JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) ${semesterJoin("o")} WHERE o.institution_id=$1 ORDER BY ${phaseOrder("w.phase")},label`, [scope.institution]),
    db.query<{ id: string; label: string }>(`SELECT id,name||' · '||location||coalesce(' · '||capacity||' seats','') AS label FROM campus_resource
      WHERE institution_id=$1 AND kind='room' ORDER BY name`, [scope.institution]),
    db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL ORDER BY u.name`, [scope.institution])]);
  return { offerings: offerings.rows, rooms: rooms.rows, faculty: faculty.rows };
}

export async function activeFaculty(scope: Scope) {
  return new Set((await db.query<{ account_id: string }>("SELECT account_id FROM membership WHERE institution_id=$1 AND role='faculty' AND ended_at IS NULL",
    [scope.institution])).rows.map(r => r.account_id));
}

// SA-016: registration for external (university) sittings, recorded by the exam cell as the university confirms it.
export const registrationLabels = { registered: "Registered", fee_paid: "Fee paid", hall_ticket: "Hall ticket issued", not_eligible: "Not eligible" } as const;
const registrationInput = z.object({ sitting: z.uuid(), students: z.array(z.string().min(1).max(100)).min(1).max(500),
  status: z.enum(["registered", "fee_paid", "hall_ticket", "not_eligible"]), note: z.string().trim().max(300).optional() })
  .refine(v => v.status !== "not_eligible" || !!v.note, { message: "Give the reason a student is not eligible." });

export async function recordRegistration(scope: Scope, raw: unknown) {
  const input = registrationInput.parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    return writeRegistrations(client, scope, input);
  });
}

/** Records one status for students currently on an external, published sitting's course roster. The caller has already
 * authorized the actor inside `client`'s transaction: the exam cell (recordRegistration) or the course's department head
 * freezing SEE eligibility (lib/see-eligibility.ts). A student the frozen eligibility list found not eligible cannot be
 * recorded as registered, fee paid or holding a hall ticket. */
export async function writeRegistrations(client: PoolClient, scope: Scope, input: { sitting: string; students: string[]; status: keyof typeof registrationLabels; note?: string }) {
  const { rows: [sitting] } = await client.query<{ offering_id: string }>(
    "SELECT offering_id FROM exam_sitting WHERE institution_id=$1 AND id=$2 AND kind='external' AND state='published' FOR SHARE", [scope.institution, input.sitting]);
  if (!sitting) throw unavailable();
  if (input.status !== "not_eligible") {
    const { rows: [frozen] } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM see_eligibility_entry
      WHERE institution_id=$1 AND offering_id=$2 AND student_id=ANY($3) AND status='not_eligible'`, [scope.institution, sitting.offering_id, input.students]);
    if (frozen.n) throw new WorkflowError(`${frozen.n === 1 ? "One of these students was" : `${frozen.n} of these students were`} found not eligible when the department head froze the eligibility list.`);
  }
  // Only students currently on the sitting's course roster.
  const { rowCount } = await client.query(`INSERT INTO exam_registration (institution_id,sitting_id,student_id,status,note,updated_by)
    SELECT $1,$2,r.account_id,$4,$5,$6 FROM roster r JOIN membership m USING (institution_id,account_id,role)
    WHERE r.institution_id=$1 AND r.offering_id=$7 AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL AND r.account_id=ANY($3)
    ON CONFLICT (institution_id,sitting_id,student_id) DO UPDATE SET status=EXCLUDED.status,note=EXCLUDED.note,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
    [scope.institution, input.sitting, input.students, input.status, input.note || null, scope.account, sitting.offering_id]);
  if (rowCount !== new Set(input.students).size) throw new WorkflowError("Some students are not on this course. Refresh and try again.");
  await audit(client, scope, input.sitting, "exam.registration_recorded");
  return rowCount;
}

export type Registration = { student_id: string; name: string; status: keyof typeof registrationLabels | null; note: string | null };
/** The exam cell sees every rostered student's status; a student sees only their own. */
export async function examRegistrations(scope: Scope, sitting: string): Promise<Registration[]> {
  if (scope.role !== "student" && !(await hasDuty(scope, "exam_cell"))) return [];
  return (await db.query<Registration>(`SELECT r.account_id AS student_id,${studentName("$1", "u.id", "u.name")} AS name,g.status,g.note
    FROM exam_sitting e JOIN roster r ON (r.institution_id,r.offering_id)=(e.institution_id,e.offering_id) AND r.role='student' AND r.ended_at IS NULL
    JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='student' AND m.ended_at IS NULL
    JOIN "user" u ON u.id=r.account_id
    LEFT JOIN exam_registration g ON (g.institution_id,g.sitting_id,g.student_id)=(e.institution_id,e.id,r.account_id)
    WHERE e.institution_id=$1 AND e.id=$4 AND e.kind='external' AND e.state<>'draft' AND ($3<>'student' OR r.account_id=$2)
      AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
    ORDER BY name`, [scope.institution, scope.account, scope.role, sitting])).rows;
}

export type ExamSlotRoom = { id: string; name: string; location: string; capacity: number | null; taken: "class" | "booking" | "exam" | null };
export type ExamSlotContext = { course: string; section: string; enrolled: number; future: boolean; course_teachers: string[]; busy_faculty: string[];
  section_busy: boolean; rooms: ExamSlotRoom[] };
const slotInput = z.object({ offering: z.uuid(), start: wall, end: wall }).refine(v => v.end > v.start, { message: "The end must be after the start." });
/** AGOF-007: what planning one sitting needs, for the office or an exam-cell delegate only: the offering's enrolment, who teaches
 * any section of the course, which faculty and rooms are taken in the slot (classes, approved or confirmed bookings, other
 * sittings that are not cancelled) and whether the section is already busy. Null for everyone else. */
export async function examSlotContext(scope: Scope, raw: unknown): Promise<ExamSlotContext | null> {
  const input = slotInput.parse(raw);
  if (!(await hasDuty(scope, "exam_cell"))) return null;
  const span = (from: string, to: string) => `span AS (SELECT tstzrange(${from}::timestamp AT TIME ZONE i.timezone,${to}::timestamp AT TIME ZONE i.timezone,'[)') AS slot
    FROM institution i WHERE i.id=$1)`;
  const { rows: [head] } = await db.query<Omit<ExamSlotContext, "rooms">>(`WITH ${span("$3", "$4")}
    SELECT c.name AS course,s.name AS section,lower(span.slot) > clock_timestamp() AS future,
      (SELECT count(*)::int FROM roster r WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='student' AND r.ended_at IS NULL) AS enrolled,
      ARRAY(SELECT DISTINCT r.account_id FROM roster r JOIN offering x ON (x.institution_id,x.id)=(r.institution_id,r.offering_id)
        WHERE x.institution_id=o.institution_id AND x.course_id=o.course_id AND r.role='faculty' AND r.ended_at IS NULL) AS course_teachers,
      ARRAY(SELECT cs.faculty_id FROM class_session cs WHERE cs.institution_id=o.institution_id AND cs.state IN ('published','conducted') AND cs.slot && span.slot
        UNION SELECT e.invigilator_id FROM exam_sitting e WHERE e.institution_id=o.institution_id AND e.state<>'cancelled' AND e.slot && span.slot) AS busy_faculty,
      (EXISTS (SELECT 1 FROM class_session cs WHERE cs.institution_id=o.institution_id AND cs.section_id=o.section_id AND cs.state IN ('published','conducted') AND cs.slot && span.slot)
        OR EXISTS (SELECT 1 FROM exam_sitting e WHERE e.institution_id=o.institution_id AND e.section_id=o.section_id AND e.state<>'cancelled' AND e.slot && span.slot)) AS section_busy
    FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id),span
    WHERE o.institution_id=$1 AND o.id=$2`, [scope.institution, input.offering, input.start, input.end]);
  if (!head) return null;
  const { rows: rooms } = await db.query<ExamSlotRoom>(`WITH ${span("$2", "$3")}
    SELECT r.id,r.name,r.location,r.capacity,CASE
        WHEN EXISTS (SELECT 1 FROM class_session cs WHERE (cs.institution_id,cs.room_id)=(r.institution_id,r.id) AND cs.state IN ('published','conducted') AND cs.slot && span.slot) THEN 'class'
        WHEN EXISTS (SELECT 1 FROM facility_booking b WHERE (b.institution_id,b.resource_id)=(r.institution_id,r.id) AND b.state='approved' AND b.slot && span.slot)
          OR EXISTS (SELECT 1 FROM resource_booking b WHERE (b.institution_id,b.resource_id)=(r.institution_id,r.id) AND b.state='confirmed' AND b.slot && span.slot) THEN 'booking'
        WHEN EXISTS (SELECT 1 FROM exam_sitting e WHERE (e.institution_id,e.room_id)=(r.institution_id,r.id) AND e.state<>'cancelled' AND e.slot && span.slot) THEN 'exam'
      END AS taken
    FROM campus_resource r,span WHERE r.institution_id=$1 AND r.kind='room' ORDER BY r.name,r.location LIMIT 300`, [scope.institution, input.start, input.end]);
  return { ...head, rooms };
}
