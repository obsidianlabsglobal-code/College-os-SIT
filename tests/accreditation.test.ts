// covers: DH-024, LE-017
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { accreditationEvidence, citableRecords, decideEvidence, submitEvidence } from "../lib/accreditation";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const [verified, pending, research, criterion] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const criterionLabel = `Test framework T${verified.slice(0, 6)} · Test criterion`;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const [faculty, hod] = [as.get("faculty")!.account, as.get("hod")!.account];
  await owner.query(`INSERT INTO development_record (institution_id,id,faculty_id,department_id,title,completed_on,hours,evidence,state,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,$4,$5,'Test power systems workshop',current_date-10,12,'Certificate on file','verified',$6,now(),'Certificate checked'),
           ($1,$3,$4,$5,'Test pending workshop',current_date-5,6,'Certificate on file','submitted',NULL,NULL,NULL)`, [i, verified, pending, faculty, fixtures.department, hod]);
  await owner.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary,state,decided_by,decision_reason)
    VALUES ($1,$2,$3,$4,'Test other department project','Fictional summary','approved',$4,'Approved')`, [i, research, fixtures.otherDepartment, hod]);
  // LE-017: evidence cites an approved department-level criterion of the catalogue.
  await owner.query(`INSERT INTO accreditation_criterion (institution_id,id,framework,code,title,description,applicability,state,proposed_by,decided_by,decided_at)
    VALUES ($1,$2,'Test framework',$3,'Test criterion','Fictional description','department','approved',$4,$5,now())`,
  [i, criterion, `T${verified.slice(0, 6)}`, as.get("admin")!.account, as.get("principal")!.account]);
});
after(async () => {
  await owner.query("DELETE FROM audit_event WHERE entity_id IN (SELECT id FROM accreditation_evidence WHERE source_id=ANY($1))", [[verified, pending, research]]);
  await owner.query("DELETE FROM accreditation_evidence WHERE source_id=ANY($1)", [[verified, pending, research]]);
  await owner.query("DELETE FROM development_record WHERE id=ANY($1)", [[verified, pending]]);
  await owner.query("DELETE FROM research_project WHERE id=$1", [research]);
  await owner.query("DELETE FROM accreditation_criterion WHERE id=$1", [criterion]);
  await owner.end(); await db.end();
});

test("department heads cite approved department records; the principal approves; provenance is re-read every time", async () => {
  const hod = as.get("hod")!, admin = as.get("admin")!, principal = as.get("principal")!, faculty = as.get("faculty")!;
  const cite = (kind: string, source: string, claim = "Faculty completed discipline training") => ({ criterion, claim, kind, source });

  const citable = await citableRecords(hod);
  assert.ok(citable.some(c => c.id === verified) && !citable.some(c => c.id === pending || c.id === research), "only approved records of the HOD's department");
  assert.ok((await citableRecords(admin)).some(c => c.id === research), "the office may cite any department");
  for (const alias of ["faculty", "principal", "student"]) assert.deepEqual(await citableRecords(as.get(alias)!), []);

  await rejects(() => submitEvidence(hod, cite("development_record", pending)), /approved record/);
  await rejects(() => submitEvidence(hod, cite("research_project", research)), /approved record/);
  await rejects(() => submitEvidence(hod, cite("research_project", verified)), /approved record/);
  for (const alias of ["faculty", "principal", "student"]) await rejects(() => submitEvidence(as.get(alias)!, cite("development_record", verified)));
  await rejects(() => submitEvidence({ ...hod, institution: fixtures.otherInstitution }, cite("development_record", verified)), /unavailable|out of date|can do this/);
  await rejects(() => submitEvidence(hod, { ...cite("development_record", verified), criterion: " " }));

  const mine = await submitEvidence(hod, cite("development_record", verified));
  await rejects(() => submitEvidence(hod, cite("development_record", verified)), /already cited/);
  const office = await submitEvidence(admin, cite("research_project", research, "Funded departmental project"));

  // Readers: HOD sees their department only; principal and office see all; teachers and other colleges see none.
  const hodView = await accreditationEvidence(hod);
  assert.ok(hodView.some(e => e.id === mine) && !hodView.some(e => e.id === office));
  for (const alias of ["principal", "admin"]) assert.ok((await accreditationEvidence(as.get(alias)!)).filter(e => [mine, office].includes(e.id)).length === 2);
  assert.deepEqual(await accreditationEvidence(faculty), []);
  assert.deepEqual(await accreditationEvidence({ ...principal, institution: fixtures.otherInstitution }), []);
  const row = hodView.find(e => e.id === mine)!;
  assert.deepEqual([row.source, row.source_valid, row.verifier, row.state, row.mine], ["Riya Rao · Test power systems workshop", true, "Dev Iyer", "submitted", true]);
  assert.deepEqual([row.criterion, row.criterion_id, row.criterion_state], [criterionLabel, criterion, "approved"]);

  await rejects(() => decideEvidence(hod, { evidence: mine, decision: "approve", reason: "Own" }));
  await rejects(() => decideEvidence(admin, { evidence: office, decision: "approve", reason: "Office" }));
  await decideEvidence(principal, { evidence: mine, decision: "approve", reason: "Matches the certificate on file" });
  await rejects(() => decideEvidence(principal, { evidence: mine, decision: "return", reason: "Twice" }), /not awaiting/);

  // The cited record changes state later: the approved item now shows it, and an open item citing it cannot be approved.
  await owner.query("UPDATE development_record SET state='returned' WHERE id=$1", [verified]);
  const traced = (await accreditationEvidence(principal)).find(e => e.id === mine)!;
  assert.deepEqual([traced.state, traced.source_valid, traced.decided_by], ["approved", false, "Leela Varma"]);
  await owner.query("UPDATE research_project SET state='returned' WHERE id=$1", [research]);
  await rejects(() => decideEvidence(principal, { evidence: office, decision: "approve", reason: "Looks right" }), /no longer approved/);
  await decideEvidence(principal, { evidence: office, decision: "return", reason: "Project was returned" });

  const { rows } = await owner.query("SELECT action FROM audit_event WHERE entity_id=ANY($1) ORDER BY id", [[mine, office]]);
  assert.deepEqual(rows.map(r => r.action), ["accreditation.submitted", "accreditation.submitted", "accreditation.approved", "accreditation.returned"]);
});
