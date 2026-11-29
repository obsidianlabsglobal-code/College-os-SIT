import type { Pool } from "pg";
import { db } from "./db";
import type { Scope } from "./scope";

// ID-010: short-lived personal data and how long it is kept. Academic records, consent records and the audit log are
// kept; see docs/PRIVACY_RETENTION.md. The worker runs this about once an hour as the nexus_worker role.
export const retentionRules = [
  { table: "dev_mailbox", column: "created_at", keep: "1 day", label: "Development mailbox (sign-in codes on local and fictional pilots)" },
  { table: "sign_in_code_request", column: "requested_at", keep: "7 days", label: "Sign-in code request times (rate limiting)" },
  { table: "push_message", column: "created_at", keep: "7 days", label: "Phone alert messages" },
  { table: "sign_in_failure", column: "failed_at", keep: "30 days", label: "Failed sign-in records" },
  { table: "search_recent", column: "searched_at", keep: "90 days", label: "Recent searches" },
] as const;

export async function runRetention(pool: Pool = db) {
  const deleted: Record<string, number> = {};
  for (const rule of retentionRules)
    deleted[rule.table] = (await pool.query(`DELETE FROM ${rule.table} WHERE ${rule.column} < now() - interval '${rule.keep}'`)).rowCount ?? 0;
  await pool.query("INSERT INTO retention_run (deleted) VALUES ($1)", [JSON.stringify(deleted)]);
  return deleted;
}

/** Office: when the last clean-up ran and what it removed. */
export async function lastRetention(scope: Scope) {
  if (scope.role !== "admin") return null;
  const { rows: [row] } = await db.query<{ ran_at: Date; deleted: Record<string, number> }>(`SELECT ran_at,deleted FROM retention_run
    WHERE EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)
    ORDER BY id DESC LIMIT 1`, [scope.institution, scope.account]);
  return row ?? { ran_at: null, deleted: {} };
}
