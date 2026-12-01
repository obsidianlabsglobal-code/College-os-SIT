import type { Pool, PoolClient, Client } from "pg";

// ID-010 (free hosting, docs/DEPLOY_FREE.md): how much of the free database allowance the NEXUS database uses.
// pg_database_size is what PostgreSQL itself holds. A provider can count more (Neon also counts history kept for
// restore), so read the provider's dashboard as the final word; this is the early warning. Table names and sizes only:
// no rows are read. It is platform-wide (every college), so it is a script for the operator, not a college page.

export const DEFAULT_STORAGE_LIMIT_MB = 512;
export const WARN_AT_PERCENT = 80;

export type StorageLevel = "ok" | "warning" | "over";
export type StorageBudget = {
  database: string;
  databaseBytes: number;
  limitBytes: number;
  usedPercent: number;
  level: StorageLevel;
  warnAtPercent: number;
  /** A restore drill copies the database on the same server for a short time; true when that copy still fits. */
  copyFits: boolean;
  tables: { table: string; totalBytes: number; estimatedRows: number }[];
};

export function storageLevel(bytes: number, limitBytes: number): StorageLevel {
  if (bytes >= limitBytes) return "over";
  return bytes * 100 >= limitBytes * WARN_AT_PERCENT ? "warning" : "ok";
}

export function storageLimitBytes(env: Readonly<Record<string, string | undefined>>, flag?: string): number {
  const raw = flag ?? env.NEXUS_DB_STORAGE_LIMIT_MB;
  const mb = raw === undefined || raw.trim() === "" ? DEFAULT_STORAGE_LIMIT_MB : Number(raw);
  if (!Number.isFinite(mb) || mb <= 0) throw new Error("Give the storage limit in megabytes, for example 512.");
  return Math.round(mb * 1024 * 1024);
}

export async function storageBudget(client: Pick<Pool | PoolClient | Client, "query">, { limitBytes, top = 10 }: { limitBytes: number; top?: number }): Promise<StorageBudget> {
  const { rows: [size] } = await client.query<{ database: string; bytes: string }>(
    "SELECT current_database() AS database, pg_database_size(current_database())::text AS bytes");
  const { rows } = await client.query<{ table: string; bytes: string; estimate: string }>(
    `SELECT n.nspname || '.' || c.relname AS table, pg_total_relation_size(c.oid)::text AS bytes, greatest(c.reltuples, 0)::bigint::text AS estimate
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r','p','m') AND n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%'
     ORDER BY pg_total_relation_size(c.oid) DESC, 1 LIMIT $1`, [Math.min(Math.max(Math.trunc(top), 1), 50)]);
  const databaseBytes = Number(size.bytes);
  return {
    database: size.database, databaseBytes, limitBytes,
    usedPercent: Math.round((databaseBytes / limitBytes) * 1000) / 10,
    level: storageLevel(databaseBytes, limitBytes), warnAtPercent: WARN_AT_PERCENT,
    copyFits: databaseBytes * 2 <= limitBytes * 0.95,
    tables: rows.map(row => ({ table: row.table, totalBytes: Number(row.bytes), estimatedRows: Number(row.estimate) })),
  };
}

export const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function storageReport(budget: StorageBudget): string[] {
  const lines = [`${budget.database}: ${megabytes(budget.databaseBytes)} of ${megabytes(budget.limitBytes)} (${budget.usedPercent}%).`];
  if (budget.level === "over") lines.push("OVER the free storage limit. Writes may be refused. Remove old data or move to a paid plan now.");
  else if (budget.level === "warning") lines.push(`WARNING: over ${budget.warnAtPercent}% of the free storage limit. Plan clean-up or a paid plan.`);
  else lines.push("Within the free storage limit.");
  if (!budget.copyFits) lines.push("A restore drill copy would not fit beside this database on the same server. Run the drill elsewhere.");
  lines.push("Biggest tables:");
  for (const table of budget.tables) lines.push(`  ${table.table}: ${megabytes(table.totalBytes)} (about ${table.estimatedRows} rows)`);
  return lines;
}
