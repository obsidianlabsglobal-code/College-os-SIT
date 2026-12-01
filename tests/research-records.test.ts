// covers: CR-024, CR-036, CR-037
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { lockExperiment, projectWorkspace, researchFile, reviewContribution, reviewOutput, reviseExperiment, startExperiment,
  submitContribution, submitOutput, withdrawContribution, workspaceProjects } from "../lib/research-records";
import { portfolio, saveProfile, verifiedContributions } from "../lib/student-life";
import { resumeDraft } from "../lib/careers";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const project = randomUUID(), other = randomUUID(), mate = randomUUID();
const milestone = randomUUID(), overdue = randomUUID();
const tag = project.slice(0, 8);
const key = [f.institution, project];
const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id,
});
let lead: Scope, peer: Scope, hod: Scope, principal: Scope, student: Scope, outsider: Scope, tenant: Scope, teammate: Scope;
const text = (body: string) => ({ filename: "notes.txt", mime: "text/plain", bytes: Buffer.from(body) });
const actions = async (entity: string) => (await owner.query<{ action: string }>(
  "SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [f.institution, entity])).rows.map(row => row.action);
const plain = (value: string) => assert.doesNotMatch(value, /\b[a-z]+_[a-z_]+\b|undefined|null|NaN/);

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname));
  [lead, peer, hod, principal, student, outsider, tenant] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"), actor("hod", "hod"),
    actor("principal", "principal"), actor("student", "student"), actor("outsider", "student"), actor("tenant", "student", f.otherInstitution)]);
  teammate = { role: "student", institution: f.institution, account: mate };
  await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [mate, "Fictional Teammate " + tag, mate + "@nexus.example.invalid"]);
  await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')", [f.institution, mate]);
  await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'student')", [f.institution, f.offering, mate]);
  for (const [id, state] of [[project, "approved"], [other, "proposed"]]) await owner.query(`INSERT INTO research_project(institution_id,id,department_id,lead_id,title,summary,state)
    VALUES($1,$2,$3,$4,$5,'Fictional summary',$6)`, [f.institution, id, f.department, lead.account, `Fictional soil sensor study ${tag}`, state]);
  await owner.query("INSERT INTO research_team(institution_id,project_id,title,capacity) VALUES($1,$2,'Fictional team',5)", key);
  for (const who of [student.account, mate]) await owner.query("INSERT INTO research_team_member(institution_id,project_id,student_id) VALUES($1,$2,$3)", [...key, who]);
  await owner.query(`INSERT INTO research_milestone(institution_id,id,project_id,title,due_on) VALUES
    ($1,$3,$2,'Fictional literature review',current_date+14),($1,$4,$2,'Fictional pilot readings',current_date-3)`, [...key, milestone, overdue]);
});

after(async () => {
  await owner.query("DELETE FROM research_output WHERE institution_id=$1 AND milestone_id=ANY($2)", [f.institution, [milestone, overdue]]);
  await owner.query("DELETE FROM research_experiment_revision WHERE institution_id=$1 AND experiment_id IN (SELECT id FROM research_experiment WHERE institution_id=$1 AND project_id=$2)", key);
  await owner.query("DELETE FROM research_experiment WHERE institution_id=$1 AND project_id=$2", key);
  await owner.query("DELETE FROM research_contribution WHERE institution_id=$1 AND project_id=ANY($2)", [f.institution, [project, other]]);
  await owner.query("DELETE FROM research_milestone WHERE institution_id=$1 AND project_id=$2", key);
  await owner.query("DELETE FROM research_team_member WHERE institution_id=$1 AND project_id=$2", key);
  await owner.query("DELETE FROM research_team WHERE institution_id=$1 AND project_id=$2", key);
  await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=ANY($2)", [f.institution, [project, other]]);
  await owner.query("DELETE FROM student_profile WHERE institution_id=$1 AND student_id=$2", [f.institution, mate]);
  await owner.query("DELETE FROM audit_event WHERE actor_id=$1", [mate]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=$2", [f.institution, mate]);
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2", [f.institution, mate]);
  await owner.query('DELETE FROM "user" WHERE id=$1', [mate]);
  await Promise.all([owner.end(), db.end()]);
});

test("the workspace is readable only by the supervisor, current team members and the department head", async () => {
  for (const reader of [lead, student, teammate, hod]) assert.equal((await projectWorkspace(reader, project))?.id, project);
  assert.deepEqual([(await projectWorkspace(lead, project))!.relation, (await projectWorkspace(student, project))!.relation, (await projectWorkspace(hod, project))!.relation],
    ["supervisor", "member", "hod"]);
  for (const stranger of [peer, principal, outsider, tenant]) assert.equal(await projectWorkspace(stranger, project), null);
  assert.equal(await projectWorkspace(lead, other), null, "a proposed project has no workspace yet");
  assert.equal(await projectWorkspace(lead, "not-a-uuid"), null);
  assert.ok((await workspaceProjects(student)).some(row => row.id === project));
  assert.ok(!(await workspaceProjects(outsider)).some(row => row.id === project));
  const space = (await projectWorkspace(student, project))!;
  assert.deepEqual(space.milestones.map(m => [m.title, m.overdue]), [["Fictional pilot readings", true], ["Fictional literature review", false]]);
});

test("CR-024: members send milestone outputs and the supervisor accepts them or asks for changes", async () => {
  await assert.rejects(() => submitOutput(outsider, { milestone, summary: "Not on the team" }), /unavailable/);
  await assert.rejects(() => submitOutput(tenant, { milestone, summary: "Other college" }), /unavailable/);
  await assert.rejects(() => submitOutput(lead, { milestone, summary: "Supervisors review" }), /unavailable/);
  await assert.rejects(() => submitOutput(hod, { milestone, summary: "Heads read only" }), /unavailable/);
  await assert.rejects(() => submitOutput(student, { milestone, summary: "   " }), { name: "ZodError" });
  await assert.rejects(() => submitOutput(student, { milestone: randomUUID(), summary: "No such milestone" }), /unavailable/);

  const first = await submitOutput(student, { milestone, summary: "Fictional draft review of twelve papers" }, text("fictional notes"));
  await assert.rejects(() => submitOutput(teammate, { milestone, summary: "Second while one waits" }), /already waiting/);
  let [m] = (await projectWorkspace(hod, project))!.milestones.filter(row => row.id === milestone);
  assert.deepEqual(m.outputs.map(o => [o.state, o.file_name, o.late, o.mine]), [["submitted", "notes.txt", false, false]]);
  assert.equal((await researchFile(student, "output", first))?.bytes.toString(), "fictional notes");
  assert.equal((await researchFile(hod, "output", first))?.mime, "text/plain");
  for (const stranger of [outsider, peer, tenant, principal]) assert.equal(await researchFile(stranger, "output", first), null);

  await assert.rejects(() => reviewOutput(peer, { output: first, decision: "accept", note: "" }), /not waiting/);
  await assert.rejects(() => reviewOutput(student, { output: first, decision: "accept", note: "" }), /unavailable/);
  await assert.rejects(() => reviewOutput(hod, { output: first, decision: "accept", note: "" }), /unavailable/);
  await assert.rejects(() => reviewOutput(lead, { output: first, decision: "changes", note: " " }), /Say what needs to change/);
  await reviewOutput(lead, { output: first, decision: "changes", note: "Add the two field studies from 2024." });
  await assert.rejects(() => reviewOutput(lead, { output: first, decision: "accept", note: "" }), /not waiting/);

  const second = await submitOutput(teammate, { milestone, summary: "Fictional revised review with field studies" });
  await reviewOutput(lead, { output: second, decision: "accept", note: "" });
  await assert.rejects(() => submitOutput(student, { milestone, summary: "After acceptance" }), /accepted outcome/);
  [m] = (await projectWorkspace(student, project))!.milestones.filter(row => row.id === milestone);
  assert.deepEqual(m.outputs.map(o => [o.state, o.review_note, o.mine]), [["accepted", null, false], ["changes", "Add the two field studies from 2024.", true]]);
  assert.equal(await researchFile(student, "output", second), null, "no file was attached");

  const late = await submitOutput(student, { milestone: overdue, summary: "Fictional readings, three days late" });
  const [o] = (await projectWorkspace(lead, project))!.milestones.find(row => row.id === overdue)!.outputs;
  assert.equal(o.id, late);
  assert.equal(o.late, true);

  assert.deepEqual(await actions(first), ["research.output_submitted", "research.output_changes_requested"]);
  assert.deepEqual(await actions(second), ["research.output_submitted", "research.output_accepted"]);
});

test("CR-036: experiment records keep every revision, refuse stale edits and close when the supervisor locks one", async () => {
  const fields = { method: "Fictional method: bury sensor at 10 cm", materials: "Fictional sensor, 2 m cable", observations: "Fictional reading 31%", evidence: "Fictional photo log" };
  await assert.rejects(() => startExperiment(outsider, { project, title: "Outside", ...fields }), /unavailable/);
  await assert.rejects(() => startExperiment(hod, { project, title: "Head", ...fields }), /unavailable/);
  await assert.rejects(() => startExperiment(tenant, { project, title: "Tenant", ...fields }), /unavailable/);
  await assert.rejects(() => startExperiment(lead, { project: other, title: "Not approved", ...fields }), /unavailable/);
  await assert.rejects(() => startExperiment(student, { project, title: "Missing method", ...fields, method: "" }), { name: "ZodError" });

  const experiment = await startExperiment(student, { project, title: "Fictional moisture trial " + tag, ...fields });
  await assert.rejects(() => reviseExperiment(student, { experiment, expected: 1, ...fields }), { name: "ZodError" }, "a revision needs a change note");
  assert.equal(await reviseExperiment(lead, { experiment, expected: 1, ...fields, observations: "Fictional reading 29% after rain", note: "Rain on day two" }), 2);
  await assert.rejects(() => reviseExperiment(teammate, { experiment, expected: 1, ...fields, note: "Stale edit" }), /newer revision/);
  assert.equal(await reviseExperiment(teammate, { experiment, expected: 2, ...fields, evidence: "Fictional photo log and CSV", note: "Added data file" }), 3);
  await assert.rejects(() => reviseExperiment(outsider, { experiment, expected: 3, ...fields, note: "Outside" }), /unavailable/);

  const [record] = (await projectWorkspace(hod, project))!.experiments;
  assert.equal(record.current_revision, 3);
  assert.deepEqual(record.revisions.map(r => [r.revision, r.change_note]), [[3, "Added data file"], [2, "Rain on day two"], [1, null]]);
  assert.equal(record.revisions[2].observations, "Fictional reading 31%", "the first revision is never overwritten");
  assert.equal(record.revisions[1].author, "Riya Rao");

  await assert.rejects(() => lockExperiment(student, { experiment, expected: 3 }), /unavailable/);
  await assert.rejects(() => lockExperiment(hod, { experiment, expected: 3 }), /unavailable/);
  await assert.rejects(() => lockExperiment(lead, { experiment, expected: 2 }), /newer revision/);
  await lockExperiment(lead, { experiment, expected: 3 });
  await assert.rejects(() => lockExperiment(lead, { experiment, expected: 3 }), /already locked/);
  await assert.rejects(() => reviseExperiment(student, { experiment, expected: 3, ...fields, note: "After lock" }), /locked this experiment/);
  const locked = (await projectWorkspace(student, project))!.experiments[0];
  assert.deepEqual([locked.locked, locked.locked_by, locked.revisions.length], [true, "Riya Rao", 3]);
  const { rows } = await owner.query("SELECT count(*)::int AS n FROM research_experiment_revision WHERE institution_id=$1 AND experiment_id=$2", [f.institution, experiment]);
  assert.equal(rows[0].n, 3);
  assert.deepEqual(await actions(experiment), ["research.experiment_started", "research.experiment_revised", "research.experiment_revised", "research.experiment_locked"]);
});

test("CR-037: a verified contribution appears in the portfolio under profile visibility and leaves it when consent is withdrawn", async () => {
  const entry = { project, title: "Fictional calibration script " + tag, description: "Fictional: wrote the sensor calibration routine." };
  await assert.rejects(() => submitContribution(teammate, entry), { name: "ZodError" }, "consent is required");
  await assert.rejects(() => submitContribution(teammate, { ...entry, consent: "yes" }), { name: "ZodError" });
  await assert.rejects(() => submitContribution(outsider, { ...entry, consent: "on" }), /unavailable/);
  await assert.rejects(() => submitContribution(lead, { ...entry, consent: "on" }), /unavailable/);
  await assert.rejects(() => submitContribution(teammate, { ...entry, project: other, consent: "on" }), /unavailable/);

  const id = await submitContribution(teammate, { ...entry, consent: "on" }, text("fictional script"));
  assert.deepEqual(await verifiedContributions(teammate), [], "nothing shows before verification");
  const mine = (await projectWorkspace(teammate, project))!.contributions;
  assert.deepEqual(mine.map(c => [c.title, c.state, c.reviewer, c.mine]), [[entry.title, "submitted", "Riya Rao", true]]);
  assert.deepEqual((await projectWorkspace(student, project))!.contributions, [], "a teammate cannot read another member's contribution");
  assert.deepEqual((await projectWorkspace(hod, project))!.contributions, []);
  assert.equal(await researchFile(student, "contribution", id), null);
  assert.equal((await researchFile(lead, "contribution", id))?.bytes.toString(), "fictional script");

  await assert.rejects(() => reviewContribution(peer, { contribution: id, decision: "verify", note: "" }), /not waiting/);
  await assert.rejects(() => reviewContribution(student, { contribution: id, decision: "verify", note: "" }), /unavailable/);
  await assert.rejects(() => reviewContribution(lead, { contribution: id, decision: "decline", note: "" }), /reason for declining/);
  await reviewContribution(lead, { contribution: id, decision: "verify", note: "Matches the repository history." });
  await assert.rejects(() => reviewContribution(lead, { contribution: id, decision: "decline", note: "Again" }), /not waiting/);

  const [shown] = await verifiedContributions(teammate);
  assert.equal(shown.title, "Research contribution: " + entry.title);
  assert.match(shown.detail, /^Verified by Riya Rao · \d{2} [A-Z][a-z]{2} \d{4}$/);
  plain(shown.detail);
  assert.ok((await portfolio(teammate, mate))!.some(e => e.source_id === id));
  assert.match((await resumeDraft(teammate))!, new RegExp(entry.title));

  // Readers follow the profile's visibility (the teacher shares a course with the student; so does the classmate).
  await saveProfile(teammate, { bio: "", interests: "Fictional sensors", visibility: "teachers" });
  assert.ok((await portfolio(lead, mate))!.some(e => e.source_id === id));
  assert.equal(await portfolio(student, mate), null);
  await saveProfile(teammate, { bio: "", interests: "Fictional sensors", visibility: "classmates" });
  assert.ok((await portfolio(student, mate))!.some(e => e.source_id === id));
  assert.equal(await portfolio(tenant, mate), null);

  // A declined contribution never reaches the portfolio; a pending one can be withdrawn before review.
  const declined = await submitContribution(teammate, { ...entry, title: "Fictional extra claim", consent: "on" });
  await reviewContribution(lead, { contribution: declined, decision: "decline", note: "This part was done by the supervisor." });
  const pending = await submitContribution(teammate, { ...entry, title: "Fictional pending claim", consent: "on" });
  await assert.rejects(() => withdrawContribution(student, { contribution: pending }), /not yours/);
  await withdrawContribution(teammate, { contribution: pending });
  await assert.rejects(() => reviewContribution(lead, { contribution: pending, decision: "verify", note: "" }), /not waiting/);
  assert.deepEqual((await verifiedContributions(teammate)).map(e => e.source_id), [id]);

  // Withdrawal removes the verified one from every reader at once, and hides its content from the reviewer.
  await withdrawContribution(teammate, { contribution: id });
  await assert.rejects(() => withdrawContribution(teammate, { contribution: id }), /already withdrawn/);
  assert.deepEqual(await verifiedContributions(teammate), []);
  assert.ok(!(await portfolio(student, mate))!.some(e => e.source_id === id));
  assert.ok(!(await portfolio(lead, mate))!.some(e => e.source_id === id));
  assert.doesNotMatch((await resumeDraft(teammate))!, new RegExp(entry.title));
  const tracked = (await projectWorkspace(lead, project))!.contributions;
  assert.deepEqual(tracked.map(c => [c.title, c.state, c.withdrawn, c.description, c.file_name]).sort(), [
    ["Fictional extra claim", "declined", false, entry.description, null],
    ["Fictional pending claim", "submitted", true, null, null],
    [entry.title, "verified", true, null, null],
  ].sort());
  assert.equal(await researchFile(lead, "contribution", id), null);
  assert.equal(await researchFile(teammate, "contribution", id), null);
  assert.deepEqual(await actions(id), ["research.contribution_submitted", "research.contribution_verified", "research.contribution_withdrawn"]);
  assert.deepEqual(await actions(declined), ["research.contribution_submitted", "research.contribution_declined"]);
});

test("a student who leaves the team loses the workspace at once", async () => {
  await owner.query("UPDATE research_team_member SET ended_at=clock_timestamp() WHERE institution_id=$1 AND project_id=$2 AND student_id=$3", [...key, mate]);
  assert.equal(await projectWorkspace(teammate, project), null);
  await assert.rejects(() => submitOutput(teammate, { milestone: overdue, summary: "After leaving" }), /unavailable/);
  await assert.rejects(() => startExperiment(teammate, { project, title: "After leaving", method: "m", materials: "m", observations: "o", evidence: "e" }), /unavailable/);
  await assert.rejects(() => submitContribution(teammate, { project, title: "After leaving", description: "d", consent: "on" }), /unavailable/);
  assert.equal((await projectWorkspace(student, project))?.relation, "member");
  // A completed project stays readable but takes no new work.
  await owner.query("UPDATE research_project SET state='completed' WHERE institution_id=$1 AND id=$2", key);
  assert.equal((await projectWorkspace(student, project))?.state, "completed");
  await assert.rejects(() => startExperiment(student, { project, title: "After completion", method: "m", materials: "m", observations: "o", evidence: "e" }), /unavailable/);
});
