// covers: VTU 2022 grading, SGPA/CGPA, a student's own result entries, built-in VTU 2022 eligibility values
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { cgpa, classFor, examNeeded, grade, sgpa } from "../lib/vtu-grades";
import { myResults, removeResultEntry, saveResultEntry } from "../lib/vtu-results";
import { eligibilityRules, isVtu2022, VTU_2022 } from "../lib/see-eligibility";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
const vtuScheme = randomUUID();

before(async () => {
  for (const alias of ["student", "outsider", "faculty", "hod", "admin", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  await owner.query("DELETE FROM student_result_entry WHERE institution_id=$1 AND student_id=ANY($2)", [f.institution, [id.get("student"), id.get("outsider")]]);
  await owner.query("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,$3)", [f.institution, vtuScheme, `VTU 2022 test ${vtuScheme.slice(0, 6)}`]);
});
after(async () => {
  await owner.query("DELETE FROM student_result_entry WHERE institution_id=$1 AND student_id=ANY($2)", [f.institution, [id.get("student"), id.get("outsider")]]);
  await owner.query("DELETE FROM academic_scheme WHERE institution_id=$1 AND id=$2", [f.institution, vtuScheme]);
  await owner.end();
  await db.end();
});

test("grades follow the VTU 2022 rules", () => {
  assert.deepEqual([grade(45, 46).letter, grade(45, 46).points, grade(45, 46).total], ["O", 10, 91]);
  assert.equal(grade(40, 40).letter, "A+");
  assert.equal(grade(30, 25).letter, "B", "55 is B");
  assert.equal(grade(30, 24).letter, "C", "54 is C");
  assert.equal(grade(22, 18).letter, "P", "40 with 18 in the exam passes");
  assert.deepEqual([grade(30, 17).letter, grade(30, 17).passed], ["F", false], "exam below 35% fails even with a total of 47");
  assert.match(grade(30, 17).reason, /below the 18/);
  assert.deepEqual([grade(20, 19).letter, grade(20, 19).total], ["F", 39], "total below 40 fails");
  assert.match(grade(19, 40).reason, /below the 20 needed to sit/);
  assert.deepEqual([grade(30, null).letter, grade(30, null).points], ["AB", 0]);
});

test("SGPA, CGPA, percentage and class", () => {
  const sem1 = sgpa([{ credits: 4, points: 10 }, { credits: 3, points: 8 }, { credits: 1, points: 0 }, { credits: 0, points: 0 }])!;
  assert.deepEqual(sem1, { sgpa: 8, credits: 8 }, "(40+24+0)/8; a 0-credit course is left out");
  assert.equal(sgpa([{ credits: 0, points: 9 }]), null);
  const sem2 = sgpa([{ credits: 3, points: 9 }, { credits: 3, points: 7 }])!;
  const overall = cgpa([{ sgpa: sem1.sgpa, credits: sem1.credits }, { sgpa: sem2.sgpa, credits: sem2.credits }])!;
  assert.deepEqual(overall, { cgpa: 8, credits: 14, percent: 80, standing: "First class with distinction" });
  assert.equal(cgpa([{ sgpa: 7.333, credits: 3 }])!.cgpa, 7.33, "two decimals");
  assert.deepEqual([classFor(69.9), classFor(60), classFor(50), classFor(45), classFor(39)], ["First class", "First class", "Second class", "Pass class", "Below pass"]);
});

test("exam marks needed for a pass and each grade", () => {
  const n = examNeeded(30);
  assert.equal(n.eligible, true);
  assert.equal(n.pass, 18, "the 35% exam minimum, not 10");
  assert.equal(n.targets.find(t => t.letter === "O")!.needed, null, "90 needs 60 of 50");
  assert.equal(n.targets.find(t => t.letter === "A+")!.needed, 50);
  assert.equal(examNeeded(12.5).targets.find(t => t.letter === "P")!.needed, null, "not eligible: nothing needed");
  assert.equal(examNeeded(12.5).eligible, false);
  assert.equal(examNeeded(24.6).pass, 18);
  assert.equal(examNeeded(21.4).targets.find(t => t.letter === "C")!.needed, 29, "50 - 21.4 rounds up to 29");
});

test("a student keeps their own results; others cannot see or change them", async () => {
  const student = as("student", "student");
  await saveResultEntry(student, { semester: "1", course_code: "bmatm101", course_name: "Maths", credits: "4", internal_marks: "45", external_marks: "46" });
  await saveResultEntry(student, { semester: "1", course_code: "BPHYM102", credits: "4", internal_marks: "30", external_marks: "10" });
  await saveResultEntry(student, { semester: "2", course_code: "BMATM201", credits: "4", internal_marks: "35", absent: "yes" });
  let mine = (await myResults(student))!;
  assert.deepEqual(mine.semesters.map(s => [s.semester, s.sgpa, s.credits, s.failed]), [[1, 5, 8, 1], [2, 0, 4, 1]]);
  assert.equal(mine.semesters[0].courses[0].course_code, "BMATM101", "codes are upper-cased");
  assert.equal(mine.overall!.cgpa, 3.33);
  assert.equal(mine.backlogs.length, 2);
  // Saving the same semester and code replaces it.
  await saveResultEntry(student, { semester: "1", course_code: "BPHYM102", credits: "4", internal_marks: "30", external_marks: "30" });
  mine = (await myResults(student))!;
  assert.deepEqual([mine.semesters[0].sgpa, mine.semesters[0].failed], [8.5, 0], "(4×10 + 4×7)/8: a total of 60 is B+");
  const { rows: [event] } = await owner.query("SELECT action FROM audit_event WHERE institution_id=$1 AND actor_id=$2 ORDER BY id DESC LIMIT 1", [f.institution, id.get("student")]);
  assert.equal(event.action, "results.entry_saved");

  assert.deepEqual((await myResults(as("outsider", "student")))!.semesters, [], "another student sees none of them");
  for (const who of [as("faculty", "faculty"), as("hod", "hod"), as("admin", "admin")]) {
    assert.equal(await myResults(who), null);
    await assert.rejects(saveResultEntry(who, { semester: "1", course_code: "X1", credits: "1", internal_marks: "20", external_marks: "20" }), WorkflowError);
  }
  await assert.rejects(saveResultEntry(as("tenant", "student", f.institution), { semester: "1", course_code: "X1", credits: "1", internal_marks: "20", external_marks: "20" }),
    WorkflowError, "not a student of this college");
  const entry = mine.semesters[1].courses[0].id;
  await assert.rejects(removeResultEntry(as("outsider", "student"), { entry }), /already gone/, "cannot remove another student's entry");
  await removeResultEntry(student, { entry });
  assert.equal((await myResults(student))!.semesters.length, 1);

  for (const bad of [{ semester: "9" }, { course_code: "BE E501" }, { internal_marks: "51" }, { external_marks: "12.5" }, { credits: "2.25" }, { external_marks: undefined }])
    await assert.rejects(saveResultEntry(student, { semester: "3", course_code: "BEE301", credits: "3", internal_marks: "30", external_marks: "30", ...bad }),
      (e: Error) => e.name === "ZodError", JSON.stringify(bad));
});

test("a VTU 2022 scheme gets the regulation values until the college saves its own", async () => {
  assert.equal(isVtu2022("VTU 2022"), true);
  assert.equal(isVtu2022("Fictional scheme"), false);
  const data = (await eligibilityRules(as("hod", "hod")))!;
  const rule = data.schemes.find(s => s.id === vtuScheme)!.rule!;
  assert.deepEqual([rule.cie_max_marks, rule.cie_min_percent, rule.attendance_min_percent, rule.condonation_floor_percent, rule.revision, rule.confirmed],
    [VTU_2022.cie_max_marks, 40, 85, 75, 0, false]);
});
