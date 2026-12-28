// covers: AGFT-005
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { agentRun, runAgent } from "../lib/aura/catalog/runtime";
import { linkQuizTopic, quizTopics, saveQuestion } from "../lib/question-bank";
import { changeQuiz, quizQuestionResults } from "../lib/quizzes";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional quiz and questions only, removed in after().
const i = f.institution, tag = randomUUID().slice(0, 6), topic = `AURA fictional filters ${tag}`, hiddenTopic = `AURA private topic ${tag}`;
const questions: string[] = [];
let faculty: Scope, replacement: Scope, student: Scope, quiz = "";

before(async () => {
  [faculty, replacement, student] = await Promise.all([actor("faculty", "faculty"), actor("replacement", "faculty"), actor("student", "student")]);
  questions.push((await saveQuestion(faculty, { department: f.department, topic, prompt: "Explain a low-pass filter.", marks: 5 })).question);
  const hidden = randomUUID();
  await owner.query("INSERT INTO bank_question (institution_id,id,owner_id,department_id,topic,visibility) VALUES ($1,$2,$3,$4,$5,'private')", [i, hidden, replacement.account, f.department, hiddenTopic]);
  await owner.query("INSERT INTO bank_question_version (institution_id,question_id,version,prompt,marks) VALUES ($1,$2,1,'Private',3)", [i, hidden]);
  questions.push(hidden);
  quiz = await changeQuiz(faculty, { operation: "create", offering: f.offering, title: `AURA filters check ${tag}`, questions: [
    { prompt: "Fictional cutoff question", options: ["a", "b"], answer: 1, explanation: "x" },
    { prompt: "Fictional order question", options: ["a", "b"], answer: 0, explanation: "x" },
    { prompt: "Fictional unrelated question", options: ["a", "b"], answer: 0, explanation: "x" }] });
  await changeQuiz(faculty, { operation: "publish", quiz });
  await changeQuiz(student, { operation: "attempt", quiz, answers: [0, 0, 1] });
});

after(async () => {
  await owner.query("DELETE FROM practice_question_topic WHERE institution_id=$1 AND quiz_id=$2", [i, quiz]);
  await owner.query("DELETE FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=$2", [i, quiz]);
  await owner.query("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=$2", [i, quiz]);
  await owner.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=$2", [i, quiz]);
  const entities = [quiz, ...questions];
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[]))", [i, entities]);
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, entities]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2::uuid[])", [i, entities]);
  await owner.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id=ANY($2::uuid[])", [i, questions]);
  await owner.query("DELETE FROM bank_question WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, questions]);
  await clearRuns([faculty]);
  await owner.end(); await db.end();
});

test("a teacher of the course links quiz questions to bank topics they can read, and nobody else can", async () => {
  await linkQuizTopic(faculty, { quiz, position: 1, topic: topic.toUpperCase() });
  await linkQuizTopic(faculty, { quiz, position: 2, topic });
  assert.deepEqual([...await quizTopics(faculty, quiz)].sort(), [[1, topic], [2, topic]], "stored with the bank's own spelling");
  const { rows } = await owner.query("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action LIKE 'quiz.topic%' ORDER BY id", [i, quiz]);
  assert.deepEqual(rows, [{ action: "quiz.topic_linked", revision: 1 }, { action: "quiz.topic_linked", revision: 2 }]);

  await assert.rejects(() => linkQuizTopic(student, { quiz, position: 3, topic }), /unavailable|out of date|can do this/);
  await assert.rejects(() => linkQuizTopic(replacement, { quiz, position: 3, topic }), /unavailable|out of date|can do this/, "not a teacher of this course");
  await assert.rejects(() => linkQuizTopic({ ...faculty, institution: f.otherInstitution }, { quiz, position: 3, topic }), /unavailable|out of date|can do this/);
  await assert.rejects(() => linkQuizTopic(faculty, { quiz, position: 9, topic }), /unavailable|out of date|can do this/, "no such question");
  await assert.rejects(() => linkQuizTopic(faculty, { quiz, position: 3, topic: "Not in any bank" }), /question bank/);
  await assert.rejects(() => linkQuizTopic(faculty, { quiz, position: 3, topic: hiddenTopic }), /question bank/, "another teacher's private topic");
  assert.equal((await quizTopics(replacement, quiz)).size, 0, "only teachers of the course read the links");
  assert.equal((await quizTopics(faculty, quiz)).has(3), false);

  await linkQuizTopic(faculty, { quiz, position: 3, topic });
  await linkQuizTopic(faculty, { quiz, position: 3, topic: "" });
  assert.equal((await quizTopics(faculty, quiz)).has(3), false, "an empty topic clears the link");
  assert.deepEqual((await quizQuestionResults(faculty, f.offering)).filter(r => r.quiz_id === quiz).map(r => r.topic), [topic, topic, null]);
});

test("classroom understanding reads first-try quiz results by question-bank topic", async () => {
  await clearRuns([faculty]);
  const run = await agentRun(faculty, await runAgent(faculty, "classroom-understanding", { offering: f.offering }));
  assert.ok(run?.tools.includes("list_question_bank"));
  const sections = run!.preview!.sections;
  const byTopic = sections.find(s => s.heading === "Results by question-bank topic")!.items.find(item => item.title === `Topic: ${topic}`);
  assert.equal(byTopic?.detail, "1 of 2 first-try answers correct (50%) over 2 quiz questions · 1 question on this topic in your bank for follow-up");
  assert.equal(byTopic?.href, "/questions");
  assert.ok(sections.find(s => s.heading === "Weakest concepts")!.items.some(item => item.title === `Topic: ${topic}`));
  assert.equal(sections.find(s => s.heading === "Not linked to a topic")?.items[0].title, "1 attempted quiz question without a topic");
  const listed = sections.find(s => s.heading === "Practice quiz questions")!.items.filter(item => item.title.startsWith(`AURA filters check ${tag}`));
  assert.deepEqual(listed.map(item => item.detail), [`0 of 1 correct (0%) · Topic: ${topic}`, `1 of 1 correct (100%) · Topic: ${topic}`, "0 of 1 correct (0%)"]);
  assert.ok(!JSON.stringify(run!.preview).includes(hiddenTopic), "another teacher's private topic is not shown");
});
