import "./environment";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

// One command that answers "could we get everything back?": it backs up the database in MIGRATION_DATABASE_URL, restores the backup
// into a new scratch database, compares the migrations, the row count and the content of every table, and drops the scratch database.
// The backup is deleted afterwards unless --out names a folder to keep it in. See docs/BACKUP_AND_RESTORE.md.
//   npm run backup:check [-- --out <folder>]
const seconds = (since: number) => ((performance.now() - since) / 1000).toFixed(1);
/** Each step is the ordinary script, run as an operator would run it, so its own checks and refusals apply. */
const step = (script: string, args: string[]) => new Promise<{ ok: boolean; output: string }>(done => {
  execFile(process.execPath, ["--import", "tsx", `scripts/${script}.ts`, ...args], { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    process.stdout.write(stdout); process.stderr.write(stderr);
    done({ ok: !error, output: String(stdout) });
  });
});

async function main() {
  const { values } = parseArgs({ options: { out: { type: "string" } } });
  const folder = values.out ? resolve(values.out) : await mkdtemp(join(tmpdir(), "nexus-backup-check-"));
  const fail = (what: string) => { console.error(`\nFAILED: ${what} The lines above say why.`); process.exitCode = 1; };
  try {
    const before = new Set(await readdir(folder).catch(() => []));
    let started = performance.now();
    if (!(await step("backup", ["--out", folder])).ok) return fail("the backup could not be made.");
    const took = seconds(started);
    const file = (await readdir(folder)).find(name => name.endsWith(".dump") && !before.has(name));
    if (!file) return fail("the backup file was not found.");
    started = performance.now();
    const drill = await step("restore-drill", ["--dump", join(folder, file)]);
    if (!drill.ok) return fail("the backup did not come back complete. Do not rely on it.");
    const restore = /Restored the backup in ([\d.]+) seconds/.exec(drill.output)?.[1];
    console.log(`\nPASSED: every table came back with the same rows. Backup ${took} s, restore ${restore} s, restore with all checks ${seconds(started)} s.`);
    console.log(values.out ? `The backup is in ${folder}. It holds the same personal data as the database, so encrypt it before it leaves this machine.` : "The backup was deleted. Use --out <folder> to keep it.");
  } finally {
    if (!values.out) await rm(folder, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error instanceof Error ? error.message : "The backup check could not run."); process.exitCode = 1; });
