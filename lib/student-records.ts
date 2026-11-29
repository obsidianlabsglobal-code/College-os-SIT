import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// AD-005: student records. The office finds a current or former student here and corrects USN, semester or phone with a
// reason; each change keeps its old and new value. A student reads their own record. Names come from the sign-in account,
// which is shared across colleges. A correction of the name on this college's records is requested by one office member with
// a reason and approved by a second office member or the principal; the approved name is then the name on this college's
// records (record_name), shown wherever these records show a name, while the shared sign-in account keeps its own name.
// The sign-in library offers no safe way for one college's office to rename an account other colleges also use.
export type StudentRecord = { account_id: string; name: string; account_name: string; email: string; usn: string | null; semester: number | null; phone: string | null;
  sections: string[]; current: boolean; consented: boolean };

const record = (where: string) => `SELECT u.id AS account_id,coalesce(rn.name,u.name) AS name,u.name AS account_name,u.email,p.usn,p.semester,p.phone,
    coalesce((SELECT array_agg(DISTINCT s.name ORDER BY s.name) FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
      JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id) WHERE r.institution_id=$1 AND r.account_id=u.id AND r.role='student' AND r.ended_at IS NULL),'{}') AS sections,
    EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=u.id AND m.role='student' AND m.ended_at IS NULL) AS current,
    EXISTS (SELECT 1 FROM consent_record c WHERE c.institution_id=$1 AND c.account_id=u.id) AS consented
  FROM "user" u LEFT JOIN person_detail p ON p.institution_id=$1 AND p.account_id=u.id LEFT JOIN record_name rn ON rn.institution_id=$1 AND rn.account_id=u.id
  WHERE EXISTS (SELECT 1 FROM membership sm WHERE sm.institution_id=$1 AND sm.account_id=u.id AND sm.role='student') AND ${where}`;
const office = `EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role='admin' AND a.ended_at IS NULL)`;

/** The office searches by name, email or USN (at least 2 characters). */
export async function findStudents(scope: Scope, raw: unknown) {
  const q = z.string().trim().min(2).max(80).parse(raw).toLowerCase();
  if (scope.role !== "admin") return [];
  return (await db.query<StudentRecord>(`${record(`${office} AND (lower(u.name) LIKE $3 OR lower(coalesce(rn.name,'')) LIKE $3 OR lower(u.email) LIKE $3 OR lower(coalesce(p.usn,'')) LIKE $3)`)}
    ORDER BY coalesce(rn.name,u.name) LIMIT 50`, [scope.institution, scope.account, `%${q.replace(/[%_\\]/g, "")}%`])).rows;
}

/** The office reads any student's record here; a student reads only their own. */
export async function studentRecord(scope: Scope, account: string) {
  const own = scope.role === "student" && account === scope.account;
  if (!own && scope.role !== "admin") return null;
  const access = own ? `u.id=$2 AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role='student' AND me.ended_at IS NULL)` : office;
  const { rows: [row] } = await db.query<StudentRecord>(`${record(`u.id=$3 AND ${access}`)}`, [scope.institution, scope.account, account]);
  if (!row) return null;
  const { rows: history } = await db.query<{ field: string; old_value: string | null; new_value: string | null; reason: string; changed_at: Date; by: string }>(
    `SELECT c.field,c.old_value,c.new_value,c.reason,c.changed_at,u.name AS by FROM person_detail_change c JOIN "user" u ON u.id=c.changed_by
     WHERE c.institution_id=$1 AND c.account_id=$2 ORDER BY c.changed_at DESC LIMIT 50`, [scope.institution, account]);
  const { rows: names } = await db.query<NameCorrection>(`${nameCorrection} WHERE n.institution_id=$1 AND n.account_id=$2 ORDER BY n.requested_at DESC LIMIT 20`,
    [scope.institution, account]);
  return { ...row, history, names };
}

export type NameCorrection = { id: string; account_id: string; student: string; old_name: string; new_name: string; reason: string; requested_by: string;
  requested_at: Date; state: "requested" | "approved" | "rejected"; decided_by: string | null; decided_at: Date | null; decision_reason: string | null; mine: boolean };
const nameCorrection = `SELECT n.id,n.account_id,u.name AS student,n.old_name,n.new_name,n.reason,r.name AS requested_by,n.requested_at,n.state,d.name AS decided_by,
    n.decided_at,n.decision_reason,n.requested_by=$2 AS mine
  FROM name_correction n JOIN "user" u ON u.id=n.account_id JOIN "user" r ON r.id=n.requested_by LEFT JOIN "user" d ON d.id=n.decided_by`;

/** Name corrections waiting for a decision, for the office and the principal. */
export async function pendingNameCorrections(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return [];
  return (await db.query<NameCorrection>(`${nameCorrection} WHERE n.institution_id=$1 AND n.state='requested'
      AND EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role=$3 AND a.ended_at IS NULL)
    ORDER BY n.requested_at LIMIT 100`, [scope.institution, scope.account, scope.role])).rows;
}

const nameRequest = z.object({ account: z.string().min(1).max(100), name: z.string().trim().min(2).max(120).regex(/^[\p{L}\p{M}][\p{L}\p{M} .'-]*$/u),
  reason: z.string().trim().min(1).max(300) });
/** AD-005: an office member asks for the name on this college's records to be corrected, with a reason. */
export function requestNameCorrection(scope: Scope, raw: unknown) {
  const input = nameRequest.parse(raw);
  const name = input.name.replace(/\s+/g, " ");
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (scope.role !== "admin" || !rowCount) throw new WorkflowError("This action is unavailable.");
    const { rows: [student] } = await client.query<{ name: string }>(`SELECT coalesce(rn.name,u.name) AS name FROM "user" u
      LEFT JOIN record_name rn ON rn.institution_id=$1 AND rn.account_id=u.id
      WHERE u.id=$2 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student')`, [scope.institution, input.account]);
    if (!student) throw new WorkflowError("This student is unavailable.");
    if (student.name === name) throw new WorkflowError("That is already the name on the record.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO name_correction (institution_id,account_id,old_name,new_name,reason,requested_by)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, input.account, student.name, name, input.reason, scope.account]);
      await audit(client, scope, row.id, "student_record.name_requested", undefined, input.account);
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("A name correction for this student is already waiting for a decision.");
      throw error;
    }
  });
}

const nameDecision = z.object({ correction: z.uuid(), decision: z.enum(["approve", "reject"]), reason: z.string().trim().min(1).max(300) });
/** A second office member, or the principal, approves or rejects a waiting correction. Never the person who asked. */
export function decideNameCorrection(scope: Scope, raw: unknown) {
  const input = nameDecision.parse(raw);
  if (scope.role !== "admin" && scope.role !== "principal") throw new WorkflowError("This action is unavailable.");
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account, scope.role]);
    if (!rowCount) throw new WorkflowError("This action is unavailable.");
    const { rows: [c] } = await client.query<{ account_id: string; new_name: string; state: string; requested_by: string }>(
      "SELECT account_id,new_name,state,requested_by FROM name_correction WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, input.correction]);
    if (!c) throw new WorkflowError("This action is unavailable.");
    if (c.state !== "requested") throw new WorkflowError("This correction has already been decided.");
    if (c.requested_by === scope.account) throw new WorkflowError("Another office member or the principal must decide a correction you asked for.");
    const state = input.decision === "approve" ? "approved" : "rejected";
    await client.query("UPDATE name_correction SET state=$3,decided_by=$4,decided_at=clock_timestamp(),decision_reason=$5 WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.correction, state, scope.account, input.reason]);
    if (state === "approved") await client.query(`INSERT INTO record_name (institution_id,account_id,name,correction_id) VALUES ($1,$2,$3,$4)
      ON CONFLICT (institution_id,account_id) DO UPDATE SET name=EXCLUDED.name,correction_id=EXCLUDED.correction_id,updated_at=clock_timestamp()`,
    [scope.institution, c.account_id, c.new_name, input.correction]);
    await audit(client, scope, input.correction, `student_record.name_${state}`, undefined, c.account_id);
  });
}

/** The office reads several students' records at once, without change history (e.g. to check pending applications). */
export async function studentRecords(scope: Scope, raw: unknown) {
  const accounts = z.array(z.string().min(1).max(100)).max(200).parse(raw);
  if (scope.role !== "admin" || !accounts.length) return [];
  return (await db.query<StudentRecord>(`${record(`u.id=ANY($3::text[]) AND ${office}`)} ORDER BY coalesce(rn.name,u.name)`, [scope.institution, scope.account, [...new Set(accounts)]])).rows;
}

const fields = { usn: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{6,16}$/), semester: z.coerce.number().int().min(1).max(10),
  phone: z.string().trim().regex(/^\+?[0-9 ]{7,16}$/) };
const correction = z.object({ account: z.string().min(1).max(100), field: z.enum(["usn", "semester", "phone"]), value: z.string().trim().max(20), reason: z.string().trim().min(1).max(300) });

export function correctRecord(scope: Scope, raw: unknown) {
  const input = correction.parse(raw);
  const value = fields[input.field].parse(input.value);
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (scope.role !== "admin" || !rowCount) throw new WorkflowError("This action is unavailable.");
    const { rows: [student] } = await client.query<{ old: string | null }>(`SELECT (SELECT p.${input.field}::text FROM person_detail p WHERE p.institution_id=$1 AND p.account_id=$2) AS old
      WHERE EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student')`, [scope.institution, input.account]);
    if (!student) throw new WorkflowError("This student is unavailable.");
    if (student.old === String(value)) throw new WorkflowError("That is already the recorded value.");
    if (input.field === "usn") {
      const { rowCount: taken } = await client.query("SELECT 1 FROM person_detail WHERE institution_id=$1 AND usn=$2 AND account_id<>$3", [scope.institution, value, input.account]);
      if (taken) throw new WorkflowError("This USN already belongs to another student.");
    }
    await client.query(`INSERT INTO person_detail (institution_id,account_id,${input.field}) VALUES ($1,$2,$3)
      ON CONFLICT (institution_id,account_id) DO UPDATE SET ${input.field}=EXCLUDED.${input.field},updated_at=clock_timestamp()`, [scope.institution, input.account, value]);
    const { rows: [change] } = await client.query<{ id: string }>(`INSERT INTO person_detail_change (institution_id,account_id,field,old_value,new_value,reason,changed_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, input.account, input.field, student.old, String(value), input.reason, scope.account]);
    await audit(client, scope, change.id, "student_record.corrected", undefined, input.account);
  });
}
