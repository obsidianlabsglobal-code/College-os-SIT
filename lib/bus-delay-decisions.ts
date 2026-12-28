import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { busDelayCovered, classTeacher } from "./bus-delay";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// FC-030: a covered bus delay (lib/bus-delay.ts) counts only once a person accepts it. The class's teacher or the office
// accepts it for one student's exact attendance observation as excused late (a late arrival) or excused absence (an absence),
// or withdraws that acceptance. Marks are never changed; a later attendance correction needs a fresh decision. An accepted
// excused absence is left out of the classes counted, exactly like an absence inside an approved attendance exception.
// Lateness is not counted anywhere, so an excused late changes the label only.
const unavailable = () => new WorkflowError("This bus delay decision is unavailable.");
const input = z.object({ session: z.uuid(), student: z.string().min(1).max(100),
  outcome: z.enum(["excused_late", "excused_absence", "withdrawn"]), reason: z.string().trim().min(1, "Enter a reason.").max(500) });
export type BusDelayOutcome = "excused_late" | "excused_absence";

const office = `EXISTS (SELECT 1 FROM membership ma WHERE ma.institution_id=s.institution_id AND ma.account_id=$2 AND ma.role='admin' AND ma.ended_at IS NULL)`;
const actorFor = (scope: Scope) => scope.role === "faculty" ? classTeacher : office;
// $1 institution, $3 session, `student` the student column: the latest recorded mark for that student.
const latestMark = (student: string) => `SELECT m.revision,CASE WHEN m.observed_late THEN CASE WHEN m.teacher_counts_late THEN 'late-manual' ELSE 'late' END
    ELSE m.status END AS mark FROM class_attendance_mark m WHERE m.institution_id=$1 AND m.session_id=$3 AND m.student_id=${student}
    AND m.revision=(SELECT max(v.revision) FROM class_attendance_revision v WHERE v.institution_id=$1 AND v.session_id=$3)`;
const latestDecision = (mark: string) => `SELECT x.outcome,x.mark_revision FROM class_bus_delay_decision x
    WHERE (x.institution_id,x.session_id,x.student_id)=(${mark}.institution_id,${mark}.session_id,${mark}.student_id)
    ORDER BY x.decided_at DESC,x.id DESC LIMIT 1`;

/** SQL: `mark` (a class_attendance_mark alias) is an absence the teacher or office accepted as excused by a bus delay. */
export const busDelayExcusedAbsence = (mark: string) => `EXISTS (SELECT 1 FROM (${latestDecision(mark)}) bd
  WHERE bd.outcome='excused_absence' AND bd.mark_revision=${mark}.revision)`;

export type BusDelayReview = { student_id: string; name: string; reported_at: Date; mark: "present" | "absent" | "late" | "late-manual" | null;
  accepted: BusDelayOutcome | null };
/** The class's teacher or the office: each student whose bus delay covers this class, their latest mark and the decision in force. */
export async function busDelayReview(scope: Scope, session: string): Promise<BusDelayReview[]> {
  if (scope.role !== "faculty" && scope.role !== "admin") return [];
  return (await db.query<BusDelayReview>(`SELECT c.student_id,${studentName("$1", "u.id", "u.name")} AS name,c.reported_at,mk.mark,
      CASE WHEN dec.outcome<>'withdrawn' AND dec.mark_revision=mk.revision THEN dec.outcome END AS accepted
    FROM (${busDelayCovered(actorFor(scope))}) c JOIN "user" u ON u.id=c.student_id
    LEFT JOIN LATERAL (${latestMark("c.student_id")}) mk ON true
    LEFT JOIN LATERAL (SELECT x.outcome,x.mark_revision FROM class_bus_delay_decision x
      WHERE x.institution_id=$1 AND x.session_id=$3 AND x.student_id=c.student_id ORDER BY x.decided_at DESC,x.id DESC LIMIT 1) dec ON true
    ORDER BY name,c.student_id`, [scope.institution, scope.account, session])).rows;
}

export async function decideBusDelay(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "faculty" && scope.role !== "admin") throw unavailable();
  return transaction(async client => {
    const args = [scope.institution, scope.account, x.session, x.student];
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role])).rowCount) throw unavailable();
    // Same row lock as an attendance save, so the mark cannot change under the decision.
    const { rows: [s] } = await client.query<{ offering_id: string; faculty_id: string }>(`SELECT offering_id,faculty_id FROM class_session
      WHERE institution_id=$1 AND id=$2 AND state='conducted' FOR UPDATE`, [scope.institution, x.session]);
    if (!s || (scope.role === "faculty" && s.faculty_id !== scope.account)) throw unavailable();
    if (scope.role === "faculty" && !(await client.query(`SELECT 1 FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3
      AND role='faculty' AND ended_at IS NULL FOR SHARE`, [scope.institution, s.offering_id, scope.account])).rowCount) throw unavailable();
    const { rows: [row] } = await client.query<{ revision: number; mark: string; outcome: string | null; decided_on: number | null }>(`
      SELECT mk.revision,mk.mark,dec.outcome,dec.mark_revision AS decided_on
      FROM (${busDelayCovered(actorFor(scope))}) c
      JOIN membership sm ON sm.institution_id=$1 AND sm.account_id=c.student_id AND sm.role='student' AND sm.ended_at IS NULL
      JOIN LATERAL (${latestMark("c.student_id")}) mk ON true
      LEFT JOIN LATERAL (SELECT x.outcome,x.mark_revision FROM class_bus_delay_decision x
        WHERE x.institution_id=$1 AND x.session_id=$3 AND x.student_id=c.student_id ORDER BY x.decided_at DESC,x.id DESC LIMIT 1) dec ON true
      WHERE c.student_id=$4`, args);
    if (!row) throw unavailable();
    const inForce = row.decided_on === row.revision && row.outcome !== "withdrawn" ? row.outcome : null;
    if (x.outcome === "withdrawn" ? !inForce : inForce === x.outcome) throw new WorkflowError("This decision is already recorded. Refresh to see it.");
    if (x.outcome === "excused_late" && row.mark !== "late") throw new WorkflowError(row.mark === "late-manual"
      ? "The teacher counted this arrival as late. Only a correction by the teacher can change that." : "Only a late arrival can be excused as late.");
    if (x.outcome === "excused_absence" && row.mark !== "absent") throw new WorkflowError("Only an absence can be excused as an absence.");
    await client.query(`INSERT INTO class_bus_delay_decision (institution_id,session_id,student_id,mark_revision,outcome,reason,decided_by,decided_role)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [scope.institution, x.session, x.student, row.revision, x.outcome, x.reason, scope.account, scope.role]);
    await audit(client, scope, x.session, `attendance.bus_delay_${x.outcome}`, row.revision, x.student);
  });
}
