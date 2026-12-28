// covers: PL-003
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { changeGuidedSet, checkAnswer, covers, guidedSetDetail, guidedSets, words } from "../lib/guided-questions";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution, offering = fixtures.offering;
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = i): Scope => ({ institution, account: id.get(alias)!, role });
const topic = `Guided test ${randomUUID().slice(0, 8)} recursion`;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) => assert.rejects(async () => run(),
  (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

const steps = [
  { prompt: "What must every recursive function have so that it stops?", hint: "Think about the smallest input the function handles directly.",
    points: [{ label: "Names the base case", phrases: ["base case", "stopping condition"] }, { label: "Says the base case returns without recursing", phrases: ["without calling", "returns directly", "no further call"] }] },
  { prompt: "How does each call get closer to that point?", hint: "Compare the argument of the recursive call with the original argument.",
    points: [{ label: "The input gets smaller", phrases: ["smaller", "reduces", "n - 1", "n-1"] }] },
  { prompt: "What happens if that never occurs?", hint: "Each call uses memory on the call stack.",
    points: [{ label: "Infinite recursion", phrases: ["infinite", "never ends"] }, { label: "Stack overflow", phrases: ["stack overflow"] }] },
];

before(async () => {
  for (const alias of ["student", "outsider", "faculty", "replacement", "admin", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => {
  const sets = (await owner.query<{ id: string }>("SELECT id FROM guided_set WHERE institution_id=$1 AND topic LIKE 'Guided test %'", [i])).rows.map(r => r.id);
  await owner.query("DELETE FROM guided_response WHERE institution_id=$1 AND attempt_id IN (SELECT id FROM guided_attempt WHERE institution_id=$1 AND set_id=ANY($2::uuid[]))", [i, sets]);
  for (const table of ["guided_attempt", "guided_key_point", "guided_step"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND set_id=ANY($2::uuid[])`, [i, sets]);
  await owner.query("DELETE FROM guided_set WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, sets]);
  await Promise.all([db.end(), owner.end()]);
});

test("key points are checked by whole-phrase matching, ignoring case, punctuation and plurals", () => {
  assert.deepEqual(words("Base-Cases, n-1!"), ["base", "case", "n", "1"]);
  assert.ok(covers(words("It needs BASE CASES."), "base case"));
  assert.ok(!covers(words("a basement case"), "base case"), "phrases match whole words in order");
  assert.ok(covers(words("call it with n-1"), "n - 1"));
  assert.deepEqual(checkAnswer("It needs a base case.", [{ point: 1, phrases: ["base case"] }, { point: 2, phrases: ["returns directly"] }]), { covered: [1], missed: [2] });
});

test("a negated phrase does not count as covering a key point", () => {
  for (const answer of ["It does not need a base case.", "It doesn't need a base case.", "There is no base case.", "It works without a base case.",
    "It never reaches a base case.", "It can’t have a base case.", "You cannot use a base case."])
    assert.ok(!covers(words(answer), "base case"), answer);
  assert.ok(covers(words("Not every function recurses, but this one needs a base case."), "base case"), "a negation far before the phrase does not count");
  assert.ok(covers(words("It needs a base case, not a loop."), "base case"), "a negation after the phrase does not count");
  assert.deepEqual(checkAnswer("It isn't a base case problem; it returns directly.", [{ point: 1, phrases: ["base case"] }, { point: 2, phrases: ["returns directly"] }]),
    { covered: [2], missed: [1] });
});

test("a teacher writes guided questions; a student answers step by step and sees the reasoning gaps", async () => {
  const riya = as("faculty", "faculty"), asha = as("student", "student"), neel = as("outsider", "student");
  for (const who of [asha, as("replacement", "faculty"), as("admin", "admin"), as("faculty", "faculty", fixtures.otherInstitution)])
    await rejects(() => changeGuidedSet(who, { operation: "create", offering, topic, steps }), /unavailable|out of date|can do this/);
  await rejects(() => changeGuidedSet(riya, { operation: "create", offering, topic, steps: [] }));
  await rejects(() => changeGuidedSet(riya, { operation: "create", offering, topic, steps: [{ ...steps[0], points: [] }] }));
  await rejects(() => changeGuidedSet(riya, { operation: "create", offering, topic, steps: [{ ...steps[0], points: [{ label: "x", phrases: [] }] }] }));
  const { id: set } = await changeGuidedSet(riya, { operation: "create", offering, topic, intro: "Work through recursion one idea at a time.", steps });

  // A draft cannot be seen or started by students.
  assert.equal((await guidedSets(asha, offering)).filter(s => s.id === set).length, 0);
  assert.equal(await guidedSetDetail(asha, set), null);
  await rejects(() => changeGuidedSet(asha, { operation: "start", set }), /unavailable|out of date|can do this/);
  await changeGuidedSet(riya, { operation: "publish", set });
  await rejects(() => changeGuidedSet(riya, { operation: "publish", set }), /already published/);

  // Outsiders and the other college see nothing.
  assert.equal(await guidedSetDetail(neel, set), null);
  await rejects(() => changeGuidedSet(neel, { operation: "start", set }), /unavailable|out of date|can do this/);
  assert.equal((await guidedSets(as("tenant", "student", fixtures.otherInstitution), offering)).filter(s => s.id === set).length, 0);

  const { id: attempt } = await changeGuidedSet(asha, { operation: "start", set });
  assert.equal((await changeGuidedSet(asha, { operation: "start", set })).id, attempt, "starting again continues the open attempt");
  let view = (await guidedSetDetail(asha, set))!;
  assert.deepEqual(view.shown.map(s => [s.position, s.prompt, s.points.length, s.hint]), [[1, steps[0].prompt, 0, null]], "only the first question, without its key points");
  assert.equal(view.intro, "Work through recursion one idea at a time.");

  // Out of order, by someone else, or empty: refused.
  await rejects(() => changeGuidedSet(asha, { operation: "answer", attempt, position: 2, answer: "smaller" }), /not open yet/);
  await rejects(() => changeGuidedSet(neel, { operation: "answer", attempt, position: 1, answer: "base case" }), /unavailable|out of date|can do this/);
  await rejects(() => changeGuidedSet(asha, { operation: "answer", attempt, position: 1, answer: "  " }));

  const first = await changeGuidedSet(asha, { operation: "answer", attempt, position: 1, answer: "It needs a base case." });
  assert.deepEqual([first.covered, first.missed, first.finished], [[1], [2], false]);
  await rejects(() => changeGuidedSet(asha, { operation: "answer", attempt, position: 1, answer: "again" }), /already answered/);
  view = (await guidedSetDetail(asha, set))!;
  assert.deepEqual(view.shown.map(s => s.position), [1, 2]);
  assert.deepEqual(view.shown[0].points.map(p => [p.label, p.state, p.phrases]), [["Names the base case", "covered", null], ["Says the base case returns without recursing", "missed", null]],
    "students never see the accepted phrases");
  assert.equal(view.shown[0].hint, steps[0].hint, "the hint appears where something was missed");
  assert.equal(view.shown[0].answer, "It needs a base case.");

  const second = await changeGuidedSet(asha, { operation: "answer", attempt, position: 2, answer: "Each call uses n-1, a smaller input." });
  assert.deepEqual([second.covered, second.missed], [[1], []]);
  const third = await changeGuidedSet(asha, { operation: "answer", attempt, position: 3, answer: "It never ends." });
  assert.deepEqual([third.covered, third.missed, third.finished], [[1], [2], true]);
  await rejects(() => changeGuidedSet(asha, { operation: "answer", attempt, position: 4, answer: "more" }));
  await rejects(() => changeGuidedSet(asha, { operation: "answer", attempt, position: 3, answer: "more" }), /finished/);

  const done = (await guidedSetDetail(asha, set, attempt))!;
  assert.equal(done.attempt?.finished, true);
  assert.equal(done.shown[1].hint, null, "no hint where nothing was missed");
  assert.deepEqual(done.gaps, [{ position: 1, label: "Says the base case returns without recursing" }, { position: 3, label: "Stack overflow" }]);
  assert.deepEqual(done.attempts.map(a => [a.finished, a.gaps]), [[true, 2]]);
  assert.equal((await guidedSets(asha, offering)).find(s => s.id === set)?.mine, "finished");
  // Another student cannot open Asha's attempt; they get their own (empty) view.
  assert.equal(await guidedSetDetail(neel, set, attempt), null);

  // A new attempt starts afresh.
  const { id: again } = await changeGuidedSet(asha, { operation: "start", set });
  assert.notEqual(again, attempt);
  assert.deepEqual((await guidedSetDetail(asha, set))!.shown.map(s => s.answer), [null]);

  // The teacher sees the key points with phrases and how many answers missed each, but no answers.
  const teacher = (await guidedSetDetail(riya, set))!;
  assert.deepEqual(teacher.shown.map(s => s.points.map(p => [p.label, p.missedBy])), [
    [["Names the base case", 0], ["Says the base case returns without recursing", 1]], [["The input gets smaller", 0]], [["Infinite recursion", 0], ["Stack overflow", 1]]]);
  assert.deepEqual(teacher.shown[0].points[0].phrases, ["base case", "stopping condition"]);
  assert.ok(teacher.shown.every(s => s.answer === null));
  assert.equal(teacher.responses, 3);
  const [summary] = (await guidedSets(riya, offering)).filter(s => s.id === set);
  assert.deepEqual([summary.students, summary.finished, summary.steps], [1, 1, 3]);

  // Withdrawn: students lose it, including an open attempt.
  await changeGuidedSet(riya, { operation: "withdraw", set });
  await rejects(() => changeGuidedSet(riya, { operation: "withdraw", set }), /Only published/);
  assert.equal(await guidedSetDetail(asha, set), null);
  await rejects(() => changeGuidedSet(asha, { operation: "answer", attempt: again, position: 1, answer: "base case" }), /unavailable|out of date|can do this/);

  const { rows } = await owner.query<{ action: string; revision: number | null }>(
    "SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id IN ($2,$3,$4) ORDER BY id", [i, set, attempt, again]);
  assert.deepEqual(rows.map(r => r.revision ? `${r.action} ${r.revision}` : r.action),
    ["guided.create", "guided.publish", "guided.start", "guided.answer 1", "guided.answer 2", "guided.answer 3", "guided.start", "guided.withdraw"]);
});
