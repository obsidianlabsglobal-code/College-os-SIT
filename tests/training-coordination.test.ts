// covers: DH-016
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { addDevelopmentRecord, changeDevelopmentPlan, decideDevelopmentRecord, developmentPlans, nominateTraining, nominationChoices,
  trainingCoordination } from "../lib/faculty-records";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution: string = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));
const tag = randomUUID().slice(0, 6);
before(async () => {
  for (const alias of ["faculty", "replacement", "hod", "student", "principal", "admin"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => {
  const plans = (await owner.query("SELECT id,record_id FROM development_plan WHERE institution_id=$1 AND title LIKE $2", [f.institution, `% ${tag}`])).rows;
  const ids = plans.flatMap(p => [p.id, p.record_id].filter(Boolean));
  await owner.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]))", [f.institution, ids]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [f.institution, ids]);
  await owner.query("DELETE FROM development_plan WHERE institution_id=$1 AND title LIKE $2", [f.institution, `% ${tag}`]);
  await owner.query("DELETE FROM development_record WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, ids]);
  await Promise.all([db.end(), owner.end()]);
});

test("the HOD nominates teachers for training and follows each nominee from plan to verified record", async () => {
  const hod = as("hod", "hod"), riya = as("faculty", "faculty");
  const workshop = { department: f.department, title: `Drives safety workshop ${tag}`, target: ist(20), hours: 6, faculty: [riya.account] };
  assert.ok((await nominationChoices(hod)).some(n => n.department_id === f.department && n.id === riya.account), "a current teacher of the department can be nominated");
  assert.ok(!(await nominationChoices(hod)).some(n => n.id === id.get("replacement")), "a teacher outside the department cannot");

  // Denials: other roles, an HOD role without the post, another college, another department, a past date, a teacher outside the department.
  for (const who of [riya, as("principal", "principal"), as("admin", "admin"), as("student", "student"), as("faculty", "hod"), as("hod", "hod", f.otherInstitution)])
    await assert.rejects(async () => nominateTraining(who, workshop), /unavailable|out of date|can do this/);
  await assert.rejects(async () => nominateTraining(hod, { ...workshop, department: randomUUID() }), /unavailable|out of date|can do this/);
  await assert.rejects(async () => nominateTraining(hod, { ...workshop, target: ist(-1) }), /future date/);
  await assert.rejects(async () => nominateTraining(hod, { ...workshop, faculty: [riya.account, id.get("replacement")!] }), /currently teach in this department/);
  await assert.rejects(async () => nominateTraining(hod, { ...workshop, faculty: [] }));
  assert.equal((await owner.query("SELECT 1 FROM development_plan WHERE institution_id=$1 AND title LIKE $2", [f.institution, `% ${tag}`])).rowCount, 0, "refusals write nothing");

  const [plan] = await nominateTraining(hod, { ...workshop, faculty: [riya.account, riya.account] });
  const mine = (await developmentPlans(riya)).find(p => p.id === plan)!;
  assert.deepEqual([mine.state, mine.nominated_by], ["planned", "Dev Iyer"], "the teacher sees who nominated them");
  const { rows: [event] } = await owner.query("SELECT actor_id,action,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2", [f.institution, plan]);
  assert.deepEqual([event.actor_id, event.action, event.subject_id], [hod.account, "development.nominated", riya.account]);
  const row = async (title: string) => (await trainingCoordination(hod)).find(t => t.title === title)!;
  assert.deepEqual([(await row(workshop.title)).nominated, (await row(workshop.title)).planned], [1, 1]);

  const record = await addDevelopmentRecord(riya, { department: f.department, title: workshop.title, completed: ist(0), hours: 6, evidence: "Attendance sheet DS-1", plan });
  assert.equal((await row(workshop.title)).awaiting, 1);
  await decideDevelopmentRecord(hod, { record, decision: "verify", reason: "Sheet checked" });
  const done = await row(workshop.title);
  assert.deepEqual([done.planned, done.awaiting, done.verified], [0, 0, 1]);

  const certification = await nominateTraining(hod, { ...workshop, title: `PLC certification ${tag}`, target: ist(40) });
  await changeDevelopmentPlan(riya, { operation: "drop", plan: certification[0] });
  assert.equal((await row(`PLC certification ${tag}`)).dropped, 1, "the HOD sees a dropped nomination");

  for (const who of [riya, as("principal", "principal"), as("faculty", "hod"), as("hod", "hod", f.otherInstitution)]) assert.deepEqual(await trainingCoordination(who), []);
  assert.deepEqual(await nominationChoices(riya), []);
});
