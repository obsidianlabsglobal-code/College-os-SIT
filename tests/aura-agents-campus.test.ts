// covers: AGCP-007, AGCP-008, AGCP-009, AGCP-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { AgentPreview } from "../lib/aura/agents/types";
import { assignCase, cases, closeCase, openCase, reopenCase } from "../lib/cases";
import { db } from "../lib/db";
import { decideProject, proposeProject } from "../lib/faculty-records";
import { bookings } from "../lib/operations";
import { changeOpportunity } from "../lib/opportunities";
import { changeOpening } from "../lib/research-openings";
import { changeResearchTeam } from "../lib/research-teams";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, assertLocal, cancel, confirm, owner, run, storedRun } from "./aura-agents-support";

const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const person = (n: string) => `aura-campus-${tag}-${n}`;
const ids = { section: randomUUID(), offering: randomUUID(), labA: randomUUID(), labB: randomUUID(), small: randomUUID(), scope: randomUUID(),
  listing: randomUUID(), cases: [] as string[], projects: [] as string[] };
const synthetic = { teacher: person("teacher"), officer: person("officer"), students: [person("s1"), person("s2"), person("s3")] };
const officerName = `Synthetic Officer ${tag}`;
let faculty: Scope, hod: Scope, admin: Scope, principal: Scope, student: Scope, officer: Scope;

/** College-local (IST) date `d` days from now. */
const day = (d: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + d * 86400000));
const at = (date: string, time: string) => `${date}T${time}:00+05:30`;
const labDay = day(20), conflictDay = day(3);
/** Everything a preview shows except link targets (which carry the workspace query). */
const visible = (preview: AgentPreview) => JSON.stringify({ ...preview, sections: preview.sections.map(s => ({ ...s, items: s.items.map(item => ({ title: item.title, detail: item.detail, tone: item.tone })) })) });
const plain = (preview: AgentPreview) => {
  assert.doesNotMatch(visible(preview), /AG[A-Z]{2}-\d|[0-9a-f]{8}-[0-9a-f]{4}-|_id\b|in_progress|read_|aura\./);
  for (const section of preview.sections) for (const item of section.items) if (item.href) assert.match(item.href, /^\/[a-z]/);
};
const section = (preview: AgentPreview, heading: string | RegExp) => {
  const found = preview.sections.find(s => typeof heading === "string" ? s.heading === heading : heading.test(s.heading));
  assert.ok(found, `missing section ${heading}`);
  return found;
};
const roomRequests = async (room: string, requester: string) => Number((await owner.query(
  "SELECT count(*) FROM facility_booking WHERE institution_id=$1 AND resource_id=$2 AND requester_id=$3 AND state='requested'", [i, room, requester])).rows[0].count);
const session = (room: string, from: string, to: string) => owner.query(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
  VALUES ($1,gen_random_uuid(),$2,$3,$4,$5,tstzrange($6::timestamptz,$7::timestamptz),'published',$4,now())`, [i, ids.offering, ids.section, synthetic.teacher, room, from, to]);
const approved = (room: string, from: string, to: string) => owner.query(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,purpose,slot,state,decided_by,reason)
  VALUES ($1,$2,$3,'Fictional',tstzrange($4::timestamptz,$5::timestamptz),'approved',$6,'Fictional')`, [i, room, synthetic.teacher, from, to, admin.account]);

before(async () => {
  assertLocal();
  [faculty, hod, admin, principal, student] = await Promise.all(["faculty", "hod", "admin", "principal", "student"].map(alias => actor(alias)));
  officer = { role: "admin", account: synthetic.officer, institution: i };
  for (const [id, name] of [[synthetic.teacher, `Synthetic Teacher ${tag}`], [synthetic.officer, officerName], ...synthetic.students.map((id, n) => [id, `Synthetic Student ${tag} ${n}`])])
    await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,false)`, [id, name, `${id}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'admin')", [i, synthetic.officer]);
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, ids.section, `Section ${tag}`]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, ids.offering, fixtures.course, ids.section, fixtures.term]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,$2,unnest($3::text[]),'student'", [i, ids.offering, synthetic.students]);
  await owner.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES
    ($1,$2,$3,'room','Fictional block',99999),($1,$4,$5,'room','Fictional block',99995),($1,$6,$7,'room','Fictional annexe',2),($1,$8,$9,'equipment','Fictional store',NULL)`,
  [i, ids.labA, `Lab A ${tag}`, ids.labB, `Lab B ${tag}`, ids.small, `Room R ${tag}`, ids.scope, `Oscilloscope ${tag}`]);
});

async function cleanUp() {
  const rooms = [ids.labA, ids.labB, ids.small, ids.scope];
  await owner.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=ANY($2::uuid[])", [i, rooms]);
  await owner.query("DELETE FROM class_session WHERE institution_id=$1 AND offering_id=$2", [i, ids.offering]);
  await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND offering_id=$2", [i, ids.offering]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, rooms]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2", [i, ids.offering]);
  await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [i, ids.offering]);
  await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=$2", [i, ids.section]);
  await owner.query("DELETE FROM case_note WHERE institution_id=$1 AND case_id=ANY($2::uuid[])", [i, ids.cases]);
  await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, ids.cases]);
  for (const table of ["research_team_member", "research_team", "research_opening", "research_milestone"])
    await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND project_id=ANY($2::uuid[])`, [i, ids.projects]);
  await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, ids.projects]);
  await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=$2", [i, ids.listing]);
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2", [i, synthetic.officer]);
  // The synthetic office member acted on a case, so the audit trail keeps their (now post-less) account.
  await owner.query(`DELETE FROM "user" u WHERE u.id LIKE 'aura-campus-%' AND u.email LIKE '%@nexus.example.invalid'
    AND NOT EXISTS (SELECT 1 FROM audit_event e WHERE e.actor_id=u.id) AND NOT EXISTS (SELECT 1 FROM membership m WHERE m.account_id=u.id)`);
}
after(async () => {
  try { await cleanUp(); } finally { await Promise.all([owner.end(), db.end()]); }
});

test("AGCP-007 finds the earliest free lab slot, then saves exactly one room request for the office only after confirmation", async () => {
  await session(ids.labA, at(labDay, "09:00"), at(labDay, "11:00"));
  await approved(ids.labB, at(labDay, "09:00"), at(labDay, "10:00"));
  const input = { date: labDay, minutes: 90, purpose: `Sensor calibration ${tag}`, capacity: 99990, from: "09:00", until: "17:00" };
  const first = await run(faculty, "aura.campus.laboratory-resource", input);
  assert.equal(first.state, "awaiting_approval");
  assert.equal(first.mode, "deterministic");
  assert.equal(first.action, "room_request");
  assert.deepEqual(first.tools, ["read_bookable_rooms", "read_my_bookings", "read_taken_times", "read_taken_times"]);
  const free = section(first.preview, /^Free times on /);
  assert.deepEqual(free.items.map(item => item.title), [`Lab B ${tag} · Fictional block · 99995 seats`, `Lab A ${tag} · Fictional block · 99999 seats`]);
  assert.match(free.items[0].detail, /^Free 10:00\sam–5:00\spm$/);
  assert.match(free.items[1].detail, /^Free 11:00\sam–5:00\spm$/);
  assert.equal(first.preview.draft?.title, `Room request: Lab B ${tag}`);
  assert.match(first.preview.draft!.body, /When: .*, 10:00\sam–11:30\sam \(90 minutes\)/);
  assert.match(first.preview.draft!.body, new RegExp(`Purpose: Sensor calibration ${tag}`));
  assert.match(first.preview.summary, new RegExp(`^Earliest free slot: Lab B ${tag}`));
  assert.ok(first.preview.sources.includes("Rooms and labs"));
  assert.ok(first.preview.assumptions?.some(line => /India Standard Time/.test(line)));
  plain(first.preview);

  assert.equal(await roomRequests(ids.labB, faculty.account), 0, "nothing is requested before confirmation");
  const ref = await confirm(faculty, first.id);
  assert.ok(ref);
  assert.equal(await roomRequests(ids.labB, faculty.account), 1);
  assert.equal(await confirm(faculty, first.id), ref, "confirming twice returns the same request");
  assert.equal(await roomRequests(ids.labB, faculty.account), 1);
  const saved = (await bookings(faculty)).find(b => b.id === ref);
  assert.equal(saved?.room, `Lab B ${tag}`);
  assert.equal(saved?.state, "requested");
  assert.equal(new Date(saved!.starts_at).getTime(), Date.parse(at(labDay, "10:00")));
  assert.equal(new Date(saved!.ends_at).getTime(), Date.parse(at(labDay, "11:30")));
  const stored = await storedRun(faculty, first.id);
  assert.equal(stored.state, "succeeded");
  assert.deepEqual([stored.outcome_kind, stored.outcome_ref], ["room_request", ref]);

  // The caller's own waiting request now counts as taken, so the next search moves to Lab A; cancelling saves nothing.
  const second = await run(faculty, "aura.campus.laboratory-resource", input);
  assert.equal(second.preview.draft?.title, `Room request: Lab A ${tag}`);
  assert.match(second.preview.draft!.body, /11:00\sam–12:30\spm/);
  assert.deepEqual(section(second.preview, "Your requests already waiting that day").items.map(item => item.title), [`Lab B ${tag}`]);
  await cancel(faculty, second.id);
  assert.equal(await roomRequests(ids.labA, faculty.account), 0);
  assert.equal((await storedRun(faculty, second.id)).state, "cancelled");

  // If the slot is taken between preview and confirmation, nothing is saved.
  const third = await run(faculty, "aura.campus.laboratory-resource", input);
  await approved(ids.labA, at(labDay, "11:00"), at(labDay, "12:00"));
  await assert.rejects(confirm(faculty, third.id), /free times changed/);
  assert.equal(await roomRequests(ids.labA, faculty.account), 0);
  assert.equal((await storedRun(faculty, third.id)).state, "awaiting_approval");
});

test("AGCP-007 shows equipment status to department heads only, and refuses other roles, workspaces and bad input", async () => {
  const input = { date: labDay, minutes: 60, purpose: `Practical ${tag}`, room: ids.small, equipment: `scope ${tag}` };
  const asHod = await run(hod, "aura.campus.laboratory-resource", { ...input, equipment: `oscilloscope ${tag}` });
  assert.deepEqual(asHod.tools, ["read_bookable_rooms", "read_my_bookings", "read_taken_times", "read_equipment_status"]);
  const kit = section(asHod.preview, `Equipment matching "oscilloscope ${tag}"`);
  assert.deepEqual(kit.items.map(item => [item.title, item.tone]), [[`Oscilloscope ${tag} · Fictional store`, "ok"]]);
  assert.match(kit.items[0].detail, /^Available now · issued by the office desk$/);
  assert.equal(asHod.preview.draft?.title, `Room request: Room R ${tag}`);
  plain(asHod.preview);
  const asFaculty = await run(faculty, "aura.campus.laboratory-resource", { ...input, equipment: `oscilloscope ${tag}` });
  const hidden = section(asFaculty.preview, `Equipment matching "oscilloscope ${tag}"`);
  assert.deepEqual(hidden.items, []);
  assert.match(hidden.empty!, /department heads and the office/);
  await cancel(hod, asHod.id);
  await cancel(faculty, asFaculty.id);

  for (const who of [admin, principal, student]) await assert.rejects(run(who, "aura.campus.laboratory-resource", input), /unavailable/);
  await assert.rejects(run({ ...faculty, institution: fixtures.otherInstitution }, "aura.campus.laboratory-resource", input), /unavailable/);
  await assert.rejects(run(faculty, "aura.campus.laboratory-resource", { ...input, supervisor: faculty.account }), /Unrecognized/);
  await assert.rejects(run(faculty, "aura.campus.laboratory-resource", { ...input, from: "17:00", until: "09:00" }), /after the earliest/);
  await assert.rejects(run(faculty, "aura.campus.laboratory-resource", { ...input, minutes: 120, from: "09:00", until: "10:00" }), /shorter than/);
  await assert.rejects(run(faculty, "aura.campus.laboratory-resource", { ...input, room: undefined, capacity: 100000 }), /No room or lab matches/);
});

test("AGCP-008 lists double bookings, over-capacity classes and sittings, and waiting requests that clash, for the office and principal", async () => {
  await session(ids.small, at(conflictDay, "10:00"), at(conflictDay, "11:00"));
  await owner.query(`INSERT INTO exam_sitting (institution_id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
    VALUES ($1,$2,$3,'internal',$4,tstzrange($5::timestamptz,$6::timestamptz),$7,$8,'published',$8,now())`,
  [i, ids.offering, ids.section, `Midterm ${tag}`, at(conflictDay, "10:30"), at(conflictDay, "11:30"), ids.small, synthetic.teacher]);
  await owner.query(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,purpose,slot) VALUES ($1,$2,$3,'Fictional',tstzrange($4::timestamptz,$5::timestamptz))`,
    [i, ids.small, faculty.account, at(conflictDay, "10:15"), at(conflictDay, "10:45")]);
  const room = `Room R ${tag}`;
  for (const who of [admin, principal]) {
    const answer = await run(who, "aura.campus.allocation-conflicts", { days: 7 });
    assert.equal(answer.state, "answered");
    assert.deepEqual(answer.tools, ["read_allocation_conflicts", "read_room_planning"]);
    const twice = section(answer.preview, "Rooms held twice at once").items.filter(item => item.title.startsWith(`${room}:`));
    assert.equal(twice.length, 1);
    assert.match(twice[0].title, new RegExp(`Section ${tag} and Midterm ${tag}$`));
    assert.match(twice[0].detail, /10:30\sam–11:00\sam · a class overlaps an exam sitting$/);
    assert.match(twice[0].href!, /^\/timetable\?/);
    const crowded = section(answer.preview, "More students than seats").items.filter(item => item.title.startsWith(`${room} (2 seats):`));
    assert.deepEqual(crowded.map(item => item.detail.split(" · ")[0]), ["3 students enrolled, 1 over", "3 students enrolled, 1 over"]);
    assert.ok(crowded.some(item => item.title.endsWith(`Midterm ${tag}`) && /^3 students enrolled, 1 over · exam sitting /.test(item.detail)));
    assert.ok(crowded.some(item => item.title.endsWith(`Section ${tag}`) && /· 1 class, next /.test(item.detail)));
    const waiting = section(answer.preview, "Waiting room requests that clash").items.filter(item => item.title.startsWith(`${room}:`));
    assert.equal(waiting.length, 1);
    assert.match(waiting[0].detail, /^Overlaps a class and an exam sitting\. The office decides the request\.$/);
    assert.match(answer.preview.summary, /^Over the next 7 days: \d+ double booking/);
    assert.ok(answer.preview.sources.includes("Published exam sittings"));
    assert.ok(answer.preview.sections.length <= 7);
    plain(answer.preview);
  }
  for (const who of [faculty, hod, student]) await assert.rejects(run(who, "aura.campus.allocation-conflicts"), /unavailable/);
  await assert.rejects(run({ ...admin, institution: fixtures.otherInstitution }, "aura.campus.allocation-conflicts"), /unavailable/);
  await assert.rejects(run(admin, "aura.campus.allocation-conflicts", { days: 7, room: ids.small }), /Unrecognized/);
  await assert.rejects(run(admin, "aura.campus.allocation-conflicts", { days: 61 }));
});

test("AGCP-009 summarises the repair and safety backlog by age and owner with reopened items, read-only", async () => {
  const open = async (kind: "facility" | "safety", title: string) => {
    const id = await openCase(faculty, { kind, title, body: "Fictional report for an agent test." });
    ids.cases.push(id);
    return id;
  };
  const stale = await open("facility", `Leaking tap ${tag}`), reopened = await open("facility", `Flickering light ${tag}`);
  await open("facility", `Loose tile ${tag}`);
  const hazard = await open("safety", `Blocked exit ${tag}`);
  await assignCase(admin, { case: stale, assignee: synthetic.officer });
  await assignCase(admin, { case: reopened, assignee: synthetic.officer });
  await closeCase(officer, { case: reopened, outcome: "resolved", reason: "Replaced the tube." });
  await reopenCase(faculty, { case: reopened, reason: "Still flickering." });
  await owner.query("UPDATE case_record SET created_at=now()-interval '20 days 1 hour' WHERE institution_id=$1 AND id=$2", [i, stale]);
  await owner.query("UPDATE case_record SET created_at=now()-interval '3000 days' WHERE institution_id=$1 AND id=$2", [i, hazard]);

  const answer = await run(admin, "aura.campus.service-backlog", { older: 7 });
  assert.equal(answer.state, "answered");
  assert.equal(answer.action, null);
  assert.deepEqual(answer.tools, ["read_repair_summary", "read_repair_cases", "read_safety_reports", "read_safety_summary", "read_service_queue"]);
  assert.deepEqual(answer.preview.sections.map(s => s.heading), ["Backlog at a glance", "Open repairs by age", "Open repairs by owner", "Reopened repairs",
    "Repairs open longer than 7 days", "Open safety reports, oldest first"]);
  const mine = section(answer.preview, "Open repairs by owner").items.find(item => item.title === officerName);
  assert.equal(mine?.detail, "2 repairs, oldest 20 days");
  assert.equal(mine?.tone, "attention");
  const back = section(answer.preview, "Reopened repairs").items.find(item => item.title === `Flickering light ${tag}`);
  assert.equal(back?.detail, `Reopened once · in progress · ${officerName}`);
  const old = section(answer.preview, "Repairs open longer than 7 days").items.find(item => item.title === `Leaking tap ${tag}`);
  assert.equal(old?.detail, `20 days open · open · ${officerName}`);
  assert.ok(!section(answer.preview, "Repairs open longer than 7 days").items.some(item => item.title === `Loose tile ${tag}`));
  assert.equal(section(answer.preview, "Open repairs by age").items.length, 4);
  const repairsOpen = (await cases(admin, "facility")).filter(row => row.state === "open" || row.state === "in_progress").length;
  assert.match(section(answer.preview, "Backlog at a glance").items[0].detail, new RegExp(`^${repairsOpen} open`));
  const safety = section(answer.preview, "Open safety reports, oldest first").items[0];
  assert.deepEqual([safety.title, safety.detail, safety.tone], [`Blocked exit ${tag}`, "3000 days open · open · Nobody assigned · escalated", "attention"]);
  assert.match(answer.preview.summary, /^\d+ open items?: \d+ estate repairs, \d+ safety reports and \d+ service requests\.$/);
  plain(answer.preview);

  const asPrincipal = await run(principal, "aura.campus.service-backlog");
  assert.deepEqual(asPrincipal.tools, ["read_repair_summary", "read_safety_reports", "read_safety_summary", "read_service_queue"]);
  assert.deepEqual(asPrincipal.preview.sections.map(s => s.heading), ["Backlog at a glance", "Repairs needing attention", "Open safety reports, oldest first"]);
  assert.equal(section(asPrincipal.preview, "Open safety reports, oldest first").items[0].title, `Blocked exit ${tag}`);
  plain(asPrincipal.preview);

  for (const who of [faculty, hod, student]) await assert.rejects(run(who, "aura.campus.service-backlog"), /unavailable/);
  await assert.rejects(run({ ...admin, institution: fixtures.otherInstitution }, "aura.campus.service-backlog"), /unavailable/);
  await assert.rejects(run(admin, "aura.campus.service-backlog", { older: 7, kind: "facility" }), /Unrecognized/);
});

test("AGCP-010 prepares a scoped coordination plan from the research records each role may already read", async () => {
  const approvedTitle = `Photonic sensing ${tag}`, pendingTitle = `Photonic packaging ${tag}`;
  const lead = await proposeProject(faculty, { department: fixtures.department, title: approvedTitle, summary: `Fictional lattice work ${tag}.` });
  const pending = await proposeProject(faculty, { department: fixtures.department, title: pendingTitle, summary: "Fictional packaging study." });
  ids.projects.push(lead, pending);
  await decideProject(hod, { project: lead, decision: "approve", reason: "Fits the department plan." });
  await changeOpening(hod, { operation: "publish", project: lead, expected: 0, title: `Student role in photonics ${tag}`, summary: "Fictional opening.", deadline: day(30) });
  await changeResearchTeam(faculty, { operation: "create", project: lead, title: `Photonics team ${tag}`, capacity: 2 });
  await changeOpportunity(admin, { operation: "publish", id: ids.listing, kind: "research", title: `Photonic imaging fellowship ${tag}`, sponsor: "Fictional Optics Trust",
    eligibility: "Fictional eligibility.", source: "https://example.org/fictional", deadline: day(10), verified: "on" });
  const input = { topic: `photonic ${tag}`, partner: "Fictional Optics Ltd" };

  const asHod = await run(hod, "aura.campus.research-coordination", input);
  assert.equal(asHod.state, "answered");
  assert.deepEqual(asHod.tools, ["read_research_projects", "read_research_openings"]);
  assert.deepEqual(asHod.preview.sections.map(s => s.heading), ["Matching research projects", "Who to involve", "Student openings and teams", "Open questions"]);
  const found = section(asHod.preview, "Matching research projects").items;
  assert.deepEqual(found.slice(0, 2).map(item => item.title).sort(), [pendingTitle, approvedTitle].sort());
  assert.match(found.find(item => item.title === approvedTitle)!.detail, /led by Riya Rao · approved$/);
  assert.match(found.find(item => item.title === pendingTitle)!.detail, /awaiting department approval$/);
  assert.deepEqual(section(asHod.preview, "Student openings and teams").items.map(item => item.title), [`Student role in photonics ${tag}`]);
  const who = section(asHod.preview, "Who to involve").items.map(item => item.title);
  assert.ok(who.includes("Riya Rao") && who.includes("Fictional Optics Ltd") && who.includes("Principal and office"));
  const questions = section(asHod.preview, "Open questions").items.map(item => item.title);
  assert.ok(questions.includes(`${approvedTitle}: may it be shared outside the department?`));
  assert.ok(questions.includes(`${pendingTitle}: not yet approved`));
  assert.ok(questions.includes(`${approvedTitle}: no open milestone`));
  assert.ok(questions.includes("What would Fictional Optics Ltd contribute?"));
  assert.ok(asHod.preview.assumptions?.some(line => line === `Matched on the words: photonic, ${tag}.`));
  plain(asHod.preview);

  const asFaculty = await run(faculty, "aura.campus.research-coordination", input);
  assert.deepEqual(asFaculty.tools, ["read_research_projects", "read_research_teams"]);
  const team = section(asFaculty.preview, "Student openings and teams").items;
  assert.deepEqual(team.map(item => [item.title, item.detail]), [[`Photonics team ${tag}`, `Team for ${approvedTitle} · 0 of 2 places taken`]]);
  plain(asFaculty.preview);

  const asAdmin = await run(admin, "aura.campus.research-coordination", input);
  assert.deepEqual(asAdmin.tools, ["read_external_listings", "read_external_listings", "read_external_listings"]);
  assert.deepEqual(section(asAdmin.preview, "Matching research projects").items, []);
  const listing = section(asAdmin.preview, "Open external listings").items.find(item => item.title === `Photonic imaging fellowship ${tag}`);
  assert.match(listing!.detail, /^research · Fictional Optics Trust · closes /);
  assert.ok(section(asAdmin.preview, "Open questions").items.some(item => item.title === `Photonic imaging fellowship ${tag}: closes soon`));
  assert.ok(!visible(asAdmin.preview).includes("example.org"), "listing source links are not repeated");
  plain(asAdmin.preview);

  // The principal sees only projects disclosed to the institution; this one stays within its department.
  const asPrincipal = await run(principal, "aura.campus.research-coordination", input);
  assert.deepEqual(asPrincipal.tools, ["read_research_projects"]);
  assert.ok(!visible(asPrincipal.preview).includes(approvedTitle));

  await assert.rejects(run(student, "aura.campus.research-coordination", input), /unavailable/);
  await assert.rejects(run({ ...hod, institution: fixtures.otherInstitution }, "aura.campus.research-coordination", input), /unavailable/);
  await assert.rejects(run(hod, "aura.campus.research-coordination", { ...input, contact: "someone" }), /Unrecognized/);
  await assert.rejects(run(hod, "aura.campus.research-coordination", { topic: "the research and industry" }), /key word/);
});
