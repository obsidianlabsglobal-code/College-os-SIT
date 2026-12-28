// covers: ID-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, chown, cp, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { crossTenantFindings, migrationLedger, pgTool } from "../lib/backup";
import { databaseConnection } from "../lib/database-target";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

// ID-010 backups: scripts/backup.ts and scripts/restore-drill.ts run end to end against a fictional database with the
// system pg_dump and pg_restore. The source is the local test database when the installed pg_dump can read its server.
// When pg_dump is older than that server (pg_dump cannot read a newer server), the test builds a throwaway fictional
// database with the PostgreSQL server of pg_dump's own version (initdb, migrations, fictional seed) and uses that.

function majorOf(tool: string) {
  try {
    const out = execFileSync(tool, ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    return Number(/\(PostgreSQL\)\s+(\d+)/.exec(out)?.[1]) || null;
  } catch { return null; }
}

type Plan = { skip: string } | { mode: "configured" } | { mode: "throwaway"; bin: string };
async function plan(): Promise<Plan> {
  const dumpMajor = majorOf(pgTool("pg_dump"));
  if (!dumpMajor || !majorOf(pgTool("pg_restore"))) return { skip: "pg_dump or pg_restore is not installed. Install the PostgreSQL client tools (or set NEXUS_PG_BIN) to run the backup test." };
  const probe = new Client({ connectionString: databaseConnection("migration") });
  await probe.connect();
  const serverMajor = Math.floor(Number((await probe.query("SELECT current_setting('server_version_num') AS n")).rows[0].n) / 10000);
  await probe.end();
  if (dumpMajor >= serverMajor) return { mode: "configured" };
  let bin = process.env.NEXUS_PG_BIN ?? "";
  if (!bin) try { bin = execFileSync("pg_config", ["--bindir"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { bin = ""; }
  if (bin && existsSync(join(bin, "pg_ctl")) && majorOf(join(bin, "initdb")) === dumpMajor && majorOf(join(bin, "pg_dump")) === dumpMajor) {
    return { mode: "throwaway", bin };
  }
  return { skip: `pg_dump ${dumpMajor} cannot read the PostgreSQL ${serverMajor} test server, and no PostgreSQL ${dumpMajor} server is installed ` +
    `to build a throwaway fictional database. Set NEXUS_PG_BIN to PostgreSQL ${serverMajor} client tools.` };
}
const chosen = await plan();
const skip = "skip" in chosen ? chosen.skip : false;
if (skip) console.log(`# backup-restore skipped: ${skip}`);
else console.log(`# backup-restore source: ${"mode" in chosen && chosen.mode === "throwaway" ? `a throwaway fictional database on the PostgreSQL server in ${chosen.bin}` : "the local fictional test database"}`);

type Env = Record<string, string | undefined>;
type Result = { code: number; stdout: string; stderr: string };
function run(file: string, args: string[], options: { env?: Env; uid?: number; gid?: number } = {}) {
  return new Promise<Result>(resolve => {
    execFile(file, args, { ...options, env: options.env as NodeJS.ProcessEnv | undefined, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

let sourceEnv: Env = {};
const secrets: string[] = [];
const temporary: string[] = [];
let cluster: { dir: string; data: string; bin: string; owner: { uid?: number; gid?: number } } | null = null;
let owner: Client;
let sourceUrl = "", liveName = "";
const script = (name: string, args: string[], extra: Env = {}) =>
  run(process.execPath, ["--import", "tsx", `scripts/${name}.ts`, ...args], { env: { ...process.env, ...sourceEnv, ...extra } });
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const noSecrets = (result: Result) => {
  for (const secret of secrets) assert.ok(!(result.stdout + result.stderr).includes(secret), "a password was printed");
};
// Databases this test or the drill could create, plus the live one (other databases on a shared server may come and go).
const databases = async () => (await owner.query<{ datname: string }>(
  "SELECT datname FROM pg_database WHERE datname=$1 OR datname LIKE 'nexus\\_restore\\_drill\\_%' OR datname LIKE 'nexus\\_backup\\_%' ORDER BY 1",
  [liveName])).rows.map(row => row.datname);
const tempDir = async (prefix: string) => { const dir = await mkdtemp(join(tmpdir(), prefix)); temporary.push(dir); return dir; };
const freePort = () => new Promise<number>((resolve, reject) => {
  const server = createServer().once("error", reject).listen(0, "127.0.0.1", () => {
    const port = (server.address() as { port: number }).port;
    server.close(() => resolve(port));
  });
});

async function throwawayCluster(bin: string) {
  const dir = await mkdtemp(join(tmpdir(), "nexus-backup-pg-"));
  const data = join(dir, "data");
  // PostgreSQL refuses to run as root; use the postgres account then.
  const asOwner = process.getuid?.() === 0
    ? { uid: Number(execFileSync("id", ["-u", "postgres"], { encoding: "utf8" })), gid: Number(execFileSync("id", ["-g", "postgres"], { encoding: "utf8" })) }
    : {};
  cluster = { dir, data, bin, owner: asOwner };
  const password = randomBytes(18).toString("hex"), app = randomBytes(18).toString("hex"), worker = randomBytes(18).toString("hex");
  secrets.push(password, app, worker);
  await writeFile(join(dir, "pw"), password, { mode: 0o600 });
  if (asOwner.uid !== undefined) { await chown(dir, asOwner.uid, asOwner.gid!); await chown(join(dir, "pw"), asOwner.uid, asOwner.gid!); }
  const init = await run(join(bin, "initdb"), ["-D", data, "-U", "postgres", "-A", "scram-sha-256", `--pwfile=${join(dir, "pw")}`, "-E", "UTF8", "--no-sync"], asOwner);
  assert.equal(init.code, 0, init.stderr);
  const port = await freePort();
  await appendFile(join(data, "postgresql.conf"), `\nport = ${port}\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = ''\nfsync = off\n`);
  const start = await run(join(bin, "pg_ctl"), ["-D", data, "-l", join(dir, "log"), "-w", "start"], asOwner);
  assert.equal(start.code, 0, start.stderr);
  const admin = new Client({ connectionString: `postgresql://postgres:${password}@127.0.0.1:${port}/postgres` });
  await admin.connect();
  await admin.query(`CREATE ROLE nexus_app LOGIN PASSWORD '${app}'`);
  await admin.query(`CREATE ROLE nexus_worker LOGIN PASSWORD '${worker}'`);
  await admin.query("CREATE DATABASE nexus_backup_source");
  await admin.end();
  const url = (user: string, secret: string) => `postgresql://${user}:${secret}@127.0.0.1:${port}/nexus_backup_source`;
  sourceEnv = {
    MIGRATION_DATABASE_URL: url("postgres", password), DATABASE_URL: url("nexus_app", app), WORKER_DATABASE_URL: url("nexus_worker", worker),
    NEXUS_MIGRATION_TARGET: "", NEXUS_RUNTIME_TARGET: "", NEXUS_WORKER_TARGET: "", NEXUS_RESTORE_DATABASE_URL: "", NEXUS_RESTORE_TARGET: "",
    NEXUS_PG_BIN: bin, NEXUS_DEMO_SEED: "1",
  };
  for (const name of ["migrate", "seed"]) {
    const result = await script(name, []);
    assert.equal(result.code, 0, `${name}: ${result.stderr}`);
  }
}

if (!skip) {
  before(async () => {
    if ("mode" in chosen && chosen.mode === "throwaway") await throwawayCluster(chosen.bin);
    else sourceEnv = { NEXUS_RESTORE_DATABASE_URL: "", NEXUS_RESTORE_TARGET: "" };
    sourceUrl = sourceEnv.MIGRATION_DATABASE_URL ?? databaseConnection("migration");
    liveName = new URL(sourceUrl).pathname.slice(1);
    if (new URL(sourceUrl).password) secrets.push(decodeURIComponent(new URL(sourceUrl).password));
    owner = new Client({ connectionString: sourceUrl });
    await owner.connect();
  });
  after(async () => {
    await owner?.end();
    if (cluster) {
      await run(join(cluster.bin, "pg_ctl"), ["-D", cluster.data, "-m", "fast", "-w", "stop"], cluster.owner);
      await rm(cluster.dir, { recursive: true, force: true });
    }
    for (const dir of temporary) await rm(dir, { recursive: true, force: true });
  });
}

let first = { path: "", manifest: {} as Record<string, unknown> & { tables: Record<string, number>; sha256: string; bytes: number; file: string } };

test("backup writes a timestamped custom-format dump with a SHA-256 manifest and no password in its output", { skip }, async () => {
  const out = await tempDir("nexus-backups-");
  const result = await script("backup", ["--out", out]);
  assert.equal(result.code, 0, result.stderr);
  noSecrets(result);
  const files = (await readdir(out)).sort();
  assert.equal(files.length, 2);
  const file = files.find(name => name.endsWith(".dump"))!;
  assert.match(file, new RegExp(`^${liveName}-\\d{8}T\\d{6}\\.\\d{3}Z\\.dump$`));
  assert.deepEqual(files, [file, `${file}.manifest.json`]);
  const path = join(out, file), bytes = await readFile(path);
  assert.equal(bytes.subarray(0, 5).toString("latin1"), "PGDMP", "custom-format archive header");
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal((await stat(`${path}.manifest.json`)).mode & 0o777, 0o600);
  const manifest = JSON.parse(await readFile(`${path}.manifest.json`, "utf8"));
  assert.equal(manifest.format, "nexus-backup/1");
  assert.equal(manifest.file, file);
  assert.equal(manifest.sha256, sha(bytes));
  assert.equal(manifest.bytes, bytes.length);
  assert.equal(manifest.database, liveName);
  assert.deepEqual(manifest.migrations, await migrationLedger());
  const { rows } = await owner.query<{ n: string }>("SELECT count(*) AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='r' AND n.nspname='public'");
  assert.equal(Object.keys(manifest.tables).length, Number(rows[0].n));
  for (const table of ["institution", "attachment", "audit_event", "schema_migration"]) {
    assert.equal(manifest.tables[`public.${table}`], Number((await owner.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n), table);
  }
  assert.ok(manifest.tables["public.institution"] >= 2, "the fictional colleges are in the backup");
  assert.ok(!JSON.stringify(manifest).includes("postgresql://"), "the manifest holds no connection string");
  first = { path, manifest };
});

test("restore drill restores into a new scratch database, verifies it and drops it", { skip }, async () => {
  const before = await databases();
  const result = await script("restore-drill", ["--dump", first.path]);
  assert.equal(result.code, 0, result.stderr + result.stdout);
  noSecrets(result);
  assert.match(result.stdout, /matches its manifest/);
  assert.match(result.stdout, /Migration ledger matches db\/ and the manifest \(\d+ migrations\)/);
  assert.match(result.stdout, new RegExp(`Row counts match the manifest for ${Object.keys(first.manifest.tables).length} tables`));
  assert.match(result.stdout, new RegExp(`The content matches the manifest for ${Object.keys(first.manifest.tables).length} tables`));
  assert.match(result.stdout, /Restored the backup in [\d.]+ seconds/);
  assert.match(result.stdout, /No cross-college orphans in \d+ college tables and [1-9]\d* college links/);
  assert.match(result.stdout, /Restore drill passed/);
  const scratch = /Created scratch database (nexus_restore_drill_\w+)\./.exec(result.stdout)?.[1];
  assert.ok(scratch && scratch !== liveName);
  assert.match(result.stdout, new RegExp(`Dropped scratch database ${scratch}`));
  assert.deepEqual(await databases(), before, "the scratch database is gone and nothing else changed");
});

test("restore drill refuses the live database name, an existing database and servers that are not approved", { skip }, async () => {
  const before = await databases();
  for (const name of [liveName, "postgres", "template1"]) {
    const result = await script("restore-drill", ["--dump", first.path, "--database", name]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /live or system database/);
  }
  // A database that exists already is never restored into.
  const existing = `nexus_backup_keep_${randomBytes(3).toString("hex")}`;
  await owner.query(`CREATE DATABASE ${existing}`);
  try {
    const result = await script("restore-drill", ["--dump", first.path, "--database", existing]);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /already exists/);
  } finally {
    await owner.query(`DROP DATABASE ${existing}`);
  }
  // Another host needs the approved restore target, TLS checking and an exact match. The secret is never shown.
  const remote = "postgresql://postgres:fictional-secret-417@db.example.invalid:5432/postgres?sslmode=verify-full";
  for (const extra of [{ NEXUS_RESTORE_DATABASE_URL: remote },
    { NEXUS_RESTORE_DATABASE_URL: remote, NEXUS_RESTORE_TARGET: "postgresql://postgres@other.example.invalid:5432/postgres" },
    { NEXUS_RESTORE_DATABASE_URL: remote.replace("verify-full", "require"), NEXUS_RESTORE_TARGET: "postgresql://postgres@db.example.invalid:5432/postgres" }]) {
    const result = await script("restore-drill", ["--dump", first.path], extra);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /approved NEXUS restore target/);
    assert.ok(!(result.stdout + result.stderr).includes("fictional-secret-417"));
  }
  const out = join(await tempDir("nexus-backups-"), "refused");
  const refused = await script("backup", ["--out", out], { MIGRATION_DATABASE_URL: remote.replace("/postgres?", "/nexus?"), NEXUS_MIGRATION_TARGET: "" });
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /approved NEXUS migration target/);
  assert.ok(!(refused.stdout + refused.stderr).includes("fictional-secret-417"));
  assert.ok(!existsSync(out), "nothing was written");
  assert.deepEqual(await databases(), before);
  // The guard itself: an approved remote restore target is accepted only on an exact, TLS-checked match.
  const approved = "postgresql://postgres.fictional:x@db.example.invalid:5432/postgres?sslmode=verify-full";
  assert.equal(databaseConnection("restore", { NEXUS_RESTORE_DATABASE_URL: approved, NEXUS_RESTORE_TARGET: "postgresql://postgres.fictional@db.example.invalid:5432/postgres" }), approved);
  assert.throws(() => databaseConnection("restore", { NEXUS_RESTORE_DATABASE_URL: approved }), /approved NEXUS restore target/);
  assert.throws(() => databaseConnection("restore", {}), /approved NEXUS restore target/);
});

test("verification catches a tampered dump: changed bytes, a dump that differs from its manifest, and a ledger that differs from db/", { skip }, async () => {
  const before = await databases();
  const dir = await tempDir("nexus-tampered-");
  // 1. One changed byte: refused before any database is created.
  const bytes = Buffer.from(await readFile(first.path));
  bytes[Math.floor(bytes.length / 2)] ^= 0xff;
  await writeFile(join(dir, "flipped.dump"), bytes);
  await writeFile(join(dir, "flipped.dump.manifest.json"), JSON.stringify({ ...first.manifest, file: "flipped.dump" }));
  const flipped = await script("restore-drill", ["--dump", join(dir, "flipped.dump")]);
  assert.equal(flipped.code, 1);
  assert.match(flipped.stderr, /does not match its manifest/);
  assert.doesNotMatch(flipped.stdout, /Created scratch database/);

  // 2. A real dump whose hash was recomputed into another backup's manifest: the restored rows do not match.
  const { rows: [student] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
  const query = `backup drill ${randomBytes(4).toString("hex")}`;
  await owner.query("INSERT INTO search_recent (institution_id,account_id,query) VALUES ($1,$2,$3)", [f.institution, student.id, query]);
  const out = await tempDir("nexus-backups-");
  try {
    const second = await script("backup", ["--out", out]);
    assert.equal(second.code, 0, second.stderr);
  } finally {
    await owner.query("DELETE FROM search_recent WHERE institution_id=$1 AND account_id=$2 AND query=$3", [f.institution, student.id, query]);
  }
  const other = await readFile(join(out, (await readdir(out)).find(name => name.endsWith(".dump"))!));
  await writeFile(join(dir, "swapped.dump"), other);
  await writeFile(join(dir, "swapped.dump.manifest.json"), JSON.stringify({ ...first.manifest, file: "swapped.dump", sha256: sha(other), bytes: other.length }));
  const swapped = await script("restore-drill", ["--dump", join(dir, "swapped.dump")]);
  assert.equal(swapped.code, 1, swapped.stdout);
  assert.match(swapped.stderr, /Restore drill FAILED/);
  assert.match(swapped.stderr, new RegExp(`Table public\\.search_recent has ${first.manifest.tables["public.search_recent"] + 1} rows after the restore; ` +
    `the backup recorded ${first.manifest.tables["public.search_recent"]}`));
  assert.match(swapped.stdout, /Dropped scratch database/);
  noSecrets(swapped);

  // The same number of rows with one changed value: only the content shows it.
  const { rows: [college] } = await owner.query<{ id: string; name: string }>("SELECT id,name FROM institution ORDER BY id LIMIT 1");
  const changedOut = await tempDir("nexus-backups-");
  await owner.query("UPDATE institution SET name=name||' changed' WHERE id=$1", [college.id]);
  try { assert.equal((await script("backup", ["--out", changedOut])).code, 0); } finally { await owner.query("UPDATE institution SET name=$2 WHERE id=$1", [college.id, college.name]); }
  const altered = await readFile(join(changedOut, (await readdir(changedOut)).find(name => name.endsWith(".dump"))!));
  await writeFile(join(dir, "altered.dump"), altered);
  await writeFile(join(dir, "altered.dump.manifest.json"), JSON.stringify({ ...first.manifest, file: "altered.dump", sha256: sha(altered), bytes: altered.length }));
  const changed = await script("restore-drill", ["--dump", join(dir, "altered.dump")]);
  assert.equal(changed.code, 1, changed.stdout);
  assert.match(changed.stdout, /Row counts match the manifest/);
  assert.match(changed.stderr, /Table public\.institution does not hold the same rows after the restore/);
  assert.doesNotMatch(changed.stderr, / changed'/);

  // 3. The restored migration ledger is checked against db/: a migration the backup does not have is reported.
  const migrations = join(dir, "db");
  await cp("db", migrations, { recursive: true });
  await writeFile(join(migrations, "999_not_in_this_backup.sql"), "SELECT 1;\n");
  const ledger = await script("restore-drill", ["--dump", first.path, "--migrations", migrations]);
  assert.equal(ledger.code, 1, ledger.stdout);
  assert.match(ledger.stderr, /Migration 999_not_in_this_backup\.sql is in db\/ but not in the restored ledger/);
  assert.match(ledger.stdout, /Row counts match the manifest/);
  assert.match(ledger.stdout, /Dropped scratch database/);
  assert.deepEqual(await databases(), before, "every scratch database was dropped");
});

test("one command backs up, restores, compares and says PASSED or FAILED, and keeps nothing unless asked", { skip }, async () => {
  const before = await databases(), left = async () => (await readdir(tmpdir())).filter(name => name.startsWith("nexus-backup-check-"));
  const folders = await left();
  const result = await script("backup-check", []);
  assert.equal(result.code, 0, result.stderr + result.stdout);
  assert.match(result.stdout, /PASSED: every table came back with the same rows\. Backup [\d.]+ s, restore [\d.]+ s/);
  noSecrets(result);
  assert.deepEqual(await databases(), before);
  assert.deepEqual(await left(), folders, "the backup was deleted");
  const wrong = await script("backup-check", [], { NEXUS_PG_BIN: "/nowhere" });
  assert.equal(wrong.code, 1);
  assert.match(wrong.stderr, /FAILED: the backup could not be made/);
});

test("the college check finds rows outside their college, unknown colleges and links that were never validated", { skip }, async () => {
  const name = `nexus_backup_tenant_${randomBytes(3).toString("hex")}`;
  await owner.query(`CREATE DATABASE ${name}`);
  const url = new URL(sourceUrl);
  url.pathname = `/${name}`;
  const scratch = new Client({ connectionString: url.href });
  await scratch.connect();
  try {
    const [a, b, course, unknown] = ["a", "b", "c", "d"].map(x => `00000000-0000-4000-8000-00000000000${x}`);
    await scratch.query(`CREATE TABLE institution (id uuid PRIMARY KEY);
      CREATE TABLE course (institution_id uuid NOT NULL REFERENCES institution, id uuid NOT NULL, PRIMARY KEY (institution_id,id));
      CREATE TABLE enrolment (institution_id uuid NOT NULL REFERENCES institution, id serial PRIMARY KEY, course_id uuid NOT NULL);
      CREATE TABLE note (institution_id uuid, body text)`);
    await scratch.query("INSERT INTO institution VALUES ($1),($2)", [a, b]);
    await scratch.query("INSERT INTO course VALUES ($1,$2)", [a, course]);
    // College B's enrolment points at college A's course; the link was added without checking existing rows.
    await scratch.query("INSERT INTO enrolment (institution_id,course_id) VALUES ($1,$2)", [b, course]);
    await scratch.query("ALTER TABLE enrolment ADD CONSTRAINT enrolment_course FOREIGN KEY (institution_id,course_id) REFERENCES course NOT VALID");
    await scratch.query("INSERT INTO note VALUES ($1,'fictional')", [unknown]);
    const found = await crossTenantFindings(scratch);
    assert.equal(found.links, 1);
    assert.equal(found.tables, 3);
    assert.equal(found.findings.length, 3, found.findings.join("\n"));
    assert.ok(found.findings.some(line => /public\.enrolment: 1 row\(s\) point through enrolment_course at a public\.course record outside their college/.test(line)));
    assert.ok(found.findings.some(line => /enrolment_course to public\.course was not validated/.test(line)));
    assert.ok(found.findings.some(line => /public\.note: 1 row\(s\) name a college that does not exist/.test(line)));
    await scratch.query("UPDATE enrolment SET institution_id=$1", [a]);
    await scratch.query("DELETE FROM note");
    await scratch.query("ALTER TABLE enrolment VALIDATE CONSTRAINT enrolment_course");
    assert.deepEqual((await crossTenantFindings(scratch)).findings, []);
  } finally {
    await scratch.end();
    await owner.query(`DROP DATABASE ${name} WITH (FORCE)`);
  }
});
