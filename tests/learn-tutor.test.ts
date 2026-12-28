// covers: PL-004 (Bible row 42 moving a study block), Bible row 347 (Learning Studio counts)
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeLearning, myLearning } from "../lib/learning";
import { learningStudio } from "../lib/learning-studio";
import { moveStudyBlock } from "../lib/study-plan-move";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const i = fixtures.institution;
const as = (alias: string, role: Scope["role"], institution = i): Scope => ({ institution, account: id.get(alias)!, role });
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("a student moves only their own unfinished study block, to today or up to 60 days ahead", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student");
  const tag = `Move ${randomUUID().slice(0, 8)}`;
  try {
    const block = await changeLearning(asha, { operation: "plan-add", day: ist(1), start: "18:30", minutes: 45, topic: tag });
    for (const who of [neel, as("faculty", "faculty"), as("tenant", "student", fixtures.otherInstitution)])
      await assert.rejects(moveStudyBlock(who, { block, day: ist(2), start: "07:00" }), /unavailable|out of date|can do this/);
    await assert.rejects(moveStudyBlock(asha, { block, day: ist(-1), start: "07:00" }), /unavailable|out of date|can do this/, "not into the past");
    await assert.rejects(moveStudyBlock(asha, { block, day: ist(61), start: "07:00" }), /unavailable|out of date|can do this/, "not past 60 days");
    await assert.rejects(moveStudyBlock(asha, { block, day: ist(2), start: "24:00" }));
    await moveStudyBlock(asha, { block, day: ist(2), start: "07:15" });
    const moved = (await myLearning(asha))!.plan.find(b => b.id === block)!;
    assert.deepEqual([moved.day, moved.start, moved.minutes, moved.topic], [ist(2), "07:15", 45, tag]);
    const { rows: [audit] } = await owner.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='learning.plan-move'", [i, block]);
    assert.equal(audit.n, 1);
    await changeLearning(asha, { operation: "plan-done", block });
    await assert.rejects(moveStudyBlock(asha, { block, day: ist(3), start: "07:15" }), /unavailable|out of date|can do this/, "done blocks stay put");
  } finally {
    await owner.query("DELETE FROM study_block WHERE institution_id=$1 AND student_id=$2 AND topic=$3", [i, id.get("student"), tag]);
  }
});

test("Learning Studio counts only live items on the student's own current courses and their own concepts", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student");
  assert.equal(await learningStudio(as("faculty", "faculty")), null);
  const before = (await learningStudio(asha))!, outsider = (await learningStudio(neel))!;
  const title = `Studio quiz ${randomUUID().slice(0, 8)}`;
  const quiz = (await owner.query<{ id: string }>("INSERT INTO practice_quiz (institution_id,offering_id,author_id,title,published_at) VALUES ($1,$2,$3,$4,now()) RETURNING id",
    [i, fixtures.offering, id.get("faculty"), title])).rows[0].id;
  const draft = (await owner.query<{ id: string }>("INSERT INTO practice_quiz (institution_id,offering_id,author_id,title) VALUES ($1,$2,$3,$4) RETURNING id",
    [i, fixtures.offering, id.get("faculty"), `${title} draft`])).rows[0].id;
  const concept = (await owner.query<{ id: string }>("INSERT INTO concept (institution_id,student_id,title) VALUES ($1,$2,$3) RETURNING id", [i, id.get("student"), title])).rows[0].id;
  try {
    const after = (await learningStudio(asha))!;
    assert.equal(after.quizzes.total, before.quizzes.total + 1, "a draft quiz is not counted");
    assert.equal(after.quizzes.tried, before.quizzes.tried);
    assert.ok(after.quizzes.courses.some(c => c.offering === fixtures.offering && c.open >= 1));
    assert.equal(after.concepts.total, before.concepts.total + 1);
    assert.ok(after.courses >= 1);
    assert.deepEqual(await learningStudio(neel), outsider, "another student's course and concepts are not counted");
  } finally {
    await owner.query("DELETE FROM concept WHERE institution_id=$1 AND id=$2", [i, concept]);
    await owner.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id = ANY($2::uuid[])", [i, [quiz, draft]]);
  }
});
