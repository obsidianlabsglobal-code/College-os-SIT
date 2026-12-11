import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { transaction } from "./db";
import type { Scope } from "./scope";

// Bible row 42: move one of the student's own unfinished study blocks to another day or start time. Same rules as adding a
// block in lib/learning.ts: an active student membership, the student's own block, and a day from today up to 60 days ahead
// (India time). Done and removed blocks stay where they are.
const unavailable = () => new WorkflowError("This action is unavailable.");
const today = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
const input = z.object({ block: z.uuid(), day: z.iso.date(), start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/) });

export async function moveStudyBlock(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "student") throw unavailable();
  return transaction(async client => {
    const { rowCount } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account]);
    if (!rowCount) throw unavailable();
    const { rows: [row] } = await client.query<{ id: string }>(`UPDATE study_block SET day=$4::date,starts_at=$5::time
      WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND done_at IS NULL AND removed_at IS NULL
        AND $4::date BETWEEN ${today} AND ${today} + 60
      RETURNING id`, [scope.institution, scope.account, x.block, x.day, x.start]);
    if (!row) throw unavailable();
    await audit(client, scope, row.id, "learning.plan-move");
    return row.id;
  });
}
