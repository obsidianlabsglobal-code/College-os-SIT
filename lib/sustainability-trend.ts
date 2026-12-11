import { db } from "./db";
import type { Scope } from "./scope";
import type { ResourceKey } from "./resource-use";

// OP-017 chart data: campus total per resource and month, from the latest version of every recorded entry (same sum as the
// monthly report). Read-only; the office and the principal only, like resourceReport.
export type MonthTotal = { month: string; resource: ResourceKey; total: number; entries: number };

/** The last `months` recorded months (at most 24): one row per month and resource that has at least one entry. */
export async function resourceMonthlyTotals(scope: Scope, months = 12): Promise<MonthTotal[]> {
  if ((scope.role !== "admin" && scope.role !== "principal") || !Number.isInteger(months) || months < 1 || months > 24) return [];
  return (await db.query<MonthTotal>(`WITH recent AS (SELECT DISTINCT month FROM resource_entry WHERE institution_id=$1 ORDER BY month DESC LIMIT $4)
    SELECT to_char(e.month,'YYYY-MM') AS month,e.resource,round(sum(v.quantity),2)::float8 AS total,count(*)::int AS entries
    FROM resource_entry e JOIN recent r ON r.month=e.month
    JOIN LATERAL (SELECT x.quantity FROM resource_entry_version x WHERE (x.institution_id,x.entry_id)=(e.institution_id,e.id) ORDER BY x.version DESC LIMIT 1) v ON true
    WHERE e.institution_id=$1 AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL)
    GROUP BY e.month,e.resource ORDER BY e.month,e.resource`, [scope.institution, scope.account, scope.role, months])).rows;
}
