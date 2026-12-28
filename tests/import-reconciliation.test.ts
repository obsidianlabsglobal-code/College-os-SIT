// covers: ID-012
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { reconcileStudentList, reconciliationRun, reconciliationRuns } from "../lib/import-reconciliation";
import { previewStudentImport, previewTeacherImport, studentImport } from "../lib/roster-import";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 6).toUpperCase();
const mail = (n: string) => `recon-${n}-${tag.toLowerCase()}@nexus.example.invalid`;
const usn = (n: string) => `4RC${tag}${n}`;
const id = new Map<string, string>();
const created: string[] = [], runs: string[] = [], imports: string[] = [];
const as = (alias: string, role: Scope["role"], institution: string = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
const source = { system: "VTU student list (fictional)", authorizedBy: "Fictional Registrar" };
const refused = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

/** A fictional student of a college: account, membership and (optionally) a USN. */
async function student(alias: string, name: string, institution: string, usnValue: string | null, ended = false) {
  const account = randomUUID();
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,true,now(),now())`, [account, name, mail(alias)]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role,ended_at) VALUES ($1,$2,'student',$3)", [institution, account, ended ? new Date() : null]);
  if (usnValue) await owner.query("INSERT INTO person_detail (institution_id,account_id,usn) VALUES ($1,$2,$3)", [institution, account, usnValue]);
  id.set(alias, account); created.push(account);
}

before(async () => {
  for (const alias of ["admin", "faculty", "student"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  await student("same", `Recon Same ${tag}`, f.institution, usn("01"));
  await student("name", `Recon Name ${tag}`, f.institution, usn("02"));
  await student("usn", `Recon Usn ${tag}`, f.institution, usn("03"));
  await student("email", `Recon Email ${tag}`, f.institution, usn("04"));
  await student("nexus", `Recon Nexus ${tag}`, f.institution, usn("05"));
  await student("left", `Recon Left ${tag}`, f.institution, usn("06"), true);
  await student("tenant", `Recon Tenant ${tag}`, f.otherInstitution, usn("07"));
  // An office account at the other college.
  const otherAdmin = randomUUID();
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,true,now(),now())`, [otherAdmin, `Other Office ${tag}`, mail("office")]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'admin')", [f.otherInstitution, otherAdmin]);
  id.set("otherAdmin", otherAdmin); created.push(otherAdmin);
});

after(async () => {
  await owner.query("DELETE FROM import_reconciliation_row WHERE run_id=ANY($1::uuid[])", [runs]);
  await owner.query("DELETE FROM import_reconciliation WHERE id=ANY($1::uuid[])", [runs]);
  await owner.query("DELETE FROM audit_event WHERE entity_id=ANY($1::uuid[])", [[...runs, ...imports]]);
  await owner.query("DELETE FROM roster_import WHERE id=ANY($1::uuid[])", [imports]);
  await owner.query("DELETE FROM person_detail WHERE account_id=ANY($1)", [created]);
  await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [created]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [created]);
  await Promise.all([db.end(), owner.end()]);
});

const list = (...rows: string[]) => ["Roll,USN,Name,Email,Semester", ...rows].join("\n");
const outsideList = list(
  `1,${usn("01").toLowerCase()},  recon   same ${tag},${mail("same").toUpperCase()},3`,
  `2,${usn("02")},Recon Renamed ${tag},${mail("name")},3`,
  `3,${usn("93")},Recon Usn ${tag},${mail("usn")},3`,
  `4,${usn("04")},Recon Email ${tag},${mail("email-old")},3`,
  `5,${usn("99")},Recon Outside ${tag},${mail("outside")},3`,
  `6,${usn("06")},Recon Left ${tag},${mail("left")},3`,
  `7,${usn("07")},Recon Tenant ${tag},${mail("tenant")},3`,
);

test("the office compares an outside list: same, differs (which field), only outside and only in NEXUS, changing no student", async () => {
  const admin = as("admin", "admin");
  const runId = await reconcileStudentList(admin, outsideList, source);
  runs.push(runId);
  const result = (await reconciliationRun(admin, runId))!;
  const byLine = new Map(result.rows.filter(r => r.line).map(r => [r.line!, r]));
  assert.equal(result.run.source_system, source.system);
  assert.equal(result.run.authorized_by, source.authorizedBy);
  assert.equal(result.run.outside_rows, 7);
  assert.deepEqual([byLine.get(2)!.outcome, byLine.get(2)!.fields], ["matched", []], "case, spacing and letter case of USN do not count as differences");
  assert.deepEqual([byLine.get(3)!.outcome, byLine.get(3)!.fields, byLine.get(3)!.outside_name], ["differs", ["name"], `Recon Renamed ${tag}`]);
  assert.equal(byLine.get(3)!.name, `Recon Name ${tag}`, "the NEXUS record is shown alongside");
  assert.deepEqual([byLine.get(4)!.outcome, byLine.get(4)!.fields, byLine.get(4)!.outside_usn], ["differs", ["usn"], usn("93")]);
  assert.deepEqual([byLine.get(5)!.outcome, byLine.get(5)!.fields, byLine.get(5)!.email], ["differs", ["email"], mail("email")], "a USN match with a different email");
  assert.equal(byLine.get(6)!.outcome, "only_outside");
  assert.deepEqual([byLine.get(6)!.outside_name, byLine.get(6)!.outside_email, byLine.get(6)!.outside_usn], [`Recon Outside ${tag}`, mail("outside"), usn("99")]);
  assert.equal(byLine.get(7)!.outcome, "only_outside", "a former student is not an active student");
  assert.equal(byLine.get(8)!.outcome, "only_outside", "another college's student is never matched");
  assert.equal(byLine.get(2)!.outside_name, null, "matched rows keep no copy of the outside details");
  const onlyNexus = result.rows.filter(r => r.outcome === "only_nexus");
  assert.ok(onlyNexus.some(r => r.email === mail("nexus")), "an active student missing from the list is reported");
  assert.ok(!onlyNexus.some(r => r.email === mail("tenant") || r.email === demoEmail("tenant")), "another college's students never appear");
  assert.ok(!onlyNexus.some(r => r.email === mail("left")), "former students are not reported as missing");
  for (const o of ["matched", "differs", "only_outside", "only_nexus"] as const)
    assert.equal(result.run[o], result.rows.filter(r => r.outcome === o).length, `${o} count matches its rows`);
  const { rows: [stored] } = await owner.query("SELECT count(*)::int AS n, bool_and(institution_id=$2) AS here FROM import_reconciliation_row WHERE run_id=$1", [runId, f.institution]);
  assert.deepEqual([stored.n, stored.here], [result.rows.length, true]);
  const { rows: [unchanged] } = await owner.query(`SELECT u.name,u.email,p.usn FROM "user" u JOIN person_detail p ON p.account_id=u.id AND p.institution_id=$2 WHERE u.id=$1`,
    [id.get("name"), f.institution]);
  assert.deepEqual([unchanged.name, unchanged.email, unchanged.usn], [`Recon Name ${tag}`, mail("name"), usn("02")], "reconciliation changes nothing");
  const { rows: audited } = await owner.query("SELECT actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='import.reconcile'", [f.institution, runId]);
  assert.deepEqual(audited.map(a => a.actor_id), [id.get("admin")], "the run is audited once, by the office");
  assert.ok((await reconciliationRuns(admin)).some(r => r.id === runId));
});

test("only the office of the same college runs or reads a reconciliation", async () => {
  const admin = as("admin", "admin"), otherAdmin = as("otherAdmin", "admin", f.otherInstitution);
  for (const who of [as("faculty", "faculty"), as("student", "student"), as("faculty", "admin"), as("otherAdmin", "admin")])
    await refused(() => reconcileStudentList(who, outsideList, source), /unavailable|out of date|can do this/);
  const ours = await reconcileStudentList(admin, list(`1,${usn("01")},Recon Same ${tag},${mail("same")},3`), source);
  runs.push(ours);
  assert.equal(await reconciliationRun(otherAdmin, ours), null, "another college's office cannot read this college's run");
  await refused(() => reconciliationRun(as("faculty", "faculty"), ours), /unavailable|out of date|can do this/);
  await refused(() => reconciliationRuns(as("student", "student")), /unavailable|out of date|can do this/);
  assert.ok(!(await reconciliationRuns(otherAdmin)).some(r => r.id === ours));
  const theirs = await reconcileStudentList(otherAdmin, outsideList, source);
  runs.push(theirs);
  const result = (await reconciliationRun(otherAdmin, theirs))!;
  assert.equal(result.rows.find(r => r.line === 8)!.outcome, "matched", "their own student matches in their college");
  for (const alias of ["same", "name", "usn", "email", "nexus"])
    assert.equal(result.rows.find(r => r.email === mail(alias)), undefined, "this college's students never appear in another college's run");
  assert.equal(await reconciliationRun(admin, theirs), null);
});

test("a list needs its source, its authorizer and usable rows", async () => {
  const admin = as("admin", "admin");
  const before = (await owner.query("SELECT count(*)::int AS n FROM import_reconciliation WHERE institution_id=$1", [f.institution])).rows[0].n;
  await refused(() => reconcileStudentList(admin, outsideList, { system: "", authorizedBy: "Fictional Registrar" }), /which outside system/);
  await refused(() => reconcileStudentList(admin, outsideList, { system: "VTU student list" }), /which outside system/);
  await refused(() => reconcileStudentList(admin, outsideList, undefined), /which outside system/);
  await refused(() => reconcileStudentList(admin, "name,email\nA,a@x.invalid", source), /first line/);
  await refused(() => reconcileStudentList(admin, list(`1,${usn("01")},Recon Same ${tag},not-an-email,3`, `2,${usn("01")},X,${mail("x")},3`), source), /Line 2.*Line 3/);
  await refused(() => reconcileStudentList(admin, list(...Array.from({ length: 401 }, (_, n) => `${n},4RC${String(n).padStart(6, "0")},Name ${n},n${n}@x.invalid,3`)), source), /at most 400/);
  await refused(() => reconcileStudentList(admin, "x".repeat(400_001), source), /too large/);
  const after = (await owner.query("SELECT count(*)::int AS n FROM import_reconciliation WHERE institution_id=$1", [f.institution])).rows[0].n;
  assert.equal(after, before, "a refused list stores nothing");
});

test("a roster import preview records where the list came from and who authorized it", async () => {
  const admin = as("admin", "admin");
  const sheet = `name,email,usn,semester,section,phone\nRecon Import ${tag},${mail("import")},${usn("50")},3,Section B,`;
  await refused(() => previewStudentImport(admin, sheet, "pending", { system: "VTU student list" }), /which outside system/);
  await refused(() => previewTeacherImport(admin, "name,email,phone,department,teaches,mentor_of\nA,b@x.invalid,,X,,", { system: " ", authorizedBy: "Principal" }), /which outside system/);
  const preview = await previewStudentImport(admin, sheet, "pending", { system: "  VTU   student list ", authorizedBy: "Fictional Registrar, Office" });
  imports.push(preview.id);
  const { rows: [stored] } = await owner.query("SELECT source_system,authorized_by,created_by FROM roster_import WHERE institution_id=$1 AND id=$2", [f.institution, preview.id]);
  assert.deepEqual([stored.source_system, stored.authorized_by, stored.created_by], ["VTU student list", "Fictional Registrar, Office", id.get("admin")]);
  const shown = (await studentImport(admin, preview.id))!;
  assert.deepEqual([shown.source_system, shown.authorized_by], ["VTU student list", "Fictional Registrar, Office"]);
});
