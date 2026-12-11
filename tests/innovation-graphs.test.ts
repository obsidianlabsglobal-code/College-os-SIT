// covers: INV-001, INV-002, INV-006, INV-011, INV-014
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { db } from "../lib/db";
import { decideExperiment, measurement, runExperiment, setParticipation } from "../lib/innovation/runtime";
import type { ExperimentResult } from "../lib/innovation/types";
import type { Scope } from "../lib/scope";
import { fixtures as f } from "../scripts/fixtures";
import { actor, owner } from "./aura-catalog-support";

// Fictional records only. Every row is inserted here and removed in after(); counts that depend on seeded rows elsewhere
// (published mentors and listings open to everyone) are read from the database at assertion time.
const tag = randomUUID().slice(0, 8);
const id = (): string => randomUUID();
const w = {
  deptA: id(), deptB: id(), courseA: id(), courseA2: id(), courseB: id(), offA: id(), offA2: id(), offB: id(),
  f1: id(), f2: id(), s: [id(), id(), id(), id(), id(), id()], t: [id(), id(), id(), id(), id()],
  outcome: id(), assignment: id(), project: id(), listing: id(), notice: id(), clubs: [id(), id(), id()], events: [id(), id(), id()],
  policy: id(), draftPolicy: id(), policyNotice: id(), draftNotice: id(), resource: id(),
};
const users = [w.f1, w.f2, ...w.s, ...w.t];
const name = (account: string) => `Fictional lab person ${users.indexOf(account)} ${tag}`;
const listingTitle = `Fictional Zentrix Internship Z${tag}`;
const policyTitle = `Fictional Vexilloid Bench Rules ${tag}`;
const query = `quasarfrob${tag}`;
const clubName = (index: number) => `Fictional Club ${"ABC"[index]} ${tag}`;
let admin: Scope, principal: Scope, hod: Scope, faculty: Scope, student: Scope, tenant: Scope;
const as = (account: string): Scope => ({ institution: f.institution, account, role: "student" });

async function clearMeasurements() {
  for (const scope of [admin, principal, hod]) {
    await owner.query("DELETE FROM innovation_decision WHERE institution_id=$1 AND measurement_id IN (SELECT id FROM innovation_measurement WHERE institution_id=$1 AND actor_id=$2)", [scope.institution, scope.account]);
    await owner.query("DELETE FROM innovation_measurement WHERE institution_id=$1 AND actor_id=$2", [scope.institution, scope.account]);
  }
}
async function measure(scope: Scope, key: string, input: Record<string, unknown> = {}) {
  const saved = await runExperiment(scope, key, input);
  const row = await measurement(scope, saved);
  assert.ok(row);
  return { id: saved, result: row.result as ExperimentResult };
}
const values = (result: ExperimentResult) => result.comparisons.map(row => [row.baseline.value, row.prototype.value]);
function noNames(result: ExperimentResult) {
  const text = JSON.stringify(result);
  for (const account of users) {
    assert.ok(!text.includes(name(account)), "no person's name in an aggregate");
    assert.ok(!text.includes(account), "no account identifier in an aggregate");
  }
  assert.ok(!text.includes("@nexus.example.invalid"));
}

before(async () => {
  [admin, principal, hod, faculty, student, tenant] = await Promise.all([actor("admin", "admin"), actor("principal", "principal"), actor("hod", "hod"),
    actor("faculty", "faculty"), actor("student", "student"), actor("tenant", "student", f.otherInstitution)]);
  await clearMeasurements();
  const q = (sql: string, args: unknown[]) => owner.query(sql, args);
  const i = f.institution;
  for (const account of users) await q(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)`, [account, name(account), `${account}@nexus.example.invalid`]);
  await q("INSERT INTO department(institution_id,id,name) VALUES($1,$2,$3),($1,$4,$5)", [i, w.deptA, `Fictional Lab Department A ${tag}`, w.deptB, `Fictional Lab Department B ${tag}`]);
  await q("INSERT INTO course(institution_id,id,department_id,name) VALUES($1,$2,$3,'Fictional lab course'),($1,$4,$3,'Fictional lab elective'),($1,$5,$6,'Fictional lab course B')",
    [i, w.courseA, w.deptA, w.courseA2, w.courseB, w.deptB]);
  await q("INSERT INTO offering(institution_id,id,course_id,section_id,term_id) VALUES($1,$2,$3,$8,$9),($1,$4,$5,$8,$9),($1,$6,$7,$8,$9)",
    [i, w.offA, w.courseA, w.offA2, w.courseA2, w.offB, w.courseB, f.section, f.term]);
  for (const account of [w.f1, w.f2]) await q("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'faculty')", [i, account]);
  for (const account of [...w.s, ...w.t]) await q("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')", [i, account]);
  await q("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'faculty'),($1,$4,$5,'faculty')", [i, w.offA, w.f1, w.offB, w.f2]);
  for (const [n, account] of w.s.entries()) {
    await q("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'student')", [i, w.offA, account]);
    if (n === 3 || n === 4) await q("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'student')", [i, w.offA2, account]);
    await q("INSERT INTO person_detail(institution_id,account_id,semester) VALUES($1,$2,$3)", [i, account, n < 5 ? 3 : 1]);
  }
  for (const account of w.t) {
    await q("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'student')", [i, w.offB, account]);
    await q("INSERT INTO person_detail(institution_id,account_id,semester) VALUES($1,$2,5)", [i, account]);
  }
  const [s1, s2, s3, s4, s5, s6] = w.s;
  await q("INSERT INTO student_profile(institution_id,student_id,interests) VALUES($1,$2,'quorvex'),($1,$3,'plinth')", [i, s1, s2]);
  // Mentors, contacts and assignments.
  await q("INSERT INTO mentor_listing(institution_id,faculty_id,expertise,state) VALUES($1,$2,'Fictional quorvex robotics mentoring','published'),($1,$3,'Fictional plinth acoustics','published')", [i, w.f1, w.f2]);
  await q(`INSERT INTO mentor_contact_request(institution_id,faculty_id,student_id,message,state) VALUES
    ($1,$2,$3,'Fictional request','accepted'),($1,$4,$5,'Fictional request','accepted'),($1,$2,$6,'Fictional request','accepted'),($1,$4,$7,'Fictional request','pending')`,
  [i, w.f1, s1, w.f2, s3, s6, s5]);
  await q(`INSERT INTO mentor_assignment(institution_id,mentor_id,student_id,assigned_by,ended_at) VALUES($1,$2,$3,$4,NULL),($1,$5,$6,$4,clock_timestamp())`,
    [i, w.f2, s4, admin.account, w.f1, s5]);
  // An attained outcome for s1 and s2 (8/10 and 9/10), not for s3 (3/10).
  await q("INSERT INTO course_outcome(institution_id,id,course_id,code,statement,state,proposed_by,decided_by) VALUES($1,$2,$3,'CO1','Zorbanite flarnics','approved',$4,$4)", [i, w.outcome, w.courseA, w.f1]);
  await q("INSERT INTO assignment(institution_id,id,offering_id,title,description,deadline,max_marks,published_at) VALUES($1,$2,$3,'Fictional lab test','Fictional',clock_timestamp(),10,clock_timestamp())", [i, w.assignment, w.offA]);
  await q("INSERT INTO assessment_outcome(institution_id,assignment_id,course_outcome_id,tagged_by) VALUES($1,$2,$3,$4)", [i, w.assignment, w.outcome, w.f1]);
  for (const [account, marks] of [[s1, 8], [s2, 9], [s3, 3]] as const) {
    const submission = id();
    await q("INSERT INTO submission(institution_id,id,assignment_id,student_id,body,submitted_at,request_id) VALUES($1,$2,$3,$4,'Fictional',clock_timestamp(),$5)", [i, submission, w.assignment, account, id()]);
    await q("INSERT INTO grade(institution_id,submission_id,revision,marks,feedback,published_at) VALUES($1,$2,1,$3,'Fictional',clock_timestamp())", [i, submission, marks]);
  }
  // Research: approved project in department A led by f2, open team with s2.
  await q("INSERT INTO research_project(institution_id,id,department_id,lead_id,title,summary,state) VALUES($1,$2,$3,$4,'Fictional private title','Fictional private summary','approved')", [i, w.project, w.deptA, w.f2]);
  await q("INSERT INTO research_team(institution_id,project_id,title,capacity) VALUES($1,$2,'Fictional quorvex rover team',5)", [i, w.project]);
  await q("INSERT INTO research_team_member(institution_id,project_id,student_id) VALUES($1,$2,$3)", [i, w.project, s2]);
  // An internship for department A, a notice naming it to the elective's students, and applications.
  await q(`INSERT INTO opportunity_listing(institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by,department_id)
    SELECT $1,$2,'internship',$3,'Fictional Labs','Students taking a course in the department','https://example.invalid/fictional',(now() AT TIME ZONE timezone)::date+30,$4,$5 FROM institution WHERE id=$1`,
  [i, w.listing, listingTitle, admin.account, w.deptA]);
  await q("INSERT INTO notice(institution_id,id,author_id,author_role,offering_id,title,body,published_at) VALUES($1,$2,$3,'faculty',$4,'Fictional opportunity',$5,clock_timestamp())",
    [i, w.notice, w.f1, w.offA2, `Apply for the ${listingTitle} this month.`]);
  await q(`INSERT INTO opportunity_application(institution_id,listing_id,student_id,state,submitted_at) VALUES
    ($1,$2,$3,'submitted',clock_timestamp()),($1,$2,$4,'offered',clock_timestamp()),($1,$2,$5,'saved',NULL),($1,$2,$6,'submitted',clock_timestamp())`,
  [i, w.listing, s1, s2, s3, w.t[0]]);
  // Clubs: A led by s1 (members s1,s4,s5), B with officer s2 (s2,s4), C with officer s3 (s3,s5); B and C share department A.
  const members = [[s1, s4, s5], [s2, s4], [s3, s5]];
  for (const [n, club] of w.clubs.entries()) {
    await q(`INSERT INTO club_proposal(institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
      VALUES($1,$2,$3,'technical',$4,'Fictional purpose','Fictional rules','open','students','approved')`, [i, club, members[n][0], clubName(n)]);
    await q("INSERT INTO club(institution_id,id) VALUES($1,$2)", [i, club]);
    for (const account of members[n]) await q("INSERT INTO club_member(institution_id,club_id,account_id,state) VALUES($1,$2,$3,'active')", [i, club, account]);
    await q("INSERT INTO club_grant(institution_id,club_id,account_id,kind) VALUES($1,$2,$3,$4)", [i, club, members[n][0], n === 0 ? "lead" : "officer"]);
  }
  await q("INSERT INTO club_department(institution_id,club_id,department_id,linked_by) VALUES($1,$2,$4,$5),($1,$3,$4,$5)", [i, w.clubs[1], w.clubs[2], w.deptA, admin.account]);
  const events = [[w.clubs[0], "completed", s2], [w.clubs[2], "completed", s4], [w.clubs[0], "cancelled", s2]] as const;
  for (const [n, [club, state, guest]] of events.entries()) {
    await q(`INSERT INTO club_event(institution_id,id,club_id,author_id,title,location,requirements,audience,starts_at,ends_at,capacity,state)
      VALUES($1,$2,$3,$4,'Fictional club event','Fictional hall','None','eligible',clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day',50,$5)`,
    [i, w.events[n], club, members[w.clubs.indexOf(club)][0], state]);
    await q("INSERT INTO club_registration(institution_id,event_id,account_id) VALUES($1,$2,$3)", [i, w.events[n], guest]);
  }
  // Knowledge sources: an approved policy, a draft one, a notice naming the policy, an unpublished notice, a course material.
  await q("INSERT INTO policy(institution_id,id,kind,title,audience,created_by) VALUES($1,$2,'general',$3,'everyone',$4),($1,$5,'general',$6,'everyone',$4)",
    [i, w.policy, policyTitle, admin.account, w.draftPolicy, `Fictional draft rules ${tag}`]);
  await q(`INSERT INTO policy_version(institution_id,policy_id,version,body,state,drafted_by,decided_by,decided_at) VALUES
    ($1,$2,1,$3,'approved',$4,$5,clock_timestamp()),($1,$6,1,$7,'draft',$4,NULL,NULL)`,
  [i, w.policy, `${query} kept. Glimmerdrop${tag} torsion${tag} noted.`, admin.account, principal.account, w.draftPolicy, `${query} draft wording`]);
  await q("INSERT INTO notice(institution_id,id,author_id,author_role,title,body,published_at) VALUES($1,$2,$3,'admin',$4,$5,clock_timestamp()),($1,$6,$3,'admin',$7,$8,NULL)",
    [i, w.policyNotice, admin.account, `Fictional bench booking ${tag}`, `Read the ${policyTitle} before booking.`, w.draftNotice, `Fictional unpublished ${tag}`, `${query} not yet published`]);
  await q("INSERT INTO course_resource(institution_id,id,offering_id,title,created_by) VALUES($1,$2,$3,$4,$5)", [i, w.resource, f.offering, `Fictional torsion handout ${tag}`, faculty.account]);
  await q("INSERT INTO course_resource_version(institution_id,resource_id,version,filename,mime,bytes,note,uploaded_by) VALUES($1,$2,1,'handout.txt','text/plain',$3,$4,$5)",
    [i, w.resource, Buffer.from("Fictional"), `Glimmerdrop${tag} torsion${tag} worksheet`, faculty.account]);
});

after(async () => {
  const i = f.institution;
  const q = (sql: string, args: unknown[]) => owner.query(sql, args).catch(error => { console.error("cleanup", sql.slice(0, 60), error.message); });
  try {
    await clearMeasurements();
    await q("DELETE FROM innovation_participation WHERE institution_id=$1 AND account_id=ANY($2)", [i, users]);
    await q("DELETE FROM audit_event WHERE institution_id=$1 AND (actor_id=ANY($2) OR subject_id=ANY($2))", [i, users]);
    await q("DELETE FROM club_registration WHERE institution_id=$1 AND event_id=ANY($2)", [i, w.events]);
    await q("DELETE FROM club_event WHERE institution_id=$1 AND id=ANY($2)", [i, w.events]);
    for (const table of ["club_grant", "club_member", "club_department"]) await q(`DELETE FROM ${table} WHERE institution_id=$1 AND club_id=ANY($2)`, [i, w.clubs]);
    await q("DELETE FROM club WHERE institution_id=$1 AND id=ANY($2)", [i, w.clubs]);
    await q("DELETE FROM club_proposal WHERE institution_id=$1 AND id=ANY($2)", [i, w.clubs]);
    await q("DELETE FROM notice WHERE institution_id=$1 AND id=ANY($2)", [i, [w.notice, w.policyNotice, w.draftNotice]]);
    await q("DELETE FROM opportunity_application WHERE institution_id=$1 AND listing_id=$2", [i, w.listing]);
    await q("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=$2", [i, w.listing]);
    await q("DELETE FROM research_team_member WHERE institution_id=$1 AND project_id=$2", [i, w.project]);
    await q("DELETE FROM research_team WHERE institution_id=$1 AND project_id=$2", [i, w.project]);
    await q("DELETE FROM research_project WHERE institution_id=$1 AND id=$2", [i, w.project]);
    await q("DELETE FROM grade WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=$2)", [i, w.assignment]);
    await q("DELETE FROM submission WHERE institution_id=$1 AND assignment_id=$2", [i, w.assignment]);
    await q("DELETE FROM assessment_outcome WHERE institution_id=$1 AND assignment_id=$2", [i, w.assignment]);
    await q("DELETE FROM assignment WHERE institution_id=$1 AND id=$2", [i, w.assignment]);
    await q("DELETE FROM course_outcome WHERE institution_id=$1 AND id=$2", [i, w.outcome]);
    await q("DELETE FROM mentor_contact_request WHERE institution_id=$1 AND (student_id=ANY($2) OR faculty_id=ANY($2))", [i, users]);
    await q("DELETE FROM mentor_listing WHERE institution_id=$1 AND faculty_id=ANY($2)", [i, users]);
    await q("DELETE FROM mentor_assignment WHERE institution_id=$1 AND (student_id=ANY($2) OR mentor_id=ANY($2))", [i, users]);
    await q("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=$2", [i, w.resource]);
    await q("DELETE FROM course_resource WHERE institution_id=$1 AND id=$2", [i, w.resource]);
    await q("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id=ANY($2)", [i, [w.policy, w.draftPolicy]]);
    await q("DELETE FROM policy WHERE institution_id=$1 AND id=ANY($2)", [i, [w.policy, w.draftPolicy]]);
    for (const table of ["student_profile"]) await q(`DELETE FROM ${table} WHERE institution_id=$1 AND student_id=ANY($2)`, [i, users]);
    await q("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=ANY($2)", [i, users]);
    await q("DELETE FROM roster WHERE institution_id=$1 AND offering_id=ANY($2)", [i, [w.offA, w.offA2, w.offB]]);
    await q("DELETE FROM offering WHERE institution_id=$1 AND id=ANY($2)", [i, [w.offA, w.offA2, w.offB]]);
    await q("DELETE FROM course WHERE institution_id=$1 AND id=ANY($2)", [i, [w.courseA, w.courseA2, w.courseB]]);
    await q("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", [i, users]);
    await q("DELETE FROM department WHERE institution_id=$1 AND id=ANY($2)", [i, [w.deptA, w.deptB]]);
    await q('DELETE FROM "user" WHERE id=ANY($1)', [users]);
  } finally {
    await Promise.all([owner.end(), db.end()]);
  }
});

async function seededCounts() {
  const { rows: [row] } = await owner.query<{ mentors: number; listings: number; open_to_all: number }>(`SELECT
      (SELECT count(*) FROM mentor_listing l WHERE l.institution_id=$1 AND l.state='published' AND NOT l.faculty_id=ANY($2)
        AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=l.faculty_id AND m.role='faculty' AND m.ended_at IS NULL))::int AS mentors,
      (SELECT count(*) FROM opportunity_listing l JOIN institution i ON i.id=l.institution_id WHERE l.institution_id=$1 AND l.withdrawn_at IS NULL
        AND l.id<>$3 AND l.deadline >= (now() AT TIME ZONE i.timezone)::date - 365)::int AS listings,
      (SELECT count(*) FROM opportunity_listing l JOIN institution i ON i.id=l.institution_id WHERE l.institution_id=$1 AND l.withdrawn_at IS NULL
        AND l.department_id IS NULL AND l.deadline >= (now() AT TIME ZONE i.timezone)::date - 365)::int AS open_to_all`,
  [f.institution, [w.f1, w.f2], w.listing]);
  return row;
}
const round = (value: number) => Math.round(1000 * value) / 10;

test("INV-001 outcome graph: opt-in, counts only, graph links against keyword search, department scope and withdrawal", async () => {
  await assert.rejects(() => runExperiment(faculty, "outcome-graph", {}), /unavailable/);
  await assert.rejects(() => runExperiment(student, "outcome-graph", {}), /unavailable/);
  await assert.rejects(() => runExperiment({ ...admin, institution: f.otherInstitution }, "outcome-graph", {}), /unavailable/);
  await assert.rejects(() => setParticipation(admin, "outcome-graph", true), /unavailable/);
  // Five of six students join; the sixth (with an accepted contact) stays out.
  await setParticipation(as(w.s[0]), "outcome-graph", true);
  const few = await measure(admin, "outcome-graph");
  assert.equal(few.result.sampleSize, 1);
  assert.ok(values(few.result).flat().every(value => value === null), "numbers hidden below five participants");
  assert.equal(few.result.visual, undefined, "no river below five participants");
  assert.equal(few.result.guardrails.find(row => row.label.startsWith("At least"))?.ok, false);
  for (const account of w.s.slice(1, 5)) await setParticipation(as(account), "outcome-graph", true);
  await setParticipation(as(w.s[0]), "outcome-graph", true); // joining twice keeps one record
  const seeded = await seededCounts();
  const { result } = await measure(admin, "outcome-graph", { department: w.deptA });
  assert.equal(result.sampleSize, 5);
  const graphReached = 7 + 2 + 5 + 5 * seeded.open_to_all;
  assert.deepEqual(values(result), [[25, 75], [round(2 / 3), round(6 / graphReached)], [round(1 / 3), round(3 / graphReached)]]);
  assert.match(result.sections[0].items[0].detail, /Keyword search: 2 suggestions, 1 verified · Links: 7 suggestions, 1 verified · 2 verified in all/);
  assert.match(result.sections[0].items[1].detail, /Keyword search: 1 suggestions, 0 verified · Links: 2 suggestions, 1 verified · 1 verified in all/);
  assert.equal(result.sections[1].items[0].detail, "0 issued certificates · 0 accepted project milestones · 1 recorded offers");
  // Row 323: the outcome river carries the same counts as the section text.
  assert.equal(result.visual?.kind, "river");
  if (result.visual?.kind === "river") assert.deepEqual(result.visual.flows.filter(flow => flow.to === "Mentors").map(flow => [flow.from, flow.value, flow.strong]),
    [["Keyword search", 2, 1], ["Recorded links", 7, 1]]);
  assert.ok(result.guardrails.every(row => row.ok === true), JSON.stringify(result.guardrails));
  noNames(result);
  // The same experiment across the whole college gives the same participants (they are all in department A).
  assert.equal((await measure(principal, "outcome-graph")).result.sampleSize, 5);
  // A department head measures their own department only.
  await assert.rejects(() => runExperiment(hod, "outcome-graph", { department: w.deptA }), /unavailable/);
  assert.equal((await measure(hod, "outcome-graph")).result.sampleSize, 0);
  // Withdrawal takes effect at once; an ended membership stops counting.
  await setParticipation(as(w.s[4]), "outcome-graph", false);
  assert.equal((await measure(admin, "outcome-graph")).result.sampleSize, 4);
  await setParticipation(as(w.s[4]), "outcome-graph", true);
  await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2", [f.institution, w.s[3]]);
  try {
    assert.equal((await measure(admin, "outcome-graph")).result.sampleSize, 4);
    await assert.rejects(() => setParticipation(as(w.s[3]), "outcome-graph", true), /unavailable/);
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [f.institution, w.s[3]]);
  }
  await assert.rejects(() => runExperiment(admin, "outcome-graph", { department: "not-a-department" }));
  await assert.rejects(() => runExperiment(admin, "outcome-graph", { department: w.deptA, extra: "x" }));
});

test("INV-014 research and industry network: authorized mentoring chains against unlinked browsing", async () => {
  await assert.rejects(() => runExperiment(faculty, "research-industry-network", {}), /unavailable/);
  for (const account of w.s.slice(0, 5)) await setParticipation(as(account), "research-industry-network", true);
  await assert.rejects(() => runExperiment(tenant, "research-industry-network", {}), /unavailable/);
  const seeded = await seededCounts();
  const { result } = await measure(admin, "research-industry-network", { department: w.deptA });
  const directory = 5 * (2 + seeded.mentors) + 5 + 5 * (1 + seeded.listings);
  assert.equal(result.sampleSize, 5);
  assert.deepEqual(values(result), [[round(4 / directory), round(1 / 7)], [100, 25], [Math.round(10 * directory / 5) / 10, 1.4]]);
  assert.match(result.sections[0].items[0].detail, /Linked: 2 suggestions, 0 verified/);
  assert.match(result.sections[0].items[1].detail, /Unlinked browsing: 5 suggestions, 1 verified · Linked: 2 suggestions, 0 verified/);
  if (result.visual?.kind === "river") assert.deepEqual(result.visual.flows.filter(flow => flow.to === "Research teams").map(flow => [flow.from, flow.value, flow.strong]),
    [["Unlinked browsing", 5, 1], ["Linked path", 2, 0]], "row 336: the project network matches the section text");
  else assert.fail("row 336: a project network is drawn");
  assert.match(result.sections[0].items[2].detail, /Linked: 3 suggestions, 1 verified/);
  assert.ok(result.guardrails.every(row => row.ok === true));
  noNames(result);
  // An ended mentor assignment is not a link: ending s4's assignment drops one mentor and one research chain and s4's listing.
  await owner.query("UPDATE mentor_assignment SET ended_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2", [f.institution, w.s[3]]);
  const ended = await measure(admin, "research-industry-network", { department: w.deptA });
  assert.equal(ended.result.comparisons[0].prototype.value, round(1 / 4));
  await setParticipation(as(w.s[0]), "research-industry-network", false);
  assert.ok(values((await measure(admin, "research-industry-network")).result).flat().every(value => value === null));
});

test("INV-006 opportunity equity: eligible reach per department and year, explanation check, decisions", async () => {
  for (const scope of [faculty, student, tenant]) await assert.rejects(() => runExperiment(scope, "opportunity-equity", {}), /unavailable/);
  await assert.rejects(() => runExperiment(hod, "opportunity-equity", { listing: w.listing, department: w.deptA }), /unavailable/);
  const { id: saved, result } = await measure(principal, "opportunity-equity", { listing: w.listing, department: w.deptA });
  assert.equal(result.sampleSize, 6);
  assert.deepEqual(values(result), [[40, 100], [0, 0], [40, null], [null, null]]);
  assert.deepEqual(result.sections[0].items.map(item => [item.title, item.detail]),
    [[`Fictional Lab Department A ${tag} · Year 2`, "5 students · 5 eligible pairs · 2 reached by a notice · 2 applied · 1 offers"]]);
  assert.deepEqual(result.guardrails.map(row => row.ok), [true, true, true, true]);
  if (result.visual?.kind === "funnel") assert.deepEqual(result.visual.stages.map(stage => stage.value), [5, 5, 2, 2, 1], "row 328: the eligibility funnel");
  else assert.fail("row 328: an eligibility funnel is drawn");
  assert.match(result.guardrails[0].detail, new RegExp(`All 6 pairs agree. Example: "You currently take a Fictional Lab Department A ${tag} course."`));
  noNames(result);
  const other = await measure(admin, "opportunity-equity", { listing: w.listing, department: w.deptB });
  assert.deepEqual(values(other.result).slice(0, 2), [[null, null], [100, 0]]);
  assert.equal(other.result.guardrails[2].ok, false, "an application from a student who does not meet the rule is flagged");
  // A department head may measure their own department.
  assert.ok((await measure(hod, "opportunity-equity", { listing: w.listing })).result.sampleSize >= 0);
  // Decisions: once, by the principal or office only.
  await assert.rejects(() => decideExperiment(faculty, saved, { decision: "retain", reason: "Fictional review" }), /unavailable/);
  await assert.rejects(() => decideExperiment(principal, saved, { decision: "retain", reason: "no" }));
  await decideExperiment(principal, saved, { decision: "revise", reason: "Fictional review: add a pilot" });
  await assert.rejects(() => decideExperiment(principal, saved, { decision: "stop", reason: "Fictional second decision" }), /already recorded/);
  assert.equal((await measurement(principal, saved))?.decision, "revise");
  await assert.rejects(() => runExperiment(admin, "opportunity-equity", { listing: "nope" }));
});

test("INV-011 club collaboration: only clubs whose current officers opted in, member counts only", async () => {
  for (const scope of [faculty, hod, student, tenant]) await assert.rejects(() => runExperiment(scope, "club-collaboration", {}), /unavailable/);
  const [s1, s2, s3] = w.s;
  await setParticipation(as(s1), "club-collaboration", true);
  await setParticipation(as(s2), "club-collaboration", true);
  await setParticipation(as(w.s[4]), "club-collaboration", true); // a member who holds no officer post adds no club
  const two = (await measure(admin, "club-collaboration")).result;
  assert.equal(two.sampleSize, 2);
  assert.deepEqual(values(two), [[1, 1], [null, 100], [100, null]]);
  assert.equal(two.sections[0].items[0].detail, "1 shared members · 1 shared events");
  assert.ok(two.guardrails.every(row => row.ok === true));
  noNames(two);
  await setParticipation(as(s3), "club-collaboration", true);
  const three = (await measure(principal, "club-collaboration")).result;
  assert.equal(three.sampleSize, 3);
  assert.deepEqual(values(three), [[3, 3], [null, 100], [100, null]]);
  const pair = (a: number, b: number) => three.sections[0].items.find(item => [`${clubName(a)} and ${clubName(b)}`, `${clubName(b)} and ${clubName(a)}`].includes(item.title))?.detail;
  assert.equal(pair(0, 1), "1 shared members · 1 shared events");
  assert.equal(pair(0, 2), "1 shared members · 1 shared events");
  assert.equal(pair(1, 2), "0 shared members · same department · 1 shared events");
  if (three.visual?.kind === "network") assert.deepEqual([three.visual.nodes.length, three.visual.links.length], [3, 3], "row 333: three clubs, three links");
  else assert.fail("row 333: a community constellation is drawn");
  // An ended officer post removes the club; withdrawal leaves one club and no pair.
  await owner.query("UPDATE club_grant SET ended_at=clock_timestamp() WHERE institution_id=$1 AND club_id=$2", [f.institution, w.clubs[2]]);
  assert.equal((await measure(admin, "club-collaboration")).result.sampleSize, 2);
  await setParticipation(as(s2), "club-collaboration", false);
  const one = (await measure(admin, "club-collaboration")).result;
  assert.equal(one.sampleSize, 1);
  assert.equal(one.guardrails[1].ok, false);
  await assert.rejects(() => runExperiment(admin, "club-collaboration", { anything: "x" }));
});

test("INV-002 knowledge graph: linked authorized sources with versions against universal search", async () => {
  for (const scope of [faculty, student, tenant]) await assert.rejects(() => runExperiment(scope, "knowledge-graph", { query }), /unavailable/);
  await assert.rejects(() => runExperiment(admin, "knowledge-graph", {}));
  const office = (await measure(admin, "knowledge-graph", { query })).result;
  assert.deepEqual(values(office), [[1, 2], [0, 0], [100, 100], [0, 1]]);
  assert.deepEqual(office.sections[0].items.map(item => [item.title, item.source.split(",")[0]]), [[policyTitle, "Policy"], [`Fictional bench booking ${tag}`, "Notice"]]);
  assert.equal(office.sections[0].items[0].source, "Policy, version 1");
  assert.match(office.sections[0].items[1].detail, /names/);
  assert.ok(!JSON.stringify(office).includes("draft wording") && !JSON.stringify(office).includes(`Fictional unpublished ${tag}`), "drafts and unpublished notices never appear");
  assert.ok(office.guardrails.slice(0, 3).every(row => row.ok === true));
  if (office.visual?.kind === "network") assert.deepEqual([office.visual.nodes.map(node => node.group), office.visual.links.length], [["Contains the words", "Reached through a link"], 1],
    "row 324: the knowledge constellation joins the direct match to the linked notice");
  else assert.fail("row 324: a knowledge constellation is drawn");
  // Study materials (10 Dec): the office may now read and share course materials, so choosing a course includes them.
  const withCourse = (await measure(admin, "knowledge-graph", { query, offering: f.offering })).result;
  assert.equal(withCourse.comparisons[1].prototype.value, 1);
  assert.match(withCourse.guardrails[3].detail, /materials were readable/);
  // The department head reads the course's materials, linked by shared rare terms.
  const head = (await measure(hod, "knowledge-graph", { query, offering: f.offering })).result;
  assert.deepEqual(values(head), [[1, 3], [0, 1], [100, 100], [0, 2]]);
  const material = head.sections[0].items.find(item => item.source === "Course material, version 1");
  assert.equal(material?.title, "A course material on the chosen course", "titles readable only by some measurers are withheld");
  assert.equal(material?.href, undefined);
  assert.equal(material?.detail, "both use the same rare terms");
  assert.ok(!JSON.stringify(head).includes("handout"));
});
