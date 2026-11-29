// covers: AD-027
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { researchAdministration } from "../lib/research-admin";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8);
const call = randomUUID();
const apps = [randomUUID(), randomUUID()];
const projects = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const disclosures = [randomUUID(), randomUUID(), randomUUID()];
after(async () => {
  await owner.query("DELETE FROM grant_step WHERE institution_id=$1 AND application_id=ANY($2)", [f.institution, apps]);
  await owner.query("DELETE FROM grant_budget_line WHERE institution_id=$1 AND application_id=ANY($2)", [f.institution, apps]);
  await owner.query("DELETE FROM grant_application WHERE institution_id=$1 AND id=ANY($2)", [f.institution, apps]);
  await owner.query("DELETE FROM grant_call WHERE institution_id=$1 AND id=$2", [f.institution, call]);
  await owner.query("DELETE FROM research_milestone WHERE institution_id=$1 AND project_id=ANY($2)", [f.institution, projects]);
  await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=ANY($2)", [f.institution, projects]);
  await owner.query("DELETE FROM ip_inventor WHERE institution_id=$1 AND disclosure_id=ANY($2)", [f.institution, disclosures]);
  await owner.query("DELETE FROM ip_disclosure WHERE institution_id=$1 AND id=ANY($2)", [f.institution, disclosures]);
  await Promise.all([owner.end(), db.end()]);
});
const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id,
});

test("AD-027: research administration counts grants, reviewed disclosures and overdue milestones, each role reading only what it may", async () => {
  const [office, principal, hod, lead, student] = await Promise.all([actor("admin", "admin"), actor("principal", "principal"), actor("hod", "hod"),
    actor("faculty", "faculty"), actor("student", "student")]);
  const before = { principal: (await researchAdministration(principal))!, office: (await researchAdministration(office))!, hod: (await researchAdministration(hod))! };
  const count = (r: NonNullable<Awaited<ReturnType<typeof researchAdministration>>>, state: string) => r.grants.rows.find(row => row.state === state)?.count ?? 0;

  // Grants: one awarded application that went through every step, one still with the department head.
  await owner.query(`INSERT INTO grant_call (institution_id,id,funder,title,closes_on,max_paise,created_by) VALUES ($1,$2,$3,'Fictional call',current_date+30,100000000,$4)`,
    [f.institution, call, `Fictional Board ${tag}`, office.account]);
  await owner.query(`INSERT INTO grant_application (institution_id,id,call_id,department_id,applicant_id,title,summary,state,awarded_paise) VALUES
    ($1,$2,$4,$5,$6,'Fictional sensors ${tag}','Fictional summary.','awarded',3000000),($1,$3,$4,$5,$6,'Fictional robots ${tag}','Fictional summary.','hod_review',NULL)`,
  [f.institution, apps[0], apps[1], call, f.department, lead.account]);
  await owner.query(`INSERT INTO grant_budget_line (institution_id,application_id,line,category,description,amount_paise) VALUES
    ($1,$2,1,'equipment','Fictional kit',4000000),($1,$3,1,'equipment','Fictional kit',2000000)`, [f.institution, apps[0], apps[1]]);
  await owner.query(`INSERT INTO grant_step (institution_id,application_id,seq,action,actor_id) VALUES ($1,$2,1,'submitted',$4),($1,$2,2,'hod_approved',$5),
    ($1,$2,3,'principal_approved',$6),($1,$2,4,'awarded',$7),($1,$3,1,'submitted',$4)`, [f.institution, apps[0], apps[1], lead.account, hod.account, principal.account, office.account]);

  // Disclosures: one filed, one recommended for protection, and a draft the principal must not count.
  await owner.query(`INSERT INTO ip_disclosure (institution_id,id,filed_by,title,description,state,filed_at,assessment,decided_by,decided_at) VALUES
    ($1,$2,$5,'Fictional ${tag} A','Private fictional detail.','filed',now(),NULL,NULL,NULL),
    ($1,$3,$5,'Fictional ${tag} B','Private fictional detail.','protect',now(),'Fictional assessment.',$6,now()),
    ($1,$4,$5,'Fictional ${tag} C','Private fictional detail.','draft',NULL,NULL,NULL,NULL)`, [f.institution, ...disclosures, lead.account, principal.account]);

  // Projects: institution-disclosed and department-only projects in the head's department, one in another department, one not approved.
  const project = (i: number, department: string, state: string, disclosure: string) => owner.query(`INSERT INTO research_project
    (institution_id,id,department_id,lead_id,title,summary,state,disclosure) VALUES ($1,$2,$3,$4,$5,'Fictional summary.',$6,$7)`,
  [f.institution, projects[i], department, lead.account, `Fictional project ${i + 1} ${tag}`, state, disclosure]);
  await project(0, f.department, "approved", "institution");
  await project(1, f.department, "approved", "department");
  await project(2, f.otherDepartment, "approved", "institution");
  await project(3, f.department, "proposed", "institution");
  const milestone = (i: number, title: string, offset: number, done = false) => owner.query(`INSERT INTO research_milestone (institution_id,project_id,title,due_on,done_at,evidence)
    VALUES ($1,$2,$3,(clock_timestamp() AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date+$4::int,$5,$6)`, [f.institution, projects[i], title, offset, done ? new Date() : null, done ? "Fictional evidence." : null]);
  await milestone(0, "Literature review", -10);
  await milestone(0, "Prototype", -5, true);
  await milestone(0, "Field trial", 20);
  await milestone(1, "Department-only milestone", -3);
  await milestone(2, "Other department milestone", -1);
  await milestone(3, "Unapproved milestone", -30);

  const ours = <T extends { title: string } | { project: string }>(rows: T[]) => rows.filter(row => ("project" in row ? row.project : row.title).endsWith(tag));
  const p = (await researchAdministration(principal))!;
  assert.deepEqual([count(p, "awarded") - count(before.principal, "awarded"), count(p, "hod_review") - count(before.principal, "hod_review")], [1, 0],
    "the principal reads applications the department head approved");
  assert.equal(p.grants.awarded_paise - before.principal.grants.awarded_paise, 3000000);
  assert.deepEqual([p.disclosures!.awaiting - before.principal.disclosures!.awaiting, p.disclosures!.protect - before.principal.disclosures!.protect], [1, 1]);
  assert.ok(!JSON.stringify(p).includes(`Fictional ${tag} A`), "disclosure titles are never read here");
  assert.deepEqual(ours(p.projects!).map(r => [r.title, r.total, r.done, r.overdue]).sort(),
    [[`Fictional project 1 ${tag}`, 3, 1, 1], [`Fictional project 3 ${tag}`, 1, 0, 1]]);
  assert.deepEqual(ours(p.overdue).map(r => [r.project, r.title, r.days]), [[`Fictional project 1 ${tag}`, "Literature review", 10], [`Fictional project 3 ${tag}`, "Other department milestone", 1]]);

  const h = (await researchAdministration(hod))!;
  assert.deepEqual([count(h, "awarded") - count(before.hod, "awarded"), count(h, "hod_review") - count(before.hod, "hod_review")], [1, 1]);
  assert.equal(h.disclosures, null);
  assert.deepEqual(ours(h.projects!).map(r => r.title).sort(), [`Fictional project 1 ${tag}`, `Fictional project 2 ${tag}`]);
  assert.deepEqual(ours(h.overdue).map(r => r.title), ["Literature review", "Department-only milestone"]);

  const o = (await researchAdministration(office))!;
  assert.deepEqual([count(o, "awarded") - count(before.office, "awarded"), count(o, "hod_review") - count(before.office, "hod_review")], [1, 0]);
  assert.deepEqual([o.disclosures, o.projects, o.overdue], [null, null, []], "the office reads grants only");

  for (const who of [lead, student]) assert.equal(await researchAdministration(who), null);
  const outside = (await researchAdministration({ ...principal, institution: f.otherInstitution }))!;
  assert.deepEqual([outside.grants.rows, outside.projects, outside.disclosures], [[], [], { awaiting: 0, returned: 0, protect: 0, release: 0 }]);
  const endedHod = { ...hod, account: lead.account };
  assert.deepEqual(ours((await researchAdministration(endedHod))!.projects!), [], "someone without a department head membership reads no projects");
});
