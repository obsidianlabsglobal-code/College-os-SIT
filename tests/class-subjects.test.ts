// Class subjects: real subjects per class, roster sync, subject-scoped teachers, per-subject quick attendance, private drafts.
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db, transaction } from "../lib/db";
import { WorkflowError, assignments, createAssignment, publishAssignment } from "../lib/assignments";
import { addSubject, classSubjects, managedClasses, renameSubject, retireSubject, setSubjectTeachers, syncSectionRoster } from "../lib/class-subjects";
import { admitStudent, joinOptions } from "../lib/student-admission";
import { recordHeldClass } from "../lib/quick-attendance";
import { fixtures, demoEmail } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution;
const tag = randomUUID().slice(0, 6);
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
// A term id that sorts first as text but was added last, and one that sorts last but was added first: "newest" must follow when it was added.
const oldTerm = `ffffffff-${tag.slice(0, 4)}-4000-8000-${randomUUID().slice(-12)}`, newTerm = `00000000-${tag.slice(0, 4)}-4000-8000-${randomUUID().slice(-12)}`;
const section = randomUUID(), placeholder = randomUUID(), oldOffering = randomUUID(), placeholderOffering = randomUUID();
const people: Record<string, string> = {};
const scopeOf = (who: string, role: Scope["role"], institution = i): Scope => ({ institution, account: people[who], role });
const rostered = async (account: string, offering: string) => (await owner.query(
  "SELECT 1 FROM roster WHERE institution_id=$1 AND account_id=$2 AND offering_id=$3 AND ended_at IS NULL", [i, account, offering])).rowCount === 1;

async function person(alias: string, ...roles: [string, string | null][]) {
  const id = randomUUID();
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,true,now(),now())`,
    [id, `Subject ${alias} ${tag}`, `subjects-${alias}-${tag}@nexus.example.invalid`]);
  for (const [role, department] of roles) await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,$3,$4)", [i, id, role, department]);
  people[alias] = id;
  return id;
}
const admit = (alias: string, term = newTerm) => transaction(client => admitStudent(client, { institution: i, account: people[alias],
  email: `subjects-${alias}-${tag}@nexus.example.invalid`, section, term, approvedBy: people.admin, usn: `SUB${tag.toUpperCase()}${alias.length}${alias[0].toUpperCase()}`.slice(0, 16),
  semester: 3, phone: null }));

before(async () => {
  for (const alias of ["hod", "faculty", "admin"]) people[alias] = (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
  await person("otherHead", ["hod", fixtures.otherDepartment]);
  // A former office member (ended membership) and an HOD of another department; neither may manage this class.
  await person("former", ["admin", null]);
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [i, people.former]);
  await person("teacherA", ["faculty", null]);
  await person("teacherB", ["faculty", null]);
  await person("outsiderTeacher", ["faculty", null]);
  for (const alias of ["early", "withdrawn", "late"]) await person(alias);
  await owner.query("INSERT INTO academic_term (institution_id,id,scheme_id,name) VALUES ($1,$2,$3,$4)", [i, oldTerm, fixtures.scheme, `Old term ${tag}`]);
  await owner.query("INSERT INTO academic_term (institution_id,id,scheme_id,name) VALUES ($1,$2,$3,$4)", [i, newTerm, fixtures.scheme, `New term ${tag}`]);
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, section, `EEE Z ${tag}`]);
  await owner.query("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, placeholder, fixtures.department, `Class Z all subjects ${tag}`]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5),($1,$6,$3,$4,$7)",
    [i, oldOffering, placeholder, section, oldTerm, placeholderOffering, newTerm]);
  // Teacher A and B were approved for this class by the office; the outsider teaches elsewhere.
  for (const alias of ["teacherA", "teacherB"]) await owner.query(`INSERT INTO staff_join_request (institution_id,account_id,role,name,sections,state,decided_by,decided_at)
    VALUES ($1,$2,'faculty',$3,$4,'approved',$5,now())`, [i, people[alias], `Teacher ${alias}`, [section], people.admin]);
  await admit("early");
  await admit("withdrawn");
  // Withdrawn: the office revoked the admission, so the rosters and the student membership ended.
  await owner.query("UPDATE student_admission SET revoked_at=now() WHERE institution_id=$1 AND email=$2", [i, `subjects-withdrawn-${tag}@nexus.example.invalid`]);
  await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [i, people.withdrawn]);
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [i, people.withdrawn]);
});
after(async () => { await owner.end(); await db.end(); });

let circuits = "", machines = "";
test("the newest term follows when terms were added, not their ids", async () => {
  const option = (await joinOptions(i)).find(o => o.section_id === section);
  assert.equal(option?.term_id, newTerm);
  assert.ok(await rostered(people.early, placeholderOffering), "an earlier approval rosters the newest term's class");
  assert.ok(!(await rostered(people.early, oldOffering)));
});

test("the HOD adds real subjects; every approved student joins them, withdrawn students do not", async () => {
  const hod = scopeOf("hod", "hod");
  assert.ok((await managedClasses(hod)).some(c => c.id === section));
  const added = await addSubject(hod, { section, name: `Circuits ${tag}`, code: "EE31", teachers: [people.teacherA] });
  circuits = added.offering;
  assert.equal(added.students, 1, "only the student still approved");
  assert.ok(await rostered(people.early, circuits));
  assert.ok(!(await rostered(people.withdrawn, circuits)), "an ended membership is not re-added");
  assert.ok(await rostered(people.teacherA, circuits));
  const { rows: [o] } = await owner.query("SELECT o.term_id,c.code,c.department_id FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE o.institution_id=$1 AND o.id=$2", [i, circuits]);
  assert.deepEqual([o.term_id, o.code, o.department_id], [newTerm, "EE31", fixtures.department]);
  await rejects(() => addSubject(hod, { section, name: `circuits ${tag}`, teachers: [] }), /already has this subject/);
  // Any current teacher of the college may be put on a class's subject (8 Dec); someone who is not a teacher may not.
  await rejects(() => addSubject(hod, { section, name: `Machines ${tag}`, teachers: [people.early] }), /teacher list/);
  assert.ok((await classSubjects(hod, section))?.teachers.some(t => t.id === people.outsiderTeacher && !t.own), "a teacher of another class is offered, after this class's own");
  await rejects(() => addSubject(hod, { section, name: `Machines ${tag}`, code: "no codes!" }));
  machines = (await addSubject(scopeOf("admin", "admin"), { section, name: `Machines ${tag}`, teachers: [people.teacherA, people.teacherB] })).offering;
  assert.ok(await rostered(people.early, machines));
  // Roster sync is idempotent.
  assert.equal(await transaction(client => syncSectionRoster(client, i, section)), 0);
  const view = await classSubjects(hod, section);
  assert.deepEqual(view?.subjects.filter(s => !s.retired).map(s => [s.name, s.teachers.length, s.students]).sort(),
    [[`Circuits ${tag}`, 1, 1], [`Class Z all subjects ${tag}`, 0, 1], [`Machines ${tag}`, 2, 1]]);
  assert.deepEqual(view?.teachers.filter(t => t.own).map(t => t.id).sort(), [people.teacherA, people.teacherB].sort(), "this class's own teachers are marked and listed first");
  assert.ok(view!.teachers.findIndex(t => !t.own) >= view!.teachers.filter(t => t.own).length);
  const { rows: [audited] } = await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id IN ($2,$3) AND action='class.subject_added'", [i, circuits, machines]);
  assert.equal(audited.n, 2);
});

test("only the office and the class's own HOD manage subjects", async () => {
  const input = { section, name: `Denied ${tag}`, teachers: [] };
  await rejects(() => addSubject(scopeOf("otherHead", "hod"), input), /unavailable|out of date|can do this/);
  await rejects(() => addSubject(scopeOf("faculty", "faculty"), input), /unavailable|out of date|can do this/);
  await rejects(() => addSubject(scopeOf("admin", "admin", fixtures.otherInstitution), input), /unavailable|out of date|can do this/);
  await rejects(() => addSubject(scopeOf("former", "admin"), input), /unavailable|out of date|can do this/);
  await rejects(() => setSubjectTeachers(scopeOf("otherHead", "hod"), { offering: circuits, teachers: [] }), /unavailable|out of date|can do this/);
  await rejects(() => retireSubject(scopeOf("faculty", "faculty"), { offering: circuits, action: "retired" }), /unavailable|out of date|can do this/);
  await rejects(() => renameSubject(scopeOf("admin", "admin", fixtures.otherInstitution), { offering: circuits, name: "Nope" }), /unavailable|out of date|can do this/);
  assert.equal(await classSubjects(scopeOf("otherHead", "hod"), section), null);
  assert.ok(!(await managedClasses(scopeOf("otherHead", "hod"))).some(c => c.id === section));
  assert.deepEqual(await managedClasses(scopeOf("faculty", "faculty")), []);
  assert.equal((await owner.query("SELECT 1 FROM course WHERE institution_id=$1 AND name=$2", [i, `Denied ${tag}`])).rowCount, 0);
});

test("retiring the placeholder keeps its records; a student approved later joins only current subjects", async () => {
  const hod = scopeOf("hod", "hod");
  await renameSubject(hod, { offering: placeholderOffering, name: `EEE Z (old single entry) ${tag}` });
  assert.equal((await owner.query("SELECT old_name FROM catalog_name_change WHERE institution_id=$1 AND entity_id=$2", [i, placeholder])).rows[0].old_name, `Class Z all subjects ${tag}`);
  await retireSubject(hod, { offering: placeholderOffering, action: "retired" });
  await rejects(() => retireSubject(hod, { offering: placeholderOffering, action: "retired" }), /already retired/);
  assert.ok(await rostered(people.early, placeholderOffering), "retiring keeps existing rosters, so history stays readable");
  await admit("late");
  assert.ok(await rostered(people.late, circuits) && await rostered(people.late, machines));
  assert.ok(!(await rostered(people.late, placeholderOffering)), "a retired subject takes no new students");
  await setSubjectTeachers(hod, { offering: circuits, teachers: [people.teacherB] });
  assert.ok(!(await rostered(people.teacherA, circuits)) && await rostered(people.teacherB, circuits));
  await setSubjectTeachers(hod, { offering: circuits, teachers: [people.teacherA] });
  assert.ok(await rostered(people.teacherA, circuits) && !(await rostered(people.teacherB, circuits)));
  await rejects(() => setSubjectTeachers(hod, { offering: placeholderOffering, teachers: [people.teacherA] }), /Restore/);
});

test("teachers record attendance per subject and only clash with their own classes", async () => {
  const tz = (await owner.query("SELECT timezone FROM institution WHERE id=$1", [i])).rows[0].timezone as string;
  const d = new Date(Date.now() - 2 * 24 * 3600_000);
  const day = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: tz }).format(d);
  const a = scopeOf("teacherA", "faculty"), b = scopeOf("teacherB", "faculty");
  const first = await recordHeldClass(a, { offering: circuits, date: day, start: "10:00", end: "10:55" });
  // Teacher B held Machines for the same class at the same time (for example the other lab batch): no clash with A.
  const second = await recordHeldClass(b, { offering: machines, date: day, start: "10:00", end: "10:55" });
  assert.notEqual(first.session, second.session);
  await rejects(() => recordHeldClass(a, { offering: machines, date: day, start: "10:30", end: "11:00" }), /You already have a class/);
  await rejects(() => recordHeldClass(b, { offering: circuits, date: day, start: "12:00", end: "12:50" }), /subjects you teach/);
  await rejects(() => recordHeldClass(a, { offering: placeholderOffering, date: day, start: "12:00", end: "12:50" }), /subjects you teach/);
  const { rows } = await owner.query("SELECT offering_id,recorded_after FROM class_session WHERE institution_id=$1 AND id=ANY($2::uuid[]) ORDER BY offering_id", [i, [first.session, second.session]]);
  assert.deepEqual(rows.map(r => r.recorded_after), [true, true]);
});

test("an assignment draft is private to its author until published; older drafts stay shared", async () => {
  const a = scopeOf("teacherA", "faculty"), b = scopeOf("teacherB", "faculty"), student = scopeOf("early", "student");
  const deadline = new Date(Date.now() + 7 * 24 * 3600_000).toISOString().slice(0, 16);
  const draft = await createAssignment(a, { offering: machines, title: `Draft ${tag}`, description: "Fictional task", deadline, marks: 10, file: null });
  assert.ok((await assignments(a, undefined, machines)).some(x => x.id === draft));
  assert.ok(!(await assignments(b, undefined, machines)).some(x => x.id === draft), "another teacher of the subject does not see the draft");
  await rejects(() => publishAssignment(b, draft), /unavailable|out of date|can do this/);
  await publishAssignment(a, draft);
  assert.ok((await assignments(b, undefined, machines)).some(x => x.id === draft), "published work is visible to every teacher");
  assert.ok((await assignments(student, undefined, machines)).some(x => x.id === draft));
  const legacy = randomUUID();
  await owner.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks) VALUES ($1,$2,$3,$4,'Older draft',now()+interval '7 days',5)`,
    [i, legacy, machines, `Legacy ${tag}`]);
  assert.ok((await assignments(b, undefined, machines)).some(x => x.id === legacy), "a draft without an author stays shared");
  await publishAssignment(b, legacy);
});
