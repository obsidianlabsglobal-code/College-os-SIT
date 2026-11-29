// covers: AGOF-006, AGOF-007, AGOF-008, AGOF-009, AGOF-010
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import { administrationServicesAgents } from "../lib/aura/agents/administration-services";
import { db } from "../lib/db";
import { draftExam, exams } from "../lib/exams";
import { policyVersions } from "../lib/policies";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, assertLocal, auditCount, cancel, confirm, owner, previewText, run, type StoredRun } from "./aura-agents-support";

// Fictional records only. Every record is created here with a random tag so the file passes when run twice.
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const word = `kelvanite${tag.replace(/\d/g, d => "ghijklmnop"[Number(d)])}q`; // a made-up word no other record contains
const PROCUREMENT = "aura.administration.procurement-comparison", EXAMS = "aura.administration.examination-planning",
  KNOWLEDGE = "aura.administration.policy-knowledge", WORKFLOW = "aura.administration.workflow-design", LIBRARY = "aura.administration.library-assistant";
// Links carry the workspace query; everything people read must be free of record ids, registry ids and raw keys.
const plain = (preview: StoredRun["preview"]) => assert.doesNotMatch(JSON.stringify(preview, (k, v) => k === "href" ? undefined : v),
  /AG[A-Z]{2}-\d|[0-9a-f]{8}-[0-9a-f]{4}-|_id\b|\b[a-z]+_[a-z]+\b|aura\./);
const section = (preview: StoredRun["preview"], heading: string) => {
  const found = preview.sections.find(s => s.heading === heading);
  assert.ok(found, `missing section ${heading}`);
  return found;
};
const other = (scope: Scope): Scope => ({ ...scope, institution: fixtures.otherInstitution });

let admin: Scope, principal: Scope, hod: Scope, faculty: Scope, student: Scope, teacher: Scope;
const synthetic: string[] = [];
async function person(name: string, role: "admin" | "faculty" | "student") {
  const id = `aura-office-b-${tag}-${synthetic.length}`;
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,false)`, [id, name, `${id}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,$3)", [i, id, role]);
  synthetic.push(id);
  return id;
}

before(async () => {
  assertLocal();
  [principal, hod, faculty, student] = await Promise.all(["principal", "hod", "faculty", "student"].map(alias => actor(alias)));
  // Fictional office, student and teacher accounts of this file's own, so other files' runs never count against their hourly limit.
  admin = { institution: i, role: "admin", account: await person(`Synthetic office ${tag}`, "admin") };
  student = { institution: i, role: "student", account: await person(`Synthetic student ${tag}`, "student") };
  teacher = { institution: i, role: "faculty", account: await person(`Synthetic teacher ${tag}`, "faculty") };
});
// The runtime allows 30 runs an hour per person; age only this file's own runs so repeated runs stay under it.
beforeEach(async () => {
  await owner.query(`UPDATE aura_agent_run SET created_at=created_at-interval '2 hours' WHERE institution_id=$1 AND agent=ANY($2)
    AND created_at > clock_timestamp()-interval '1 hour'`, [i, administrationServicesAgents.map(agent => agent.id)]);
});
after(async () => {
  // Synthetic people stop being current members so other workspaces' lists stay as they were; records remain for audit.
  await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=ANY($2) AND ended_at IS NULL", [i, synthetic]);
  await owner.query("UPDATE custody_loan SET returned_at=clock_timestamp(),condition='good' WHERE institution_id=$1 AND borrower_id=ANY($2) AND returned_at IS NULL", [i, synthetic]);
  await Promise.all([owner.end(), db.end()]);
});

test("AGOF-006 ranks compliant quotes, finds the lowest, flags budget and shows matching equipment, without buying anything", async () => {
  await owner.query("INSERT INTO campus_resource (institution_id,name,kind,location) VALUES ($1,$2,'equipment','Fictional lab')", [i, `Spectrum ${word} analyser`]);
  const quotes = ["Vendor Alpha; 50,000; 2; 14; 12; yes", "Vendor Bravo; ₹45000; 2; 30; 12; yes", "Vendor Charlie; 40000; 2; 7; 24; no", "Vendor Delta | 52000 | 2 | 3 | 36 | Yes"].join("\n");
  const answer = await run(admin, PROCUREMENT, { item: `Spectrum ${word} analyser`, quotes, budget: "100000" });
  assert.equal(answer.state, "answered");
  assert.equal(answer.mode, "deterministic");
  assert.equal(answer.action, null);
  assert.deepEqual(answer.tools, ["read_equipment_status"]);
  const ranking = section(answer.preview, "Ranking of quotes that meet the specification").items;
  assert.deepEqual(ranking.map(item => item.title), ["1. Vendor Delta", "2. Vendor Bravo", "3. Vendor Alpha"]);
  assert.match(ranking[0].detail, /^Score 91\.9 of 100 · total ₹1,04,000\.00 \(₹52,000\.00 × 2\) · delivery in 3 days · warranty 36 months · over budget$/);
  assert.match(ranking[1].detail, /^Score 69\.2 of 100 · total ₹90,000\.00/);
  assert.match(ranking[2].detail, /^Score 66 of 100 · total ₹1,00,000\.00/);
  assert.deepEqual(section(answer.preview, "Quotes that do not meet the specification").items.map(item => item.title), ["Vendor Charlie"]);
  const notes = section(answer.preview, "Notes").items;
  assert.deepEqual(notes.map(note => note.title), ["Lowest quote that meets the specification", "The cheapest quote does not meet the specification",
    "The top-ranked quote is not the lowest", "Over the budget"]);
  assert.equal(notes[0].detail, "Vendor Bravo at ₹90,000.00");
  assert.match(notes[2].detail, /Vendor Delta costs ₹14,000\.00 more than Vendor Bravo/);
  assert.match(notes[3].detail, /^Vendor Delta is above ₹1,00,000\.00\.$/);
  assert.ok(section(answer.preview, "Current equipment with a similar name").items.some(item => item.title === `Spectrum ${word} analyser` && /available/.test(item.detail)));
  assert.match(answer.preview.summary, /Vendor Delta ranks first.*Vendor Bravo is the lowest.*Nothing has been ordered/);
  assert.ok(answer.preview.assumptions?.some(line => /places no order and commits no money/.test(line)));
  plain(answer.preview);
  assert.equal(await auditCount(admin, answer.id, "aura.agent_answer_prepared"), 1);

  // Different quantities compare per unit; weights change the ranking; nothing meeting the spec is said plainly.
  const perUnit = await run(admin, PROCUREMENT, { item: "Chairs", quotes: "One; 900; 10; 5; 0; yes\nTwo; 800; 40; 5; 0; yes", priceWeight: "100", deliveryWeight: "0", warrantyWeight: "0" });
  assert.deepEqual(section(perUnit.preview, "Ranking of quotes that meet the specification").items.map(item => item.title), ["1. Two", "2. One"]);
  assert.ok(section(perUnit.preview, "Notes").items.some(note => note.title === "Quantities differ"));
  const none = await run(admin, PROCUREMENT, { item: "Chairs", quotes: "One; 900; 10; 5; 0; no\nTwo; 800; 10; 5; 0; no" });
  assert.match(none.preview.summary, /none meets the specification/);

  await assert.rejects(run(admin, PROCUREMENT, { item: "Chairs", quotes: "Only one; 900; 10; 5; 0; yes" }), /between two and five/);
  await assert.rejects(run(admin, PROCUREMENT, { item: "Chairs", quotes: "One; 900; 10; 5; 0; yes\nTwo; cheap; 10; 5; 0; yes" }), /Quote 2: enter the unit price/);
  await assert.rejects(run(admin, PROCUREMENT, { item: "Chairs", quotes: "One; 1; 1; 1; 1; yes\nTwo; 1; 1; 1; 1; yes", priceWeight: "0", deliveryWeight: "0", warrantyWeight: "0" }), /weight above zero/);
  await assert.rejects(run(admin, PROCUREMENT, { item: "Chairs", quotes: "One; 1; 1; 1; 1; yes\nTwo; 1; 1; 1; 1; yes", order: true }), /Unrecognized/);
  for (const denied of [hod, faculty, principal, other(admin)]) await assert.rejects(run(denied, PROCUREMENT, { item: "Chairs", quotes: "One; 1; 1; 1; 1; yes\nTwo; 1; 1; 1; 1; yes" }), /unavailable/);
});

test("AGOF-007 proposes the closest free room and a duty rotation that skips the course's teachers and busy faculty; confirm saves one draft sitting", async () => {
  const block = `Exam block ${tag}`;
  const { rows: [sec] } = await owner.query<{ id: string }>("INSERT INTO section (institution_id,name) VALUES ($1,$2) RETURNING id", [i, `Planning section ${tag}`]);
  const { rows: [off] } = await owner.query<{ id: string }>("INSERT INTO offering (institution_id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4) RETURNING id",
    [i, fixtures.course, sec.id, fixtures.term]);
  const teacher = await person(`Aaaa Teacher ${tag}`, "faculty"), busy = await person(`Aaaa Busy ${tag}`, "faculty");
  const loaded = await person(`Aaaa Alpha ${tag}`, "faculty"), free = await person(`Aaaa Beta ${tag}`, "faculty");
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, off.id, teacher]);
  for (let n = 0; n < 4; n++) await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, off.id, await person(`Planning student ${tag} ${n}`, "student")]);
  const room = async (name: string, capacity: number) => (await owner.query<{ id: string }>(
    "INSERT INTO campus_resource (institution_id,name,kind,location,capacity) VALUES ($1,$2,'room',$3,$4) RETURNING id", [i, `${name} ${tag}`, block, capacity])).rows[0].id;
  const [, exact, , big, classroom] = [await room("Small room", 3), await room("Exact room", 4), await room("Fit room", 5), await room("Big hall", 40), await room("Lecture room", 50)];

  const day = new Date(Date.now() + (60 + Math.floor(Math.random() * 200)) * 864e5).toISOString().slice(0, 10);
  const start = `${day}T10:00`, slot = `[${day}T10:00:00+05:30,${day}T13:00:00+05:30)`;
  await owner.query(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,purpose,slot,state,decided_by) VALUES ($1,$2,$3,'Fictional seminar',$4,'approved',$3)`,
    [i, exact, admin.account, slot]);
  await owner.query(`INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
    SELECT $1,gen_random_uuid(),o.id,o.section_id,$3,$4,$5::tstzrange,'published',$3,now() FROM offering o WHERE o.institution_id=$1 AND o.id=$2`,
  [i, fixtures.otherOffering, busy, classroom, `[${day}T10:30:00+05:30,${day}T11:30:00+05:30)`]);
  // One earlier duty for the alphabetically first free teacher, so the rotation must prefer the one with none.
  await draftExam(admin, { offering: fixtures.otherOffering, kind: "internal", title: `Earlier duty ${tag}`, start: `${day}T15:00`, end: `${day}T16:00`, room: big, invigilator: loaded });

  const title = `Internal test ${tag}`;
  const input = { offering: off.id, kind: "internal", title, start, minutes: "180", location: block };
  const sittings = async () => Number((await owner.query("SELECT count(*) FROM exam_sitting WHERE institution_id=$1 AND title=$2", [i, title])).rows[0].count);
  const planned = await run(admin, EXAMS, input);
  assert.equal(planned.state, "awaiting_approval");
  assert.equal(planned.action, "draft_exam_sitting");
  assert.deepEqual(planned.tools, ["read_exam_options", "read_exam_sittings", "read_active_faculty", "read_exam_slot"]);
  const proposed = section(planned.preview, "Proposed sitting").items;
  assert.match(proposed.find(item => item.title === "Course")!.detail, new RegExp(`Planning section ${tag} · 4 enrolled students$`));
  assert.equal(proposed.find(item => item.title === "Room")!.detail, `Fit room ${tag} · ${block} · seats 5 for 4 students`);
  assert.equal(proposed.find(item => item.title === "Chief invigilator")!.detail, `Aaaa Beta ${tag} · 0 upcoming duties before this one`);
  assert.equal(proposed.some(item => item.title === "Cannot be saved yet"), false);
  const rotation = section(planned.preview, "Invigilator rotation (fewest upcoming duties first)").items.map(item => item.title);
  assert.equal(rotation[0], `Aaaa Beta ${tag}`);
  assert.ok(!rotation.includes(`Aaaa Teacher ${tag}`) && !rotation.includes(`Aaaa Busy ${tag}`));
  if (rotation.includes(`Aaaa Alpha ${tag}`)) assert.ok(rotation.indexOf(`Aaaa Alpha ${tag}`) > 0);
  const left = section(planned.preview, "Left out of the rotation").items;
  assert.ok(left.some(item => item.title === `Aaaa Teacher ${tag}` && item.detail === "teaches this course"));
  assert.ok(left.some(item => item.title === `Aaaa Busy ${tag}` && item.detail === "has a class or another sitting at this time"));
  const rooms = Object.fromEntries(section(planned.preview, "Other rooms considered").items.map(item => [item.title, item.detail]));
  assert.deepEqual(rooms, {
    [`Small room ${tag}`]: `${block} · seats only 3`, [`Exact room ${tag}`]: `${block} · an approved booking holds the room`,
    [`Big hall ${tag}`]: `${block} · free, seats 40; a closer fit was chosen`, [`Lecture room ${tag}`]: `${block} · a class is in the room at this time`,
  });
  assert.match(planned.preview.summary, /Confirming saves a draft sitting; publishing stays with the exam cell/);
  plain(planned.preview);

  assert.equal(await sittings(), 0);
  const cancelled = await run(admin, EXAMS, input);
  assert.equal(await cancel(admin, cancelled.id), null);
  assert.equal(await sittings(), 0);
  await assert.rejects(confirm(faculty, planned.id), /unavailable/);
  const ref = await confirm(admin, planned.id);
  assert.ok(ref);
  assert.equal(await sittings(), 1);
  const saved = (await exams(admin)).find(row => row.id === ref);
  assert.ok(saved);
  assert.equal(saved.state, "draft");
  assert.equal(saved.room, `Fit room ${tag}`);
  assert.equal(saved.invigilator_id, free);
  assert.equal(saved.finish.getTime() - saved.start.getTime(), 180 * 60000);
  assert.equal(await confirm(admin, planned.id), ref);
  assert.equal(await sittings(), 1);

  // The saved draft now holds the fit room and the section: a fresh plan for the same slot is blocked and saves nothing.
  const clash = await run(admin, EXAMS, { ...input, title: `${title} again` });
  assert.ok(section(clash.preview, "Proposed sitting").items.some(item => item.detail === "The section already has a class or another sitting at this time."));
  await assert.rejects(confirm(admin, clash.id), /section already has/);
  // A plan whose records change before confirmation is refused rather than saved differently from what was shown.
  const later = `${day}T14:00`;
  const stale = await run(admin, EXAMS, { ...input, title: `${title} later`, start: later, minutes: "60" });
  assert.match(section(stale.preview, "Proposed sitting").items.find(item => item.title === "Room")!.detail, new RegExp(`^Exact room ${tag}`));
  await owner.query(`INSERT INTO facility_booking (institution_id,resource_id,requester_id,purpose,slot,state,decided_by) VALUES ($1,$2,$3,'Fictional seminar',$4,'approved',$3)`,
    [i, exact, admin.account, `[${day}T14:00:00+05:30,${day}T15:00:00+05:30)`]);
  await assert.rejects(confirm(admin, stale.id), /changed since this plan was prepared/);
  const nowhere = await run(admin, EXAMS, { ...input, title: `${title} nowhere`, start: `${day}T17:00`, minutes: "60", location: `Nowhere ${tag}` });
  assert.match(nowhere.preview.summary, /No free room in that location seats all 4 enrolled students/);
  await assert.rejects(confirm(admin, nowhere.id), /No free room/);
  for (const t of [`${title} again`, `${title} later`, `${title} nowhere`])
    assert.equal(Number((await owner.query("SELECT count(*) FROM exam_sitting WHERE institution_id=$1 AND title=$2", [i, t])).rows[0].count), 0);

  await assert.rejects(run(admin, EXAMS, { ...input, kind: "external" }), /official source/);
  await assert.rejects(run(admin, EXAMS, { ...input, room: big }), /Unrecognized/);
  for (const denied of [faculty, hod, principal, student, other(admin)]) await assert.rejects(run(denied, EXAMS, input), /unavailable/);

  // Remove the planning section so the department boards in later suites show only the seeded sections.
  await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND offering_id=$2", [i, off.id]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2", [i, off.id]);
  await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [i, off.id]);
  await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=$2", [i, sec.id]);
});

test("AGOF-008 quotes the best passages from the latest approved policies the asker may read, with citations, and says so when nothing matches", async () => {
  const policy = async (title: string, audience: string, bodies: string[]) => {
    const { rows: [p] } = await owner.query<{ id: string }>("INSERT INTO policy (institution_id,kind,title,audience,created_by) VALUES ($1,'general',$2,$3,$4) RETURNING id",
      [i, title, audience, admin.account]);
    for (const [n, body] of bodies.entries()) await owner.query(`INSERT INTO policy_version (institution_id,policy_id,version,body,state,drafted_by,decided_by,decided_at,decision_reason)
      VALUES ($1,$2,$3,$4,'approved',$5,$6,now(),'Approved')`, [i, p.id, n + 1, body, admin.account, principal.account]);
  };
  await policy(`Hostel ${word} rules`, "students", [`The ${word} curfew is 9 pm.`,
    `Visitors sign the register at the gate.\n\nThe ${word} curfew is 10 pm on weekdays. A late return needs the warden's permission.`]);
  await policy(`General ${word} notes`, "everyone", [`The ${word} office is open daily.`]);
  await policy(`Staff ${word} leave`, "staff", [`Staff ${word} curfew exemptions are approved by the head of department.`]);

  const asked = await run(student, KNOWLEDGE, { question: `What is the ${word} curfew?` });
  assert.equal(asked.state, "answered");
  assert.deepEqual(asked.tools, ["read_published_policies"]);
  const best = section(asked.preview, "Best matching passages").items;
  assert.deepEqual(best.map(item => item.title), [`Hostel ${word} rules · version 2`]);
  assert.match(best[0].detail, /curfew is 10 pm on weekdays/);
  assert.doesNotMatch(previewText(asked.preview), /9 pm|exemptions|office is open/);
  assert.match(section(asked.preview, "Cited policies").items[0].detail, /^Version 2 · approved .* · for students$/);
  assert.match(asked.preview.summary, /^1 passage from 1 approved policy/);
  plain(asked.preview);

  const staff = await run(admin, KNOWLEDGE, { question: `What is the ${word} curfew?` });
  assert.deepEqual(section(staff.preview, "Best matching passages").items.map(item => item.title), [`Hostel ${word} rules · version 2`, `Staff ${word} leave · version 1`]);
  const asTeacher = await run(teacher, KNOWLEDGE, { question: `${word} exemptions` });
  assert.deepEqual(section(asTeacher.preview, "Best matching passages").items.map(item => item.title), [`Staff ${word} leave · version 1`]);

  const nothing = await run(student, KNOWLEDGE, { question: `${word}zz ${word}yy` });
  assert.equal(section(nothing.preview, "Best matching passages").items.length, 0);
  assert.match(nothing.preview.summary, /No approved policy you can read answers this question/);
  assert.equal(section(nothing.preview, "Cited policies").items.length, 0);

  for (const allowed of [principal, hod]) assert.equal((await run(allowed, KNOWLEDGE, { question: `${word} curfew` })).state, "answered");
  await assert.rejects(run(other(student), KNOWLEDGE, { question: `${word} curfew` }), /unavailable/);
  await assert.rejects(run({ ...admin, role: "transport" }, KNOWLEDGE, { question: `${word} curfew` }), /unavailable/);
  await assert.rejects(run(student, KNOWLEDGE, { question: `${word} curfew`, model: "any" }), /Unrecognized/);
});

test("AGOF-009 validates a described workflow, builds its form and transition table, and saves one draft policy only on confirmation", async () => {
  const name = `Lab kit request ${tag}`, policyTitle = `Workflow: ${name}`;
  const input = {
    name, states: "Submitted\nUnder review\nApproved\nRejected", roles: "Student, Office, Head of department",
    transitions: "Submitted -> Under review : Office\nUnder review -> Approved : Head of department\nUnder review → Rejected : head of department, Office",
    fields: "Item needed : text : required\nNeeded by : date : required\nNotes : long text : optional",
  };
  const policies = async () => Number((await owner.query("SELECT count(*) FROM policy WHERE institution_id=$1 AND title=$2", [i, policyTitle])).rows[0].count);
  const designed = await run(admin, WORKFLOW, input);
  assert.equal(designed.state, "awaiting_approval");
  assert.equal(designed.action, "draft_workflow_policy");
  assert.deepEqual(designed.tools, ["read_policy_versions"]);
  assert.equal(section(designed.preview, "Problems to fix before saving").items.length, 0);
  assert.deepEqual(section(designed.preview, "States").items.map(item => `${item.title}: ${item.detail}`),
    ["Submitted: First state", "Under review: Leads to Approved, Rejected", "Approved: Final state", "Rejected: Final state"]);
  assert.deepEqual(section(designed.preview, "Transition table").items.map(item => `${item.title} | ${item.detail}`), [
    "Submitted → Under review | Who may move it: Office", "Under review → Approved | Who may move it: Head of department",
    "Under review → Rejected | Who may move it: Head of department, Office"]);
  assert.deepEqual(section(designed.preview, "Form").items.map(item => `${item.title}: ${item.detail}`),
    ["Item needed: text · required", "Needed by: date · required", "Notes: long text · optional"]);
  assert.deepEqual(section(designed.preview, "Notes").items.map(item => item.detail), ["Student is listed but cannot make any transition."]);
  assert.equal(designed.preview.draft?.title, policyTitle);
  assert.match(designed.preview.draft!.body, /- Under review to Rejected: Head of department, Office/);
  assert.match(designed.preview.draft!.body, /takes effect only after the principal approves/);
  plain(designed.preview);

  assert.equal(await policies(), 0);
  const cancelled = await run(admin, WORKFLOW, input);
  assert.equal(await cancel(admin, cancelled.id), null);
  assert.equal(await policies(), 0);
  const ref = await confirm(admin, designed.id);
  assert.ok(ref);
  assert.equal(await policies(), 1);
  const version = (await policyVersions(admin)).find(row => row.policy_id === ref);
  assert.ok(version);
  assert.equal(version.state, "draft");
  assert.equal(version.kind, "service");
  assert.equal(version.version, 1);
  assert.equal(version.body, designed.preview.draft!.body);
  assert.equal(await auditCount(admin, ref, "policy.drafted"), 1);

  // The same title again becomes a new version of that policy, which waits while a draft is already open.
  const again = await run(admin, WORKFLOW, input);
  assert.ok(section(again.preview, "Notes").items.some(item => /Saving adds a new draft version/.test(item.detail) && /awaiting a decision/.test(item.detail)));
  await assert.rejects(confirm(admin, again.id), /already has a draft/);
  assert.equal(await policies(), 1);

  const broken = await run(admin, WORKFLOW, {
    name: `Broken ${tag}`, states: "Submitted\nReview\nOrphan\nLoop A\nLoop B", roles: "Office",
    transitions: "Submitted -> Review : Office\nReview -> Missing : Office\nSubmitted -> Loop A\nLoop A -> Loop B : Office\nLoop B -> Loop A : Clerk",
    fields: "Thing : colour : required",
  });
  assert.deepEqual(section(broken.preview, "Problems to fix before saving").items.map(item => item.detail), [
    "Transition 2 goes to “Missing”, which is not a listed state.",
    "Transition 3 (Submitted to Loop A) has no role allowed to make it.",
    "Transition 5 allows “Clerk”, which is not a listed role.",
    "No transition reaches “Orphan” from the first state, Submitted.",
    "From “Loop A” a request can never reach a final state.",
    "From “Loop B” a request can never reach a final state.",
    "Form field “Thing” has the type “colour”; use text, long text, number, date, yes or no, choice, file.",
  ]);
  assert.match(broken.preview.summary, /^7 problems to fix/);
  await assert.rejects(confirm(admin, broken.id), /Fix the problems/);
  assert.equal(Number((await owner.query("SELECT count(*) FROM policy WHERE institution_id=$1 AND title=$2", [i, `Workflow: Broken ${tag}`])).rows[0].count), 0);
  const noEnd = await run(admin, WORKFLOW, { name: `Circle ${tag}`, states: "One\nTwo", roles: "Office", transitions: "One -> Two : Office\nTwo -> One : Office" });
  assert.ok(section(noEnd.preview, "Problems to fix before saving").items.some(item => /There is no final state/.test(item.detail)));

  await assert.rejects(run(admin, WORKFLOW, { ...input, states: "Only one" }), /between two and 20 states/);
  await assert.rejects(run(admin, WORKFLOW, { ...input, transitions: "Submitted then Approved" }), /From -> To/);
  await assert.rejects(run(admin, WORKFLOW, { ...input, publish: true }), /Unrecognized/);
  for (const denied of [principal, hod, faculty, other(admin)]) await assert.rejects(run(denied, WORKFLOW, input), /unavailable/);
});

test("AGOF-010 finds holdings with copies on the shelf, overdue loans for the office or the member's own loans, and the circulation steps", async () => {
  const reader: Scope = { institution: i, role: "student", account: await person(`Synthetic reader ${tag}`, "student") };
  const book = async (title: string, copies: number) => (await owner.query<{ id: string }>(
    "INSERT INTO library_item (institution_id,title,author,copies,created_by) VALUES ($1,$2,'Fictional Author',$3,$4) RETURNING id", [i, title, copies, admin.account])).rows[0].id;
  const guide = await book(`${word} field guide`, 2), atlas = await book(`${word} atlas`, 1);
  const lend = (item: string, due: string) => owner.query("INSERT INTO custody_loan (institution_id,book_id,borrower_id,due_on,issued_by) VALUES ($1,$2,$3,$4,$5)",
    [i, item, reader.account, due, admin.account]);
  await lend(guide, "2000-01-03");
  const due = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10);
  await lend(atlas, due);

  const office = await run(admin, LIBRARY, { search: word });
  assert.equal(office.state, "answered");
  assert.deepEqual(office.tools, ["read_library_holdings", "read_loans"]);
  const found = section(office.preview, "Matching holdings").items;
  assert.deepEqual(found.map(item => `${item.title}: ${item.detail}`), [`${word} field guide: Fictional Author · 1 of 2 copies on the shelf`,
    `${word} atlas: Fictional Author · all 1 copy on loan`]);
  assert.equal(found[0].href, `/facilities?institution=${i}&role=admin&q=${word}`);
  const overdue = section(office.preview, "Overdue book loans").items.find(item => item.title === `${word} field guide`);
  assert.ok(overdue);
  assert.match(overdue.detail, new RegExp(`^Synthetic reader ${tag} · was due 3 Jan 2000$`));
  assert.equal(section(office.preview, "Overdue book loans").items.some(item => item.title === `${word} atlas`), false);
  assert.match(office.preview.summary, /^2 holdings match .*, 1 with a copy on the shelf;/);
  assert.ok(section(office.preview, "How borrowing works").items.some(item => /does not issue, return or charge/.test(item.detail)));
  plain(office.preview);

  const mine = await run(reader, LIBRARY, { search: word });
  assert.deepEqual(section(mine.preview, "Your book loans").items.map(item => `${item.title}: ${item.detail}`).sort(),
    [`${word} atlas: due ${new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(new Date(due))}`,
      `${word} field guide: was due 3 Jan 2000`].sort());
  assert.match(mine.preview.summary, /1 overdue book loan of yours\.$/);
  assert.doesNotMatch(previewText(mine.preview), /Synthetic reader/);
  const lecturer = await run(teacher, LIBRARY, { search: word });
  assert.equal(section(lecturer.preview, "Your book loans").items.length, 0);
  assert.equal(section(lecturer.preview, "Matching holdings").items.length, 2);
  const none = await run(teacher, LIBRARY, { search: `${word}-missing` });
  assert.equal(section(none.preview, "Matching holdings").items.length, 0);
  assert.equal((await run(teacher, LIBRARY, {})).preview.sections[0].heading, "Library holdings");

  await assert.rejects(run(other(admin), LIBRARY, { search: word }), /unavailable/);
  await assert.rejects(run({ ...admin, role: "driver" }, LIBRARY, { search: word }), /unavailable/);
  await assert.rejects(run(admin, LIBRARY, { search: word, borrower: reader.account }), /Unrecognized/);
});
