import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// SL-014: a student requests a mentor; the office, or the mentor the student named, approves or declines with a note.
// Approval starts the FC-016 mentoring pairing (ending any earlier one, whose records are kept).
const unavailable = () => new WorkflowError("This mentoring request is unavailable or has already been decided.");
const accountId = z.string().min(1).max(100);
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("request"), mentor: accountId.optional(), reason: z.string().trim().min(1).max(500) }),
  z.object({ operation: z.literal("withdraw"), request: z.uuid() }),
  z.object({ operation: z.literal("decide"), request: z.uuid(), decision: z.enum(["approve", "decline"]), note: z.string().trim().min(1).max(300),
    mentor: accountId.optional() }),
]);
const active = (account: string, role: string) =>
  `SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=${account} AND role=${role} AND ended_at IS NULL`;

export async function changeMentorshipRequest(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  const allowed = x.operation === "decide" ? ["admin", "faculty"] : ["student"];
  if (!allowed.includes(scope.role)) throw unavailable();
  return transaction(async client => {
    const { institution, account } = scope;
    if (!(await client.query(active("$2", "$3") + " FOR SHARE", [institution, account, scope.role])).rowCount) throw unavailable();
    if (x.operation === "request") {
      if (x.mentor && !(await client.query(`SELECT 1 FROM mentor_listing l WHERE l.institution_id=$1 AND l.faculty_id=$2 AND l.state='published'
          AND l.faculty_id<>$3 AND EXISTS (${active("$2", "'faculty'")}) FOR SHARE OF l`, [institution, x.mentor, account])).rowCount)
        throw new WorkflowError("Choose a mentor from the published list, or leave it to the office.");
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO mentorship_request (institution_id,student_id,mentor_id,reason)
        VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id`, [institution, account, x.mentor ?? null, x.reason]);
      if (!row) throw new WorkflowError("You already have a mentoring request waiting for a decision.");
      await audit(client, scope, row.id, "mentorship.requested", undefined, x.mentor);
      return row.id;
    }
    const { rows: [request] } = await client.query<{ student_id: string; mentor_id: string | null }>(
      "SELECT student_id,mentor_id FROM mentorship_request WHERE institution_id=$1 AND id=$2 AND state='pending' FOR UPDATE", [institution, x.request]);
    if (!request) throw unavailable();
    if (x.operation === "withdraw") {
      if (request.student_id !== account) throw unavailable();
      await client.query("UPDATE mentorship_request SET state='withdrawn' WHERE institution_id=$1 AND id=$2", [institution, x.request]);
      await audit(client, scope, x.request, "mentorship.withdrawn");
      return x.request;
    }
    // The named mentor decides only their own requests; the office decides any and may choose a different mentor.
    if (scope.role === "faculty" && (request.mentor_id !== account || x.mentor)) throw unavailable();
    if (!(await client.query(active("$2", "'student'") + " FOR SHARE", [institution, request.student_id])).rowCount) throw unavailable();
    if (x.decision === "decline") {
      await client.query("UPDATE mentorship_request SET state='declined',decided_by=$3,decided_at=clock_timestamp(),decision_note=$4 WHERE institution_id=$1 AND id=$2",
        [institution, x.request, account, x.note]);
      await audit(client, scope, x.request, "mentorship.declined", undefined, request.student_id);
      return x.request;
    }
    const mentor = scope.role === "faculty" ? account : x.mentor ?? request.mentor_id;
    if (!mentor) throw new WorkflowError("Choose the faculty mentor to assign.");
    if (mentor === request.student_id || !(await client.query(active("$2", "'faculty'") + " FOR SHARE", [institution, mentor])).rowCount)
      throw new WorkflowError("Choose a current faculty member as the mentor.");
    const { rows: [current] } = await client.query<{ id: string; mentor_id: string }>(
      "SELECT id,mentor_id FROM mentor_assignment WHERE institution_id=$1 AND student_id=$2 AND ended_at IS NULL FOR UPDATE", [institution, request.student_id]);
    if (current?.mentor_id === mentor) throw new WorkflowError("This faculty member is already the student’s mentor.");
    if (current) {
      await client.query("UPDATE mentor_assignment SET ended_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [institution, current.id]);
      await audit(client, scope, current.id, "mentor.ended");
    }
    const { rows: [pairing] } = await client.query<{ id: string }>(
      "INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by) VALUES ($1,$2,$3,$4) RETURNING id", [institution, mentor, request.student_id, account]);
    await audit(client, scope, pairing.id, "mentor.assigned");
    await client.query(`UPDATE mentorship_request SET state='approved',mentor_id=$3,decided_by=$4,decided_at=clock_timestamp(),decision_note=$5,assignment_id=$6
      WHERE institution_id=$1 AND id=$2`, [institution, x.request, mentor, account, x.note, pairing.id]);
    await audit(client, scope, x.request, "mentorship.approved", undefined, request.student_id);
    return x.request;
  });
}

export type MentorshipRequest = { id: string; student: string; mentor: string | null; mentor_id: string | null; reason: string; state: string;
  created_at: Date; decided_by: string | null; decision_note: string | null; decidable: boolean };
/** Student: their own requests. Faculty: requests naming them. Office: every request. Newest open first; current members only. */
export async function mentorshipRequests(scope: Scope) {
  if (!["student", "faculty", "admin"].includes(scope.role)) return [];
  return (await db.query<MentorshipRequest>(`SELECT r.id,${studentName("$1", "su.id", "su.name")} AS student,mu.name AS mentor,r.mentor_id,r.reason,r.state,r.created_at,du.name AS decided_by,r.decision_note,
      r.state='pending' AND ($3='admin' OR ($3='faculty' AND r.mentor_id=$2)) AS decidable
    FROM mentorship_request r JOIN "user" su ON su.id=r.student_id LEFT JOIN "user" mu ON mu.id=r.mentor_id LEFT JOIN "user" du ON du.id=r.decided_by
    WHERE r.institution_id=$1 AND EXISTS (${active("$2", "$3")}) AND EXISTS (${active("r.student_id", "'student'")})
      AND (($3='student' AND r.student_id=$2) OR ($3='faculty' AND r.mentor_id=$2) OR $3='admin')
    ORDER BY (r.state='pending') DESC,r.created_at DESC,r.id LIMIT 50`, [scope.institution, scope.account, scope.role])).rows;
}
