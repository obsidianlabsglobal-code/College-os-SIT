// covers: AGHD-001, AGHD-002, AGHD-003, AGHD-004, AGHD-005, AGHD-006, AGHD-007, AGHD-008, AGHD-009
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db } from "../lib/db";
import { agentRun, catalogFor, decideAgentRun, runAgent } from "../lib/aura/catalog/runtime";
import { departmentAgents } from "../lib/aura/catalog/department";
import type { AgentPreview } from "../lib/aura/catalog/types";
import { fixtures as f } from "../scripts/fixtures";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional records only. Each test inserts what it needs through the owner pool and removes it in `finally`.
after(async () => { await Promise.all([owner.end(), db.end()]); });

const i = f.institution;
const tag = randomUUID().slice(0, 8);
const people = async () => {
  const [hod, faculty, replacement, student, principal, tenant] = await Promise.all([actor("hod", "hod"), actor("faculty", "faculty"), actor("replacement", "faculty"),
    actor("student", "student"), actor("principal", "principal"), actor("tenant", "student", f.otherInstitution)]);
  await clearRuns([hod, faculty, replacement, student, principal, tenant]);
  return { hod, faculty, replacement, student, principal, tenant, otherTenantHod: { ...hod, institution: f.otherInstitution } };
};
const section = (preview: AgentPreview | null | undefined, heading: string) => {
  const found = preview?.sections.find(item => item.heading === heading);
  assert.ok(found, `missing section ${heading}`);
  return found;
};
const titles = (preview: AgentPreview | null | undefined, heading: string) => section(preview, heading).items.map(item => item.title);
const wellFormed = (preview: AgentPreview | null | undefined) => {
  assert.ok(preview);
  for (const part of preview.sections) for (const item of part.items) {
    assert.ok(item.source, `${part.heading} item has a source`);
    assert.ok(!item.href || (item.href.startsWith("/") && !item.href.includes("institution=")), `${item.href} is an in-app path without the workspace query`);
  }
};
async function answered(scope: Awaited<ReturnType<typeof people>>["hod"], key: string, input: Record<string, unknown> = {}) {
  const id = await runAgent(scope, key, input);
  const run = await agentRun(scope, id);
  assert.equal(run?.state, "answered");
  assert.equal(run?.model_calls, 0);
  wellFormed(run?.preview);
  return run!;
}
async function session(room: string, offering: string, faculty: string, state: "draft" | "published" | "conducted", from: string, to: string) {
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,gen_random_uuid(),o.id,o.section_id,$3,$4,tstzrange(now()+$5::interval,now()+$6::interval),$7,$3,CASE WHEN $7='draft' THEN NULL ELSE now() END
    FROM offering o WHERE o.institution_id=$1 AND o.id=$2 RETURNING id`, [i, offering, faculty, room, from, to, state]);
  return row.id;
}
const room = async (name: string, capacity: number | null = null) => {
  const id = randomUUID();
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional block',$4)", [i, id, name, capacity]);
  return id;
};

test("department agents are registry entries for heads of department only, and refuse other roles and workspaces", async () => {
  const { hod, faculty, student, principal, otherTenantHod } = await people();
  assert.deepEqual(departmentAgents.map(agent => agent.id), ["AGHD-001", "AGHD-002", "AGHD-003", "AGHD-004", "AGHD-005", "AGHD-006", "AGHD-007", "AGHD-008", "AGHD-009"]);
  for (const agent of departmentAgents) {
    assert.deepEqual(agent.roles, ["hod"]);
    assert.equal(agent.area, "department");
    assert.equal(agent.mode, "deterministic");
    assert.ok(catalogFor("hod").includes(agent));
    for (const other of [faculty, student, principal]) {
      assert.ok(!catalogFor(other.role).includes(agent));
      await assert.rejects(() => runAgent(other, agent.key, {}), /unavailable/, `${agent.id} refuses ${other.role}`);
    }
    await assert.rejects(() => runAgent(otherTenantHod, agent.key, {}), /unavailable/, `${agent.id} refuses another institution`);
  }
  await assert.rejects(() => runAgent(hod, "department-briefing", { show: "all", role: "admin" }), "unknown fields are rejected");
});

test("department briefing summarizes the HOD's department and lists what needs attention", async () => {
  const { hod, faculty, student } = await people();
  const ids = { exception: randomUUID(), mine: randomUUID(), other: randomUUID() };
  try {
    const before = await answered(hod, "department-briefing");
    const decisionsBefore = section(before.preview, "Waiting for your decision").items.filter(item => item.href?.startsWith("/attendance-exceptions#exception-")).length;
    await owner.query(`INSERT INTO attendance_exception (institution_id,id,student_id,starts_on,ends_on,kind,reason) VALUES ($1,$2,$3,current_date,current_date+1,'medical','Fictional fever')`,
      [i, ids.exception, student.account]);
    await owner.query(`INSERT INTO case_record (institution_id,id,kind,subject_id,department_id,opened_by,title,body) VALUES
      ($1,$2,'support',$4,$5,$7,$8,'Fictional'),($1,$3,'support',$4,$6,$7,$9,'Fictional')`,
    [i, ids.mine, ids.other, student.account, f.department, f.otherDepartment, hod.account, `Briefing support ${tag}`, `Mechanical support ${tag}`]);
    const id = await runAgent(hod, "department-briefing", { show: "all" });
    const run = await agentRun(hod, id);
    assert.equal(run?.state, "answered");
    assert.deepEqual(run?.tools, ["department_activity", "faculty_workload", "section_attendance", "attendance_policy_check", "attendance_exceptions",
      "support_cases", "department_requests", "course_plans"]);
    wellFormed(run?.preview);
    assert.ok(titles(run?.preview, "Department totals").includes("Electronics and Communication Engineering"));
    assert.ok(!titles(run?.preview, "Department totals").includes("Mechanical Engineering"));
    assert.equal(section(run?.preview, "Waiting for your decision").items.filter(item => item.href?.startsWith("/attendance-exceptions#exception-")).length, decisionsBefore + 1);
    assert.ok(section(run?.preview, "Waiting for your decision").items.some(item => item.href === `/attendance-exceptions#exception-${ids.exception}`), "the exception links to its own record");
    assert.ok(titles(run?.preview, "Cases without an owner").includes(`Briefing support ${tag}`));
    assert.ok(!JSON.stringify(run?.preview).includes(`Mechanical support ${tag}`), "another department's case is not shown");
    assert.match(run!.preview!.summary, /need/);
    const focused = await answered(hod, "department-briefing", { show: "attention" });
    assert.ok(!focused.preview!.sections.some(part => part.heading === "Department totals"));
    assert.equal(await agentRun(faculty, id), null, "another member cannot open the HOD's run");
  } finally {
    await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.mine, ids.other]]);
    await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND id=$2", [i, ids.exception]);
  }
});

test("workload planning proposes a balanced allocation that is sent to the office only on confirmation", async () => {
  const { hod, replacement } = await people();
  const sections = { mine: randomUUID(), mech: randomUUID() }, offerings = { mine: randomUUID(), mech: randomUUID() };
  const label = `Introduction to Programming · Agent section ${tag} · Term 1`;
  const proposals = async () => Number((await owner.query("SELECT count(*) FROM allocation_proposal WHERE institution_id=$1 AND offering_id=$2", [i, offerings.mine])).rows[0].count);
  try {
    await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3),($1,$4,$5)", [i, sections.mine, `Agent section ${tag}`, sections.mech, `Agent mech ${tag}`]);
    await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$7),($1,$5,$6,$8,$7)",
      [i, offerings.mine, f.course, sections.mine, offerings.mech, f.otherDepartment, f.term, sections.mech]);
    const plan = await answered(hod, "workload-planning");
    assert.deepEqual((await agentRun(hod, plan.id))?.tools, ["faculty_workload", "allocation_options", "allocation_proposals", "section_rosters"]);
    assert.ok(titles(plan.preview, "Current teaching load").includes("Riya Rao"));
    assert.ok(titles(plan.preview, "Balanced proposal for offerings without a teacher").includes(label));
    assert.ok(!JSON.stringify(plan.preview).includes(`Agent mech ${tag}`), "another department's offering is not planned");
    assert.match(titles(plan.preview, "How the load is measured")[0], /Offerings/);
    await assert.rejects(() => runAgent(hod, "workload-planning", { offering: offerings.mech }), /offering in your department/);

    const id = await runAgent(hod, "workload-planning", { offering: offerings.mine, faculty: replacement.account });
    const run = await agentRun(hod, id);
    assert.equal(run?.state, "awaiting_confirmation");
    assert.equal(run?.draft?.fields.offering, label);
    assert.equal(run?.draft?.fields.teacher, "Rohan Roy");
    assert.equal(await proposals(), 0, "nothing is sent before confirmation");
    await assert.rejects(() => decideAgentRun(replacement, id, "confirmed"), /unavailable/);
    await assert.rejects(() => decideAgentRun(hod, id, "confirmed", { teacher: "Nobody Fictional" }), /exact name/);
    assert.equal((await agentRun(hod, id))?.state, "awaiting_confirmation", "a failed save leaves the draft waiting");
    const saved = await decideAgentRun(hod, id, "confirmed", { reason: "Fictional balanced load" });
    assert.equal(await proposals(), 1, "confirmation sends exactly one proposal");
    const { rows: [row] } = await owner.query("SELECT faculty_id,proposed_by,state,reason FROM allocation_proposal WHERE id=$1", [saved!.entity]);
    assert.deepEqual(row, { faculty_id: replacement.account, proposed_by: hod.account, state: "proposed", reason: "Fictional balanced load" });
    const { rows: [roster] } = await owner.query("SELECT count(*)::int AS n FROM roster WHERE institution_id=$1 AND offering_id=$2", [i, offerings.mine]);
    assert.equal(roster.n, 0, "the roster changes only after the office approves");

    const again = await runAgent(hod, "workload-planning", { offering: offerings.mine });
    assert.ok(titles((await agentRun(hod, again))?.preview, "Proposals waiting for the office").includes(label));
    assert.equal(await decideAgentRun(hod, again, "cancelled"), null);
    assert.equal(await proposals(), 1, "a discarded draft sends nothing");
  } finally {
    await owner.query("DELETE FROM allocation_proposal WHERE institution_id=$1 AND offering_id=ANY($2)", [i, Object.values(offerings)]);
    await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=ANY($2)", [i, Object.values(offerings)]);
    await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=ANY($2)", [i, Object.values(sections)]);
  }
});

test("timetable optimization compares the office's draft weeks and names each clash without changing anything", async () => {
  const { hod, faculty, replacement } = await people();
  const sessions: string[] = [];
  const name = `Agent room ${tag}`;
  let id = "";
  try {
    id = await room(name, 40);
    sessions.push(await session(id, f.offering, faculty.account, "published", "9 days 3 hours", "9 days 4 hours"));
    sessions.push(await session(id, f.offering, faculty.account, "draft", "9 days 3 hours", "9 days 4 hours"));
    sessions.push(await session(id, f.offering, faculty.account, "draft", "17 days 2 hours", "17 days 4 hours"));
    sessions.push(await session(id, f.otherDepartmentOffering, replacement.account, "draft", "17 days 2 hours", "17 days 3 hours"));
    const run = await answered(hod, "timetable-optimization", { days: "28" });
    assert.deepEqual((await agentRun(hod, run.id))?.tools, ["draft_timetable", "draft_alternatives", "draft_week_plan"]);
    const clash = section(run.preview, "Clashes to resolve before publication").items.find(item => item.detail.includes(name));
    assert.ok(clash, "the clashing draft is listed");
    assert.match(clash.detail, /a published class in the room/);
    assert.match(clash.detail, /the teacher's published class/);
    const use = section(run.preview, "Room use in the drafts").items.find(item => item.title === name);
    assert.equal(use?.detail, "2 draft classes · 3 h · 1 clash");
    assert.ok(section(run.preview, "Draft timetable by week").items.length >= 2);
    assert.ok(!JSON.stringify(run.preview).includes("Engineering Mechanics"), "another department's drafts are not shown");
    const { rows } = await owner.query("SELECT state FROM class_session WHERE institution_id=$1 AND id=ANY($2) ORDER BY state", [i, sessions]);
    assert.deepEqual(rows.map(row => row.state), ["draft", "draft", "draft", "published"], "nothing is published or changed");
    const short = await answered(hod, "timetable-optimization", { days: "14" });
    assert.equal(section(short.preview, "Room use in the drafts").items.find(item => item.title === name)?.detail, "1 draft class · 1 h · 1 clash");
  } finally {
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2)", [i, sessions]);
    if (id) await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, id]);
  }
});

test("academic quality groups verified outcome evidence, results and improvement actions", async () => {
  const { hod, student } = await people();
  const ids = { po: randomUUID(), co: randomUUID(), proposed: randomUUID(), mech: randomUUID(), assignment: randomUUID(), action: randomUUID() };
  const cleanup = async () => {
    await owner.query("DELETE FROM assessment_outcome WHERE institution_id=$1 AND assignment_id=$2", [i, ids.assignment]);
    await owner.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=$2)", [i, ids.assignment]);
    await owner.query("DELETE FROM submission WHERE institution_id=$1 AND assignment_id=$2", [i, ids.assignment]);
    await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2", [i, ids.assignment]);
    await owner.query("DELETE FROM outcome_mapping WHERE institution_id=$1 AND course_outcome_id IN (SELECT id FROM course_outcome WHERE institution_id=$1 AND code IN ('CO87','CO88'))", [i]);
    await owner.query("DELETE FROM course_outcome WHERE institution_id=$1 AND code IN ('CO87','CO88')", [i]);
    await owner.query("DELETE FROM programme_outcome WHERE institution_id=$1 AND code='PO87'", [i]);
    await owner.query("DELETE FROM improvement_action WHERE institution_id=$1 AND id=$2", [i, ids.action]);
  };
  try {
    await cleanup();
    await owner.query("INSERT INTO programme_outcome (institution_id,id,code,statement,created_by) VALUES ($1,$2,'PO87','Fictional programme outcome',$3)", [i, ids.po, hod.account]);
    await owner.query(`INSERT INTO course_outcome (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason) VALUES
      ($1,$2,$5,'CO87',$7,'approved',$8,$8,'Fictional approval'),($1,$3,$5,'CO88','Fictional proposed outcome','proposed',$8,NULL,NULL),
      ($1,$4,$6,'CO87',$9,'approved',$8,$8,'Fictional approval')`, [i, ids.co, ids.proposed, ids.mech, f.course, f.otherDepartment, `Quality outcome ${tag}`, hod.account, `Mechanical outcome ${tag}`]);
    await owner.query("INSERT INTO outcome_mapping (institution_id,course_outcome_id,programme_outcome_id,level) VALUES ($1,$2,$3,3)", [i, ids.co, ids.po]);
    await owner.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
      VALUES ($1,$2,$3,$4,'Fictional',now()-interval '2 days',10,now()-interval '5 days')`, [i, ids.assignment, f.offering, `Quality check ${tag}`]);
    await owner.query("INSERT INTO assessment_outcome (institution_id,assignment_id,course_outcome_id,tagged_by) VALUES ($1,$2,$3,$4)", [i, ids.assignment, ids.co, hod.account]);
    const { rows: [sub] } = await owner.query(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
      VALUES ($1,$2,$3,'Fictional',now()-interval '3 days',gen_random_uuid()) RETURNING id`, [i, ids.assignment, student.account]);
    await owner.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,8,'Fictional',now())", [i, sub.id]);
    await owner.query(`INSERT INTO improvement_action (institution_id,id,department_id,title,measure,owner_id,due_on,created_by) VALUES ($1,$2,$3,$4,'Fictional measure',$5,current_date+10,$5)`,
      [i, ids.action, f.department, `Quality action ${tag}`, hod.account]);
    const id = await runAgent(hod, "academic-quality", { offering: f.offering });
    const run = await agentRun(hod, id);
    assert.equal(run?.state, "answered");
    assert.deepEqual(run?.tools, ["course_outcomes", "outcome_offerings", "department_results", "improvement_actions", "offering_attainment", "programme_attainment"]);
    wellFormed(run?.preview);
    const outcome = section(run?.preview, "Curriculum: approved course outcomes and mapping").items.find(item => item.title === "Introduction to Programming · CO87");
    assert.match(outcome!.detail, new RegExp(`Quality outcome ${tag} · maps to PO87 \\(level 3\\)`));
    const attained = section(run?.preview, "Teaching and evaluation: outcome attainment").items.find(item => item.title === "Introduction to Programming · Section A · CO87");
    assert.equal(attained?.detail, "Level 3 · 1 of 1 assessed students (100%) reached 60% of the available marks.");
    assert.deepEqual(section(run?.preview, "Programme outcome levels for this offering").items.find(item => item.title === "PO87")?.detail, "Level 3, the mapping-weighted mean of its course outcome levels.");
    assert.ok(titles(run?.preview, "Quality improvement: department actions").includes(`Quality action ${tag}`));
    assert.ok(titles(run?.preview, "Not yet verified").includes("Introduction to Programming · CO88"));
    assert.ok(titles(run?.preview, "Results: published evaluation").includes("Electronics and Communication Engineering"));
    assert.ok(!JSON.stringify(run?.preview).includes(`Mechanical outcome ${tag}`), "another department's outcomes are not shown");
    assert.ok(!JSON.stringify(run?.preview).includes("Asha Sen"), "no student names appear in the evidence");
    await assert.rejects(() => runAgent(hod, "academic-quality", { offering: f.otherDepartmentOffering }), /course in your department/);
    const broad = await answered(hod, "academic-quality");
    assert.ok(!broad.preview!.sections.some(part => part.heading === "Programme outcome levels for this offering"));
  } finally {
    await cleanup();
  }
});

test("department workflow lists approvals oldest first and flags bottlenecks", async () => {
  const { hod, faculty, student } = await people();
  const ids = { exception: randomUUID(), record: randomUUID(), mine: randomUUID(), other: randomUUID(), correction: randomUUID() };
  let roomId = "", sessionId = "";
  try {
    await owner.query(`INSERT INTO attendance_exception (institution_id,id,student_id,starts_on,ends_on,kind,reason,created_at)
      VALUES ($1,$2,$3,current_date-12,current_date-11,'official_duty','Fictional sports meet',now()-interval '10 days')`, [i, ids.exception, student.account]);
    await owner.query(`INSERT INTO development_record (institution_id,id,faculty_id,department_id,title,completed_on,hours,evidence,created_at)
      VALUES ($1,$2,$3,$4,$5,current_date-4,6,'Fictional certificate',now()-interval '3 days')`, [i, ids.record, faculty.account, f.department, `Workflow course ${tag}`]);
    await owner.query(`INSERT INTO case_record (institution_id,id,kind,subject_id,department_id,opened_by,title,body,created_at) VALUES
      ($1,$2,'support',$4,$5,$7,$8,'Fictional',now()-interval '1 day'),($1,$3,'support',$4,$6,$7,$9,'Fictional',now()-interval '20 days')`,
    [i, ids.mine, ids.other, student.account, f.department, f.otherDepartment, hod.account, `Workflow support ${tag}`, `Mechanical workflow ${tag}`]);
    roomId = await room(`Workflow room ${tag}`);
    sessionId = await session(roomId, f.offering, faculty.account, "conducted", "-2 days -37 minutes", "-2 days -7 minutes");
    await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, sessionId, faculty.account]);
    await owner.query("INSERT INTO class_attendance_mark VALUES ($1,$2,1,$3,'absent')", [i, sessionId, student.account]);
    await owner.query(`INSERT INTO attendance_correction (institution_id,id,session_id,student_id,challenged_revision,reason,created_at)
      VALUES ($1,$2,$3,$4,1,'Fictional: I was present',now()-interval '5 days')`, [i, ids.correction, sessionId, student.account]);
    const id = await runAgent(hod, "department-workflow", {});
    const run = await agentRun(hod, id);
    assert.equal(run?.state, "answered");
    assert.deepEqual(run?.tools, ["attendance_exceptions", "course_outcome_proposals", "research_proposals", "development_records", "course_plans",
      "allocation_proposals", "support_cases", "department_requests", "attendance_corrections", "student_signups"]);
    wellFormed(run?.preview);
    const mine = section(run?.preview, "Waiting for you, oldest first").items;
    const at = (match: (detail: string, title: string) => boolean) => mine.findIndex(item => match(item.detail, item.title));
    const exception = at(detail => detail.startsWith("Attendance exceptions") && detail.includes("waiting 10 days"));
    const record = at((_, title) => title === `Workflow course ${tag}`);
    const support = at((_, title) => title === `Workflow support ${tag}`);
    assert.ok(exception >= 0 && record > exception && support > record, "oldest first");
    assert.match(mine[record].detail, /Riya Rao · 6 h/);
    const others = section(run?.preview, "Waiting with the office or teachers").items;
    const corrections = others.find(item => /^Introduction to Programming · Section A: \d+ correction requests?$/.test(item.title));
    assert.match(corrections!.detail, /Decided by Riya Rao/);
    assert.ok(titles(run?.preview, "Bottlenecks").includes("Attendance exceptions"));
    assert.ok(!JSON.stringify(run?.preview).includes(`Mechanical workflow ${tag}`), "another department's case is not shown");
    assert.ok(!JSON.stringify(run?.preview).includes("Asha Sen"), "correction counts carry no student names");
  } finally {
    await owner.query("DELETE FROM attendance_correction WHERE institution_id=$1 AND id=$2", [i, ids.correction]);
    if (sessionId) {
      await owner.query("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id=$2", [i, sessionId]);
      await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=$2", [i, sessionId]);
      await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2", [i, sessionId]);
    }
    if (roomId) await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, roomId]);
    await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.mine, ids.other]]);
    await owner.query("DELETE FROM development_record WHERE institution_id=$1 AND id=$2", [i, ids.record]);
    await owner.query("DELETE FROM attendance_exception WHERE institution_id=$1 AND id=$2", [i, ids.exception]);
  }
});

test("research coordination summarizes approved department projects, overdue milestones and openings", async () => {
  const { hod, faculty } = await people();
  const ids = { approved: randomUUID(), proposed: randomUUID(), mech: randomUUID(), completed: randomUUID() };
  try {
    await owner.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary,state) VALUES
      ($1,$2,$6,$8,$9,'Fictional','approved'),($1,$3,$6,$8,$10,'Fictional','proposed'),($1,$4,$7,$8,$11,'Fictional','approved'),($1,$5,$6,$8,$12,'Fictional','completed')`,
    [i, ids.approved, ids.proposed, ids.mech, ids.completed, f.department, f.otherDepartment, faculty.account,
      `Signal lab ${tag}`, `Proposed antenna ${tag}`, `Mechanical rig ${tag}`, `Finished sensor ${tag}`]);
    await owner.query(`INSERT INTO research_milestone (institution_id,project_id,title,due_on,done_at,evidence) VALUES
      ($1,$2,$3,current_date-5,NULL,NULL),($1,$2,$4,current_date+20,NULL,NULL),($1,$2,$5,current_date-30,now(),'Fictional report')`,
    [i, ids.approved, `Overdue survey ${tag}`, `Prototype ${tag}`, `Literature review ${tag}`]);
    await owner.query(`INSERT INTO research_opening (institution_id,project_id,public_title,public_summary,deadline,revision,published_by)
      VALUES ($1,$2,'Fictional opening','Fictional',current_date+30,1,$3)`, [i, ids.approved, hod.account]);
    const run = await answered(hod, "research-coordination");
    assert.deepEqual((await agentRun(hod, run.id))?.tools, ["research_projects", "research_openings", "research_teams"]);
    const project = section(run.preview, "Approved projects").items.find(item => item.title === `Signal lab ${tag}`);
    assert.match(project!.detail, /lead Riya Rao · approved · 1 of 3 milestones done · next due .* · student opening closes /);
    assert.ok(titles(run.preview, "Overdue milestones").includes(`Overdue survey ${tag}`));
    assert.ok(!titles(run.preview, "Overdue milestones").includes(`Literature review ${tag}`));
    assert.ok(titles(run.preview, "Proposals waiting for your decision").includes(`Proposed antenna ${tag}`));
    assert.ok(!titles(run.preview, "Approved projects").includes(`Finished sensor ${tag}`));
    assert.ok(!JSON.stringify(run.preview).includes(`Mechanical rig ${tag}`), "another department's project is not shown");
    const all = await answered(hod, "research-coordination", { show: "all" });
    assert.ok(titles(all.preview, "Approved and completed projects").includes(`Finished sensor ${tag}`));
  } finally {
    await owner.query("DELETE FROM research_opening WHERE institution_id=$1 AND project_id=ANY($2)", [i, Object.values(ids)]);
    await owner.query("DELETE FROM research_milestone WHERE institution_id=$1 AND project_id=ANY($2)", [i, Object.values(ids)]);
    await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=ANY($2)", [i, Object.values(ids)]);
  }
});

test("resource planning compares the department's room demand with capacity and other use over a chosen window", async () => {
  const { hod, faculty, replacement } = await people();
  const sessions: string[] = [];
  const rooms: string[] = [];
  try {
    const lab = await room(`Agent lab ${tag}`, 40), mech = await room(`Agent mech room ${tag}`, 30);
    rooms.push(lab, mech);
    sessions.push(await session(lab, f.offering, faculty.account, "published", "2 days 1 hour", "2 days 3 hours"));
    sessions.push(await session(lab, f.offering, faculty.account, "draft", "3 days 1 hour", "3 days 2 hours"));
    sessions.push(await session(lab, f.otherDepartmentOffering, replacement.account, "published", "4 days 5 hours", "4 days 6 hours"));
    sessions.push(await session(mech, f.otherDepartmentOffering, replacement.account, "published", "5 days 5 hours", "5 days 6 hours"));
    sessions.push(await session(lab, f.offering, faculty.account, "published", "20 days 1 hour", "20 days 2 hours"));
    const run = await answered(hod, "resource-planning", { days: "7" });
    assert.deepEqual((await agentRun(hod, run.id))?.tools, ["room_demand"]);
    const row = section(run.preview, "Demand by room and lab").items.find(item => item.title === `Agent lab ${tag} · Fictional block`);
    assert.equal(row?.detail, "Room, 40 seats · your department 2 h scheduled and 1 h in drafts · others 1 h · 5% of 56 bookable hours");
    assert.ok(!JSON.stringify(run.preview).includes(`Agent mech room ${tag}`), "rooms only other departments use are not listed");
    assert.equal(titles(run.preview, "How demand is measured")[0], "56 bookable hours");
    const longer = await answered(hod, "resource-planning", { days: "30" });
    assert.match(section(longer.preview, "Demand by room and lab").items.find(item => item.title === `Agent lab ${tag} · Fictional block`)!.detail, /your department 3 h scheduled/);
    await assert.rejects(() => runAgent(hod, "resource-planning", { days: "365" }));
  } finally {
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2)", [i, sessions]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [i, rooms]);
  }
});

test("department communication drafts a notice that is saved unpublished only on confirmation", async () => {
  const { hod, faculty } = await people();
  const title = `Lab safety week ${tag}`;
  const count = async () => Number((await owner.query("SELECT count(*) FROM notice WHERE institution_id=$1 AND title LIKE $2", [i, `%${tag}%`])).rows[0].count);
  try {
    await assert.rejects(() => runAgent(hod, "department-communication", { title }), "the notice needs points");
    await assert.rejects(() => runAgent(hod, "department-communication", { title, points: "x", department: f.otherDepartment }), /department you head/);
    const id = await runAgent(hod, "department-communication", { title, points: "Wear closed shoes in the lab\n- Bring your college ID", action: "Read the lab rules before Monday" });
    const run = await agentRun(hod, id);
    assert.equal(run?.state, "awaiting_confirmation");
    assert.deepEqual(run?.tools, ["notice_audiences", "department_notices"]);
    wellFormed(run?.preview);
    assert.equal(run?.draft?.fields.department, "Electronics and Communication Engineering");
    assert.equal(run?.draft?.fields.body, "• Wear closed shoes in the lab\n• Bring your college ID\n\nWhat to do: Read the lab rules before Monday\n\nHead of Department, Electronics and Communication Engineering");
    assert.equal(await count(), 0, "nothing is saved before confirmation");
    await assert.rejects(() => decideAgentRun(faculty, id, "confirmed"), /unavailable/);
    await assert.rejects(() => decideAgentRun(hod, id, "confirmed", { department: "Mechanical Engineering" }), /own fields/);
    const saved = await decideAgentRun(hod, id, "confirmed", { title: `${title} (edited)` });
    assert.equal(saved?.href, "/notices");
    assert.equal(await count(), 1, "confirmation saves exactly one notice");
    const { rows: [notice] } = await owner.query("SELECT title,author_id,author_role,department_id,published_at FROM notice WHERE institution_id=$1 AND id=$2", [i, saved!.entity]);
    assert.deepEqual(notice, { title: `${title} (edited)`, author_id: hod.account, author_role: "hod", department_id: f.department, published_at: null });

    const second = await runAgent(hod, "department-communication", { title, points: "A second fictional point" });
    const again = await agentRun(hod, second);
    assert.ok(titles(again?.preview, "Similar notices").includes(`${title} (edited)`));
    assert.ok(titles(again?.preview, "Your unpublished drafts").includes(`${title} (edited)`));
    assert.equal(await decideAgentRun(hod, second, "cancelled"), null);
    assert.equal(await count(), 1, "a discarded draft saves nothing");
  } finally {
    await owner.query("DELETE FROM notice WHERE institution_id=$1 AND title LIKE $2", [i, `%${tag}%`]);
  }
});

test("department improvement tracks open, overdue and done actions by owner", async () => {
  const { hod, faculty, replacement, principal } = await people();
  const ids = { overdue: randomUUID(), open: randomUUID(), done: randomUUID(), institution: randomUUID(), mech: randomUUID() };
  try {
    await owner.query(`INSERT INTO improvement_action (institution_id,id,department_id,title,measure,owner_id,due_on,created_by,state,progress,closed_at) VALUES
      ($1,$2,$7,$10,'Fictional measure',$11,current_date-5,$12,'open',40,NULL),
      ($1,$3,$7,$14,'Fictional measure',$12,current_date+10,$12,'open',0,NULL),
      ($1,$4,$7,$15,'Fictional measure',$11,current_date+3,$12,'done',100,now()),
      ($1,$5,NULL,$16,'Fictional measure',$13,current_date+30,$13,'open',10,NULL),
      ($1,$6,$8,$17,'Fictional measure',$9,current_date-1,$9,'open',0,NULL)`,
    [i, ids.overdue, ids.open, ids.done, ids.institution, ids.mech, f.department, f.otherDepartment, replacement.account,
      `Lab audit ${tag}`, faculty.account, hod.account, principal.account, `Mentoring drive ${tag}`, `Feedback forms ${tag}`, `Institution plan ${tag}`, `Mechanical action ${tag}`]);
    await owner.query("INSERT INTO improvement_update (institution_id,action_id,author_id,progress,note) VALUES ($1,$2,$3,40,'Fictional halfway note')", [i, ids.overdue, faculty.account]);
    const run = await answered(hod, "department-improvement");
    assert.deepEqual((await agentRun(hod, run.id))?.tools, ["improvement_actions"]);
    const overdue = section(run.preview, "Overdue").items.find(item => item.title === `Lab audit ${tag}`);
    assert.match(overdue!.detail, /^Owner Riya Rao · due .* · 40% · last update .*: Fictional halfway note · measure: Fictional measure$/);
    assert.ok(titles(run.preview, "Open, by due date").includes(`Mentoring drive ${tag}`));
    assert.match(section(run.preview, "Done").items.find(item => item.title === `Feedback forms ${tag}`)!.detail, /closed by the due date/);
    assert.ok(titles(run.preview, "By owner").includes("Riya Rao"));
    assert.ok(!JSON.stringify(run.preview).includes(`Institution plan ${tag}`), "institution actions owned by others are left out by default");
    assert.ok(!JSON.stringify(run.preview).includes(`Mechanical action ${tag}`), "another department's actions are not shown");
    const everything = await answered(hod, "department-improvement", { include: "all" });
    assert.ok(titles(everything.preview, "Open, by due date").includes(`Institution plan ${tag}`));
    assert.ok(!JSON.stringify(everything.preview).includes(`Mechanical action ${tag}`));
  } finally {
    await owner.query("DELETE FROM improvement_update WHERE institution_id=$1 AND action_id=ANY($2)", [i, Object.values(ids)]);
    await owner.query("DELETE FROM improvement_action WHERE institution_id=$1 AND id=ANY($2)", [i, Object.values(ids)]);
  }
});
