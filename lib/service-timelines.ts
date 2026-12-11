import { db } from "./db";
import type { Scope } from "./scope";

// Design Bible row 163 (SLA timeline). The only response target NEXUS enforces on service requests today is the automation rule
// "request-sla-escalate" (db/018_automation_hardening.sql, lib/automation.ts): a request still not under review 48 hours after
// it was submitted is escalated to the office and the principal. This reads whether that rule is running for the college, so
// the timeline draws the 48-hour mark only while it is. Office only, like the rest of the automation settings.
export const REVIEW_TARGET_HOURS = 48;

export async function reviewTargetActive(scope: Scope) {
  if (scope.role !== "admin") return false;
  const { rows: [row] } = await db.query<{ state: string }>(`SELECT coalesce(s.state,'active') AS state FROM automation_rule r
    LEFT JOIN automation_setting s ON s.institution_id=$1 AND s.rule_key=r.key
    WHERE r.key='request-sla-escalate'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)`,
  [scope.institution, scope.account]);
  return row?.state === "active";
}
