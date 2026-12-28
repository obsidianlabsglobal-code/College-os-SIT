import "./environment";
import { readFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "pg";
import { databaseConnection } from "../lib/database-target";
import {
  compareContent, compareCounts, compareLedger, contentHashes, countRows, crossTenantFindings, hashFile, libpqEnv, manifestSchema, migrationLedger, pgTool, redact,
  requireToolFor, runTool, serverVersion, toolMajor,
} from "../lib/backup";

// ID-010: restore drill. Checks a backup against its manifest, restores it into a NEW scratch database, verifies it
// (migration ledger against db/, row counts and content against the manifest, college integrity), then drops the scratch database.
// It never restores into an existing database. The server is NEXUS_RESTORE_DATABASE_URL when set (checked against
// NEXUS_RESTORE_TARGET unless it is on this machine), otherwise the migration target. See docs/BACKUP_AND_RESTORE.md.
//   npx tsx scripts/restore-drill.ts --dump <file.dump> [--database <new name>] [--migrations db]
const reserved = new Set(["postgres", "template0", "template1"]);

function liveDatabases(env: NodeJS.ProcessEnv) {
  const names = new Set<string>();
  for (const value of [env.MIGRATION_DATABASE_URL, env.DATABASE_URL, env.WORKER_DATABASE_URL, env.NEXUS_RESTORE_DATABASE_URL]) {
    if (value && URL.canParse(value)) names.add(decodeURIComponent(new URL(value).pathname.slice(1)));
  }
  return names;
}

async function main() {
  const { values } = parseArgs({ options: { dump: { type: "string" }, database: { type: "string" }, migrations: { type: "string", default: "db" } } });
  if (!values.dump) throw new Error("Give the backup file: --dump <file.dump>.");
  const dumpPath = resolve(values.dump);

  // 1. The file must be exactly the one the manifest describes.
  const manifest = await readFile(`${dumpPath}.manifest.json`, "utf8").then(text => manifestSchema.parse(JSON.parse(text)))
    .catch(() => { throw new Error("The backup's manifest is missing or not valid. Do not restore it."); });
  if (manifest.file !== basename(dumpPath)) throw new Error("The manifest names a different backup file. Do not restore it.");
  const { sha256, bytes } = await hashFile(dumpPath);
  if (sha256 !== manifest.sha256 || bytes !== manifest.bytes) {
    throw new Error("The backup file does not match its manifest (SHA-256 or size differs). Do not restore it.");
  }
  console.log(`Backup ${manifest.file} matches its manifest (SHA-256 ${sha256}).`);

  // 2. The server, and a scratch database name that is new and is never a live database.
  const server = process.env.NEXUS_RESTORE_DATABASE_URL ? databaseConnection("restore") : databaseConnection("migration");
  const live = liveDatabases(process.env);
  live.add(manifest.database);
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const scratch = values.database ?? `nexus_restore_drill_${stamp}_${randomBytes(3).toString("hex")}`;
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(scratch)) throw new Error("Use a scratch database name of lower-case letters, digits and underscores.");
  if (live.has(scratch) || reserved.has(scratch)) throw new Error(`${scratch} is a live or system database. The drill only restores into a new scratch database.`);

  const pgRestore = pgTool("pg_restore");
  const tool = await toolMajor(pgRestore);
  const admin = new Client({ connectionString: server, application_name: "nexus-restore-drill" });
  await admin.connect();
  let created = false;
  const findings: string[] = [];
  try {
    requireToolFor("pg_restore", tool.major, (await serverVersion(admin)).major);
    if ((await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [scratch])).rowCount) {
      throw new Error(`${scratch} already exists. The drill only restores into a new scratch database.`);
    }
    // The name was checked against a strict pattern above, so quoting it is enough.
    await admin.query(`CREATE DATABASE "${scratch}" TEMPLATE template0`);
    created = true;
    console.log(`Created scratch database ${scratch}.`);

    // 3. Restore in one transaction; any error stops it.
    const started = performance.now();
    await runTool(pgRestore, ["--no-owner", "--exit-on-error", "--single-transaction", "--no-password", `--dbname=${scratch}`, dumpPath],
      libpqEnv(server, scratch), server);
    console.log(`Restored the backup in ${((performance.now() - started) / 1000).toFixed(1)} seconds.`);

    // 4. Verify.
    const url = new URL(server);
    url.pathname = `/${scratch}`;
    const restored = new Client({ connectionString: url.href, application_name: "nexus-restore-drill" });
    await restored.connect();
    try {
      const ledger = (await restored.query<{ name: string; checksum: string }>("SELECT name, checksum FROM schema_migration ORDER BY name")).rows;
      const ledgerFindings = [...compareLedger(await migrationLedger(values.migrations), ledger), ...compareLedger(manifest.migrations, ledger)
        .map(line => line.replace("in db/", "in the manifest"))];
      findings.push(...ledgerFindings);
      if (!ledgerFindings.length) console.log(`Migration ledger matches db/ and the manifest (${ledger.length} migrations).`);
      const countFindings = compareCounts(manifest.tables, await countRows(restored));
      findings.push(...countFindings);
      if (!countFindings.length) console.log(`Row counts match the manifest for ${Object.keys(manifest.tables).length} tables.`);
      const contentFindings = manifest.content ? compareContent(manifest.content, await contentHashes(restored)) : [];
      findings.push(...contentFindings);
      if (!manifest.content) console.log("This backup was made before content was fingerprinted, so only row counts were compared.");
      else if (!contentFindings.length) console.log(`The content matches the manifest for ${Object.keys(manifest.content).length} tables.`);
      const tenant = await crossTenantFindings(restored);
      findings.push(...tenant.findings);
      if (!tenant.findings.length) console.log(`No cross-college orphans in ${tenant.tables} college tables and ${tenant.links} college links.`);
    } finally {
      await restored.end();
    }
  } finally {
    if (created) {
      await admin.query(`DROP DATABASE IF EXISTS "${scratch}" WITH (FORCE)`);
      console.log(`Dropped scratch database ${scratch}.`);
    }
    await admin.end();
  }
  if (findings.length) {
    console.error(`Restore drill FAILED for ${manifest.file}:`);
    for (const line of findings) console.error(`- ${line}`);
    process.exitCode = 1;
  } else {
    console.log(`Restore drill passed for ${manifest.file}.`);
  }
}

main().catch(error => {
  let message = error instanceof Error ? error.message : "Restore drill failed.";
  for (const value of [process.env.MIGRATION_DATABASE_URL, process.env.NEXUS_RESTORE_DATABASE_URL]) if (value) message = redact(message, value);
  console.error(message);
  process.exitCode = 1;
});
