// covers: SA-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { draftExam, publishExam } from "../lib/exams";
import { cieCourses, decideCie, proposeCie } from "../lib/cie";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const room = randomUUID();
const offerings = [fixtures.offering, fixtures.otherOffering, fixtures.otherDepartmentOffering];
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const at = (days: number, hour: number) =>
  `${new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000))}T${String(hour).padStart(2, "0")}:00`;
let sitting = "", otherSitting = "";

async function clean() {
  await owner.query("DELETE FROM cie_component WHERE institution_id=$1 AND plan_id IN (SELECT id FROM cie_plan WHERE institution_id=$1 AND offering_id=ANY($2))", [i, offerings]);
  await owner.query("DELETE FROM cie_plan WHERE institution_id=$1 AND offering_id=ANY($2)", [i, offerings]);
}

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await clean();
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional exam block',80)", [i, room, `CIE hall ${room.slice(0, 6)}`]);
  const admin = as.get("admin")!, invigilator = as.get("faculty")!.account;
  sitting = await draftExam(admin, { offering: fixtures.offering, kind: "internal", title: "CIE test 1", start: at(6, 9), end: at(6, 10), room, invigilator });
  await publishExam(admin, { exam: sitting, revision: 1 });
  otherSitting = await draftExam(admin, { offering: fixtures.otherOffering, kind: "internal", title: "CIE test 1", start: at(6, 11), end: at(6, 12), room, invigilator });
  await publishExam(admin, { exam: otherSitting, revision: 1 });
});
after(async () => {
  await clean();
  await owner.query("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3", [i, fixtures.otherDepartmentOffering, as.get("replacement")!.account]);
  await owner.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND room_id=$2", [i, room]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
  await Promise.all([db.end(), owner.end()]);
});

const set = (overrides: Partial<Record<string, unknown>>[] = []) => [
  { name: "CIE test 1", kind: "written_test", max_marks: 30, weight: 50, sitting, ...overrides[0] },
  { name: "Programming assignment", kind: "assignment", max_marks: 20, weight: 30, ...overrides[1] },
  { name: "Lab record", kind: "lab", max_marks: 10, weight: 20, ...overrides[2] },
];
const course = async (alias: string, offering = fixtures.offering) => (await cieCourses(as.get(alias)!)).find(c => c.offering_id === offering);

test("a course's teacher proposes CIE components; weights, names, sittings and the proposer are validated", async () => {
  const faculty = as.get("faculty")!;
  for (const alias of ["student", "replacement", "hod", "admin", "principal", "tenant"])
    await rejects(() => proposeCie(as.get(alias)!, { offering: fixtures.offering, components: set() }));
  await rejects(() => proposeCie(faculty, { offering: fixtures.otherDepartmentOffering, components: set() }), /currently teach/);
  await rejects(() => proposeCie(faculty, { offering: fixtures.offering, components: set([{ weight: 40 }]) }), /add up to 90%/);
  await rejects(() => proposeCie(faculty, { offering: fixtures.offering, components: set([{}, { name: "cie TEST 1" }]) }), /different name/);
  await rejects(() => proposeCie(faculty, { offering: fixtures.offering, components: set([{ sitting: otherSitting }]) }), /published internal sittings of this course/);
  await rejects(() => proposeCie(faculty, { offering: fixtures.offering, components: set([{ max_marks: 0 }]) }));
  await rejects(() => proposeCie(faculty, { offering: fixtures.offering, components: set([{ kind: "viva" }]) }));

  const first = await proposeCie(faculty, { offering: fixtures.offering, note: "Same pattern as last term", components: set() });
  await rejects(() => proposeCie(faculty, { offering: fixtures.offering, components: set() }), /already waiting/);
  const mine = await course("faculty");
  assert.equal(mine?.proposed?.id, first);
  assert.equal(mine?.can_propose, false);
  assert.deepEqual(mine?.proposed?.components.map(c => [c.name, c.kind, c.max_marks, c.weight, c.sitting_id]),
    [["CIE test 1", "written_test", 30, 50, sitting], ["Programming assignment", "assignment", 20, 30, null], ["Lab record", "lab", 10, 20, null]]);
  // Only approved components reach students; the waiting proposal is for the teacher and the department head.
  assert.equal((await course("student"))?.approved, null);
  assert.equal((await course("student"))?.proposed, null);
  assert.equal(await course("outsider"), undefined, "a student on another section does not see this offering");
  assert.equal((await course("hod"))?.can_decide, true);
  assert.equal((await course("principal"))?.proposed, null);
  assert.ok((await cieCourses(as.get("tenant")!)).every(c => !c.approved && !c.proposed), "another college sees none of this college's components");
});

test("the department head returns with a reason, then approves; students see only the approved set beside their sitting", async () => {
  const [faculty, hod] = [as.get("faculty")!, as.get("hod")!];
  const waiting = (await course("hod"))!.proposed!.id;
  for (const alias of ["faculty", "student", "admin", "principal", "replacement"])
    await rejects(() => decideCie(as.get(alias)!, { plan: waiting, decision: "approved" }));
  await rejects(() => decideCie({ ...hod, institution: fixtures.otherInstitution }, { plan: waiting, decision: "approved" }));
  await rejects(() => decideCie(hod, { plan: waiting, decision: "returned" }), /reason/);
  await decideCie(hod, { plan: waiting, decision: "returned", reason: "Add the quiz the scheme requires." });
  await rejects(() => decideCie(hod, { plan: waiting, decision: "approved" }), /already decided/);
  assert.equal((await course("faculty"))?.returned?.reason, "Add the quiz the scheme requires.");
  assert.equal((await course("student"))?.approved, null);

  const second = await proposeCie(faculty, { offering: fixtures.offering, components: [...set([{ weight: 40 }, { weight: 30 }, { weight: 20 }]),
    { name: "Weekly quiz", kind: "quiz", max_marks: 10, weight: 10 }] });
  assert.equal((await course("faculty"))?.returned, null, "a new proposal clears the returned notice");
  await decideCie(hod, { plan: second, decision: "approved" });
  const seen = (await course("student"))!;
  assert.equal(seen.approved?.id, second);
  assert.equal(seen.approved?.version, 2);
  assert.equal(seen.approved?.decider, "Dev Iyer");
  assert.equal(seen.approved?.components.reduce((s, c) => s + c.weight, 0), 100);
  const test1 = seen.approved!.components.find(c => c.sitting_id === sitting)!;
  assert.equal(test1.sitting, "CIE test 1");
  assert.ok(test1.sitting_start instanceof Date);
  for (const alias of ["principal", "admin", "hod", "faculty"]) assert.equal((await course(alias))?.approved?.id, second, alias);
  assert.equal(await course("outsider"), undefined);
  assert.equal(await course("replacement"), undefined);
});

test("a revised set replaces the approved one only when it is approved", async () => {
  const [faculty, hod] = [as.get("faculty")!, as.get("hod")!];
  const approved = (await course("student"))!.approved!.id;
  const revised = await proposeCie(faculty, { offering: fixtures.offering, components: [{ name: "Mid-term test", kind: "written_test", max_marks: 50, weight: 60, sitting },
    { name: "Mini project", kind: "project", max_marks: 25, weight: 40 }] });
  assert.equal((await course("student"))?.approved?.id, approved, "students keep the approved set while a revision waits");
  assert.equal((await course("faculty"))?.approved?.id, approved);
  await decideCie(hod, { plan: revised, decision: "approved", reason: "Matches the revised scheme." });
  const now = (await course("student"))!.approved!;
  assert.equal(now.id, revised);
  assert.deepEqual(now.components.map(c => c.name), ["Mid-term test", "Mini project"]);
  const { rows } = await owner.query("SELECT version,state FROM cie_plan WHERE institution_id=$1 AND offering_id=$2 ORDER BY version", [i, fixtures.offering]);
  assert.deepEqual(rows.map(r => [r.version, r.state]), [[1, "returned"], [2, "replaced"], [3, "approved"]]);
  const { rows: events } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, revised]);
  assert.deepEqual(events.map(e => e.action), ["cie.proposed", "cie.approved"]);
  // The application role cannot rewrite or delete an approved set.
  await assert.rejects(db.query("UPDATE cie_component SET weight=10 WHERE institution_id=$1 AND plan_id=$2", [i, revised]), /permission denied/);
  await assert.rejects(db.query("DELETE FROM cie_plan WHERE institution_id=$1 AND id=$2", [i, revised]), /permission denied/);
});

test("another department's head cannot decide a proposal", async () => {
  const teacher = as.get("replacement")!;
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty') ON CONFLICT DO NOTHING", [i, fixtures.otherDepartmentOffering, teacher.account]);
  const plan = await proposeCie(teacher, { offering: fixtures.otherDepartmentOffering, components: [{ name: "Test", kind: "written_test", max_marks: 20, weight: 100 }] });
  await rejects(() => decideCie(as.get("hod")!, { plan, decision: "approved" }));
  assert.equal((await course("hod", fixtures.otherDepartmentOffering)), undefined);
  assert.equal((await course("replacement", fixtures.otherDepartmentOffering))?.proposed?.id, plan);
});
