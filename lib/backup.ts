import { execFile, spawn, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import type { Client } from "pg";
import { z } from "zod";

// ID-010: database backup and restore drill (scripts/backup.ts, scripts/restore-drill.ts, docs/BACKUP_AND_RESTORE.md).
// Private files are stored in the database (bytea columns), so one PostgreSQL dump holds every record class.
// The PostgreSQL tools are run with an argument list, never through a shell. Connection details, the password included,
// reach them through libpq environment variables, so no credential appears in a process list or in any output.

export const manifestFormat = "nexus-backup/1";
export const manifestSchema = z.object({
  format: z.literal(manifestFormat),
  file: z.string().regex(/^[A-Za-z0-9_.-]+\.dump$/),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.string(),
  database: z.string().regex(/^[A-Za-z0-9_-]+$/),
  serverVersion: z.string(),
  pgDump: z.string(),
  migrations: z.array(z.object({ name: z.string(), checksum: z.string() })),
  tables: z.record(z.string(), z.number().int().nonnegative()),
  /** A fingerprint of every table's rows. Backups made before this was added have none. */
  content: z.record(z.string(), z.string().regex(/^[0-9a-f:-]+$/)).optional(),
});
export type Manifest = z.infer<typeof manifestSchema>;

/** The PostgreSQL client tool to run: from NEXUS_PG_BIN (an absolute folder) when set, otherwise from PATH. */
export function pgTool(name: "pg_dump" | "pg_restore", env: Readonly<Record<string, string | undefined>> = process.env) {
  const folder = env.NEXUS_PG_BIN;
  if (!folder) return name;
  if (!isAbsolute(folder)) throw new Error("NEXUS_PG_BIN must be an absolute folder path.");
  return join(folder, name);
}

/** The tool's major version, such as 16 for "pg_dump (PostgreSQL) 16.15". */
export async function toolMajor(tool: string) {
  const { stdout } = await promisify(execFile)(tool, ["--version"], { env: { PATH: process.env.PATH ?? "" } as Record<string, string> as NodeJS.ProcessEnv });
  const major = /\(PostgreSQL\)\s+(\d+)/.exec(stdout)?.[1];
  if (!major) throw new Error(`Could not read the version of ${tool}.`);
  return { major: Number(major), version: stdout.trim() };
}

export async function serverVersion(client: Client) {
  const { rows: [row] } = await client.query<{ num: string; version: string }>(
    "SELECT current_setting('server_version_num') AS num, current_setting('server_version') AS version");
  return { major: Math.floor(Number(row.num) / 10000), version: row.version };
}

/** Refuse a tool older than the server: pg_dump cannot read a newer server, and the drill keeps the same rule. */
export function requireToolFor(tool: string, toolMajor: number, serverMajor: number) {
  if (toolMajor < serverMajor) {
    throw new Error(`${tool} ${toolMajor} cannot work with a PostgreSQL ${serverMajor} server. ` +
      `Set NEXUS_PG_BIN to a folder with PostgreSQL ${serverMajor} or newer client tools.`);
  }
}

/** libpq settings for a checked connection URI. Only what the tools need is passed on. */
export function libpqEnv(connection: string, database?: string) {
  const url = new URL(connection);
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    PGHOST: url.hostname.replace(/^\[(.*)\]$/, "$1"),
    PGPORT: url.port || "5432",
    PGUSER: decodeURIComponent(url.username),
    PGDATABASE: database ?? decodeURIComponent(url.pathname.slice(1)),
    PGAPPNAME: "nexus-backup",
    PGCONNECT_TIMEOUT: "20",
  };
  if (url.password) env.PGPASSWORD = decodeURIComponent(url.password);
  const sslmode = url.searchParams.get("sslmode");
  if (sslmode) env.PGSSLMODE = sslmode;
  // A provider CA for sslmode=verify-full, if the operator set one.
  for (const key of ["PGSSLROOTCERT", "HOME", "LANG", "TZ"]) if (process.env[key]) env[key] = process.env[key]!;
  return env;
}

/** Removes a connection's password from text that may be shown, in case a tool ever echoes it. */
export function redact(text: string, connection: string) {
  const password = URL.canParse(connection) ? new URL(connection).password : "";
  if (!password) return text;
  return text.split(password).join("[hidden]").split(decodeURIComponent(password)).join("[hidden]");
}

/** Runs a PostgreSQL tool with an argument list (no shell). Errors carry its last output lines, password removed. */
export function runTool(tool: string, args: string[], env: Record<string, string>, connection: string) {
  return new Promise<void>((resolve, reject) => {
    const child: ChildProcess = spawn(tool, args, { env: env as NodeJS.ProcessEnv, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.once("error", (error: Error) => reject(new Error(`Could not run ${tool}: ${(error as NodeJS.ErrnoException).code ?? "error"}.`)));
    child.once("close", (code: number | null) => {
      if (code === 0) resolve();
      else reject(new Error(`${tool} failed (exit ${code}).\n${redact(stderr.trim().split("\n").slice(-6).join("\n"), connection)}`));
    });
  });
}

/** The migration ledger the repository expects: names and checksums of db/*.sql, as scripts/migrate.ts records them. */
export async function migrationLedger(folder = "db") {
  const names = (await readdir(folder)).filter(file => /^\d+_.+\.sql$/.test(file)).sort();
  return Promise.all(names.map(async name => ({
    name, checksum: createHash("sha256").update(await readFile(join(folder, name), "utf8")).digest("hex"),
  })));
}

export async function hashFile(path: string) {
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) { hash.update(chunk as Buffer); bytes += (chunk as Buffer).length; }
  return { sha256: hash.digest("hex"), bytes };
}

/** Every ordinary table outside the system schemas, as a quoted schema.table name. */
async function tableNames(client: Client) {
  const { rows } = await client.query<{ name: string }>(`SELECT format('%I.%I', n.nspname, c.relname) AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE c.relkind='r' AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%'
    ORDER BY 1`);
  return rows.map(row => row.name);
}

/** Row count of every table, keyed by its name. */
export async function countRows(client: Client) {
  const counts: Record<string, number> = {};
  // Names come from format('%I'), so they are safely quoted identifiers.
  for (const name of await tableNames(client)) counts[name] = Number((await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${name}`)).rows[0].n);
  return counts;
}

/**
 * A fingerprint of the rows of every table, whatever order they are stored in: each row's text is hashed and the hashes are added
 * up, so a large table needs no more memory than a small one. The session settings that change how a value is written are fixed.
 */
export async function contentHashes(client: Client) {
  await client.query("SET TIME ZONE 'UTC'; SET datestyle='ISO, YMD'; SET intervalstyle='iso_8601'; SET bytea_output='hex'; SET extra_float_digits=1");
  const hashes: Record<string, string> = {};
  for (const name of await tableNames(client)) hashes[name] = (await client.query<{ hash: string }>(`SELECT coalesce(sum(('x'||left(h,16))::bit(64)::bigint),0)::text||':'||coalesce(sum(('x'||right(h,16))::bit(64)::bigint),0)::text AS hash
    FROM (SELECT md5(t::text) AS h FROM ${name} t) rows`)).rows[0].hash;
  return hashes;
}

export function compareContent(expected: Record<string, string>, restored: Record<string, string>) {
  return Object.entries(expected).filter(([table, hash]) => restored[table] !== undefined && restored[table] !== hash)
    .map(([table]) => `Table ${table} does not hold the same rows after the restore.`);
}

export function compareLedger(expected: { name: string; checksum: string }[], restored: { name: string; checksum: string }[]) {
  const findings: string[] = [];
  const have = new Map(restored.map(row => [row.name, row.checksum]));
  const want = new Map(expected.map(row => [row.name, row.checksum]));
  for (const [name, checksum] of want) {
    if (!have.has(name)) findings.push(`Migration ${name} is in db/ but not in the restored ledger.`);
    else if (have.get(name) !== checksum) findings.push(`Migration ${name} has a different checksum in the restored ledger.`);
  }
  for (const name of have.keys()) if (!want.has(name)) findings.push(`Migration ${name} is in the restored ledger but not in db/.`);
  return findings;
}

export function compareCounts(expected: Record<string, number>, restored: Record<string, number>) {
  const findings: string[] = [];
  for (const [table, count] of Object.entries(expected)) {
    if (!(table in restored)) findings.push(`Table ${table} is missing after the restore.`);
    else if (restored[table] !== count) findings.push(`Table ${table} has ${restored[table]} rows after the restore; the backup recorded ${count}.`);
  }
  for (const table of Object.keys(restored)) if (!(table in expected)) findings.push(`Table ${table} was not in the backup manifest.`);
  return findings;
}

/**
 * College (tenant) integrity of a database: rows whose institution_id names no institution, foreign keys that were not
 * validated, and rows whose tenant-scoped reference (a foreign key that includes institution_id) has no matching row in
 * the same college. The schema uses composite keys with institution_id, so such a row points at another college's record
 * or at nothing. Returns the problems found and how many links were checked.
 */
export async function crossTenantFindings(client: Client) {
  const findings: string[] = [];
  const { rowCount: hasInstitution } = await client.query("SELECT 1 FROM pg_class WHERE oid=to_regclass('public.institution')");
  const { rows: scoped } = await client.query<{ name: string }>(`SELECT format('%I.%I', n.nspname, c.relname) AS name
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid
    WHERE c.relkind='r' AND n.nspname='public' AND c.relname<>'institution' AND a.attname='institution_id' AND NOT a.attisdropped
    ORDER BY 1`);
  if (hasInstitution) {
    for (const { name } of scoped) {
      const { rows: [row] } = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${name} t
        WHERE t.institution_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.institution i WHERE i.id=t.institution_id)`);
      if (Number(row.n)) findings.push(`${name}: ${row.n} row(s) name a college that does not exist.`);
    }
  }
  const { rows: links } = await client.query<{ child: string; parent: string; constraint: string; validated: boolean; pairs: [string, string][] }>(`
    SELECT format('%I.%I', cn.nspname, cl.relname) AS child, format('%I.%I', pn.nspname, pl.relname) AS parent,
      con.conname AS constraint, con.convalidated AS validated,
      (SELECT json_agg(json_build_array(quote_ident(ca.attname), quote_ident(pa.attname)) ORDER BY k.i)
         FROM unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(c, p, i)
         JOIN pg_attribute ca ON ca.attrelid=con.conrelid AND ca.attnum=k.c
         JOIN pg_attribute pa ON pa.attrelid=con.confrelid AND pa.attnum=k.p) AS pairs
    FROM pg_constraint con
    JOIN pg_class cl ON cl.oid=con.conrelid JOIN pg_namespace cn ON cn.oid=cl.relnamespace
    JOIN pg_class pl ON pl.oid=con.confrelid JOIN pg_namespace pn ON pn.oid=pl.relnamespace
    WHERE con.contype='f' AND cn.nspname='public' AND cardinality(con.conkey)>1
    ORDER BY 1, 3`);
  let checked = 0;
  for (const link of links) {
    // Only links that carry the college: institution_id on both sides.
    if (!link.pairs.some(([c, p]) => c === "institution_id" && p === "institution_id")) continue;
    checked++;
    if (!link.validated) findings.push(`${link.child}: the link ${link.constraint} to ${link.parent} was not validated.`);
    const notNull = link.pairs.map(([c]) => `c.${c} IS NOT NULL`).join(" AND ");
    const match = link.pairs.map(([c, p]) => `p.${p}=c.${c}`).join(" AND ");
    const { rows: [row] } = await client.query<{ n: string }>(
      `SELECT count(*) AS n FROM ${link.child} c WHERE ${notNull} AND NOT EXISTS (SELECT 1 FROM ${link.parent} p WHERE ${match})`);
    if (Number(row.n)) findings.push(`${link.child}: ${row.n} row(s) point through ${link.constraint} at a ${link.parent} record outside their college.`);
  }
  return { findings, tables: scoped.length, links: checked };
}
