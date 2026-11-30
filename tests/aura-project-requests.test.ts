// covers: AGST-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { agentRun, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { catalog } from "../lib/aura/catalog/index";
import { changeResearchTeam } from "../lib/research-teams";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional project, team and mentor listing only, removed in after().
const i = f.institution, tag = randomUUID().slice(0, 8), project = randomUUID();
let student: Scope, outsider: Scope, tenant: Scope, faculty: Scope;
const members = async () => Number((await owner.query("SELECT count(*) FROM research_team_member WHERE institution_id=$1 AND project_id=$2 AND ended_at IS NULL", [i, project])).rows[0].count);
const requests = async () => Number((await owner.query("SELECT count(*) FROM mentor_contact_request WHERE institution_id=$1 AND faculty_id=$2 AND student_id=$3", [i, faculty.account, student.account])).rows[0].count);

before(async () => {
  [student, outsider, tenant, faculty] = await Promise.all([actor("student", "student"), actor("outsider", "student"), actor("tenant", "student", f.otherInstitution), actor("faculty", "faculty")]);
  await clearRuns([student, outsider, tenant]);
  await owner.query("DELETE FROM mentor_contact_request WHERE institution_id=$1 AND faculty_id=$2 AND student_id=$3", [i, faculty.account, student.account]);
  await owner.query(`INSERT INTO research_project(institution_id,id,department_id,lead_id,title,summary,state) VALUES ($1,$2,$3,$4,'Fictional sensing project','Fictional summary','approved')`,
    [i, project, f.department, faculty.account]);
  await changeResearchTeam(faculty, { operation: "create", project, title: `Sensing team ${tag}`, capacity: 2 });
  await owner.query(`INSERT INTO mentor_listing (institution_id,faculty_id,expertise,state) VALUES ($1,$2,$3,'published')
    ON CONFLICT (institution_id,faculty_id) DO UPDATE SET expertise=EXCLUDED.expertise,state='published'`, [i, faculty.account, `Fictional sensing mentoring ${tag}`]);
});

after(async () => {
  const { rows } = await owner.query<{ id: string }>("SELECT id FROM mentor_contact_request WHERE institution_id=$1 AND faculty_id=$2 AND student_id=$3", [i, faculty.account, student.account]);
  const entities = [project, ...rows.map(row => row.id)];
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]))", [i, entities]);
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, entities]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, entities]);
  await owner.query("DELETE FROM mentor_contact_request WHERE institution_id=$1 AND faculty_id=$2 AND student_id=$3", [i, faculty.account, student.account]);
  await owner.query("DELETE FROM mentor_listing WHERE institution_id=$1 AND faculty_id=$2 AND expertise LIKE $3", [i, faculty.account, `%${tag}`]);
  await owner.query("DELETE FROM research_team_member WHERE institution_id=$1 AND project_id=$2", [i, project]);
  await owner.query("DELETE FROM research_team WHERE institution_id=$1 AND project_id=$2", [i, project]);
  await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=$2", [i, project]);
  await clearRuns([student, outsider, tenant]);
  await owner.end(); await db.end();
});

test("project discovery offers only open teams and published mentors, and joins a team only after confirmation", async () => {
  const agent = catalog.find(item => item.id === "AGST-011")!;
  const values = (await agent.options!(student)).approaches.map(option => option.value);
  assert.ok(values.includes(`team:${project}`) && values.includes(`mentor:${faculty.account}`));
  assert.deepEqual(await agent.options!(faculty), { approaches: [] });
  assert.ok(!(await agent.options!(tenant)).approaches.some(option => option.value === `team:${project}`), "another college's team is not offered");

  const id = await runAgent(student, "project-discovery", { approach: `team:${project}` });
  const run = await agentRun(student, id);
  assert.equal(run?.state, "awaiting_confirmation");
  assert.deepEqual(run?.draft?.fields, { approach: `team:${project}` });
  assert.equal(await members(), 0, "nothing is saved before confirmation");
  await assert.rejects(() => decideAgentRun(outsider, id, "confirmed"), /unavailable/);
  await assert.rejects(() => decideAgentRun(tenant, id, "confirmed"), /unavailable/);
  await assert.rejects(() => decideAgentRun(student, id, "confirmed", { approach: `mentor:${faculty.account}` }), /own fields/);
  assert.equal(await members(), 0);
  assert.deepEqual(await decideAgentRun(student, id, "confirmed"), { entity: project, href: "/careers", message: "You joined the research team." });
  assert.equal(await members(), 1);
  const { rows } = await owner.query("SELECT action,actor_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='research.team_join'", [i, project]);
  assert.deepEqual(rows, [{ action: "research.team_join", actor_id: student.account }]);

  const again = await agentRun(student, await runAgent(student, "project-discovery", { approach: `team:${project}` }));
  assert.equal(again?.state, "answered", "a team the student is in is no longer offered");
  assert.match(again!.preview!.summary, /not open to you/);
  const elsewhere = await agentRun(tenant, await runAgent(tenant, "project-discovery", { approach: `team:${project}` }));
  assert.equal(elsewhere?.draft, null);

  // A draft prepared while the team was open is refused by the domain service once the lead closes it.
  await clearRuns([outsider]);
  const late = await runAgent(outsider, "project-discovery", { approach: `team:${project}` });
  await changeResearchTeam(faculty, { operation: "close", project });
  await assert.rejects(() => decideAgentRun(outsider, late, "confirmed"), /unavailable/);
  assert.equal((await agentRun(outsider, late))?.state, "awaiting_confirmation");
  assert.equal(await members(), 1);
  await decideAgentRun(outsider, late, "cancelled");
});

test("a mentor request is sent through the mentoring service only after the student confirms the message", async () => {
  await clearRuns([student]);
  const id = await runAgent(student, "project-discovery", { interest: "sensors", approach: `mentor:${faculty.account}` });
  const run = await agentRun(student, id);
  assert.equal(run?.state, "awaiting_confirmation");
  assert.match(String(run?.draft?.fields.message), /guidance on sensors/);
  assert.equal(await requests(), 0, "nothing is sent before confirmation");
  await assert.rejects(() => decideAgentRun(student, id, "confirmed", { message: "" }), /Too small|least|String/i);
  assert.equal(await requests(), 0);
  const saved = await decideAgentRun(student, id, "confirmed", { message: "Fictional request: could you guide my sensor project?" });
  assert.equal(saved?.href, "/mentoring");
  const { rows: [request] } = await owner.query("SELECT id,message,state FROM mentor_contact_request WHERE institution_id=$1 AND faculty_id=$2 AND student_id=$3", [i, faculty.account, student.account]);
  assert.deepEqual([request.id, request.message, request.state], [saved!.entity, "Fictional request: could you guide my sensor project?", "pending"]);

  // A second request while one is pending is refused by the service, and the draft stays waiting.
  const second = await runAgent(student, "project-discovery", { approach: `mentor:${faculty.account}` });
  await assert.rejects(() => decideAgentRun(student, second, "confirmed"), /pending request/);
  assert.equal(await requests(), 1);
  await decideAgentRun(student, second, "cancelled");

  const cancelled = await runAgent(student, "project-discovery", { approach: `mentor:${faculty.account}` });
  assert.equal(await decideAgentRun(student, cancelled, "cancelled"), null);
  assert.equal(await requests(), 1);
  await assert.rejects(() => runAgent(student, "project-discovery", { approach: "mentor:bad id!" }));
  await assert.rejects(() => runAgent(faculty, "project-discovery", { approach: `team:${project}` }), /unavailable/);
});
