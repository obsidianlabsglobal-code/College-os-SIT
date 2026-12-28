// covers: SA-015
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { createAssessment, deleteAssessment, departmentMarks, internalScore, isLow, marksSheet, menteeMarks, ownMarks, parseCell,
  publishAssessment, saveMarks, teacherGrid } from "../lib/internal-marks";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const offerings = [fixtures.offering, fixtures.otherOffering, fixtures.otherDepartmentOffering];
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
let ia1 = "";

async function clean() {
  await owner.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id IN (SELECT id FROM internal_assessment WHERE institution_id=$1 AND offering_id=ANY($2))", [i, offerings]);
  await owner.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND offering_id=ANY($2)", [i, offerings]);
  await owner.query("DELETE FROM mentor_assignment WHERE institution_id=$1 AND student_id=$2 AND assigned_by=$3", [i, as.get("student")!.account, as.get("admin")!.account]);
}
before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await clean();
});
after(async () => { await clean(); await Promise.all([db.end(), owner.end()]); });

const student = () => as.get("student")!.account;
async function ended<T>(alias: string, run: () => Promise<T>) {
  const { account, role } = as.get(alias)!;
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role=$3", [i, account, role]);
  try { return await run(); } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role=$3", [i, account, role]);
  }
}

test("grid cells and the derived internal score", () => {
  assert.deepEqual(parseCell(" 12.5 ", 30), { marks: 12.5, absent: false });
  assert.deepEqual(parseCell("ab", 30), { marks: null, absent: true });
  assert.deepEqual(parseCell("12.50", 30), { marks: 12.5, absent: false }, "a trailing zero is the same mark");
  assert.deepEqual(parseCell("Absent", 30), { marks: null, absent: true });
  assert.equal(parseCell("", 30), null);
  for (const bad of ["31", "-1", "12.3", "12.25", "x", "1e1"]) assert.equal(parseCell(bad, 30), "invalid", bad);
  assert.deepEqual(internalScore([{ max_marks: 30, weight: 50, marks: 15, absent: false }, { max_marks: 20, weight: 50, marks: null, absent: true },
    { max_marks: 10, weight: null, marks: null, absent: false }]), { counted: 2, scored: 15, max: 50, percent: 30, weighted: 25 });
  assert.equal(internalScore([{ max_marks: 30, weight: null, marks: 30, absent: false }]).weighted, null);
  assert.equal(isLow(11.5, 30), true);
  assert.equal(isLow(12, 30), false);
});

test("only a current teacher of the offering defines assessments; names and maximums are validated", async () => {
  const faculty = as.get("faculty")!;
  const input = { offering: fixtures.offering, name: "IA-1", max_marks: "30", weight: "40", held_on: "2026-12-01" };
  for (const alias of ["student", "replacement", "hod", "admin", "principal", "tenant"]) await rejects(() => createAssessment(as.get(alias)!, input));
  await rejects(() => createAssessment(faculty, { ...input, offering: fixtures.otherDepartmentOffering }));
  await rejects(() => createAssessment(faculty, { ...input, max_marks: "0" }));
  await rejects(() => createAssessment(faculty, { ...input, name: " " }));
  await ended("faculty", () => rejects(() => createAssessment(faculty, input)));
  ia1 = await createAssessment(faculty, input);
  await rejects(() => createAssessment(faculty, { ...input, name: " ia-1 " }), /already has an assessment/);
  const grid = await teacherGrid(faculty, fixtures.offering);
  assert.deepEqual(grid?.assessments.map(a => [a.name, a.max_marks, a.weight, a.held_on, a.published_at]), [["IA-1", 30, 40, "2026-12-01", null]]);
  assert.ok(grid?.students.some(s => s.id === student()));
  assert.equal(await teacherGrid(as.get("replacement")!, fixtures.offering), null);
  assert.equal(await teacherGrid(as.get("student")!, fixtures.offering), null);
});

test("draft marks: validated against the maximum and the roster, private until published with confirmation", async () => {
  const faculty = as.get("faculty")!;
  const outsider = as.get("outsider")!.account;
  await rejects(() => saveMarks(faculty, { assessment: ia1, entries: [{ student: student(), value: "31" }] }), /from 0 to 30/);
  await rejects(() => saveMarks(faculty, { assessment: ia1, entries: [{ student: outsider, value: "10" }] }), /currently on this course/);
  for (const alias of ["replacement", "student", "hod", "tenant"])
    await rejects(() => saveMarks(as.get(alias)!, { assessment: ia1, entries: [{ student: student(), value: "10" }] }));
  await ended("student", () => rejects(() => saveMarks(faculty, { assessment: ia1, entries: [{ student: student(), value: "10" }] }), /currently on this course/));
  await ended("faculty", () => rejects(() => saveMarks(faculty, { assessment: ia1, entries: [{ student: student(), value: "10" }] })));

  assert.equal((await saveMarks(faculty, { assessment: ia1, entries: [{ student: student(), value: "AB", was: "" }] })).saved, 1);
  assert.equal((await saveMarks(faculty, { assessment: ia1, entries: [{ student: student(), value: "10.5", was: "AB" }] })).saved, 1);
  assert.equal((await saveMarks(faculty, { assessment: ia1, entries: [{ student: student(), value: "10.5", was: "10.5" }] })).saved, 0, "unchanged cells are not rewritten");
  const draft = (await teacherGrid(faculty, fixtures.offering))!.students.find(s => s.id === student())!.entries[ia1];
  assert.deepEqual([draft.marks, draft.absent, draft.revisions.length], [10.5, false, 1], "draft edits stay on revision 1");
  assert.deepEqual((await ownMarks(as.get("student")!)).find(c => c.offering_id === fixtures.offering)?.items, [], "drafts are not shown to students");

  await rejects(() => publishAssessment(faculty, { assessment: ia1 }), /confirm/);
  await rejects(() => publishAssessment(as.get("replacement")!, { assessment: ia1, confirm: "yes" }));
  await publishAssessment(faculty, { assessment: ia1, confirm: "yes" });
  await publishAssessment(faculty, { assessment: ia1, confirm: "yes" });  // the same person's second press changes nothing
  await rejects(() => deleteAssessment(faculty, { assessment: ia1 }), /cannot be deleted/);
  const mine = (await ownMarks(as.get("student")!)).find(c => c.offering_id === fixtures.offering)!;
  assert.deepEqual(mine.items.map(m => [m.name, m.marks, m.max_marks, m.corrected]), [["IA-1", 10.5, 30, null]]);
  assert.ok((await ownMarks(as.get("tenant")!)).every(c => !c.items.length), "another college's student sees nothing from this college");
  assert.equal((await ownMarks(as.get("outsider")!)).some(c => c.offering_id === fixtures.offering), false);
});

test("published marks change only with a reason; the old value stays in the correction trail", async () => {
  const faculty = as.get("faculty")!;
  await rejects(() => saveMarks(faculty, { assessment: ia1, entries: [{ student: student(), value: "12", was: "10.5" }] }), /reason/);
  await rejects(() => saveMarks(faculty, { assessment: ia1, entries: [{ student: student(), value: "", was: "10.5", remove: true }], reason: "Remove" }), /not removed/);
  assert.equal((await saveMarks(faculty, { assessment: ia1, entries: [{ student: student(), value: "12", was: "10.5" }], reason: "Re-totalled answer script" })).saved, 1);
  const entry = (await teacherGrid(faculty, fixtures.offering))!.students.find(s => s.id === student())!.entries[ia1];
  assert.deepEqual(entry.revisions.map(r => [r.revision, r.marks, r.reason]), [[2, 12, "Re-totalled answer script"], [1, 10.5, null]]);
  const mine = (await ownMarks(as.get("student")!)).find(c => c.offering_id === fixtures.offering)!.items[0];
  assert.equal(mine.marks, 12);
  assert.equal(mine.corrected?.reason, "Re-totalled answer script");
  const { rows } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, ia1]);
  assert.deepEqual(rows.map(r => r.action), ["internal_marks.assessment_created", "internal_marks.saved", "internal_marks.saved", "internal_marks.published", "internal_marks.corrected"]);
});

test("a draft assessment can be deleted with its marks", async () => {
  const faculty = as.get("faculty")!;
  const quiz = await createAssessment(faculty, { offering: fixtures.offering, name: "Quiz 1", max_marks: "10" });
  await saveMarks(faculty, { assessment: quiz, entries: [{ student: student(), value: "4" }] });
  await rejects(() => deleteAssessment(as.get("replacement")!, { assessment: quiz }));
  await deleteAssessment(faculty, { assessment: quiz });
  assert.equal((await owner.query("SELECT 1 FROM internal_mark WHERE institution_id=$1 AND assessment_id=$2", [i, quiz])).rowCount, 0);
});

test("mentors see mentees' published marks with low-score flags; heads see averages and distribution; the sheet is the teacher's", async () => {
  const [faculty, hod] = [as.get("faculty")!, as.get("hod")!];
  assert.deepEqual(await menteeMarks(faculty), []);
  await owner.query("INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by) VALUES ($1,$2,$3,$4)", [i, faculty.account, student(), as.get("admin")!.account]);
  const [mentee] = await menteeMarks(faculty);
  assert.equal(mentee.student_id, student());
  assert.equal(mentee.courses.find(c => c.offering_id === fixtures.offering)?.items[0].marks, 12);
  assert.equal(await ended("student", () => menteeMarks(faculty)).then(m => m.length), 0, "an ended student is not listed");
  assert.deepEqual(await menteeMarks(as.get("replacement")!), []);

  const [course] = (await departmentMarks(hod)).filter(c => c.offering_id === fixtures.offering);
  assert.deepEqual(course.assessments.map(a => [a.name, a.entered, a.absent, a.average, a.bands]), [["IA-1", 1, 0, 12, [0, 1, 0, 0, 0]]]);
  for (const alias of ["faculty", "student", "admin", "tenant"]) assert.deepEqual(await departmentMarks(as.get(alias)!), []);

  const sheet = await marksSheet(faculty, fixtures.offering);
  assert.match(sheet!.body, /^Student,USN,"IA-1 \(out of 30, 40%\)",Total,Out of,Percent\r\n/);
  assert.match(sheet!.body, /,12,12,30,40\r\n/);
  for (const alias of ["student", "hod", "replacement", "tenant", "admin"]) assert.equal(await marksSheet(as.get(alias)!, fixtures.offering), null);
});
