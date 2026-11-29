import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// SA-009: the office splits a section into numbered lab batches and places each student in at most one batch.
// A class drafted for a batch is shown to, and marked for, that batch's students only.

/** SQL: the student may see session `s`: a whole-section class, their own batch's class, or one they already have a mark for. */
export const batchVisible = (s: string, student: string) => `(${s}.batch_id IS NULL
  OR EXISTS (SELECT 1 FROM lab_batch_member bm WHERE (bm.institution_id,bm.section_id,bm.batch_id)=(${s}.institution_id,${s}.section_id,${s}.batch_id) AND bm.student_id=${student})
  OR EXISTS (SELECT 1 FROM class_attendance_mark bk WHERE (bk.institution_id,bk.session_id)=(${s}.institution_id,${s}.id) AND bk.student_id=${student}))`;

const unavailable = () => new WorkflowError("This action is unavailable.");
const command = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), section: z.uuid(), number: z.coerce.number().int().min(1).max(9), name: z.string().trim().min(1).max(40) }),
  z.object({ operation: z.literal("assign"), batch: z.uuid(), student: z.string().min(1).max(100) }),
  z.object({ operation: z.literal("remove"), section: z.uuid(), student: z.string().min(1).max(100) }),
]);

export function changeBatch(scope: Scope, raw: unknown) {
  const input = command.parse(raw);
  if (scope.role !== "admin") throw unavailable();
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    if (input.operation === "create") {
      try {
        const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO lab_batch (institution_id,section_id,number,name,created_by)
          SELECT institution_id,id,$3,$4,$5 FROM section WHERE institution_id=$1 AND id=$2 RETURNING id`,
        [scope.institution, input.section, input.number, input.name, scope.account]);
        if (!row) throw unavailable();
        await audit(client, scope, row.id, "lab_batch.created");
        return row.id;
      } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new WorkflowError("This section already has a batch with that number or name.");
        throw error;
      }
    }
    if (input.operation === "remove") {
      const { rows: [row] } = await client.query<{ batch_id: string }>(`DELETE FROM lab_batch_member WHERE institution_id=$1 AND section_id=$2 AND student_id=$3
        RETURNING batch_id`, [scope.institution, input.section, input.student]);
      if (!row) throw new WorkflowError("This student is not in a batch of this section.");
      await audit(client, scope, row.batch_id, "lab_batch.removed", undefined, input.student);
      return row.batch_id;
    }
    // The student must currently be enrolled in a course of the batch's section.
    const { rows: [batch] } = await client.query<{ section_id: string }>(`SELECT b.section_id FROM lab_batch b WHERE b.institution_id=$1 AND b.id=$2
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
        WHERE r.institution_id=$1 AND r.account_id=$3 AND r.role='student' AND o.section_id=b.section_id AND r.ended_at IS NULL AND m.ended_at IS NULL)
      `, [scope.institution, input.batch, input.student]);
    if (!batch) throw new WorkflowError("Choose a student currently enrolled in this section.");
    await client.query(`INSERT INTO lab_batch_member (institution_id,section_id,student_id,batch_id,assigned_by) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (institution_id,section_id,student_id) DO UPDATE SET batch_id=EXCLUDED.batch_id,assigned_by=EXCLUDED.assigned_by,assigned_at=clock_timestamp()`,
    [scope.institution, batch.section_id, input.student, input.batch, scope.account]);
    await audit(client, scope, input.batch, "lab_batch.assigned", undefined, input.student);
    return input.batch;
  });
}

export type SectionBatches = { id: string; name: string; batches: { id: string; number: number; name: string }[];
  students: { id: string; name: string; batch_id: string | null }[] };
/** Office: every section with its batches and its currently enrolled students. */
export async function sectionBatches(scope: Scope): Promise<SectionBatches[]> {
  if (scope.role !== "admin") return [];
  return (await db.query<SectionBatches>(`SELECT sec.id,sec.name,
      coalesce((SELECT json_agg(json_build_object('id',b.id,'number',b.number,'name',b.name) ORDER BY b.number) FROM lab_batch b
        WHERE (b.institution_id,b.section_id)=(sec.institution_id,sec.id)),'[]') AS batches,
      coalesce((SELECT json_agg(json_build_object('id',x.id,'name',x.name,'batch_id',x.batch_id) ORDER BY x.name,x.id) FROM (
        SELECT DISTINCT u.id,u.name,bm.batch_id FROM roster r JOIN membership m USING (institution_id,account_id,role)
        JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN "user" u ON u.id=r.account_id
        LEFT JOIN lab_batch_member bm ON (bm.institution_id,bm.section_id,bm.student_id)=(o.institution_id,o.section_id,u.id)
        WHERE r.institution_id=sec.institution_id AND o.section_id=sec.id AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL) x),'[]') AS students
    FROM section sec WHERE sec.institution_id=$1
      AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role='admin' AND me.ended_at IS NULL)
    ORDER BY sec.name,sec.id`, [scope.institution, scope.account])).rows;
}
