// covers: LE-017
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { accreditationCriteria, accreditationEvidence, citableCriteria, decideCriterion, decideEvidence, fileEvidence, proposeCriterion, submitEvidence } from "../lib/accreditation";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 6);
const framework = `Test framework ${tag}`;
const [record, research, legacy] = [randomUUID(), randomUUID(), randomUUID()];
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const cleanup = async () => {
  const criteria = "SELECT id FROM accreditation_criterion WHERE institution_id=$1 AND framework LIKE 'Test framework %'";
  const evidence = `SELECT id FROM accreditation_evidence WHERE institution_id=$1 AND (criterion_id IN (${criteria}) OR source_id=ANY($2))`;
  await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id IN (${criteria}) OR entity_id IN (${evidence}))`, [i, [record, research]]);
  await owner.query(`DELETE FROM accreditation_evidence WHERE id IN (${evidence})`, [i, [record, research]]);
  await owner.query("DELETE FROM accreditation_criterion WHERE institution_id=$1 AND framework LIKE 'Test framework %'", [i]);
  await owner.query("DELETE FROM development_record WHERE id=$1", [record]);
  await owner.query("DELETE FROM research_project WHERE id=$1", [research]);
};

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await cleanup();
  const [faculty, hod] = [as.get("faculty")!.account, as.get("hod")!.account];
  await owner.query(`INSERT INTO development_record (institution_id,id,faculty_id,department_id,title,completed_on,hours,evidence,state,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,$3,$4,'Test criteria workshop',current_date-10,12,'Certificate on file','verified',$5,now(),'Certificate checked')`, [i, record, faculty, fixtures.department, hod]);
  await owner.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary,state,decided_by,decision_reason)
    VALUES ($1,$2,$3,$4,'Test criteria project','Fictional summary','approved',$4,'Approved')`, [i, research, fixtures.otherDepartment, hod]);
});
after(async () => { await cleanup(); await owner.end(); await db.end(); });

test("the office proposes criteria; the principal approves, returns and retires them; only approved, current ones take evidence", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, hod = as.get("hod")!;
  const entry = (code: string, applicability: "institution" | "department") => ({ framework, code, title: `Test criterion ${code}`, description: "Fictional description", applicability });

  for (const alias of ["principal", "hod", "faculty", "student"]) await rejects(() => proposeCriterion(as.get(alias)!, entry("1.1", "department")), /unavailable|out of date|can do this/);
  await rejects(() => proposeCriterion({ ...admin, institution: fixtures.otherInstitution }, entry("1.1", "department")), /unavailable|out of date|can do this/);
  await rejects(() => proposeCriterion(admin, { ...entry("1.1", "department"), applicability: "everyone" }));
  const teaching = await proposeCriterion(admin, entry("1.1", "department"));
  await rejects(() => proposeCriterion(admin, { ...entry("1.1", "institution"), framework: framework.toUpperCase() }), /already has a current criterion/);
  const governance = await proposeCriterion(admin, entry("6.1", "institution"));
  const vague = await proposeCriterion(admin, entry("9.9", "department"));

  // A proposed criterion is not yet citable; the HOD does not see proposals.
  assert.ok(!(await citableCriteria(admin)).some(c => c.id === teaching));
  assert.ok(!(await accreditationCriteria(hod)).some(c => c.id === teaching));
  assert.deepEqual(await accreditationCriteria(as.get("faculty")!), []);
  assert.deepEqual(await accreditationCriteria({ ...principal, institution: fixtures.otherInstitution }), []);
  await rejects(() => submitEvidence(hod, { criterion: teaching, claim: "Workshop", kind: "development_record", source: record }), /approved criterion/);

  for (const alias of ["admin", "hod"]) await rejects(() => decideCriterion(as.get(alias)!, { criterion: teaching, decision: "approve" }), /unavailable|out of date|can do this/);
  await rejects(() => decideCriterion(principal, { criterion: vague, decision: "return" }), /reason/);
  await decideCriterion(principal, { criterion: vague, decision: "return", reason: "Too broad to evidence" });
  await decideCriterion(principal, { criterion: teaching, decision: "approve" });
  await decideCriterion(principal, { criterion: governance, decision: "approve", reason: "Matches the manual" });
  await rejects(() => decideCriterion(principal, { criterion: teaching, decision: "return", reason: "Twice" }), /not awaiting/);
  await rejects(() => decideCriterion(principal, { criterion: vague, decision: "retire", reason: "Not approved" }), /Only an approved criterion/);
  // A returned code can be proposed again.
  const again = await proposeCriterion(admin, { ...entry("9.9", "department"), title: "Test criterion 9.9 narrowed" });
  assert.ok(again);

  // Applicability: the HOD cites department-level criteria for their department; institution-level criteria take office evidence only.
  assert.deepEqual((await citableCriteria(hod)).filter(c => c.framework === framework).map(c => c.id), [teaching]);
  assert.deepEqual((await citableCriteria(admin)).filter(c => c.framework === framework).map(c => c.id).sort(), [teaching, governance].sort());
  await rejects(() => submitEvidence(hod, { criterion: governance, claim: "Workshop", kind: "development_record", source: record }), /Only the office/);
  const deptItem = await submitEvidence(hod, { criterion: teaching, claim: "Faculty completed discipline training", kind: "development_record", source: record });
  const officeItem = await submitEvidence(admin, { criterion: governance, claim: "Institution research portfolio", kind: "research_project", source: research });
  const officeDept = await submitEvidence(admin, { criterion: teaching, claim: "Funded project in another department", kind: "research_project", source: research });
  await rejects(() => submitEvidence(hod, { criterion: teaching, claim: "Again", kind: "development_record", source: record }), /already cited/);

  // The review groups by the catalogue: each item carries its criterion and that criterion's state.
  const review = (await accreditationEvidence(principal)).filter(e => [deptItem, officeItem, officeDept].includes(e.id));
  assert.deepEqual(review.map(e => [e.criterion, e.criterion_state]), [
    [`${framework} 1.1 · Test criterion 1.1`, "approved"], [`${framework} 1.1 · Test criterion 1.1`, "approved"], [`${framework} 6.1 · Test criterion 6.1`, "approved"]]);
  await decideEvidence(principal, { evidence: deptItem, decision: "approve", reason: "Certificate on file" });

  // Retiring: no new evidence, and waiting evidence under it can only be returned; approved evidence stays visible.
  await rejects(() => decideCriterion(principal, { criterion: teaching, decision: "retire" }), /reason/);
  await decideCriterion(principal, { criterion: teaching, decision: "retire", reason: "Replaced in the new manual" });
  assert.ok(!(await citableCriteria(hod)).some(c => c.id === teaching));
  await rejects(() => decideEvidence(principal, { evidence: officeDept, decision: "approve", reason: "Looks right" }), /retired/);
  await decideEvidence(principal, { evidence: officeDept, decision: "return", reason: "Criterion retired" });
  const kept = (await accreditationEvidence(hod)).find(e => e.id === deptItem)!;
  assert.deepEqual([kept.state, kept.criterion_state], ["approved", "retired"]);
  const retired = (await accreditationCriteria(hod)).find(c => c.id === teaching)!;
  assert.deepEqual([retired.state, retired.retired_by, retired.retire_reason], ["retired", "Leela Varma", "Replaced in the new manual"]);

  const { rows } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2) ORDER BY id", [i, [teaching, governance, vague]]);
  assert.deepEqual(rows.map(r => r.action), ["accreditation_criterion.proposed", "accreditation_criterion.proposed", "accreditation_criterion.proposed",
    "accreditation_criterion.returned", "accreditation_criterion.approved", "accreditation_criterion.approved", "accreditation_criterion.retired"]);
});

test("evidence recorded before the catalogue stays flagged until the office files it under a fitting approved criterion", async () => {
  const admin = as.get("admin")!, principal = as.get("principal")!, hod = as.get("hod")!;
  const governance = (await accreditationCriteria(admin)).find(c => c.framework === framework && c.code === "6.1")!.id;
  const narrowed = (await accreditationCriteria(admin)).find(c => c.framework === framework && c.code === "9.9" && c.state === "proposed")!.id;
  // A pre-catalogue item, as earlier releases stored it: free-text criterion, no catalogue entry.
  await owner.query(`INSERT INTO accreditation_evidence (institution_id,id,department_id,criterion,claim,source_kind,source_id,submitted_by)
    VALUES ($1,$2,$3,$4,'Workshop evidence recorded earlier','development_record',$5,$6)`, [i, legacy, fixtures.department, `Test free text ${tag}`, record, hod.account]);
  const before = (await accreditationEvidence(principal)).find(e => e.id === legacy)!;
  assert.deepEqual([before.criterion, before.criterion_id, before.criterion_state], [`Test free text ${tag}`, null, null]);
  await rejects(() => decideEvidence(principal, { evidence: legacy, decision: "approve", reason: "Looks right" }), /File this evidence/);

  for (const alias of ["principal", "hod"]) await rejects(() => fileEvidence(as.get(alias)!, { evidence: legacy, criterion: governance }), /unavailable|out of date|can do this/);
  await rejects(() => fileEvidence(admin, { evidence: legacy, criterion: narrowed }), /approved criterion/);
  await decideCriterion(principal, { criterion: narrowed, decision: "approve" });
  await fileEvidence(admin, { evidence: legacy, criterion: narrowed });
  await rejects(() => fileEvidence(admin, { evidence: legacy, criterion: governance }), /not yet catalogued/);
  const filed = (await accreditationEvidence(principal)).find(e => e.id === legacy)!;
  assert.deepEqual([filed.criterion_id, filed.criterion_state], [narrowed, "approved"]);
  await decideEvidence(principal, { evidence: legacy, decision: "approve", reason: "Filed and checked" });
  const { rows } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, legacy]);
  assert.deepEqual(rows.map(r => r.action), ["accreditation.filed", "accreditation.approved"]);
});
