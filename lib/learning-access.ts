import type { PoolClient } from "pg";
import { WorkflowError } from "./assignments";
import type { Scope } from "./scope";

// Shared access rules for the personal learning tools (PL-009, PL-010, PL-012, PL-013).
export const unavailable = () => new WorkflowError("This action is unavailable.");
export const istToday = "(now() AT TIME ZONE 'Asia/Kolkata')::date";

/** The caller is a current student of the institution; the membership is locked for the transaction. */
export async function lockStudent(client: PoolClient, scope: Scope) {
  if (scope.role !== "student") throw unavailable();
  const { rowCount } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE`,
    [scope.institution, scope.account]);
  if (!rowCount) throw unavailable();
}

/**
 * SQL predicate: the course material `${column}` is live and the student ($2) is on an active roster of its course, with a current
 * student membership — the same rule course materials use for downloads.
 */
export const readableMaterial = (column: string) => `EXISTS (SELECT 1 FROM course_resource xr
  JOIN roster xs ON (xs.institution_id,xs.offering_id)=(xr.institution_id,xr.offering_id)
  JOIN membership xm ON xm.institution_id=xs.institution_id AND xm.account_id=xs.account_id AND xm.role='student' AND xm.ended_at IS NULL
  WHERE xr.institution_id=$1 AND xr.id=${column} AND xr.withdrawn_at IS NULL AND xs.account_id=$2 AND xs.role='student' AND xs.ended_at IS NULL)`;
