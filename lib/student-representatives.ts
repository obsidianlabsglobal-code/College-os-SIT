import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// SL-016: student representatives recorded by the office (admin) with a reason; ending a term needs one too.
const unavailable = stale;
const text = (max: number) => z.string().trim().min(1).max(max);
const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("record"), student: z.string().min(1).max(100), position: text(120), department: z.uuid().optional(),
    basis: z.enum(["elected", "appointed"]), reason: text(500) }),
  z.object({ operation: z.literal("end"), representative: z.uuid(), reason: text(500) }),
]);

export async function changeRepresentative(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account])).rowCount) throw unavailable();
    if (x.operation === "end") {
      const changed = await client.query<{ student_id: string }>(`UPDATE student_representative SET ended_by=$3,ended_at=clock_timestamp(),end_reason=$4
        WHERE institution_id=$1 AND id=$2 AND ended_at IS NULL RETURNING student_id`, [scope.institution, x.representative, scope.account, x.reason]);
      if (!changed.rowCount) throw new WorkflowError("This term has already ended or is unavailable.");
      await audit(client, scope, x.representative, "representative.ended", undefined, changed.rows[0].student_id);
      return x.representative;
    }
    if (!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE",
      [scope.institution, x.student])).rowCount) throw new WorkflowError("Choose a current student.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO student_representative (institution_id,student_id,position,department_id,basis,reason,recorded_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, x.student, x.position, x.department ?? null, x.basis, x.reason, scope.account]);
      await audit(client, scope, row.id, "representative.recorded", undefined, x.student);
      return row.id;
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "23505") throw new WorkflowError("This student already holds this position.");
      if (code === "23503") throw new WorkflowError("Choose a department of this college.");
      throw error;
    }
  });
}

export type Representative = { id: string; student: string; position: string; department: string | null; basis: "elected" | "appointed";
  reason: string; started_at: Date; ended_at: Date | null; end_reason: string | null };
/** Current representatives for every current member; the office also sees ended terms. Representatives must still be students. */
export async function representatives(scope: Scope) {
  return (await db.query<Representative>(`SELECT r.id,${studentName("$1", "u.id", "u.name")} AS student,r.position,d.name AS department,r.basis,r.reason,r.started_at,r.ended_at,r.end_reason
    FROM student_representative r JOIN "user" u ON u.id=r.student_id LEFT JOIN department d ON (d.institution_id,d.id)=(r.institution_id,r.department_id)
    WHERE r.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND ((r.ended_at IS NULL AND EXISTS (SELECT 1 FROM membership s WHERE s.institution_id=$1 AND s.account_id=r.student_id AND s.role='student' AND s.ended_at IS NULL))
        OR $3='admin')
    ORDER BY r.ended_at IS NOT NULL,d.name NULLS FIRST,r.position,student LIMIT 200`, [scope.institution, scope.account, scope.role])).rows;
}

/** Office: departments of this college for the form. */
export async function representativeDepartments(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<{ id: string; name: string }>(`SELECT d.id,d.name FROM department d WHERE d.institution_id=$1
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL) ORDER BY d.name`,
  [scope.institution, scope.account])).rows;
}
