import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// OP-017: resource use with documented provenance. The office records each month's figure per building and resource with its
// source (kind, reference, date) and recorder; corrections are new versions with a reason and never overwrite. The office and the
// principal read a month's report in which every total lists the entries, and each entry's versions, that it sums.
export const resources = { electricity: { label: "Electricity", unit: "kWh" }, water: { label: "Water", unit: "kL" },
  fuel: { label: "Fuel", unit: "litres" }, waste: { label: "Waste", unit: "kg" } } as const;
export type ResourceKey = keyof typeof resources;
export const sourceKinds = { meter: "Meter reading", bill: "Utility bill", delivery: "Delivery note", weighing: "Weighing record" } as const;
export type SourceKind = keyof typeof sourceKinds;
export const WHOLE_CAMPUS = "Whole campus";
const unavailable = () => new WorkflowError("This action is unavailable.");
const resourceKeys = Object.keys(resources) as [ResourceKey, ...ResourceKey[]];
const sourceKeys = Object.keys(sourceKinds) as [SourceKind, ...SourceKind[]];

async function holds(client: PoolClient, scope: Scope, role: Scope["role"]) {
  return scope.role === role && !!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role])).rowCount;
}
const source = { quantity: z.coerce.number().min(0).max(9_999_999_999), source_kind: z.enum(sourceKeys), source_ref: z.string().trim().min(1).max(120), read_on: z.iso.date() };
const recordInput = z.object({ building: z.string().trim().min(1).max(120), month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), resource: z.enum(resourceKeys), ...source });
const correctInput = z.object({ entry: z.uuid(), version: z.coerce.number().int().min(1), reason: z.string().trim().min(1).max(500), ...source });

// The reading date falls on or after the first day of the month and not after today, in the college's time zone.
async function checkDates(client: PoolClient, scope: Scope, month: string, readOn: string) {
  const { rows: [ok] } = await client.query<{ month_ok: boolean; read_ok: boolean }>(`SELECT ($2::date <= date_trunc('month',(clock_timestamp() AT TIME ZONE i.timezone))::date) AS month_ok,
      ($3::date >= $2::date AND $3::date <= (clock_timestamp() AT TIME ZONE i.timezone)::date) AS read_ok FROM institution i WHERE i.id=$1`, [scope.institution, month, readOn]);
  if (!ok?.month_ok) throw new WorkflowError("Record a month that has started.");
  if (!ok.read_ok) throw new WorkflowError("The reading or bill date must fall on or after the first day of the month and not after today.");
}

/** Buildings the office can record against: each room location, and the whole campus. */
export async function resourceBuildings(scope: Scope) {
  if (scope.role !== "admin") return [];
  const { rows } = await db.query<{ location: string }>(`SELECT DISTINCT location FROM campus_resource WHERE institution_id=$1 AND kind='room'
    AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL) ORDER BY location LIMIT 200`, [scope.institution, scope.account]);
  return [WHOLE_CAMPUS, ...rows.map(r => r.location)];
}

/** The office records one month's figure for a building and resource, with its source. */
export function recordResourceUse(scope: Scope, raw: unknown) {
  const input = recordInput.parse(raw);
  const month = `${input.month}-01`;
  return transaction(async client => {
    if (!(await holds(client, scope, "admin"))) throw unavailable();
    if (input.building !== WHOLE_CAMPUS && !(await client.query("SELECT 1 FROM campus_resource WHERE institution_id=$1 AND kind='room' AND location=$2 LIMIT 1",
      [scope.institution, input.building])).rowCount) throw new WorkflowError("Choose a building from the list.");
    await checkDates(client, scope, month, input.read_on);
    const { rows: [entry] } = await client.query<{ id: string }>(`INSERT INTO resource_entry (institution_id,building,month,resource,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [scope.institution, input.building, month, input.resource, scope.account]);
    await client.query(`INSERT INTO resource_entry_version (institution_id,entry_id,version,quantity,source_kind,source_ref,read_on,recorded_by) VALUES ($1,$2,1,$3,$4,$5,$6,$7)`,
      [scope.institution, entry.id, input.quantity, input.source_kind, input.source_ref, input.read_on, scope.account]);
    await audit(client, scope, entry.id, "resource.recorded", 1);
    return entry.id;
  });
}

/** The office corrects an entry by adding a version with a reason; the version it saw must still be the latest. */
export function correctResourceUse(scope: Scope, raw: unknown) {
  const input = correctInput.parse(raw);
  return transaction(async client => {
    if (!(await holds(client, scope, "admin"))) throw unavailable();
    // Entries are insert-only (no UPDATE grant, so no row lock): serialize corrections of one entry with an advisory lock.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`resource-entry:${scope.institution}:${input.entry}`]);
    const { rows: [entry] } = await client.query<{ month: string; latest: number }>(`SELECT to_char(e.month,'YYYY-MM-DD') AS month,
        (SELECT max(v.version) FROM resource_entry_version v WHERE (v.institution_id,v.entry_id)=(e.institution_id,e.id)) AS latest
      FROM resource_entry e WHERE e.institution_id=$1 AND e.id=$2`, [scope.institution, input.entry]);
    if (!entry) throw unavailable();
    if (entry.latest !== input.version) throw new WorkflowError("This entry changed. Refresh before correcting it.");
    await checkDates(client, scope, entry.month, input.read_on);
    await client.query(`INSERT INTO resource_entry_version (institution_id,entry_id,version,quantity,source_kind,source_ref,read_on,reason,recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [scope.institution, input.entry, entry.latest + 1, input.quantity, input.source_kind, input.source_ref, input.read_on, input.reason, scope.account]);
    await audit(client, scope, input.entry, "resource.corrected", entry.latest + 1);
  });
}

export type ResourceVersion = { version: number; quantity: number; source_kind: SourceKind; source_ref: string; read_on: string; reason: string | null;
  recorded_by: string; recorded_at: Date };
export type ResourceEntry = { id: string; building: string; resource: ResourceKey; versions: ResourceVersion[] };
export type ResourceTotal = { building: string; resource: ResourceKey; total: number; entries: ResourceEntry[] };
export type ResourceReport = { month: string; months: string[]; totals: ResourceTotal[]; campus: { resource: ResourceKey; total: number; entries: number }[] };

/** OP-017: one month's report for the office and the principal; each total sums the latest version of the entries it lists. */
export async function resourceReport(scope: Scope, month?: string): Promise<ResourceReport | null> {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  const { rows: [allowed] } = await db.query<{ ok: boolean; months: string[] }>(`SELECT EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL) AS ok,
      ARRAY(SELECT DISTINCT to_char(month,'YYYY-MM') FROM resource_entry WHERE institution_id=$1 ORDER BY 1 DESC) AS months`, [scope.institution, scope.account, scope.role]);
  if (!allowed.ok) return null;
  const chosen = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : allowed.months[0] ?? null;
  if (!chosen) return { month: "", months: [], totals: [], campus: [] };
  const { rows } = await db.query<ResourceEntry>(`SELECT e.id,e.building,e.resource,
      (SELECT json_agg(json_build_object('version',v.version,'quantity',v.quantity::float8,'source_kind',v.source_kind,'source_ref',v.source_ref,
          'read_on',to_char(v.read_on,'YYYY-MM-DD'),'reason',v.reason,'recorded_by',u.name,'recorded_at',v.recorded_at) ORDER BY v.version DESC)
        FROM resource_entry_version v JOIN "user" u ON u.id=v.recorded_by WHERE (v.institution_id,v.entry_id)=(e.institution_id,e.id)) AS versions
    FROM resource_entry e WHERE e.institution_id=$1 AND e.month=($2||'-01')::date ORDER BY e.building,e.resource,e.created_at,e.id`, [scope.institution, chosen]);
  const entries = rows.map(e => ({ ...e, versions: e.versions.map(v => ({ ...v, recorded_at: new Date(v.recorded_at) })) }));
  const totals = new Map<string, ResourceTotal>();
  for (const e of entries) {
    const key = `${e.building}|${e.resource}`;
    const t = totals.get(key) ?? { building: e.building, resource: e.resource, total: 0, entries: [] };
    t.total = Math.round((t.total + e.versions[0].quantity) * 100) / 100;
    t.entries.push(e);
    totals.set(key, t);
  }
  const campus = resourceKeys.map(resource => ({ resource, total: Math.round(entries.filter(e => e.resource === resource).reduce((s, e) => s + e.versions[0].quantity, 0) * 100) / 100,
    entries: entries.filter(e => e.resource === resource).length })).filter(c => c.entries > 0);
  return { month: chosen, months: allowed.months.includes(chosen) ? allowed.months : [chosen, ...allowed.months], totals: [...totals.values()], campus };
}
