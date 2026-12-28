// covers: AGFT-002
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { agentRun, runAgent } from "../lib/aura/catalog/runtime";
import { bankQuestions, saveQuestion } from "../lib/question-bank";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional questions only, removed in after().
const i = f.institution, topic = `AURA fictional circuits ${randomUUID().slice(0, 6)}`;
const made: string[] = [];
let faculty: Scope, student: Scope;
const titles = async (input: Record<string, unknown>) => {
  const run = await agentRun(faculty, await runAgent(faculty, "assessment-creation", { offering: f.offering, topic, ...input }));
  return { run, picked: run!.preview!.sections.find(s => s.heading === "Selected questions")!.items.map(item => item.title.replace(`${topic} · `, "")) };
};

before(async () => {
  [faculty, student] = await Promise.all([actor("faculty", "faculty"), actor("student", "student")]);
  for (const [prompt, marks, difficulty] of [["State Ohm's law.", 2, "easy"], ["Name two passive components.", 2, "easy"], ["Find the current in a series circuit.", 5, "medium"],
    ["Derive the Thevenin equivalent of a bridge.", 10, "hard"], ["Sketch a fictional circuit board.", 4, ""]] as const)
    made.push((await saveQuestion(faculty, { department: f.department, topic, prompt, marks, difficulty })).question);
});

after(async () => {
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]))", [i, made]);
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, made]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, made]);
  await owner.query("DELETE FROM bank_question_outcome WHERE institution_id=$1 AND question_id=ANY($2::uuid[])", [i, made]);
  await owner.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id=ANY($2::uuid[])", [i, made]);
  await owner.query("DELETE FROM bank_question WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, made]);
  await clearRuns([faculty]);
  await owner.end(); await db.end();
});

test("the bank records each version's difficulty, and only valid values from a teacher", async () => {
  const mine = (await bankQuestions(faculty)).filter(q => q.topic === topic);
  assert.deepEqual(mine.map(q => q.difficulty).sort(), ["easy", "easy", "hard", "medium", null]);
  await assert.rejects(() => saveQuestion(faculty, { department: f.department, topic, prompt: "Bad level", marks: 2, difficulty: "extreme" }));
  await assert.rejects(() => saveQuestion(student, { department: f.department, topic, prompt: "Not a teacher", marks: 2, difficulty: "easy" }), /unavailable|out of date|can do this/);
  // A new version records its own difficulty; the earlier version keeps its value.
  const first = made[4];
  assert.deepEqual(await saveQuestion(faculty, { question: first, prompt: "Sketch and label a fictional circuit board.", marks: 4, difficulty: "medium" }), { question: first, version: 2 });
  assert.equal((await bankQuestions(faculty)).find(q => q.id === first)?.difficulty, "medium");
  const { rows } = await owner.query("SELECT version,difficulty FROM bank_question_version WHERE institution_id=$1 AND question_id=$2 ORDER BY version", [i, first]);
  assert.deepEqual(rows, [{ version: 1, difficulty: null }, { version: 2, difficulty: "medium" }]);
  await saveQuestion(faculty, { question: first, prompt: "Sketch a fictional circuit board.", marks: 4 });
});

test("assessment creation picks questions by recorded difficulty, and a mix rises from easy to hard", async () => {
  await clearRuns([faculty]);
  const mix = await titles({ level: "mix", count: "3" });
  assert.deepEqual(mix.picked, ["1. 2 marks · easy", "2. 5 marks · medium", "3. 10 marks · hard"]);
  assert.equal(mix.run?.state, "awaiting_confirmation");
  assert.match(String(mix.run!.draft!.fields.questions), /· 2 marks · easy ·[\s\S]*· 5 marks · medium ·[\s\S]*· 10 marks · hard ·/);
  const unrated = mix.run!.preview!.sections.find(s => s.heading === "Difficulty not recorded");
  assert.equal(unrated?.items[0].title, "1 question left out");

  assert.deepEqual((await titles({ level: "easy" })).picked, ["1. 2 marks · easy", "2. 2 marks · easy"]);
  assert.deepEqual((await titles({ level: "hard", weight: "light" })).picked, [], "difficulty and size combine");
  const any = await titles({ level: "any", count: "10" });
  assert.equal(any.picked.length, 5);
  assert.ok(any.picked.some(t => t.endsWith("4 marks · difficulty not set")), "any difficulty includes unrated questions");
  assert.equal(any.run!.preview!.sections.find(s => s.heading === "Difficulty not recorded"), undefined);
  await assert.rejects(() => runAgent(faculty, "assessment-creation", { offering: f.offering, topic, level: "extreme" }));
  await assert.rejects(() => runAgent(student, "assessment-creation", { offering: f.offering, topic, level: "easy" }), /unavailable|out of date|can do this/);
});
