// covers: INV-007, INV-008, INV-009, INV-010, INV-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { agentRunSummary } from "../lib/aura/catalog/runtime";
import { eventPlanSummary } from "../lib/aura/tasks";
import { replayChains, simulate, validateChain } from "../lib/innovation/operations";
import { decideExperiment, measurement, runExperiment } from "../lib/innovation/runtime";
import { workflowDependencies, workflowFlow } from "../lib/reporting";
import { timetableSnapshot } from "../lib/timetable-planning";
import { fixtures } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, owner } from "./aura-catalog-support";

// Fictional records only. Workflow and AURA fixtures sit in March 2024 and the timetable fixture in March 2031, so
// leftover rows from other test files (created now) never fall inside the measured periods.
const ids = ["INV-007", "INV-008", "INV-009", "INV-010", "INV-015"];
const march = { from: "2024-03-01", to: "2024-03-31" };
const at = (text: string) => `${text}+05:30`;
const people: Record<string, Scope> = {};
const made = { requests: [] as string[], cases: [] as string[], rooms: [] as string[], sessions: [] as string[], corrections: [] as string[],
  runs: [] as string[], requestsAura: [] as string[], events: [] as string[], users: [] as string[] };
let automatedJobs = 0;
let room: Record<"alpha" | "beta" | "gamma", string>;
const unavailable = /unavailable/;

async function clearMeasurements() {
  await owner.query("DELETE FROM innovation_decision WHERE institution_id=$1 AND experiment=ANY($2)", [fixtures.institution, ids]);
  await owner.query(`DELETE FROM audit_event WHERE institution_id=$1 AND action IN ('innovation.measured','innovation.retain','innovation.revise','innovation.stop')
    AND entity_id IN (SELECT id FROM innovation_measurement WHERE institution_id=$1 AND experiment=ANY($2))`, [fixtures.institution, ids]);
  await owner.query("DELETE FROM innovation_measurement WHERE institution_id=$1 AND experiment=ANY($2)", [fixtures.institution, ids]);
}

before(async () => {
  for (const [alias, role] of [["student", "student"], ["outsider", "student"], ["faculty", "faculty"], ["replacement", "faculty"], ["hod", "hod"],
    ["admin", "admin"], ["principal", "principal"]] as const) people[alias] = await actor(alias, role);
  people.tenant = await actor("tenant", "student", fixtures.otherInstitution);
  await clearMeasurements();
  const { student, outsider, faculty, replacement, admin } = people;
  const request = async (who: Scope, created: string, assigned: string | null, closed: string | null, status: string) => {
    const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO service_request (institution_id,student_id,description,status,created_at,handled_by,
        assigned_to,assigned_at,outcome,closed_at) VALUES ($1,$2,'Fictional bonafide letter request',$3,$4,$5,$5,$6,$7,$8) RETURNING id`,
      [fixtures.institution, who.account, status, at(created), status === "submitted" ? null : admin.account, assigned && at(assigned),
        closed ? "Fictional outcome recorded" : null, closed && at(closed)]);
    made.requests.push(row.id);
    return row.id;
  };
  // Before the 11 March change: R1 (2 h to act, 10 h to close), R2 declined, R3 sent again within 14 days of R2's decline.
  const r1 = await request(outsider, "2024-03-04 10:00", "2024-03-04 12:00", "2024-03-04 20:00", "resolved");
  await request(student, "2024-03-05 10:00", "2024-03-05 14:00", "2024-03-05 16:00", "declined");
  await request(student, "2024-03-06 10:00", "2024-03-06 11:00", "2024-03-06 13:00", "resolved");
  // After the change: three quick requests and one still waiting for the office.
  await request(outsider, "2024-03-12 10:00", "2024-03-12 10:30", "2024-03-12 11:00", "resolved");
  await request(outsider, "2024-03-13 10:00", "2024-03-13 11:00", "2024-03-13 12:00", "resolved");
  await request(outsider, "2024-03-14 10:00", "2024-03-14 10:30", "2024-03-14 12:00", "resolved");
  await request(outsider, "2024-03-15 10:00", null, null, "submitted");
  // One automated routing step on R1: the audit event enqueues the request rules, which are then recorded as run.
  const { rows: [event] } = await owner.query<{ id: string }>(`INSERT INTO audit_event (institution_id,actor_id,entity_id,action,occurred_at)
    VALUES ($1,$2,$3,'service_request.submitted',$4) RETURNING id`, [fixtures.institution, outsider.account, r1, at("2024-03-04 10:00")]);
  made.events.push(event.id);
  automatedJobs = (await owner.query("UPDATE job SET status='succeeded',finished_at=clock_timestamp() WHERE institution_id=$1 AND event_id=$2",
    [fixtures.institution, event.id])).rowCount ?? 0;
  const kase = async (kind: string, opener: Scope, created: string, assignee: Scope | null, assigned: string | null, state: string, closed: string | null, reopened = 0) => {
    const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO case_record (institution_id,kind,subject_id,department_id,opened_by,title,body,state,
        assigned_to,assigned_at,outcome,created_at,closed_at,reopened) VALUES ($1,$2,$3,$4,$3,'Fictional case','Fictional details',$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [fixtures.institution, kind, opener.account, kind === "department" ? fixtures.department : null, state, assignee?.account ?? null, assigned && at(assigned),
        closed ? "Fictional outcome" : null, at(created), closed && at(closed), reopened]);
    made.cases.push(row.id);
  };
  await kase("letter", faculty, "2024-03-05 09:00", admin, "2024-03-05 13:00", "resolved", "2024-03-05 15:00");
  await kase("department", student, "2024-03-04 09:00", faculty, "2024-03-04 17:00", "declined", "2024-03-05 09:00");
  await kase("department", student, "2024-03-12 09:00", faculty, "2024-03-12 11:00", "in_progress", null);
  await kase("facility", student, "2024-03-06 09:00", admin, "2024-03-06 10:00", "resolved", "2024-03-07 09:00", 1);

  const roomRow = async (name: string, capacity: number) => (await owner.query<{ id: string }>(
    "INSERT INTO campus_resource (institution_id,name,kind,location,capacity) VALUES ($1,$2,'room','Fictional block',$3) RETURNING id",
    [fixtures.institution, name, capacity])).rows[0].id;
  room = { alpha: await roomRow("Fictional Room Alpha", 40), beta: await roomRow("Fictional Room Beta", 30), gamma: await roomRow("Fictional Room Gamma", 10) };
  made.rooms.push(...Object.values(room));
  const session = async (offering: string, section: string, teacher: Scope, where: string, start: string, end: string, state: string) => {
    const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,
        created_by,published_at) VALUES ($1,gen_random_uuid(),$2,$3,$4,$5,tstzrange($6,$7,'[)'),$8,$9,CASE WHEN $8='draft' THEN NULL ELSE clock_timestamp() END) RETURNING id`,
      [fixtures.institution, offering, section, teacher.account, where, at(start), at(end), state, admin.account]);
    made.sessions.push(row.id);
    return row.id;
  };
  // Attendance correction in March 2024: 5 hours from request to the teacher's decision.
  const held = await session(fixtures.offering, fixtures.section, faculty, room.gamma, "2024-03-04 09:00", "2024-03-04 10:00", "conducted");
  await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [fixtures.institution, held, faculty.account]);
  made.corrections.push((await owner.query<{ id: string }>(`INSERT INTO attendance_correction (institution_id,session_id,student_id,challenged_revision,reason,status,
      decided_by,decided_at,decision_reason,created_at) VALUES ($1,$2,$3,1,'Fictional: I was present','accepted',$4,$5,'Fictional: confirmed',$6) RETURNING id`,
    [fixtures.institution, held, student.account, faculty.account, at("2024-03-05 15:00"), at("2024-03-05 10:00")])).rows[0].id);
  // Timetable on Monday 3 March 2031: three published classes and three drafts, two of which publication would refuse.
  await session(fixtures.offering, fixtures.section, faculty, room.alpha, "2031-03-03 09:00", "2031-03-03 10:00", "published");
  await session(fixtures.otherOffering, fixtures.otherSection, replacement, room.beta, "2031-03-03 09:00", "2031-03-03 10:00", "published");
  await session(fixtures.offering, fixtures.section, faculty, room.alpha, "2031-03-03 16:00", "2031-03-03 17:00", "published");
  await session(fixtures.otherOffering, fixtures.otherSection, faculty, room.gamma, "2031-03-03 09:00", "2031-03-03 10:00", "draft");      // teacher and section clash
  await session(fixtures.offering, fixtures.section, replacement, room.beta, "2031-03-03 11:00", "2031-03-03 12:00", "draft");           // free
  await session(fixtures.otherOffering, fixtures.otherSection, replacement, room.alpha, "2031-03-03 09:30", "2031-03-03 10:30", "draft"); // section, teacher and room

  // AURA catalog runs in March 2024: one person's four drafts in a row (confirmed, cancelled, confirmed, expired) and a
  // read; another's expired then confirmed draft. One chat request was refused.
  const run = async (who: Scope, agent: string, created: string, state: string, tools: number, draft = true) => {
    const decided = state === "confirmed" || state === "cancelled";
    const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO aura_agent_run (institution_id,actor_id,actor_role,agent,agent_version,mode,state,input,preview,
        draft,tool_calls,entity_id,result_href,created_at,expires_at,decided_at)
      VALUES ($1,$2,$3,$4,1,'deterministic',$5,'{}','{}',$6,$7,$8,$9,$10,$10::timestamptz+interval '30 minutes',$11) RETURNING id`,
      [fixtures.institution, who.account, who.role, agent, state, draft ? { label: "Fictional draft", target: "Fictional", fields: {} } : null, tools,
        state === "confirmed" ? randomUUID() : null, state === "confirmed" ? "/requests" : null, at(created), decided ? at(created) : null]);
    for (let sequence = 1; sequence <= tools; sequence += 1)
      await owner.query("INSERT INTO aura_agent_tool_call (institution_id,run_id,sequence,tool,records,duration_ms) VALUES ($1,$2,$3,'fictional_reader',1,3)",
        [fixtures.institution, row.id, sequence]);
    made.runs.push(row.id);
  };
  await run(student, "AGST-004", "2024-03-04 10:00", "confirmed", 2);
  await run(student, "AGST-004", "2024-03-04 10:10", "cancelled", 1);
  await run(student, "AGST-004", "2024-03-04 10:20", "confirmed", 1);
  await run(student, "AGST-004", "2024-03-04 10:25", "awaiting_confirmation", 0);
  await run(student, "AGST-004", "2024-03-04 15:00", "answered", 1, false);
  await run(faculty, "AGFT-001", "2024-03-05 11:00", "awaiting_confirmation", 0);
  await run(faculty, "AGFT-001", "2024-03-05 11:05", "confirmed", 1);
  made.requestsAura.push((await owner.query<{ id: string }>(`INSERT INTO aura_request (institution_id,actor_id,actor_role,nonce,message,route,state,failure,created_at,finished_at)
    VALUES ($1,$2,'student',gen_random_uuid(),'Fictional unsupported ask','unsupported','failed','unsupported',$3,$3) RETURNING id`,
  [fixtures.institution, student.account, at("2024-03-06 10:00")])).rows[0].id);

  // A former office member whose membership has ended.
  const former = `inv-ops-former-${randomUUID()}`;
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,'Fictional former officer',$2,true)`, [former, `${former}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role,ended_at) VALUES ($1,$2,'admin',clock_timestamp())", [fixtures.institution, former]);
  made.users.push(former);
  people.former = { institution: fixtures.institution, account: former, role: "admin" };
});

after(async () => {
  try {
    await clearMeasurements();
    const tenant = fixtures.institution;
    await owner.query("DELETE FROM aura_request WHERE institution_id=$1 AND id=ANY($2)", [tenant, made.requestsAura]);
    await owner.query("DELETE FROM aura_agent_tool_call WHERE institution_id=$1 AND run_id=ANY($2)", [tenant, made.runs]);
    await owner.query("DELETE FROM aura_agent_run WHERE institution_id=$1 AND id=ANY($2)", [tenant, made.runs]);
    await owner.query("DELETE FROM attendance_correction WHERE institution_id=$1 AND id=ANY($2)", [tenant, made.corrections]);
    await owner.query("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id=ANY($2)", [tenant, made.sessions]);
    await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND id=ANY($2)", [tenant, made.sessions]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [tenant, made.rooms]);
    await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [tenant, made.cases]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND id=ANY($2)", [tenant, made.events]);
    await owner.query("DELETE FROM service_request WHERE institution_id=$1 AND id=ANY($2)", [tenant, made.requests]);
    await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [made.users]);
    await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [made.users]);
  } finally {
    await Promise.all([owner.end(), db.end()]);
  }
});

async function result(scope: Scope, key: string, input: Record<string, unknown>) {
  const id = await runExperiment(scope, key, input);
  const row = await measurement(scope, id);
  assert.ok(row, "measurement is readable by the person who ran it");
  return { id, ...row.result };
}
const compare = (r: { comparisons: { measure: string; baseline: { value: number | null }; prototype: { value: number | null } }[] }, measure: string) => {
  const found = r.comparisons.find(item => item.measure === measure);
  assert.ok(found, `comparison ${measure}`);
  return [found.baseline.value, found.prototype.value];
};
const guard = (r: { guardrails: { label: string; ok: boolean | null }[] }, label: string) => r.guardrails.find(item => item.label === label)?.ok;
function noPeople(value: unknown) {
  const text = JSON.stringify(value);
  for (const word of ["Asha Sen", "Neel Das", "Riya Rao", "Rohan Roy", "Mira Bose", "Dev Iyer", "Leela Varma", "example.invalid", "Fictional bonafide", "Fictional details",
    "Fictional: I was present", "Fictional unsupported ask", ...Object.values(people).map(person => person.account)]) assert.ok(!text.includes(word), `result leaks ${word}`);
}

test("INV-007 maps every service onto the shared steps from records, scoped by role and tenant", async () => {
  const { admin, principal, hod, faculty, student, tenant, former } = people;
  const r = await result(admin, "campus-execution-engine", march);
  assert.deepEqual(compare(r, "Step definitions to maintain"), [14, 8]);
  assert.deepEqual(compare(r, "Services on one shared step model"), [66.7, 100]);
  const manual = 32, share = (n: number) => Math.round(1000 * n / (automatedJobs + manual)) / 10;
  assert.ok(automatedJobs >= 1, "the request rules ran on the fixture's audit event");
  assert.deepEqual(compare(r, "Workflow steps run by rule"), [share(automatedJobs), share(automatedJobs + 8)]);
  assert.equal(r.sampleSize, 12);
  assert.equal(guard(r, "Every closed record carries its outcome"), true);
  assert.equal(guard(r, "Every service maps all four shared steps"), true);
  assert.equal(guard(r, "Every service is measured from records"), null);  // no transport records in March 2024
  assert.match(r.sections[0].items.find(item => item.title === "Service requests")!.detail, /^7 records, 6 closed \(85.7%\)/);
  noPeople(r);
  assert.equal((await result(principal, "INV-007", march)).sampleSize, 12);
  // A head of department sees their department's cases and corrections only.
  const own = await result(hod, "INV-007", march);
  assert.equal(own.sampleSize, 3);
  assert.deepEqual(own.sections[0].items.map(item => item.title), ["Department cases", "Attendance corrections"]);
  assert.deepEqual(compare(own, "Step definitions to maintain"), [10, 6]);
  assert.deepEqual(compare(own, "Workflow steps run by rule"), [0, 0]);
  const flow = await workflowFlow(hod, march);
  assert.ok(flow.every(row => ["department_case", "correction", "all"].includes(row.workflow)));
  // Wrong role, another tenant, an ended membership: refused, and the readers return nothing.
  for (const scope of [faculty, student, tenant, former, { ...admin, institution: fixtures.otherInstitution }])
    await assert.rejects(() => runExperiment(scope, "INV-007", march), unavailable);
  assert.deepEqual(await workflowFlow(faculty, march), []);
  assert.deepEqual(await workflowFlow(former, march), []);
  assert.deepEqual(await workflowFlow({ ...admin, institution: fixtures.otherInstitution }, march), []);
  // Validation: dates, period order, unknown fields.
  await assert.rejects(() => runExperiment(admin, "INV-007", { from: "not a date" }), /date/);
  await assert.rejects(() => runExperiment(admin, "INV-007", { from: "2024-03-31", to: "2024-03-01" }), /on or after/);
  await assert.rejects(() => runExperiment(admin, "INV-007", { ...march, extra: "x" }));
  await assert.rejects(() => workflowFlow(admin, { from: "2023-01-01", to: "2024-12-31" }), /at most one year/);
});

test("INV-008 compares wait and rework before and after a change date", async () => {
  const { admin, hod, faculty, tenant } = people;
  const r = await result(admin, "institutional-friction-map", { ...march, split: "2024-03-11" });
  assert.deepEqual(compare(r, "Median hours to the first action"), [4, 0.8]);
  assert.deepEqual(compare(r, "Median hours to close"), [6, 2]);
  assert.deepEqual(compare(r, "Reopened records"), [14.3, 0]);
  assert.deepEqual(compare(r, "Declined records"), [28.6, 0]);
  assert.deepEqual(compare(r, "Sent again within 14 days of a decline"), [14.3, 20]);  // R3 after R2; the second department case after the first
  assert.equal(r.sampleSize, 12);
  assert.equal(guard(r, "Enough records on both sides of the change"), true);
  assert.equal(guard(r, "Rework did not rise after the change"), true);
  assert.equal(guard(r, "Outcomes are still recorded after the change"), true);
  assert.match(r.sections[0].items.find(item => item.title === "Service requests")!.detail, /Before: 3 submitted.*After: 4 submitted/);
  // Row 330: the bottleneck river starts from every record submitted in the period and never widens.
  assert.equal(r.visual?.kind, "funnel");
  if (r.visual?.kind === "funnel") {
    assert.deepEqual(r.visual.stages.map(stage => stage.label), ["Submitted", "Got a first action", "Closed", "Closed as resolved"]);
    assert.equal(r.visual.stages[0].value, 12);
    assert.ok(r.visual.stages[3].value <= r.visual.stages[2].value);
  }
  noPeople(r);
  // Department view: one department case on each side, so medians are withheld and the guardrail says too few.
  const own = await result(hod, "INV-008", { ...march, split: "2024-03-11" });
  assert.equal(own.sampleSize, 3);
  assert.equal(guard(own, "Enough records on both sides of the change"), false);
  assert.deepEqual(compare(own, "Median hours to close"), [null, null]);
  for (const scope of [faculty, tenant]) await assert.rejects(() => runExperiment(scope, "INV-008", { ...march, split: "2024-03-11" }), unavailable);
  // Without a change date the middle of the period is used.
  assert.ok(await runExperiment(admin, "INV-008", march));
  await assert.rejects(() => runExperiment(admin, "INV-008", { ...march, split: "2024-04-02" }), /inside the period/);
});

test("INV-009 attributes waiting time to verified links between units", async () => {
  const { admin, hod, student, tenant, former } = people;
  const r = await result(admin, "institutional-dependency-graph", march);
  // The waiting river carries every attributed hour, once.
  if (r.visual?.kind === "river") {
    const attributed = Number(r.comparisons[1].prototype.detail.split(" ")[0]);
    assert.ok(Math.abs(r.visual.flows.reduce((sum, flow) => sum + flow.value, 0) - attributed) <= 0.1 * r.visual.flows.length + 0.1);
  } else assert.fail("a waiting river is drawn");
  assert.deepEqual(compare(r, "Workflows with waiting time broken down by step"), [0, 5]);
  assert.deepEqual(compare(r, "Waiting time attributed to a named unit"), [0, 100]);
  assert.equal(guard(r, "Every link follows a declared routing rule"), true);
  assert.equal(guard(r, "Attributed time adds up to the elapsed time"), true);
  assert.equal(r.sampleSize, 12);
  const graph = (await workflowDependencies(admin, march))!;
  const edge = (workflow: string, step: string) => graph.edges.find(item => item.workflow === workflow && item.step === step)!;
  assert.deepEqual({ ...edge("request", "first action"), open_hours: 0 },
    { workflow: "request", from_unit: "Students", to_unit: "Office", step: "first action", records: 7, waiting: 1, median_hours: 1, closed_hours: 9, open_hours: 0 });
  assert.deepEqual({ ...edge("request", "decision"), open_hours: 0 },
    { workflow: "request", from_unit: "Office", to_unit: "Office", step: "decision", records: 6, waiting: 0, median_hours: 1.8, closed_hours: 15, open_hours: 0 });
  assert.deepEqual([edge("letter", "first action").from_unit, edge("department_case", "decision").to_unit, edge("correction", "first action").closed_hours], ["Staff", "Faculty", 5]);
  assert.equal(edge("department_case", "first action").median_hours, null);  // two records: withheld
  assert.equal(graph.edges.length, 9);
  // The oldest open step (a department case waiting on its teacher since 12 March 2024) carries the most waiting time.
  assert.match(r.summary, /Head of department on Faculty \(decision\) in department cases/);
  noPeople(r);
  const own = (await workflowDependencies(hod, march))!;
  assert.deepEqual(own.edges.map(item => `${item.from_unit}>${item.to_unit}`).sort(), ["Head of department>Faculty", "Students>Faculty", "Students>Head of department"]);
  for (const scope of [student, tenant, former]) await assert.rejects(() => runExperiment(scope, "INV-009", march), unavailable);
  assert.equal(await workflowDependencies(student, march), null);
  assert.deepEqual((await workflowDependencies(former, march))!.edges, []);
});

test("INV-010 simulates timetable alternatives under the timetable's own hard constraints", async () => {
  const { admin, principal, hod, faculty, tenant } = people;
  const { rows: [{ rooms }] } = await owner.query<{ rooms: number }>("SELECT count(*)::int AS rooms FROM campus_resource WHERE institution_id=$1 AND kind='room'", [fixtures.institution]);
  const week = { from: "2031-03-03", days: 2 };
  const r = await result(admin, "campus-decision-simulator", week);
  assert.deepEqual(compare(r, "Classes that cannot be scheduled"), [2, 0]);
  assert.deepEqual(compare(r, "Room-hours available for teaching"), [16 * rooms, 16 * rooms]);
  const use = Math.round(1000 * 6 / (16 * rooms)) / 10;
  assert.deepEqual(compare(r, "Room use in teaching hours"), [use, use]);
  assert.deepEqual(compare(r, "Classes in rooms smaller than their roster"), [0, 0]);
  assert.equal(guard(r, "The simulator catches every clash publication refuses"), true);
  assert.equal(guard(r, "Placed classes respect every hard constraint"), true);
  assert.match(r.sections[1].items[0].title, /^3 classes moved/);
  assert.equal(r.sampleSize, 6);
  noPeople(r);
  // Close Alpha, shorten the day to six hours and add a section too large for any room.
  const closed = await result(principal, "INV-010", { ...week, closedRoom: room.alpha, scenarioHours: "6", extraSections: "1", extraHours: "2", extraSize: "500" });
  assert.deepEqual(compare(closed, "Classes that cannot be scheduled"), [2, 2]);
  assert.deepEqual(compare(closed, "Room-hours available for teaching"), [16 * rooms, 12 * (rooms - 1)]);
  assert.match(closed.sections[1].items[0].detail, /closed room: 3; outside the simulated day: 0; clashing drafts: 2/);
  assert.match(closed.sections[1].items[2].title, /^0 of 2 extra classes placed/);
  assert.match(closed.summary, /not fully feasible/);
  assert.ok(closed.sections[0].items.some(item => item.title === "Fictional Room Alpha is closed for the whole period."));
  // The snapshot numbers teachers and sections; no account ids or names leave it.
  const snapshot = (await timetableSnapshot(admin, week))!;
  assert.equal(snapshot.sessions.length, 6);
  noPeople(snapshot.sessions);
  assert.deepEqual(snapshot.sessions.filter(s => s.state === "draft").map(s => [s.section_clash, s.teacher_clash, s.room_clash]),
    [[true, true, false], [true, true, true], [false, false, false]]);
  // Pure check of the booking constraint and of the guardrail itself: a booking the records missed is caught.
  const slot = (h: number) => new Date(Date.UTC(2031, 2, 3, h - 5, -30));
  const synthetic = { rooms: [{ id: "r1", name: "Synthetic", capacity: 20 }], bookings: [{ room: "r1", starts_at: slot(10), ends_at: slot(11) }],
    sessions: [{ room: "r1", section: 1, teacher: 1, starts_at: slot(10), ends_at: slot(11), state: "draft" as const, students: 5,
      section_clash: false, teacher_clash: false, room_clash: false, booking_clash: false }] };
  const scenario = { from: "2031-03-03", days: 1, startHour: 9, currentHours: 8, scenarioHours: 8, extraSections: 0, extraHours: 1, extraSize: 1 };
  assert.equal(simulate(synthetic, scenario, "Asia/Kolkata").agreement, 0);
  const caught = simulate({ ...synthetic, sessions: [{ ...synthetic.sessions[0], booking_clash: true }] }, scenario, "Asia/Kolkata");
  assert.deepEqual([caught.agreement, caught.baseline.blocked, caught.prototype.blocked, caught.moved, caught.selfCheck], [1, 1, 0, 1, true]);
  for (const scope of [hod, faculty, tenant]) await assert.rejects(() => runExperiment(scope, "INV-010", week), unavailable);
  assert.equal(await timetableSnapshot(hod, week), null);
  await assert.rejects(() => runExperiment(admin, "INV-010", { ...week, closedRoom: randomUUID() }), /Choose a room/);
  await assert.rejects(() => runExperiment(admin, "INV-010", { ...week, extraSize: "0" }), /at least 1/);
  await assert.rejects(() => runExperiment(admin, "INV-010", { ...week, startHour: "12", scenarioHours: "12" }), /22:00/);
  await assert.rejects(() => timetableSnapshot(admin, { from: "2031-03-03", days: 30 }));
});

test("INV-015 measures single-step AURA work and replays it as bounded chains", async () => {
  const { admin, principal, hod, student, tenant, former } = people;
  const r = await result(admin, "governed-agent-execution", march);
  assert.deepEqual(compare(r, "Drafts left to expire without a decision"), [33.3, 50]);
  assert.deepEqual(compare(r, "Drafts prepared after an earlier step was stopped"), [3, 0]);
  assert.deepEqual(compare(r, "Prepared steps that reached a decision"), [66.7, 50]);
  for (const label of ["Each step waits for its own confirmation", "A chain never exceeds three steps", "Every confirmed step has a saved record and a link",
    "No run exceeded its tool limit and every call is recorded", "Refused requests started nothing"]) assert.equal(guard(r, label), true, label);
  assert.equal(r.sampleSize, 7);
  assert.match(r.guardrails.find(item => item.label === "Refused requests started nothing")!.detail, /^1 of 1 AURA chat requests/);
  assert.deepEqual(r.sections[1].items.map(item => item.title), ["0 tasks of 1 draft", "1 tasks of 2 drafts", "0 tasks of 3 drafts", "1 tasks of more than 3 drafts"]);
  // Row 337: the execution graph sends every prepared draft to the decision it reached.
  assert.equal(r.visual?.kind, "river");
  if (r.visual?.kind === "river") assert.deepEqual(r.visual.flows.filter(flow => flow.from === "AURA drafts").map(flow => [flow.to, flow.value]),
    [["Confirmed", 3], ["Cancelled", 1], ["Expired", 2], ["Not decided yet", 0]]);
  noPeople(r);
  const summary = (await agentRunSummary(principal, { ...march, gap: 30 }))!;
  assert.deepEqual(summary.totals, { runs: 7, answered: 1, drafts: 6, confirmed: 3, cancelled: 1, expired: 2, waiting: 0, confirming: 0, confirmed_unrecorded: 0,
    tool_calls: 6, tool_rows: 6, max_tool_calls: 2, median_tool_calls: 1, over_limit: 0, model_calls: 0 });
  assert.deepEqual(summary.sequences, [["confirmed", "cancelled", "confirmed", "expired"], ["expired", "confirmed"]]);
  // A five-minute gap splits the first person's drafts (ten minutes apart, then five) into three tasks.
  assert.equal((await agentRunSummary(admin, { ...march, gap: 5 }))!.sequences.length, 4);
  assert.deepEqual(replayChains([["confirmed", "confirmed", "confirmed", "confirmed"]]), { prepared: 4, expired: 0, decided: 4, afterStop: 0, observedAfterStop: 0, longest: 3 });
  assert.equal(validateChain([{ agent: "AGST-004", role: "student" }, { agent: "AGFT-001", role: "faculty" }]).ok, true);
  assert.equal(validateChain([{ agent: "AGFT-001", role: "student" }]).ok, false);
  assert.equal(validateChain(Array(4).fill({ agent: "AGST-004", role: "student" })).ok, false);
  assert.equal(validateChain([{ agent: "XX-999", role: "student" }]).ok, false);
  for (const scope of [hod, student, tenant, former]) await assert.rejects(() => runExperiment(scope, "INV-015", march), unavailable);
  assert.equal(await agentRunSummary(hod, { ...march, gap: 30 }), null);
  assert.equal(await eventPlanSummary(student, march), null);
  assert.equal(await eventPlanSummary(former, march), null);
  await assert.rejects(() => runExperiment(admin, "INV-015", { ...march, gap: "2" }), /at least 5/);
});

test("a decision on an operations measurement is recorded once, by the office or the principal only", async () => {
  const { admin, principal, faculty, hod } = people;
  const id = await runExperiment(admin, "INV-009", march);
  await assert.rejects(() => decideExperiment(faculty, id, { decision: "retain", reason: "Fictional reason" }), unavailable);
  await assert.rejects(() => decideExperiment(hod, id, { decision: "retain", reason: "Fictional reason" }), unavailable);
  await assert.rejects(() => decideExperiment(principal, id, { decision: "retain", reason: "no" }), /reason/);
  await decideExperiment(principal, id, { decision: "revise", reason: "Fictional: needs a pilot with real routing" });
  await assert.rejects(() => decideExperiment(admin, id, { decision: "stop", reason: "Fictional second decision" }), /already recorded/);
  const { rows } = await owner.query("SELECT decision,decided_by FROM innovation_decision WHERE institution_id=$1 AND measurement_id=$2", [fixtures.institution, id]);
  assert.deepEqual(rows, [{ decision: "revise", decided_by: principal.account }]);
  const { rows: [stored] } = await owner.query("SELECT result,tools FROM innovation_measurement WHERE institution_id=$1 AND id=$2", [fixtures.institution, id]);
  assert.deepEqual(stored.tools, ["workflow_dependencies"]);
  noPeople(stored.result);
});
