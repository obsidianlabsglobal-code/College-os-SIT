// covers: FC-010, FC-014, FC-028, DH-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { csv } from "../lib/exports";
import { setRubric, scoreByRubric, rubric } from "../lib/rubrics";
import { levelOf, levelRanges, outcomeEvidenceMatrix, parseCsv, rubricMatrix, teachingReportPreview } from "../lib/teaching-visuals";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const ids = { assignment: randomUUID(), submission: randomUUID() };

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
    VALUES ($1,$2,$3,'Matrix lab','Fictional',now()+interval '3 days',10,now())`, [i, ids.assignment, fixtures.offering]);
});
after(async () => {
  await owner.query("DELETE FROM criterion_score WHERE institution_id=$1 AND submission_id=$2", [i, ids.submission]);
  await owner.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id=$2", [i, ids.submission]);
  await owner.query("DELETE FROM submission WHERE institution_id=$1 AND id=$2", [i, ids.submission]);
  await owner.query("DELETE FROM rubric_criterion WHERE institution_id=$1 AND assignment_id=$2", [i, ids.assignment]);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id IN ($2,$3))", [i, ids.assignment, ids.submission]);
  await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=$2", [i, ids.assignment]);
  await Promise.all([db.end(), owner.end()]);
});

test("rubric levels split a criterion's points into full, strong, partial and needs-work ranges", () => {
  assert.deepEqual(levelRanges(10), { full: [10, 10], strong: [7, 9], partial: [4, 6], low: [0, 3] });
  assert.deepEqual(levelRanges(1), { full: [1, 1], strong: null, partial: null, low: [0, 0] });
  assert.deepEqual([10, 9, 7, 6, 4, 3, 0].map(p => levelOf(p, 10)), ["full", "strong", "strong", "partial", "partial", "low", "low"]);
});

test("the report preview reads back exactly what the CSV writer wrote", () => {
  const rows = [["course", "note"], ["Signals, systems", 'He said "hi"'], ["-formula", "line\nbreak"], [], ["workload", 3]];
  assert.deepEqual(parseCsv(csv(rows)), [["course", "note"], ["Signals, systems", 'He said "hi"'], ["'-formula", "line\nbreak"], [""], ["workload", "3"]]);
});

test("the rubric matrix counts the teacher's scored submissions per level; students see criteria without counts", async () => {
  const faculty = as.get("faculty")!, student = as.get("student")!;
  await setRubric(faculty, { assignment: ids.assignment, criteria: [{ name: "Correctness", points: 6, descriptor: "All tests pass" }, { name: "Explanation", points: 4 }] });
  assert.deepEqual((await rubricMatrix(faculty, ids.assignment)).map(r => [r.name, r.scored]), [["Correctness", 0], ["Explanation", 0]]);
  await owner.query(`INSERT INTO submission (institution_id,id,assignment_id,student_id,body,submitted_at,request_id)
    VALUES ($1,$2,$3,$4,'Fictional',now(),gen_random_uuid())`, [i, ids.submission, ids.assignment, student.account]);
  const [correct, explain] = await rubric(faculty, ids.assignment);
  await scoreByRubric(faculty, { assignment: ids.assignment, submission: ids.submission, expected: 0, expectedDraft: false, feedback: "Fictional",
    scores: [{ criterion: correct.id, points: 6 }, { criterion: explain.id, points: 1 }] });
  const matrix = await rubricMatrix(faculty, ids.assignment);
  assert.deepEqual(matrix.map(r => [r.name, r.scored, r.counts]), [
    ["Correctness", 1, { full: 1, strong: 0, partial: 0, low: 0 }], ["Explanation", 1, { full: 0, strong: 0, partial: 0, low: 1 }]]);
  assert.deepEqual((await rubricMatrix(student, ids.assignment)).map(r => r.scored), [0, 0], "students get no counts");
  assert.deepEqual(await rubricMatrix(as.get("outsider")!, ids.assignment), [], "another section's student sees nothing");
});

test("outcome evidence and the report preview keep their existing readers", async () => {
  assert.ok(Array.isArray(await outcomeEvidenceMatrix(as.get("faculty")!, fixtures.offering)));
  assert.equal(await outcomeEvidenceMatrix(as.get("student")!, fixtures.offering), null);
  assert.equal(await outcomeEvidenceMatrix(as.get("replacement")!, fixtures.offering), null);
  const preview = await teachingReportPreview(as.get("faculty")!);
  assert.ok(preview && preview.header[0] === "course" && !preview.header.includes("source"));
  assert.equal(await teachingReportPreview(as.get("student")!), null);
});
