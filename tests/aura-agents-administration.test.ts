// covers: AGOF-001, AGOF-002, AGOF-003, AGOF-004, AGOF-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { deskFor, letterGaps, rankStaff } from "../lib/aura/agents/administration";
import type { AgentPreview } from "../lib/aura/agents/types";
import { cases, openCase } from "../lib/cases";
import { certificates, draftCertificate } from "../lib/certificates";
import { createRequest, requests } from "../lib/connected";
import { db } from "../lib/db";
import { scheduleAccess } from "../lib/lifecycle";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, assertLocal, cancel, confirm, owner, run, storedRun } from "./aura-agents-support";

// Fictional records only, tagged per run so the file passes twice in a row on the shared database.
const tag = randomUUID().slice(0, 8);
const i = fixtures.institution;
let admin: Scope, faculty: Scope, hod: Scope, principal: Scope, student: Scope;
const complete = randomUUID(), sparse = randomUUID(), former = randomUUID(), lecturer = randomUUID();
const people = [complete, sparse, former, lecturer];
const listing = randomUUID();
const other = (scope: Scope) => ({ ...scope, institution: fixtures.otherInstitution });
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 864e5));
/** The words a person reads (links and their workspace ids left out). */
const visible = (preview: AgentPreview) => JSON.stringify({ ...preview, sections: preview.sections.map(s => ({ ...s, items: s.items.map(item => ({ ...item, href: undefined })) })) });
const plain = (preview: AgentPreview) => assert.doesNotMatch(visible(preview), /AG[A-Z]{2}-\d|[0-9a-f]{8}-[0-9a-f]{4}-|_id\b|\bin_progress\b|read_[a-z]+/);
const section = (preview: AgentPreview, heading: RegExp) => {
  const found = preview.sections.find(s => heading.test(s.heading));
  assert.ok(found, `missing section ${heading}`);
  return found;
};

async function person(id: string, name: string, role: "student" | "faculty", detail?: { usn?: string; semester?: number; phone?: string }) {
  await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, name, `fictional-${randomUUID().slice(0, 12)}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,$3)", [i, id, role]);
  await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,$4)", [i, fixtures.offering, id, role]);
  if (detail) await owner.query("INSERT INTO person_detail(institution_id,account_id,usn,semester,phone) VALUES($1,$2,$3,$4,$5)",
    [i, id, detail.usn ?? null, detail.semester ?? null, detail.phone ?? null]);
}

/** The hourly agent limit is per person and the seeded office persona is shared, so this file's own runs are aged out of it. */
const ownAgents = ["document-preparation", "application-verification", "request-routing", "records-assistant", "account-lifecycle"].map(name => `aura.administration.${name}`);
const ageOwnRuns = () => owner.query(`UPDATE aura_agent_run SET created_at=clock_timestamp()-interval '2 hours'
  WHERE institution_id=$1 AND agent=ANY($2) AND created_at > clock_timestamp()-interval '1 hour'`, [i, ownAgents]);

before(async () => {
  assertLocal();
  await ageOwnRuns();
  [admin, faculty, hod, principal, student] = await Promise.all([actor("admin"), actor("faculty"), actor("hod"), actor("principal"), actor("student")]);
  await person(complete, `Fictional Kavya ${tag}`, "student", { usn: `T${tag.toUpperCase()}A`.slice(0, 16), semester: 3, phone: "+91 90000 00001" });
  await person(sparse, `Fictional Arjun ${tag}`, "student");
  await person(former, `Fictional Former ${tag}`, "student", { usn: `T${tag.toUpperCase()}F`.slice(0, 16), semester: 5 });
  await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2", [i, former]);
  await owner.query("UPDATE roster SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2", [i, former]);
  await person(lecturer, `Fictional Visiting Lecturer ${tag}`, "faculty");
  await owner.query(`INSERT INTO opportunity_listing(institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by)
    VALUES($1,$2,'placement',$3,'Fictional Works','All current students','https://example.invalid/drive',current_date+30,$4)`, [i, listing, `Placement drive ${tag}`, admin.account]);
  await owner.query(`INSERT INTO opportunity_application(institution_id,listing_id,student_id,state,statement,submitted_at) VALUES
    ($1,$2,$3,'submitted',$4,clock_timestamp()),($1,$2,$5,'submitted','Keen to join.',clock_timestamp())`,
  [i, listing, complete, "I have built two fictional embedded projects, led the robotics club and want to work on signal processing products.", sparse]);
});

after(async () => {
  const titles = `%${tag}%`;
  await owner.query("DELETE FROM case_note WHERE institution_id=$1 AND case_id IN (SELECT id FROM case_record WHERE institution_id=$1 AND title LIKE $2)", [i, titles]);
  const caseIds = (await owner.query<{ id: string }>("SELECT id FROM case_record WHERE institution_id=$1 AND title LIKE $2", [i, titles])).rows.map(r => r.id);
  const requestIds = (await owner.query<{ id: string }>("SELECT id FROM service_request WHERE institution_id=$1 AND description LIKE $2", [i, titles])).rows.map(r => r.id);
  const certificateIds = (await owner.query<{ id: string }>("SELECT id FROM certificate WHERE institution_id=$1 AND student_id=ANY($2)", [i, people])).rows.map(r => r.id);
  await owner.query("DELETE FROM notification WHERE recipient_id=ANY($1)", [people]).catch(() => undefined);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id=ANY($2::uuid[]) OR subject_id=ANY($3))",
    [i, [...caseIds, ...requestIds, ...certificateIds, listing], people]);
  await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, caseIds]);
  await owner.query("DELETE FROM service_request WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, requestIds]);
  await owner.query("DELETE FROM certificate WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, certificateIds]);
  await owner.query("DELETE FROM opportunity_application WHERE institution_id=$1 AND listing_id=$2", [i, listing]);
  await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=$2", [i, listing]);
  await owner.query("DELETE FROM account_expiry WHERE institution_id=$1 AND account_id=ANY($2)", [i, people]);
  await owner.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=ANY($2)", [i, people]);
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=ANY($2)", [i, people]);
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", [i, people]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [people]);
  await ageOwnRuns();
  await Promise.all([owner.end(), db.end()]);
});

const countCertificates = async (student: string) =>
  Number((await owner.query("SELECT count(*) FROM certificate WHERE institution_id=$1 AND student_id=$2", [i, student])).rows[0].count);

test("AGOF-001 fills a certificate from current records and saves it only as a draft after confirmation", async () => {
  const agent = "aura.administration.document-preparation";
  const prepared = await run(admin, agent, { student: complete, kind: "bonafide" });
  assert.equal(prepared.state, "awaiting_approval");
  assert.equal(prepared.mode, "deterministic");
  assert.equal(prepared.action, "draft_certificate");
  assert.deepEqual(prepared.tools, ["read_certificate_text", "read_certificates"]);
  assert.match(prepared.preview.draft!.title, new RegExp(`Bonafide \\(enrollment\\) certificate · Fictional Kavya ${tag}`));
  assert.match(prepared.preview.draft!.body, new RegExp(`This is to certify that Fictional Kavya ${tag} is a current student enrolled in:\\n• `));
  assert.match(prepared.preview.summary, /built from 1 current record/);
  assert.equal(section(prepared.preview, /Checks/).items[0].title, "Every line is backed by a record");
  assert.deepEqual(prepared.preview.sources, ["Current course enrolments", "Course enrolments", "Certificates"]);
  plain(prepared.preview);
  assert.equal(await countCertificates(complete), 0, "nothing is saved before confirmation");

  const cancelled = await run(admin, agent, { student: complete, kind: "bonafide" });
  assert.equal(await cancel(admin, cancelled.id), null);
  assert.equal(await countCertificates(complete), 0, "cancel saves nothing");

  await assert.rejects(confirm(faculty, prepared.id), /unavailable/);
  const ref = await confirm(admin, prepared.id);
  assert.ok(ref);
  assert.equal(await countCertificates(complete), 1);
  const done = await storedRun(admin, prepared.id);
  assert.equal(done.state, "succeeded");
  assert.equal(done.outcome_kind, "certificate_draft");
  // The shared runtime records the confirmed write on the run itself (saved record and audit), not as a read tool.
  assert.deepEqual(done.tools, ["read_certificate_text", "read_certificates"]);
  const saved = (await certificates(admin)).find(c => c.id === ref);
  assert.equal(saved?.state, "draft");
  assert.equal(saved?.body, prepared.preview.draft!.body);
  assert.equal(await confirm(admin, prepared.id), ref, "a replay returns the same draft");
  assert.equal(await countCertificates(complete), 1);

  const again = await run(admin, agent, { student: complete, kind: "bonafide" });
  assert.ok(section(again.preview, /Checks/).items.some(item => item.title === "An unissued draft already exists"));
  assert.equal(section(again.preview, /Earlier/).items.length, 1);
  await cancel(admin, again.id);
  const attendance = await run(admin, agent, { student: complete, kind: "attendance" });
  assert.equal(section(attendance.preview, /Checks/).items[0].title, "Line without a supporting record");
  assert.match(section(attendance.preview, /Checks/).items[0].detail, /no recorded classes/);
  await cancel(admin, attendance.id);

  await assert.rejects(run(admin, agent, { student: former, kind: "bonafide" }), /current student/);
  for (const who of [faculty, hod, principal, student]) await assert.rejects(run(who, agent, { student: complete, kind: "bonafide" }), /unavailable/);
  await assert.rejects(run(other(admin), agent, { student: complete, kind: "bonafide" }), /unavailable/);
  await assert.rejects(run(admin, agent, { student: complete, kind: "bonafide", issue: true }), /Unrecognized/);
});

test("AGOF-002 flags missing evidence in draft certificates, placement applications and letters", async () => {
  await draftCertificate(admin, { student: sparse, kind: "attendance" });
  const sick = await openCase(faculty, { kind: "letter", title: `Leave request ${tag} A`, body: "I am sick with fever and need leave." });
  const ready = await openCase(faculty, { kind: "letter", title: `Leave request ${tag} B`, body: "I request leave on 2027-01-05 for a family function." });
  const answer = await run(admin, "aura.administration.application-verification");
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["read_certificates", "read_placement_applicants", "read_office_letters", "read_student_details"]);
  const certificate = section(answer.preview, /Draft certificates/).items.find(item => item.title === `Attendance certificate · Fictional Arjun ${tag}`);
  assert.equal(certificate?.tone, "attention");
  assert.match(certificate!.detail, /a course has no recorded attendance/);
  const placements = section(answer.preview, /Placement/).items;
  const strong = placements.find(item => item.title === `Fictional Kavya ${tag} · Placement drive ${tag}`);
  const weak = placements.find(item => item.title === `Fictional Arjun ${tag} · Placement drive ${tag}`);
  assert.equal(strong?.tone, "ok");
  assert.equal(weak?.tone, "attention");
  assert.equal(weak!.detail, "Missing: USN not recorded; semester not recorded; phone not recorded; statement is short (13 of at least 80 characters).");
  assert.ok(placements.indexOf(weak!) < placements.indexOf(strong!), "missing evidence is listed first");
  const letters = section(answer.preview, /letters/).items;
  assert.equal(letters.find(item => item.title.endsWith(`${tag} A`))?.detail, "Missing: no date or period; no reason stated; medical reason without a medical certificate mentioned.");
  assert.equal(letters.find(item => item.title.endsWith(`${tag} B`))?.tone, "ok");
  assert.match(answer.preview.summary, /missing evidence/);
  assert.ok(answer.preview.assumptions?.length);
  plain(answer.preview);
  assert.ok(sick && ready);
  assert.deepEqual(letterGaps("Permission on 12 Jan to attend a seminar."), []);

  for (const who of [faculty, hod, principal, student]) await assert.rejects(run(who, "aura.administration.application-verification"), /unavailable/);
  await assert.rejects(run(other(admin), "aura.administration.application-verification"), /unavailable/);
  await assert.rejects(run(admin, "aura.administration.application-verification", { all: true }), /Unrecognized/);
});

test("AGOF-003 suggests the office and person for an unassigned item and assigns only the chosen one after confirmation", async () => {
  assert.equal(deskFor("Bus pass refund").office, "Transport office");
  assert.equal(deskFor("My fee receipt is wrong").office, "Fees and accounts");
  assert.equal(deskFor("Need a bonafide certificate").office, "Certificates and letters");
  assert.equal(deskFor("Something else").office, "General office");
  const staff = [{ id: "b", name: "Bina" }, { id: "a", name: "Anu" }, { id: "c", name: "Chitra" }];
  assert.deepEqual(rankStaff(staff, new Map([["a", 2], ["b", 1], ["c", 1]]), new Map([["c", 3]])).map(s => s.name), ["Chitra", "Bina", "Anu"]);

  await createRequest(student, `Bus route change for the evening pickup ${tag}`);
  const request = (await requests(admin, "unassigned")).find(r => r.description.includes(tag))!;
  const repair = await openCase(faculty, { kind: "facility", title: `Broken projector ${tag}`, body: "The projector in room 2 does not turn on." });
  const agent = "aura.administration.request-routing";
  const prepared = await run(admin, agent, { item: `request:${request.id}` });
  assert.equal(prepared.state, "awaiting_approval");
  assert.deepEqual(prepared.tools, ["read_service_requests", "read_unassigned_requests", "read_office_staff", "read_office_cases"]);
  const proposed = section(prepared.preview, /Proposed/).items;
  assert.equal(proposed[0].title, "Assign to Mira Bose");
  assert.match(proposed[0].detail, /Transport office · fewest open items/);
  assert.equal(proposed[1].title, "Belongs elsewhere");
  const repairRow = section(prepared.preview, /Other unassigned/).items.find(item => item.title === `Estate repair · Broken projector ${tag}`);
  assert.match(repairRow!.detail, /^Estate and facilities · suggested Mira Bose/);
  plain(prepared.preview);
  assert.equal((await requests(admin, "all")).find(r => r.id === request.id)?.assigned_to, null, "nothing is assigned before confirmation");

  const ref = await confirm(admin, prepared.id);
  assert.equal(ref, request.id);
  assert.equal((await storedRun(admin, prepared.id)).outcome_kind, "service_request");
  assert.equal((await requests(admin, "mine")).filter(r => r.id === request.id).length, 1, "exactly the chosen request is assigned");
  assert.equal((await cases(admin, "facility")).find(k => k.id === repair)?.assigned_to, null, "the other item is untouched");
  await assert.rejects(run(admin, agent, { item: `request:${request.id}` }), /still unassigned/);

  const caseRun = await run(admin, agent, { item: `case:${repair}`, assignee: admin.account });
  assert.match(section(caseRun.preview, /Proposed/).items[0].detail, /Estate and facilities · chosen by you/);
  assert.equal(await cancel(admin, caseRun.id), null);
  assert.equal((await cases(admin, "facility")).find(k => k.id === repair)?.assigned_to, null, "cancel saves nothing");
  const caseConfirmed = await run(admin, agent, { item: `case:${repair}` });
  assert.equal(await confirm(admin, caseConfirmed.id), repair);
  assert.equal((await cases(admin, "facility")).find(k => k.id === repair)?.assigned_to, admin.account);

  await assert.rejects(run(admin, agent, { item: `case:${repair}`, assignee: faculty.account }), /still unassigned|active office staff/);
  for (const who of [faculty, hod, principal, student]) await assert.rejects(run(who, agent, { item: `request:${request.id}` }), /unavailable/);
  await assert.rejects(run(other(admin), agent, { item: `request:${request.id}` }), /unavailable/);
  await assert.rejects(run(admin, agent, { item: `request:${request.id}`, force: true }), /Unrecognized/);
  await assert.rejects(run(admin, agent, { item: "everything" }), /Choose a request or case/);
});

test("AGOF-004 finds a student's records and links each to where the office opens it", async () => {
  await createRequest(student, `Transcript copy for Fictional Kavya ${tag}`);
  const answer = await run(admin, "aura.administration.records-assistant", { search: `Kavya ${tag}` });
  assert.equal(answer.state, "answered");
  assert.deepEqual(answer.tools, ["find_students", "read_certificates", "read_service_requests", "read_office_letters"]);
  const [found] = section(answer.preview, /Students/).items;
  assert.equal(found.title, `Fictional Kavya ${tag}`);
  assert.match(found.detail, /^Current student · .* · USN T.* · semester 3 · /);
  assert.match(found.href!, new RegExp(`^/admin/students\\?institution=${i}&role=admin&q=.*&student=${complete}$`));
  assert.equal(section(answer.preview, /Certificates/).items.length, 1);
  assert.equal(section(answer.preview, /Service requests/).items.length, 1);
  assert.match(answer.preview.summary, /1 student, 1 certificate, 1 service request and 0 letters/);
  plain(answer.preview);
  const formerRun = await run(admin, "aura.administration.records-assistant", { search: `Former ${tag}` });
  assert.match(section(formerRun.preview, /Students/).items[0].detail, /^Former student/);

  for (const who of [faculty, hod, principal, student]) await assert.rejects(run(who, "aura.administration.records-assistant", { search: tag }), /unavailable/);
  await assert.rejects(run(other(admin), "aura.administration.records-assistant", { search: tag }), /unavailable/);
  await assert.rejects(run(admin, "aura.administration.records-assistant", { search: tag, all: true }), /Unrecognized/);
  await assert.rejects(run(admin, "aura.administration.records-assistant", { search: "x" }), /too_small|at least|>=2/i);
});

test("AGOF-005 lists access ending and work to reassign, and prepares a request without changing access", async () => {
  await scheduleAccess(admin, { operation: "schedule", account: lecturer, endsOn: ist(5), reason: `Visiting term ends ${tag}` });
  await createRequest(student, `Hostel form signature ${tag}`);
  const held = (await requests(admin, "unassigned")).find(r => r.description.includes(`Hostel form signature ${tag}`))!;
  await owner.query("UPDATE service_request SET assigned_to=$3,assigned_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [i, held.id, lecturer]);
  const agent = "aura.administration.account-lifecycle";
  const answer = await run(admin, agent, { person: lecturer, days: "10" });
  assert.equal(answer.state, "answered", "read-only: nothing waits to be saved");
  assert.equal(answer.action, null);
  assert.deepEqual(answer.tools, ["read_scheduled_ends", "read_role_assignments", "read_service_requests", "read_office_cases", "read_office_staff"]);
  assert.equal(answer.preview.sections[0].heading, `Access-change checklist for Fictional Visiting Lecturer ${tag}`);
  assert.equal(answer.preview.sections[0].items[1].detail, "1 open request and 0 open office cases are assigned to them.");
  assert.equal(answer.preview.sections[0].items[2].title, "End of access already scheduled");
  const ending = section(answer.preview, /Access ending in the next 10 days/).items.find(item => item.title.startsWith(`Fictional Visiting Lecturer ${tag} · ends`));
  assert.equal(ending?.tone, "attention");
  assert.match(ending!.detail, /^Posts that end: Faculty · Visiting term ends .* · 1 open request and 0 open office cases to reassign$/);
  assert.ok(section(answer.preview, /without an office post/).items.some(item => item.title === `Fictional Visiting Lecturer ${tag}`));
  assert.match(answer.preview.draft!.body, /Open work to reassign first: 1 service request, 0 office cases/);
  assert.match(answer.preview.draft!.body, /Nothing has changed yet/);
  plain(answer.preview);
  assert.equal((await owner.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND ended_at IS NULL", [i, lecturer])).rowCount, 1, "access unchanged");

  const short = await run(admin, agent, { days: "2" });
  assert.equal(short.preview.draft, undefined);
  assert.ok(section(short.preview, /Scheduled later/).items.some(item => item.title.startsWith(`Fictional Visiting Lecturer ${tag}`)));
  await assert.rejects(run(admin, agent, { person: randomUUID() }), /Choose a person/);
  for (const who of [faculty, hod, principal, student]) await assert.rejects(run(who, agent, {}), /unavailable/);
  await assert.rejects(run(other(admin), agent, {}), /unavailable/);
  await assert.rejects(run(admin, agent, { end: true }), /Unrecognized/);
  await assert.rejects(run(admin, agent, { days: "120" }), /too_big|at most|<=90/i);
});
