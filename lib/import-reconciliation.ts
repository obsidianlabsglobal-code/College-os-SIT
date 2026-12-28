import type { PoolClient } from "pg";
import { normalizeUsn } from "./usn";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { MAX_CSV_CHARS, MAX_ROWS, parseCsv, sourceAuthority } from "./roster-import";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// ID-012: the office compares an outside system's student list (for example the university's) with the college's active
// students and keeps the report. Read and report only: nothing here changes a student, an account or a membership.
// The list needs at least the columns name, email and usn, in any order; other columns are ignored and never stored.
export const RECONCILE_COLUMNS = ["name", "email", "usn"] as const;
export type Outcome = "matched" | "differs" | "only_outside" | "only_nexus";
export type Field = "name" | "email" | "usn";
const FIELDS: Field[] = ["name", "email", "usn"];
type OutsideRow = { line: number; name: string; email: string; usn: string };
type Student = { id: string; name: string; email: string; usn: string | null };
type Result = { outcome: Outcome; line: number | null; account: string | null; fields: Field[]; outside: Partial<Record<Field, string>> };

const unavailable = stale;
const emailSchema = z.email().max(254);
const tidy = (value: string) => value.trim().replace(/\s+/g, " ");

async function requireAdmin(client: PoolClient | typeof db, scope: Scope, lock = false) {
  if (scope.role !== "admin") throw onlyFor("admin");
  const { rowCount } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL${lock ? " FOR SHARE" : ""}`,
    [scope.institution, scope.account]);
  if (!rowCount) throw unavailable();
}

/** Parses the outside list with the roster import's CSV reader and limits. Refuses the whole list if any row is unusable. */
export function parseOutsideList(text: string): OutsideRow[] {
  const table = parseCsv(text.replace(/^﻿/, ""));
  const header = (table.shift() ?? []).map(h => h.trim().toLowerCase());
  const at = Object.fromEntries(RECONCILE_COLUMNS.map(c => [c, header.indexOf(c)])) as Record<Field, number>;
  if (RECONCILE_COLUMNS.some(c => at[c] < 0)) throw new WorkflowError(`The first line must name the columns ${RECONCILE_COLUMNS.join(", ")} (other columns are ignored).`);
  if (!table.length) throw new WorkflowError("The list has no student rows.");
  if (table.length > MAX_ROWS) throw new WorkflowError(`Compare at most ${MAX_ROWS} students at a time.`);
  const emails = new Map<string, number>(), usns = new Map<string, number>(), problems: string[] = [];
  const rows = table.map((cells, index) => {
    const line = index + 2;
    const row = { line, name: tidy(cells[at.name] ?? ""), email: (cells[at.email] ?? "").trim().toLowerCase(), usn: normalizeUsn(cells[at.usn] ?? "") };
    const errors: string[] = [];
    if (row.name.length < 2 || row.name.length > 120) errors.push("name must be 2–120 characters");
    if (!emailSchema.safeParse(row.email).success) errors.push("email is not valid");
    else if (emails.has(row.email)) errors.push(`same email as line ${emails.get(row.email)}`);
    else emails.set(row.email, line);
    if (!/^[A-Z0-9]{6,16}$/.test(row.usn)) errors.push("USN must be 6–16 letters or digits");
    else if (usns.has(row.usn)) errors.push(`same USN as line ${usns.get(row.usn)}`);
    else usns.set(row.usn, line);
    if (errors.length) problems.push(`Line ${line}: ${errors.join(", ")}.`);
    return row;
  });
  if (problems.length) throw new WorkflowError(`Fix these rows and upload the list again. ${problems.slice(0, 5).join(" ")}${problems.length > 5 ? ` And ${problems.length - 5} more.` : ""}`);
  return rows;
}

/** Pairs each outside row with at most one active student: by email first, then by USN for rows whose email is unknown. */
export function compare(outside: OutsideRow[], students: Student[]): Result[] {
  const byEmail = new Map(students.map(s => [s.email, s]));
  const byUsn = new Map(students.filter(s => s.usn).map(s => [s.usn!, s]));
  const pair = new Map<number, Student>(), claimed = new Set<string>();
  for (const row of outside) { const s = byEmail.get(row.email); if (s) { pair.set(row.line, s); claimed.add(s.id); } }
  for (const row of outside) {
    if (pair.has(row.line)) continue;
    const s = byUsn.get(row.usn);
    if (s && !claimed.has(s.id)) { pair.set(row.line, s); claimed.add(s.id); }
  }
  const results: Result[] = outside.map(row => {
    const s = pair.get(row.line);
    if (!s) return { outcome: "only_outside", line: row.line, account: null, fields: [], outside: { name: row.name, email: row.email, usn: row.usn } };
    const fields = FIELDS.filter(f => f === "name" ? tidy(s.name).toLowerCase() !== row.name.toLowerCase() : f === "email" ? s.email !== row.email : s.usn !== row.usn);
    return { outcome: fields.length ? "differs" : "matched", line: row.line, account: s.id, fields, outside: Object.fromEntries(fields.map(f => [f, row[f]])) };
  });
  for (const s of [...students].sort((a, b) => a.name.localeCompare(b.name) || a.email.localeCompare(b.email)))
    if (!claimed.has(s.id)) results.push({ outcome: "only_nexus", line: null, account: s.id, fields: [], outside: {} });
  return results;
}

/** The office runs a reconciliation: stores the run, its counts and per-row outcomes, and audits it. Returns the run id. */
export async function reconcileStudentList(scope: Scope, csv: unknown, source: unknown) {
  const text = z.string().parse(csv);
  if (text.length > MAX_CSV_CHARS) throw new WorkflowError("The list is too large. Split it into smaller files.");
  return transaction(async client => {
    await requireAdmin(client, scope, true);
    const authority = sourceAuthority(source);
    const outside = parseOutsideList(text);
    const { rows: students } = await client.query<Student>(`SELECT DISTINCT u.id,${studentName("$1", "u.id", "u.name")} AS name,lower(u.email) AS email,p.usn
      FROM membership m JOIN "user" u ON u.id=m.account_id
      LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(m.institution_id,m.account_id)
      WHERE m.institution_id=$1 AND m.role='student' AND m.ended_at IS NULL`, [scope.institution]);
    const results = compare(outside, students);
    const count = (o: Outcome) => results.filter(r => r.outcome === o).length;
    const { rows: [run] } = await client.query<{ id: string }>(`INSERT INTO import_reconciliation
      (institution_id,source_system,authorized_by,run_by,outside_rows,matched,differs,only_outside,only_nexus) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [scope.institution, authority.system, authority.authorizedBy, scope.account, outside.length, count("matched"), count("differs"), count("only_outside"), count("only_nexus")]);
    await client.query(`INSERT INTO import_reconciliation_row (institution_id,run_id,position,outcome,line,account_id,fields,outside_name,outside_email,outside_usn)
      SELECT $1,$2,x.position,x.outcome,x.line,x.account,coalesce(string_to_array(nullif(x.fields,''),','),'{}'),x.name,x.email,x.usn
      FROM unnest($3::int[],$4::text[],$5::int[],$6::text[],$7::text[],$8::text[],$9::text[],$10::text[]) AS x(position,outcome,line,account,fields,name,email,usn)`,
      [scope.institution, run.id, results.map((_, n) => n + 1), results.map(r => r.outcome), results.map(r => r.line), results.map(r => r.account),
        results.map(r => r.fields.join(",")), results.map(r => r.outside.name ?? null), results.map(r => r.outside.email ?? null), results.map(r => r.outside.usn ?? null)]);
    await audit(client, scope, run.id, "import.reconcile");
    return run.id;
  });
}

export type ReconciliationRun = { id: string; source_system: string; authorized_by: string; run_by: string; run_at: Date; outside_rows: number;
  matched: number; differs: number; only_outside: number; only_nexus: number };
export type ReconciliationRow = { position: number; outcome: Outcome; line: number | null; fields: Field[]; name: string | null; email: string | null; usn: string | null;
  outside_name: string | null; outside_email: string | null; outside_usn: string | null };

const runColumns = `r.id,r.source_system,r.authorized_by,u.name AS run_by,r.run_at,r.outside_rows,r.matched,r.differs,r.only_outside,r.only_nexus`;

/** The office's recent reconciliation runs for its own college. */
export async function reconciliationRuns(scope: Scope, limit = 10) {
  await requireAdmin(db, scope);
  return (await db.query<ReconciliationRun>(`SELECT ${runColumns} FROM import_reconciliation r JOIN "user" u ON u.id=r.run_by
    WHERE r.institution_id=$1 ORDER BY r.run_at DESC,r.id LIMIT $2`, [scope.institution, z.number().int().min(1).max(50).parse(limit)])).rows;
}

/** One run with its rows, for the office of the same college only; null when there is no such run here. */
export async function reconciliationRun(scope: Scope, id: unknown) {
  const runId = z.uuid().parse(id);
  await requireAdmin(db, scope);
  const { rows: [run] } = await db.query<ReconciliationRun>(`SELECT ${runColumns} FROM import_reconciliation r JOIN "user" u ON u.id=r.run_by
    WHERE r.institution_id=$1 AND r.id=$2`, [scope.institution, runId]);
  if (!run) return null;
  const { rows } = await db.query<ReconciliationRow>(`SELECT x.position,x.outcome,x.line,x.fields,${studentName("$1", "u.id", "u.name")} AS name,u.email,p.usn,x.outside_name,x.outside_email,x.outside_usn
    FROM import_reconciliation_row x LEFT JOIN "user" u ON u.id=x.account_id
    LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(x.institution_id,x.account_id)
    WHERE x.institution_id=$1 AND x.run_id=$2 ORDER BY x.position`, [scope.institution, runId]);
  return { run, rows };
}
