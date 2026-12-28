import "./environment";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { databaseConnection } from "../lib/database-target";
import { contentHashes, countRows, hashFile, libpqEnv, manifestFormat, pgTool, redact, requireToolFor, runTool, serverVersion, toolMajor, type Manifest } from "../lib/backup";

// ID-010: back up the migration-target database (MIGRATION_DATABASE_URL, checked like scripts/migrate.ts) to a
// custom-format dump with a timestamped name, and write a manifest beside it: SHA-256, size, migration ledger and the
// row count and content fingerprint of every table, all read from the same snapshot as the dump. See docs/BACKUP_AND_RESTORE.md.
//   npx tsx scripts/backup.ts --out <folder>
async function main() {
  const { values } = parseArgs({ options: { out: { type: "string" } } });
  if (!values.out) throw new Error("Give the backup folder: --out <folder>.");
  const connection = databaseConnection("migration");
  const database = decodeURIComponent(new URL(connection).pathname.slice(1));
  const pgDump = pgTool("pg_dump");
  const tool = await toolMajor(pgDump);
  const client = new Client({ connectionString: connection, application_name: "nexus-backup" });
  await client.connect();
  const folder = resolve(values.out);
  let partial = "";
  try {
    const server = await serverVersion(client);
    requireToolFor("pg_dump", tool.major, server.major);
    // One snapshot for the counts, the ledger and pg_dump, so the manifest describes exactly what the dump holds.
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    const { rows: [{ snapshot }] } = await client.query<{ snapshot: string }>("SELECT pg_export_snapshot() AS snapshot");
    const migrations = (await client.query<{ name: string; checksum: string }>("SELECT name, checksum FROM schema_migration ORDER BY name")).rows;
    const tables = await countRows(client), content = await contentHashes(client);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const createdAt = new Date();
    const file = `${database}-${createdAt.toISOString().replace(/[-:]/g, "")}.dump`;
    const path = join(folder, file);
    if (existsSync(path)) throw new Error(`${file} already exists. Nothing was overwritten.`);
    partial = `${path}.partial`;
    await runTool(pgDump, ["--format=custom", "--no-password", `--snapshot=${snapshot}`, `--file=${partial}`], libpqEnv(connection), connection);
    await client.query("COMMIT");
    await chmod(partial, 0o600);
    await rename(partial, path);
    partial = "";
    const { sha256, bytes } = await hashFile(path);
    const manifest: Manifest = {
      format: manifestFormat, file, bytes, sha256, createdAt: createdAt.toISOString(), database,
      serverVersion: server.version, pgDump: tool.version, migrations, tables, content,
    };
    await writeFile(`${path}.manifest.json`, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    console.log(`Backed up ${database} to ${file} (${bytes} bytes, ${Object.keys(tables).length} tables, ${migrations.length} migrations).`);
    console.log(`SHA-256 ${sha256}. Manifest: ${file}.manifest.json`);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    await client.end();
    if (partial) await rm(partial, { force: true });
  }
}

main().catch(error => {
  console.error(redact(error instanceof Error ? error.message : "Backup failed.", process.env.MIGRATION_DATABASE_URL ?? ""));
  process.exitCode = 1;
});
