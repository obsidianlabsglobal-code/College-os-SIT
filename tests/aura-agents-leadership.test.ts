// covers: AGEX-001, AGEX-002, AGEX-003, AGEX-004, AGEX-005, AGEX-006, AGEX-007, LE-020
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { leadershipFollowUp, resourceSimulation, simulateRooms, weightedRanking } from "../lib/aura/agents/leadership";
import type { AgentPreview } from "../lib/aura/agents/types";
import { db } from "../lib/db";
import { createAction, improvementActions } from "../lib/improvement";
import { addMeetingAction, scheduleMeeting } from "../lib/meetings";
import { institutionOpportunities } from "../lib/opportunities";
import { courseOutcomes, offeringAttainment, outcomeChoices } from "../lib/outcomes";
import { latestDigest, qualityIndicators, resourcePlanning } from "../lib/reporting";
import { institutionOpenings } from "../lib/research-openings";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, assertLocal, auditCount, cancel, confirm, owner, previewText, run, storedRun } from "./aura-agents-support";

let principal: Scope, admin: Scope, faculty: Scope, hod: Scope;
const tag = randomUUID().slice(0, 8);
const institution = fixtures.institution;
const created = { actions: [] as string[], policies: [] as string[], listings: [] as string[], projects: [] as string[], meetings: [] as string[], rooms: [] as string[] };
const other = () => ({ ...principal, institution: fixtures.otherInstitution });
const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

/** Everything a person sees, without links (links carry the workspace query) and without titles other test files give their records. */
const visible = (preview: AgentPreview) => JSON.stringify(preview, (key, value) => key === "href" ? undefined : value)
  .replace(/Runtime (follow-up|rollback) [0-9a-f-]{36}/g, "");
const plain = (preview: AgentPreview) => {
  assert.doesNotMatch(visible(preview), /AG[A-Z]{2}-\d|[0-9a-f]{8}-[0-9a-f]{4}-|_id\b|aura\.|\bin_progress\b|read_[a-z]/);
  for (const section of preview.sections) for (const item of section.items) if (item.href) assert.match(item.href, /^\/[a-z]*\?institution=/);
};
const section = (preview: AgentPreview, heading: string) => {
  const found = preview.sections.find(s => s.heading === heading);
  assert.ok(found, `missing section ${heading}`);
  return found;
};
const titles = (preview: AgentPreview, heading: string) => section(preview, heading).items.map(item => item.title);

/** The hourly agent limit is per person; age this file's earlier runs so two back-to-back runs stay under it. */
const fresh = () => owner.query(`UPDATE aura_agent_run SET created_at=created_at-interval '2 hours'
  WHERE institution_id=$1 AND actor_id=ANY($2) AND created_at > clock_timestamp()-interval '1 hour'`, [institution, [principal.account, admin.account]]);

async function insertAction(title: string, ownerId: string, due: string, state: "open" | "done" = "open") {
  const { rows: [row] } = await owner.query<{ id: string }>(`INSERT INTO improvement_action (institution_id,title,measure,owner_id,due_on,created_by,state,progress,closed_at)
    VALUES ($1,$2,'Fictional measure for a test',$3,$4,$5,$6,$7,CASE WHEN $6='done' THEN clock_timestamp() END) RETURNING id`,
  [institution, title, ownerId, due, principal.account, state, state === "done" ? 100 : 20]);
  created.actions.push(row.id);
  return row.id;
}

before(async () => {
  assertLocal();
  [principal, admin, faculty, hod] = await Promise.all([actor("principal"), actor("admin"), actor("faculty"), actor("hod")]);
  await fresh();
});
after(async () => {
  await owner.query("DELETE FROM improvement_update WHERE institution_id=$1 AND action_id=ANY($2)", [institution, created.actions]);
  await owner.query("DELETE FROM improvement_action WHERE institution_id=$1 AND id=ANY($2)", [institution, created.actions]);
  await owner.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id=ANY($2)", [institution, created.policies]);
  await owner.query("DELETE FROM policy WHERE institution_id=$1 AND id=ANY($2)", [institution, created.policies]);
  await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=ANY($2)", [institution, created.listings]);
  await owner.query("DELETE FROM research_opening WHERE institution_id=$1 AND project_id=ANY($2)", [institution, created.projects]);
  await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=ANY($2)", [institution, created.projects]);
  await owner.query("DELETE FROM meeting_action WHERE institution_id=$1 AND meeting_id=ANY($2)", [institution, created.meetings]);
  await owner.query("DELETE FROM meeting_participant WHERE institution_id=$1 AND meeting_id=ANY($2)", [institution, created.meetings]);
  await owner.query("DELETE FROM meeting WHERE institution_id=$1 AND id=ANY($2)", [institution, created.meetings]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [institution, created.rooms]);
  await Promise.all([owner.end(), db.end()]);
});

test("AGEX-005 lists unresolved requests, repairs and overdue actions for the principal only, with recorded tools", async () => {
  await fresh();
  const answer = await run(principal, "aura.leadership.institutional-operations");
  assert.equal(answer.state, "answered");
  assert.equal(answer.mode, "deterministic");
  assert.deepEqual(answer.tools, ["read_service_queue", "read_estate_repairs", "read_improvement_actions"]);
  assert.match(answer.preview.summary, /unresolved item/);
  assert.deepEqual(answer.preview.sources, ["Service requests", "Estate repair cases", "Improvement actions"]);
  assert.doesNotMatch(previewText(answer.preview), /AGEX|aura\.|_id/);
  assert.equal(await auditCount(principal, answer.id, "aura.agent_answer_prepared"), 1);
  await assert.rejects(run(admin, "aura.leadership.institutional-operations"), /unavailable/);
  await assert.rejects(run(faculty, "aura.leadership.institutional-operations"), /unavailable/);
  await assert.rejects(run(other(), "aura.leadership.institutional-operations"), /unavailable/);
  await assert.rejects(run(principal, "aura.leadership.institutional-operations", { role: "admin" }), /Unrecognized/);
});

test("AGEX-001 builds a dated briefing from existing reports, each figure with its definition, for the principal only", async () => {
  await fresh();
  const overdue = `Briefing overdue action ${tag}`;
  await insertAction(overdue, hod.account, "2000-01-01");
  const answer = await run(principal, "aura.leadership.executive-briefing");
  assert.equal(answer.state, "answered");
  assert.equal(answer.mode, "deterministic");
  assert.equal(answer.action, null);
  assert.deepEqual(answer.tools, ["read_institution_summary", "read_service_queue", "read_quality_indicators", "read_estate_repairs", "read_improvement_actions", "read_weekly_digest"]);
  const preview = answer.preview;
  assert.match(preview.summary, /^Briefing for .+: \d+ open service requests?, \d+ open estate repairs? and \d+ of \d+ open improvement actions overdue\.$/);
  assert.deepEqual(preview.sections.map(s => s.heading), ["Teaching and results", "Quality indicators", "Service requests", "Estate repairs", "Improvement actions", "Latest weekly digest"]);
  const indicators = await qualityIndicators(principal);
  assert.deepEqual(section(preview, "Quality indicators").items.map(item => item.title.split(":")[0]), indicators.map(i => i.name));
  for (const [index, item] of section(preview, "Quality indicators").items.entries()) assert.ok(item.detail.startsWith(indicators[index].definition));
  const actions = section(preview, "Improvement actions").items;
  assert.match(actions[0].title, /^Open: \d+, overdue: [1-9]\d*$/);
  assert.ok(actions.some(item => item.title === overdue && /^Overdue · Dev Iyer · due 1 Jan 2000 · 20% done$/.test(item.detail)), "the fictional overdue action is listed");
  const digest = await latestDigest(principal);
  assert.equal(section(preview, "Latest weekly digest").items.length, digest ? 2 : 0);
  if (digest) assert.match(section(preview, "Latest weekly digest").items[0].detail, new RegExp(`^${digest.metrics.submitted} requests submitted, ${digest.metrics.resolved} resolved`));
  assert.ok(preview.draft && preview.draft.title.startsWith("Executive briefing · "));
  assert.ok(preview.draft.body.includes(overdue) && preview.draft.body.includes("Quality indicators"));
  assert.equal(preview.sources.length, 6);
  plain(preview);
  await assert.rejects(run(admin, "aura.leadership.executive-briefing"), /unavailable/);
  await assert.rejects(run(faculty, "aura.leadership.executive-briefing"), /unavailable/);
  await assert.rejects(run(other(), "aura.leadership.executive-briefing"), /unavailable/);
  await assert.rejects(run(principal, "aura.leadership.executive-briefing", { format: "long" }), /Unrecognized/);
});

test("AGEX-002 ranks typed options on weighted criteria and shows which weights would change the winner", async () => {
  await fresh();
  const input = { question: "Where to add laboratory space", options: "North lab block\nLibrary annex\nShared studio",
    criteria: "Cost; 30; 6, 8, 4\nStudent benefit; 50; 9, 5, 7\nTime to open; 20; 3, 9, 6" };
  const answer = await run(principal, "aura.leadership.strategic-planning", input);
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_quality_indicators", "read_improvement_actions"]);
  const preview = answer.preview;
  assert.equal(preview.summary, "Where to add laboratory space: North lab block ranks first with 6.9 of 10, 0.2 ahead of Library annex. The first place does not hold when any single weight moves by 20%.");
  assert.deepEqual(titles(preview, "Ranking"), ["1. North lab block", "2. Library annex", "3. Shared studio"]);
  assert.deepEqual(section(preview, "Ranking").items.map(item => item.detail), [
    "Weighted score 6.9 of 10 · contributes most on Student benefit", "Weighted score 6.7 of 10 · contributes most on Student benefit", "Weighted score 5.9 of 10 · contributes most on Student benefit"]);
  assert.deepEqual(titles(preview, "Scores you entered"), ["Cost · weight 30%", "Student benefit · weight 50%", "Time to open · weight 20%"]);
  assert.deepEqual(section(preview, "Does the choice hold?").items.map(item => [item.detail, item.tone]), [
    ["North lab block stays first both ways.", "ok"],
    ["Lower weight: Library annex first. Higher weight: North lab block first.", "attention"],
    ["Lower weight: North lab block first. Higher weight: Library annex first.", "attention"]]);
  assert.equal(section(preview, "Current indicators for context").items.length, (await qualityIndicators(principal)).length + 1);
  assert.ok(preview.assumptions?.some(line => /AURA did not score/.test(line)));
  plain(preview);
  // Equal totals keep the typed order.
  assert.deepEqual(weightedRanking(["B", "A"], [{ name: "x", weight: 1, scores: [5, 5] }, { name: "y", weight: 1, scores: [5, 5] }]).map(r => r.name), ["B", "A"]);
  await assert.rejects(run(principal, "aura.leadership.strategic-planning", { ...input, criteria: "Cost; 30; 6, 8\nBenefit; 50; 9, 5, 7" }), /one score from 0 to 10/);
  await assert.rejects(run(principal, "aura.leadership.strategic-planning", { ...input, options: "Only one" }), /2 to 4 options/);
  await assert.rejects(run(principal, "aura.leadership.strategic-planning", { ...input, criteria: "Cost; 0; 6, 8, 4\nBenefit; 50; 9, 5, 11" }), /weight from 1 to 100/);
  await assert.rejects(run(principal, "aura.leadership.strategic-planning", { ...input, winner: "North lab block" }), /Unrecognized/);
  await assert.rejects(run(admin, "aura.leadership.strategic-planning", input), /unavailable/);
  await assert.rejects(run(other(), "aura.leadership.strategic-planning", input), /unavailable/);
});

test("AGEX-003 projects room use for a scenario and names rooms and sections that would not fit", async () => {
  await fresh();
  const scenario = simulateRooms({
    rooms: [{ name: "A", capacity: 60, hours: 30, largest: 50 }, { name: "B", capacity: 40, hours: 20, largest: 35 }, { name: "C", capacity: null, hours: 10, largest: null }],
    oversized: [{ course: "Big course", section: "S1", students: 62 }],
  }, { hoursChange: 10, extraHours: 6, sizeChange: 20, openHours: 40, offline: "C" });
  assert.deepEqual(scenario.baseline, { rooms: 3, hours: 60, utilisation: 50 });
  assert.deepEqual(scenario.projected, { rooms: 2, hours: 72, utilisation: 90 });
  assert.deepEqual(scenario.overloaded.map(room => [room.name, room.projected]), [["A", 43.2]]);
  assert.deepEqual(scenario.tooSmall, [{ name: "B", capacity: 40, students: 42 }]);
  assert.deepEqual(scenario.oversized, [{ course: "Big course", section: "S1", students: 75 }]);

  const room = `0 Simulation room ${tag}`;
  const { rows: [row] } = await owner.query<{ id: string }>("INSERT INTO campus_resource (institution_id,name,kind,location,capacity) VALUES ($1,$2,'room',$3,12) RETURNING id",
    [institution, room, `Simulation block ${tag}`]);
  created.rooms.push(row.id);
  const options = await (resourceSimulation.fields.find(field => field.name === "offline")!.options as (scope: Scope) => Promise<{ value: string }[]>)(principal);
  assert.ok(options.some(option => option.value === room));
  const plan = (await resourcePlanning(principal))!;
  const answer = await run(principal, "aura.leadership.resource-simulation", { hoursChange: "10", sizeChange: "15", offline: room });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_room_planning"]);
  const expected = simulateRooms(plan, { hoursChange: 10, extraHours: 0, sizeChange: 15, openHours: 45, offline: room });
  const [now, then] = section(answer.preview, "Before and after").items;
  assert.match(now.title, new RegExp(`^Now: ${expected.baseline.hours} hours in ${expected.baseline.rooms} rooms?$`));
  assert.match(then.title, new RegExp(`^Scenario: ${expected.projected.hours} hours in ${expected.projected.rooms} rooms?$`));
  assert.ok(then.detail.endsWith(`with ${room} out of use.`));
  assert.equal(expected.projected.rooms, expected.baseline.rooms - 1);
  assert.equal(section(answer.preview, "Sections larger than every room").items.length, expected.oversized.length);
  assert.ok(answer.preview.assumptions?.includes(`${room} is taken out of use; if two rooms share that name, the busier one is.`));
  assert.ok(answer.preview.assumptions?.includes("Section sizes change by 15% and are rounded up; each timetabled section is checked against the room it uses now."));
  plain(answer.preview);
  const office = await run(admin, "aura.leadership.resource-simulation", {});
  assert.equal(office.state, "answered");
  assert.ok(office.preview.assumptions?.includes("Each room is usable for 45 hours in the week."));
  await assert.rejects(run(principal, "aura.leadership.resource-simulation", { offline: `No such room ${tag}` }), /Choose a room/);
  await assert.rejects(run(principal, "aura.leadership.resource-simulation", { hoursChange: 500 }), /100/);
  await assert.rejects(run(principal, "aura.leadership.resource-simulation", { budget: 10 }), /Unrecognized/);
  await assert.rejects(run(faculty, "aura.leadership.resource-simulation", {}), /unavailable/);
  await assert.rejects(run(other(), "aura.leadership.resource-simulation", {}), /unavailable/);
});

test("AGEX-004 organises approved evidence by criterion, leaves drafts and open work out, and lists gaps", async () => {
  await fresh();
  const approvedPolicy = `Evidence policy ${tag}`, draftPolicy = `Draft evidence policy ${tag}`;
  for (const [title, state] of [[approvedPolicy, "approved"], [draftPolicy, "draft"]] as const) {
    const { rows: [policy] } = await owner.query<{ id: string }>("INSERT INTO policy (institution_id,kind,title,audience,created_by) VALUES ($1,'general',$2,'everyone',$3) RETURNING id",
      [institution, title, admin.account]);
    created.policies.push(policy.id);
    await owner.query(`INSERT INTO policy_version (institution_id,policy_id,version,body,state,drafted_by,decided_by,decided_at)
      VALUES ($1,$2,1,'Fictional policy text.',$3,$4,$5,$6)`, [institution, policy.id, state, admin.account, state === "approved" ? principal.account : null,
      state === "approved" ? new Date() : null]);
  }
  const closed = `Evidence closed action ${tag}`, open = `Evidence open action ${tag}`;
  await insertAction(closed, hod.account, day(30), "done");
  await insertAction(open, hod.account, day(30));
  const [choices, outcomes] = await Promise.all([outcomeChoices(principal), courseOutcomes(principal)]);
  const courses = new Set(outcomes.filter(o => o.state === "approved").map(o => o.course_id));
  const included = choices.offerings.filter(o => courses.has(o.course_id)).slice(0, 6);
  const attainment = await Promise.all(included.map(o => offeringAttainment(principal, o.id)));

  const answer = await run(principal, "aura.leadership.accreditation-evidence");
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_published_policies", "read_programme_outcomes", "read_course_outcomes", "read_outcome_offerings", "read_improvement_actions",
    "read_quality_indicators", ...included.map(() => "read_outcome_attainment")]);
  const preview = answer.preview;
  assert.deepEqual(preview.sections.map(s => s.heading), ["Governance: policies in force", "Programme outcome attainment", "Course outcome attainment",
    "Continuous improvement: completed actions", "Quality indicators", "Gaps to close"]);
  const policies = titles(preview, "Governance: policies in force");
  assert.ok(policies.includes(`${approvedPolicy} · version 1`));
  assert.ok(!policies.some(title => title.startsWith(draftPolicy)), "draft policies are not evidence");
  const done = section(preview, "Continuous improvement: completed actions").items;
  const mine = done.find(item => item.title === closed);
  assert.ok(mine && /^Dev Iyer · closed .+ on time · measure: Fictional measure for a test$/.test(mine.detail));
  assert.ok(!done.some(item => item.title === open), "open actions are not evidence");
  assert.equal(section(preview, "Course outcome attainment").items.length, Math.min(40, attainment.reduce((n, rows) => n + (rows?.length ?? 0), 0)));
  assert.match(preview.summary, /^Evidence as of .+: \d+ approved polic(y|ies), \d+ of \d+ programme outcomes? with attainment, \d+ completed improvement actions?; \d+ gaps? to close\.$/);
  assert.ok(preview.assumptions?.some(line => line.startsWith("Only approved policy versions")));
  plain(preview);
  await assert.rejects(run(admin, "aura.leadership.accreditation-evidence"), /unavailable/);
  await assert.rejects(run(hod, "aura.leadership.accreditation-evidence"), /unavailable/);
  await assert.rejects(run(other(), "aura.leadership.accreditation-evidence"), /unavailable/);
  await assert.rejects(run(principal, "aura.leadership.accreditation-evidence", { include: "drafts" }), /Unrecognized/);
});

test("AGEX-006 ranks open institutional calls by deadline with research openings and approved projects", async () => {
  await fresh();
  const listing = async (kind: string, title: string, deadline: string, withdrawn = false) => {
    const id = randomUUID();
    await owner.query(`INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by,withdrawn_at,withdrawn_by,withdrawal_reason)
      VALUES ($1,$2,$3,$4,'Fictional Science Trust','Colleges with an approved research project.','https://grants.example.invalid/call',$5,$6,$7,$8,$9)`,
    [institution, id, kind, title, deadline, admin.account, withdrawn ? new Date() : null, withdrawn ? admin.account : null, withdrawn ? "Fictional withdrawal" : null]);
    created.listings.push(id);
  };
  const research = `Research call ${tag}`, fellowship = `Fellowship ${tag}`, internship = `Internship ${tag}`, withdrawn = `Withdrawn call ${tag}`, late = `Late call ${tag}`;
  await listing("fellowship", fellowship, day(2));
  await listing("research", research, day(2));
  await listing("internship", internship, day(2));
  await listing("research", withdrawn, day(2), true);
  await listing("research", late, day(300));
  const project = `Partnership anchor ${tag}`, opening = `Opening ${tag}`;
  const { rows: [p] } = await owner.query<{ id: string }>(`INSERT INTO research_project (institution_id,department_id,lead_id,title,summary,state,disclosure,decided_by)
    VALUES ($1,$2,$3,$4,'Fictional project summary.','approved','institution',$5) RETURNING id`, [institution, fixtures.department, faculty.account, project, hod.account]);
  created.projects.push(p.id);
  await owner.query(`INSERT INTO research_opening (institution_id,project_id,public_title,public_summary,deadline,published_by) VALUES ($1,$2,$3,'Fictional opening summary.',$4,$5)`,
    [institution, p.id, opening, day(3), hod.account]);

  const answer = await run(principal, "aura.leadership.institutional-opportunity", { withinDays: "120" });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_open_opportunities", "read_research_openings", "read_research_projects"]);
  const calls = titles(answer.preview, "Open calls by deadline");
  assert.ok(calls.indexOf(research) >= 0 && calls.indexOf(research) < calls.indexOf(fellowship), "same deadline: research calls before fellowships");
  for (const absent of [internship, withdrawn, late]) assert.ok(!calls.includes(absent), absent);
  const detail = section(answer.preview, "Open calls by deadline").items.find(item => item.title === research)!;
  assert.match(detail.detail, /^Research call · Fictional Science Trust · closes .+ \(in \d+ days?\) · source: grants\.example\.invalid · Colleges with/);
  assert.equal(detail.tone, "attention");
  assert.ok(titles(answer.preview, "Research openings on approved projects").includes(opening));
  assert.ok(titles(answer.preview, "Approved projects that could anchor a partnership").includes(project));
  assert.match(titles(answer.preview, "Left out")[0], /^[1-9]\d* listings? for individual students$/);
  plain(answer.preview);
  const fellowships = await run(principal, "aura.leadership.institutional-opportunity", { kind: "fellowship", withinDays: 365 });
  const only = titles(fellowships.preview, "Open calls by deadline");
  assert.ok(only.includes(fellowship) && !only.includes(research));
  assert.ok(fellowships.preview.assumptions?.includes("Only fellowship listings are shown."));
  // The new readers keep their access: no listings for teachers, no openings for the office or another college.
  assert.deepEqual(await institutionOpportunities(faculty), []);
  assert.deepEqual(await institutionOpenings(admin), []);
  assert.deepEqual(await institutionOpenings(other()), []);
  await assert.rejects(run(principal, "aura.leadership.institutional-opportunity", { kind: "internship" }), /Invalid/);
  await assert.rejects(run(principal, "aura.leadership.institutional-opportunity", { apply: true }), /Unrecognized/);
  await assert.rejects(run(admin, "aura.leadership.institutional-opportunity", {}), /unavailable/);
  await assert.rejects(run(faculty, "aura.leadership.institutional-opportunity", {}), /unavailable/);
  await assert.rejects(run(other(), "aura.leadership.institutional-opportunity", {}), /unavailable/);
});

test("AGEX-007 groups overdue and soon-due work by owner with reminders, and saves a follow-up task only after confirmation", async () => {
  await fresh();
  const started = new Date();
  const overdue = `Follow overdue ${tag}`, soon = `Follow soon ${tag}`, far = `Follow far ${tag}`, meetingAction = `Meeting action ${tag}`;
  await insertAction(overdue, hod.account, "2001-01-01");
  created.actions.push(await createAction(principal, { title: soon, measure: "Fictional measure", owner: hod.account, due: day(2) }));
  created.actions.push(await createAction(principal, { title: far, measure: "Fictional measure", owner: hod.account, due: day(40) }));
  const meeting = await scheduleMeeting(principal, { title: `Review meeting ${tag}`, start: `${day(20)}T10:00`, agenda: "Fictional agenda", participants: [faculty.account] });
  created.meetings.push(meeting);
  await addMeetingAction(principal, { meeting, owner: faculty.account, title: meetingAction, due: "2001-01-02" });
  const due = day(10);
  const answer = await run(principal, "aura.leadership.follow-up", { withinDays: "14", due });
  assert.equal(answer.state, "awaiting_approval");
  assert.equal(answer.action, "save_follow_up_task");
  assert.deepEqual(answer.tools, ["read_improvement_actions", "read_meetings"]);
  const preview = answer.preview;
  const items = section(preview, "Items to follow up").items;
  const find = (title: string) => items.find(item => item.title === title);
  assert.match(find(overdue)!.detail, /^Dev Iyer · overdue since 1 Jan 2001 · Improvement action · 20% done$/);
  assert.equal(find(overdue)!.tone, "attention");
  assert.match(find(meetingAction)!.detail, new RegExp(`^Riya Rao · overdue since 2 Jan 2001 · From the meeting Review meeting ${tag}$`));
  assert.ok(find(soon), "work due within the window is included");
  assert.equal(find(far), undefined, "work due later is left out");
  const reminders = section(preview, "Reminder for each owner").items;
  const hodReminder = reminders.find(item => item.title.startsWith("Dev Iyer · "))!;
  assert.ok(hodReminder.detail.startsWith("Dear Dev Iyer, a reminder on work agreed with the principal's office.") && hodReminder.detail.includes(`"${overdue}" (overdue since 1 Jan 2001)`));
  assert.ok(reminders.find(item => item.title.startsWith("Riya Rao · "))!.detail.includes(`"${meetingAction}"`));
  assert.ok(preview.draft && /^Follow up with \d+ owners? on \d+ items?$/.test(preview.draft.title) && preview.draft.body.includes(overdue));
  plain(preview);

  const saved = async () => Number((await owner.query(`SELECT count(*) FROM improvement_action WHERE institution_id=$1 AND owner_id=$2 AND created_by=$2 AND title=$3 AND created_at > $4`,
    [institution, principal.account, preview.draft!.title, started])).rows[0].count);
  assert.equal(await saved(), 0, "nothing is saved before confirmation");
  await assert.rejects(confirm(admin, answer.id), /unavailable/);
  await assert.rejects(confirm(other(), answer.id), /unavailable/);
  const ref = await confirm(principal, answer.id);
  assert.ok(ref);
  created.actions.push(ref);
  assert.equal(await saved(), 1);
  const stored = await storedRun(principal, answer.id);
  assert.equal(stored.state, "succeeded");
  assert.equal(stored.outcome_kind, "improvement_action");
  assert.equal(stored.outcome_ref, ref);
  const task = (await improvementActions(principal)).find(action => action.id === ref);
  assert.ok(task && task.title === preview.draft.title && task.owner_id === principal.account && task.due_on === due && task.state === "open");
  assert.match(task.measure, /^Each owner posts progress or closes their item by .+: .*Dev Iyer/);

  const second = await run(principal, "aura.leadership.follow-up", { due });
  assert.equal(await cancel(principal, second.id), null);
  assert.equal((await storedRun(principal, second.id)).state, "cancelled");
  assert.equal(await saved(), 1, "cancelling saves nothing");
  await assert.rejects(leadershipFollowUp.write!.run(principal, { withinDays: 14, due }, { summary: "Nothing", sections: [], sources: [] }, undefined as never), /Nothing is waiting/);
  await assert.rejects(run(principal, "aura.leadership.follow-up", { due: "tomorrow" }), /Use a date/);
  await assert.rejects(run(principal, "aura.leadership.follow-up", { notify: "all" }), /Unrecognized/);
  await assert.rejects(run(admin, "aura.leadership.follow-up", {}), /unavailable/);
  await assert.rejects(run(hod, "aura.leadership.follow-up", {}), /unavailable/);
  await assert.rejects(run(other(), "aura.leadership.follow-up", {}), /unavailable/);
});
