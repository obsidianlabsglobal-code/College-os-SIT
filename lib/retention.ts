import type { Pool } from "pg";
import { z } from "zod";
import { WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { onlyFor, stale } from "./workflow-error";

// ID-010: short-lived personal data and how long it is kept. Academic records, consent records and the audit log are
// kept; see docs/PRIVACY_RETENTION.md. The worker runs this about once an hour as the nexus_worker role.
// Records that belong to one institution (perCollege) may get that institution's own keep period, set by its office
// within [floor, ceiling] days (db/216 enforces the same bounds). The others are tied to an email, not to a college,
// so their period is the same everywhere.
export const retentionRules = [
  { table: "dev_mailbox", column: "created_at", keep: "1 day", days: 1, label: "Development mailbox (sign-in codes on local and fictional pilots)" },
  { table: "sign_in_code_request", column: "requested_at", keep: "7 days", days: 7, label: "Sign-in code request times (rate limiting)" },
  { table: "push_message", column: "created_at", keep: "7 days", days: 7, label: "Phone alert messages", perCollege: { floor: 1, ceiling: 30 } },
  { table: "sign_in_failure", column: "failed_at", keep: "30 days", days: 30, label: "Failed sign-in records" },
  { table: "sign_in_lock", column: "last_at", keep: "2 days", days: 2, label: "Wrong password counts (the wait at sign-in)" },
  { table: "search_recent", column: "searched_at", keep: "90 days", days: 90, label: "Recent searches", perCollege: { floor: 7, ceiling: 180 } },
  { table: "record_access", column: "opened_at", keep: "365 days", days: 365, label: "Who opened a student's records" },
  { table: "record_watch", column: "noticed_at", keep: "365 days", days: 365, label: "Alerts about many records opened" },
] as const;

type Rule = (typeof retentionRules)[number];
const collegeRules = retentionRules.filter((rule): rule is Extract<Rule, { perCollege: object }> => "perCollege" in rule);
export type CollegeRecordClass = (typeof collegeRules)[number]["table"];

export async function runRetention(pool: Pool = db) {
  const deleted: Record<string, number> = {};
  for (const rule of retentionRules) {
    // A college's own period, or the default, for records that belong to one college.
    const keep = "perCollege" in rule
      ? `make_interval(days => COALESCE((SELECT k.keep_days FROM retention_setting k WHERE k.institution_id=t.institution_id AND k.record_class='${rule.table}'), ${rule.days}))`
      : `interval '${rule.keep}'`;
    deleted[rule.table] = (await pool.query(`DELETE FROM ${rule.table} t WHERE t.${rule.column} < now() - ${keep}`)).rowCount ?? 0;
  }
  await pool.query("INSERT INTO retention_run (deleted) VALUES ($1)", [JSON.stringify(deleted)]);
  return deleted;
}

const isAdmin = "EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)";

/** Office: when the last clean-up ran and what it removed. */
export async function lastRetention(scope: Scope) {
  if (scope.role !== "admin") return null;
  const { rows: [row] } = await db.query<{ ran_at: Date; deleted: Record<string, number> }>(`SELECT ran_at,deleted FROM retention_run
    WHERE ${isAdmin} ORDER BY id DESC LIMIT 1`, [scope.institution, scope.account]);
  return row ?? { ran_at: null, deleted: {} };
}

export type RetentionPeriod = { table: string; label: string; days: number; defaultDays: number; floor: number | null; ceiling: number | null;
  perCollege: boolean; reason: string | null; setBy: string | null; setAt: Date | null };

/** Office: every record class the clean-up handles, with the period that applies to this college. */
export async function retentionPeriods(scope: Scope): Promise<RetentionPeriod[] | null> {
  if (scope.role !== "admin") return null;
  const { rowCount } = await db.query(`SELECT 1 WHERE ${isAdmin}`, [scope.institution, scope.account]);
  if (!rowCount) return null;
  const { rows } = await db.query<{ record_class: string; keep_days: number; reason: string; set_by: string; set_at: Date }>(`SELECT k.record_class,k.keep_days,k.reason,
      u.name AS set_by,k.set_at FROM retention_setting k JOIN "user" u ON u.id=k.set_by WHERE k.institution_id=$1`, [scope.institution]);
  const own = new Map(rows.map(row => [row.record_class, row]));
  return retentionRules.map(rule => {
    const set = own.get(rule.table), bounds = "perCollege" in rule ? rule.perCollege : null;
    return { table: rule.table, label: rule.label, days: set?.keep_days ?? rule.days, defaultDays: rule.days, floor: bounds?.floor ?? null,
      ceiling: bounds?.ceiling ?? null, perCollege: !!bounds, reason: set?.reason ?? null, setBy: set?.set_by ?? null, setAt: set?.set_at ?? null };
  });
}

const periodInput = z.object({
  recordClass: z.enum(collegeRules.map(rule => rule.table) as [CollegeRecordClass, ...CollegeRecordClass[]]),
  days: z.coerce.number().int("Give a whole number of days."),
  reason: z.string().trim().min(1, "Give a reason.").max(300),
});

/** Office: set this college's keep period for one record class, within its floor and ceiling. Audited. */
export async function setRetentionPeriod(scope: Scope, raw: unknown) {
  const x = periodInput.parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  const rule = collegeRules.find(r => r.table === x.recordClass)!;
  if (x.days < rule.perCollege.floor || x.days > rule.perCollege.ceiling)
    throw new WorkflowError(`${rule.label} can be kept for ${rule.perCollege.floor} to ${rule.perCollege.ceiling} days.`);
  return transaction(async client => {
    const { rowCount } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account]);
    if (!rowCount) throw stale();
    await client.query(`INSERT INTO retention_setting (institution_id,record_class,keep_days,reason,set_by) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (institution_id,record_class) DO UPDATE SET keep_days=EXCLUDED.keep_days,reason=EXCLUDED.reason,set_by=EXCLUDED.set_by,set_at=clock_timestamp()`,
      [scope.institution, x.recordClass, x.days, x.reason, scope.account]);
    // Metadata only: the record class in ref, the new number of days in revision.
    await client.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,revision,ref) VALUES ($1,$2,$1,'retention.period_set',$3,$4)",
      [scope.institution, scope.account, x.days, x.recordClass]);
  });
}
