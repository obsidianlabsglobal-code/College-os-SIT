import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { busDelayExcusedAbsence } from "./bus-delay-decisions";
import { once } from "./send-once";
import { onlyFor, stale } from "./workflow-error";

// SA-006 / SA-007: attendance exceptions. A student asks for a date range (medical leave, official duty); an HOD of a
// department whose course the student is on approves or declines with a reason. Absences on classes inside an approved
// range do not count against eligibility. Recorded marks are never changed.
const unavailable = stale;
const reason = z.string().trim().min(1).max(500);
const today = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
export const exceptionKinds = { medical: "Medical leave", official_duty: "Official college duty", other: "Other approved reason" } as const;

const request = z.object({ from: z.iso.date(), to: z.iso.date(), kind: z.enum(["medical", "official_duty", "other"]), reason })
  .refine(x => x.to >= x.from, "The end date must be on or after the start date.");
const decision = z.object({ exception: z.uuid(), decision: z.enum(["approve", "decline"]), reason });

// The student is on an active roster of a course in one of this HOD's departments.
export const hodFor = `EXISTS (SELECT 1 FROM roster r JOIN membership sm USING (institution_id,account_id,role)
    JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN membership h ON h.institution_id=c.institution_id AND h.department_id=c.department_id AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL
  WHERE r.institution_id=e.institution_id AND r.account_id=e.student_id AND r.role='student' AND r.ended_at IS NULL AND sm.ended_at IS NULL)`;

export async function requestException(scope: Scope, raw: unknown, key?: string) {
  const x = request.parse(raw);
  if (scope.role !== "student") throw onlyFor("student");
  return transaction(client => once(client, scope, "exception-request", key, x, async () => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    // Up to 60 days back (leave is often certified afterwards) and 30 days ahead; at most 31 days long.
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO attendance_exception (institution_id,student_id,starts_on,ends_on,kind,reason)
      SELECT $1,$2,$3::date,$4::date,$5,$6 WHERE $3::date >= ${today} - 60 AND $4::date <= ${today} + 30 AND $4::date - $3::date <= 30 RETURNING id`,
      [scope.institution, scope.account, x.from, x.to, x.kind, x.reason]);
    if (!row) throw new WorkflowError("Choose dates from the last 60 days or the next 30, at most 31 days long.");
    await audit(client, scope, row.id, "attendance_exception.requested");
    return row.id;
  }));
}

export async function decideException(scope: Scope, raw: unknown) {
  const x = decision.parse(raw);
  if (scope.role !== "hod") throw onlyFor("hod");
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    const { rows: [row] } = await client.query<{ id: string; student_id: string }>(`SELECT e.id,e.student_id FROM attendance_exception e
      WHERE e.institution_id=$1 AND e.id=$3 AND e.state='requested' AND e.student_id<>$2 AND ${hodFor} FOR UPDATE OF e`,
      [scope.institution, scope.account, x.exception]);
    if (!row) throw unavailable();
    await client.query(`UPDATE attendance_exception SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2`,
      [scope.institution, row.id, x.decision === "approve" ? "approved" : "declined", scope.account, x.reason]);
    await audit(client, scope, row.id, `attendance_exception.${x.decision === "approve" ? "approved" : "declined"}`, undefined, row.student_id);
    return row.id;
  });
}

export type AttendanceException = { id: string; student_id: string; student: string; starts_on: string; ends_on: string; kind: keyof typeof exceptionKinds; reason: string;
  state: "requested" | "approved" | "declined"; decision_reason: string | null; decided_by: string | null; created_at: Date };

/** The student's own requests, or an HOD's queue (open first, then the last 30 days of decisions). */
export async function attendanceExceptions(scope: Scope): Promise<AttendanceException[]> {
  if (scope.role !== "student" && scope.role !== "hod") return [];
  const { rows } = await db.query<AttendanceException>(`SELECT e.id,e.student_id,${studentName("e.institution_id", "e.student_id")} AS student,to_char(e.starts_on,'YYYY-MM-DD') AS starts_on,
      to_char(e.ends_on,'YYYY-MM-DD') AS ends_on,e.kind,e.reason,e.state,e.decision_reason,d.name AS decided_by,e.created_at
    FROM attendance_exception e JOIN "user" u ON u.id=e.student_id LEFT JOIN "user" d ON d.id=e.decided_by
    WHERE e.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND (($3='student' AND e.student_id=$2) OR ($3='hod' AND ${hodFor} AND (e.state='requested' OR e.decided_at > now() - interval '30 days')))
    ORDER BY e.state<>'requested',e.created_at DESC LIMIT 100`, [scope.institution, scope.account, scope.role]);
  return rows;
}

/** SQL: absence mark m on conducted class s is excused (inside an approved exception, or a bus delay accepted as excused). */
export const excusedMark = `(EXISTS (SELECT 1 FROM attendance_exception e WHERE e.institution_id=m.institution_id AND e.student_id=m.student_id AND e.state='approved'
        AND (lower(s.slot) AT TIME ZONE 'Asia/Kolkata')::date BETWEEN e.starts_on AND e.ends_on)
        OR ${busDelayExcusedAbsence("m")})`;

/** Per offering: the caller's absences on conducted classes that fall inside an approved exception (India time), or that the
 * teacher or office accepted as excused by a bus delay (FC-030). */
export async function excusedAbsences(scope: Scope) {
  if (scope.role !== "student") return new Map<string, number>();
  const { rows } = await db.query<{ offering_id: string; excused: number }>(`
    SELECT s.offering_id,count(*)::int AS excused
    FROM class_attendance_mark m JOIN class_session s ON (s.institution_id,s.id)=(m.institution_id,m.session_id)
    WHERE m.institution_id=$1 AND m.student_id=$2 AND m.status='absent' AND s.state='conducted'
      AND m.revision=(SELECT max(v.revision) FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id))
      AND ${excusedMark}
    GROUP BY s.offering_id`, [scope.institution, scope.account]);
  return new Map(rows.map(r => [r.offering_id, r.excused]));
}
