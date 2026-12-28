// covers: PL-006, PL-015, PL-011, PL-014, PL-007, PL-005, PL-004
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { addResource, withdrawResource } from "../lib/course-delivery";
import { changeLearning, myLearning, savedResources, sharedReflections } from "../lib/learning";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = fixtures.institution): Scope => ({ institution, account: id.get(alias)!, role });
const i = fixtures.institution;
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "replacement", "admin", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });
const clean = async (student: string) => {
  for (const table of ["study_block", "learning_goal", "learning_bookmark", "learning_reflection", "flashcard", "focus_session"])
    await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND student_id=$2`, [i, student]);
};

test("a student's learning space is private, re-checks course access and shares a reflection only by choice", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student"), riya = as("faculty", "faculty");
  await Promise.all([clean(asha.account), clean(neel.account)]);
  const resource = await addResource(riya, { offering: fixtures.offering, title: `Learning test ${randomUUID().slice(0, 8)}` }, { filename: "notes.txt", mime: "text/plain", bytes: Buffer.from("x") });
  // Use Asha's current mentor, or pair her with Riya for this test.
  const { rows: [pair] } = await owner.query<{ id: string; mentor_id: string }>("SELECT id,mentor_id FROM mentor_assignment WHERE institution_id=$1 AND student_id=$2 AND ended_at IS NULL", [i, asha.account]);
  const created = pair ? null : (await owner.query<{ id: string }>("INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by) VALUES ($1,$2,$3,$4) RETURNING id",
    [i, riya.account, asha.account, id.get("admin")])).rows[0].id;
  const mentor: Scope = { institution: i, account: pair?.mentor_id ?? riya.account, role: "faculty" };
  const other: Scope = mentor.account === riya.account ? as("replacement", "faculty") : riya;
  try {
    for (const who of [riya, as("admin", "admin"), as("tenant", "student")])
      await assert.rejects(changeLearning(who, { operation: "goal-add", title: "Not mine" }), /unavailable|out of date|can do this/);
    assert.equal(await myLearning(riya), null);

    // Goals (PL-015)
    const goal = await changeLearning(asha, { operation: "goal-add", title: "Finish lab 3 revision", target: "2026-12-10" });
    await assert.rejects(changeLearning(neel, { operation: "goal-done", goal }), /unavailable|out of date|can do this/);
    await changeLearning(asha, { operation: "goal-done", goal });
    await assert.rejects(changeLearning(asha, { operation: "goal-done", goal }), /unavailable|out of date|can do this/);
    assert.ok((await myLearning(asha))!.goals[0].done_at);
    assert.equal((await myLearning(neel))!.goals.length, 0);

    // Saved materials (PL-011): only on a course you are on, and gone when the material is withdrawn.
    await assert.rejects(changeLearning(neel, { operation: "save", resource }), /unavailable|out of date|can do this/);
    await changeLearning(asha, { operation: "save", resource });
    await changeLearning(asha, { operation: "save", resource });
    assert.deepEqual([...(await savedResources(asha, [resource]))], [resource]);
    assert.equal((await myLearning(asha))!.saved[0].id, resource);
    await withdrawResource(riya, resource);
    assert.equal((await myLearning(asha))!.saved.length, 0, "withdrawn materials disappear");
    await changeLearning(asha, { operation: "unsave", resource });
    await assert.rejects(changeLearning(asha, { operation: "unsave", resource }), /unavailable|out of date|can do this/);

    // Reflections (PL-014): private until shared, and only to the current mentor.
    const reflection = await changeLearning(asha, { operation: "reflect", body: "Sampling finally clicked.", shared: false });
    assert.equal((await sharedReflections(mentor, asha.account)).length, 0);
    await changeLearning(asha, { operation: "reflection-share", reflection, shared: true });
    assert.equal((await sharedReflections(mentor, asha.account))[0].body, "Sampling finally clicked.");
    assert.equal((await sharedReflections(other, asha.account)).length, 0, "another teacher sees nothing");
    assert.equal((await sharedReflections(asha, asha.account)).length, 0);
    await assert.rejects(changeLearning(neel, { operation: "reflection-share", reflection, shared: false }), /unavailable|out of date|can do this/);
    await changeLearning(asha, { operation: "reflection-share", reflection, shared: false });
    assert.equal((await sharedReflections(mentor, asha.account)).length, 0);

    // Flashcards (PL-007): known moves up a box and out of today; missed returns to box 1.
    const card = await changeLearning(asha, { operation: "card-add", deck: "Signals", front: "Nyquist rate?", back: "Twice the highest frequency." });
    assert.deepEqual((await myLearning(asha))!.cards.map(c => [c.box, c.due]), [[1, true]]);
    await assert.rejects(changeLearning(neel, { operation: "card-review", card, knew: true }), /unavailable|out of date|can do this/);
    await changeLearning(asha, { operation: "card-review", card, knew: true });
    assert.deepEqual((await myLearning(asha))!.cards.map(c => [c.box, c.due]), [[2, false]]);
    await assert.rejects(changeLearning(asha, { operation: "card-review", card, knew: true }), /unavailable|out of date|can do this/, "not due again today");
    await owner.query("UPDATE flashcard SET due_on=due_on-10 WHERE institution_id=$1 AND id=$2", [i, card]);
    await changeLearning(asha, { operation: "card-review", card, knew: false });
    assert.deepEqual((await myLearning(asha))!.cards.map(c => [c.box, c.due]), [[1, false]]);

    // Study plan (PL-004): today or later, private, done and removed only by the owner.
    const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));
    await assert.rejects(changeLearning(asha, { operation: "plan-add", day: ist(-1), start: "18:00", minutes: 45, topic: "Past" }), /unavailable|out of date|can do this/);
    await assert.rejects(changeLearning(asha, { operation: "plan-add", day: ist(1), start: "25:00", minutes: 45, topic: "Bad time" }));
    await assert.rejects(changeLearning(asha, { operation: "plan-add", day: ist(1), start: "18:00", minutes: 5, topic: "Too short" }));
    const revisionGoal = await changeLearning(asha, { operation: "goal-add", title: "Revise circuits" });
    const revision = { operation: "plan-add", day: ist(1), start: "18:30", minutes: 60, topic: "Practice circuits", goal: revisionGoal };
    await assert.rejects(changeLearning(neel, revision), /unavailable|out of date|can do this/);
    await assert.rejects(changeLearning(as("tenant", "student", fixtures.otherInstitution), revision), /unavailable|out of date|can do this/);
    const revisionBlock = await changeLearning(asha, revision);
    assert.equal((await myLearning(asha))!.plan.find(b => b.id === revisionBlock)?.goal, "Revise circuits");
    await changeLearning(asha, { operation: "plan-remove", block: revisionBlock });
    await changeLearning(asha, { operation: "goal-done", goal: revisionGoal });
    await assert.rejects(changeLearning(asha, revision), /unavailable|out of date|can do this/);
    const block = await changeLearning(asha, { operation: "plan-add", day: ist(1), start: "18:30", minutes: 60, topic: "Network analysis problems" });
    await changeLearning(asha, { operation: "plan-add", day: ist(0), start: "07:15", minutes: 30, topic: "Flashcards" });
    assert.deepEqual((await myLearning(asha))!.plan.map(b => [b.start, b.topic, b.done]), [["07:15", "Flashcards", false], ["18:30", "Network analysis problems", false]]);
    assert.equal((await myLearning(neel))!.plan.length, 0);
    await assert.rejects(changeLearning(neel, { operation: "plan-done", block }), /unavailable|out of date|can do this/);
    await assert.rejects(changeLearning(riya, { operation: "plan-done", block }), /unavailable|out of date|can do this/);
    await changeLearning(asha, { operation: "plan-done", block });
    await assert.rejects(changeLearning(asha, { operation: "plan-done", block }), /unavailable|out of date|can do this/);
    assert.equal((await myLearning(asha))!.plan[1].done, true);
    await assert.rejects(changeLearning(neel, { operation: "plan-remove", block }), /unavailable|out of date|can do this/);
    await changeLearning(asha, { operation: "plan-remove", block });
    assert.equal((await myLearning(asha))!.plan.length, 1);

    // Focus sessions (PL-005)
    await assert.rejects(changeLearning(asha, { operation: "focus", minutes: 0 }));
    await assert.rejects(changeLearning(asha, { operation: "focus", minutes: 181 }));
    await changeLearning(asha, { operation: "focus", minutes: 25, topic: "Lab 3" });
    await changeLearning(asha, { operation: "focus", minutes: 10 });
    assert.deepEqual((await myLearning(asha))!.focus, { minutes: 35, sessions: 2 });
    assert.deepEqual((await myLearning(neel))!.focus, { minutes: 0, sessions: 0 });

    const { rows } = await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND actor_id=$2 AND action LIKE 'learning.%'", [i, asha.account]);
    assert.ok(rows.some(r => r.action === "learning.reflection-share"));
  } finally {
    await clean(asha.account);
    if (created) await owner.query("DELETE FROM mentor_assignment WHERE institution_id=$1 AND id=$2", [i, created]);
    await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=$2", [i, resource]);
    await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND id=$2", [i, resource]);
  }
});
