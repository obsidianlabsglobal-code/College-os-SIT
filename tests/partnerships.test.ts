// covers: LE-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { agreements, assignResponsibility, completeResponsibility, decideAgreement, recordAgreement, partnershipChoices } from "../lib/partnerships";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const cleanup = async () => {
  const mine = "SELECT id FROM partnership_agreement WHERE institution_id=$1 AND partner LIKE 'Test partner %'";
  await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id IN (${mine}) OR entity_id IN (SELECT id FROM partnership_responsibility WHERE agreement_id IN (${mine})))`, [i]);
  await owner.query(`DELETE FROM partnership_responsibility WHERE institution_id=$1 AND agreement_id IN (${mine})`, [i]);
  await owner.query("DELETE FROM partnership_agreement WHERE institution_id=$1 AND partner LIKE 'Test partner %'", [i]);
};

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await cleanup();
});
after(async () => { await cleanup(); await owner.end(); await db.end(); });

test("the office records agreements, the principal approves, and responsible staff close their own tasks", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, hod = as.get("hod")!, faculty = as.get("faculty")!, student = as.get("student")!;
  const terms = { purpose: "Internships and a guest lecture series", starts: day(0), ends: day(365) };
  for (const alias of ["principal", "hod", "faculty", "student"]) await rejects(() => recordAgreement(as.get(alias)!, { partner: "Test partner x", ...terms }));
  await rejects(() => recordAgreement({ ...admin, institution: fixtures.otherInstitution }, { partner: "Test partner x", ...terms }), /unavailable|out of date|can do this/);
  await rejects(() => recordAgreement(admin, { partner: "Test partner x", ...terms, starts: day(10), ends: day(5) }), /end on or after/);
  await rejects(() => recordAgreement(admin, { partner: "Test partner x", ...terms, department: "00000000-0000-4000-8000-000000000999" }), /department/);

  const dept = await recordAgreement(admin, { partner: "Test partner grid", ...terms, department: fixtures.department });
  const other = await recordAgreement(admin, { partner: "Test partner other", ...terms, department: fixtures.otherDepartment });
  assert.ok(!(await agreements(hod)).some(a => a.id === dept), "proposed agreements stay with the office and principal");
  assert.equal((await agreements(principal)).find(a => a.id === dept)?.state, "proposed");
  await rejects(() => assignResponsibility(admin, { agreement: dept, task: "Before approval", owner: faculty.account, due: day(30) }), /approved/);

  for (const alias of ["admin", "hod"]) await rejects(() => decideAgreement(as.get(alias)!, { agreement: dept, decision: "approve", reason: "x" }));
  await decideAgreement(principal, { agreement: dept, decision: "approve", reason: "Signed copy on file" });
  await decideAgreement(principal, { agreement: other, decision: "approve", reason: "Signed copy on file" });
  await rejects(() => decideAgreement(principal, { agreement: dept, decision: "return", reason: "Twice" }), /not awaiting/);

  const choices = await partnershipChoices(admin);
  assert.ok(choices.owners.some(o => o.id === faculty.account) && !choices.owners.some(o => o.id === student.account) && choices.departments.some(d => d.id === fixtures.department));
  assert.deepEqual(await partnershipChoices(hod), { owners: [], departments: [] });
  await rejects(() => assignResponsibility(hod, { agreement: dept, task: "Not the office", owner: faculty.account, due: day(30) }));
  await rejects(() => assignResponsibility(admin, { agreement: dept, task: "A student", owner: student.account, due: day(30) }), /staff/);
  await rejects(() => assignResponsibility(admin, { agreement: dept, task: "After the term", owner: faculty.account, due: day(400) }), /term/);
  await rejects(() => assignResponsibility(admin, { agreement: dept, task: "Past", owner: faculty.account, due: day(-1) }), /term/);
  const task = await assignResponsibility(admin, { agreement: dept, task: "Place six students for summer internships", owner: faculty.account, due: day(60) });

  // Readers: the HOD sees their department's approved agreement, not another department's; the owner sees theirs; students see none.
  const hodView = await agreements(hod);
  assert.ok(hodView.some(a => a.id === dept) && !hodView.some(a => a.id === other));
  const facultyView = await agreements(faculty);
  assert.deepEqual(facultyView.filter(a => a.id === dept || a.id === other).map(a => [a.partner, a.responsibilities[0].mine]), [["Test partner grid", true]]);
  assert.deepEqual(await agreements(student), []);
  assert.deepEqual(await agreements({ ...principal, institution: fixtures.otherInstitution }), []);

  for (const alias of ["admin", "principal", "hod", "replacement"]) await rejects(() => completeResponsibility(as.get(alias)!, task));
  await completeResponsibility(faculty, task);
  await rejects(() => completeResponsibility(faculty, task));
  assert.equal((await agreements(principal)).find(a => a.id === dept)!.responsibilities[0].done, true);
  const { rows } = await owner.query("SELECT action FROM audit_event WHERE entity_id=ANY($1) ORDER BY id", [[dept, task]]);
  assert.deepEqual(rows.map(r => r.action), ["partnership.recorded", "partnership.approved", "partnership.responsibility_assigned", "partnership.responsibility_done"]);
});
