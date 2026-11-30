import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// ID-017: whether the member still gets the first sign-in walkthrough for this role, saved per member in the database.
const member = "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL";

/** True while the member has an active membership in this role and has not finished, skipped or turned off the walkthrough. */
export async function walkthroughDue(scope: Scope) {
  const { rows: [row] } = await db.query<{ due: boolean }>(`SELECT EXISTS (${member}) AND NOT EXISTS (SELECT 1 FROM guide_walkthrough
    WHERE institution_id=$1 AND account_id=$2 AND (role=$3 OR outcome='turned_off')) AS due`, [scope.institution, scope.account, scope.role]);
  return row.due;
}

const input = z.object({ outcome: z.enum(["finished", "skipped", "turned_off"]) });
export function saveWalkthrough(scope: Scope, raw: unknown) {
  const { outcome } = input.parse(raw);
  return transaction(async client => {
    if (!(await client.query(`${member} FOR SHARE`, [scope.institution, scope.account, scope.role])).rowCount) throw new WorkflowError("This action is unavailable.");
    await client.query(`INSERT INTO guide_walkthrough (institution_id,account_id,role,outcome) VALUES ($1,$2,$3,$4)
      ON CONFLICT (institution_id,account_id,role) DO UPDATE SET outcome=EXCLUDED.outcome,updated_at=clock_timestamp()`,
    [scope.institution, scope.account, scope.role, outcome]);
    await audit(client, scope, scope.institution, `guide.walkthrough_${outcome}`, undefined, scope.account);
  });
}
