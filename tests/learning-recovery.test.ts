// covers: PL-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeQuiz } from "../lib/quizzes";
import { myOutcomeEvidenceDetail } from "../lib/outcomes";
import { changeRecovery, myRecoveries, quizOutcomeTags, recoveryDetail, recoveryGaps, tagQuizOutcome } from "../lib/learning-recovery";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { approvedOutcome, auditActions, dropLearningRecords, gradedAssessment, i, personas, tempOffering } from "./learning-tools-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
let as: Awaited<ReturnType<typeof personas>>;
before(async () => { as = await personas(owner); });
after(async () => { await Promise.all([db.end(), owner.end()]); });

const q = (prompt: string, answer = 0) => ({ prompt, options: ["Right", "Wrong", "Also wrong"], answer, explanation: `Because of ${prompt}.` });
/** The right answers for one stage of a recovery, read with the owner connection (as a student who knows the material would answer). */
const key = async (recovery: string, stage: string) => (await owner.query<{ answer: number }>(`SELECT p.answer FROM learning_recovery_item r
  JOIN practice_question p ON (p.institution_id,p.quiz_id,p.position)=(r.institution_id,r.quiz_id,r.position)
  WHERE r.institution_id=$1 AND r.recovery_id=$2 AND r.stage=$3 ORDER BY r.ordinal`, [i, recovery, stage])).rows.map(r => r.answer);
const marksOf = async (student: string) => (await owner.query<{ n: number; total: number }>(`SELECT count(*)::int AS n,coalesce(sum(g.marks),0)::float8 AS total FROM grade g
  JOIN submission s ON (s.institution_id,s.id)=(g.institution_id,g.submission_id) WHERE g.institution_id=$1 AND s.student_id=$2`, [i, student])).rows[0];
const attemptsOf = async (student: string) => (await owner.query<{ n: number }>("SELECT count(*)::int AS n FROM quiz_attempt WHERE institution_id=$1 AND student_id=$2", [i, student])).rows[0].n;

test("a student picks a low outcome, practises teacher-written questions and reassesses on different ones; marks never change", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student"), riya = as("faculty", "faculty"), hod = as("hod", "hod");
  const weak = await approvedOutcome(owner, riya.account, hod.account, "Explain sampling (fictional)");
  const practised = await approvedOutcome(owner, riya.account, hod.account, "Design simple filters (fictional)");
  const untouched = await approvedOutcome(owner, riya.account, hod.account, "Describe noise (fictional)");
  const assessment = await gradedAssessment(owner, fixtures.offering, weak.id, asha.account, riya.account, 3);
  const quizzes: string[] = [];
  const temp = await tempOffering(owner, [[neel.account, "student"], [riya.account, "faculty"]]);
  try {
    // A teacher of the course writes and tags practice quizzes; tagging is limited to approved outcomes of their course.
    const sampling = await changeQuiz(riya, { operation: "create", offering: fixtures.offering, title: "Sampling practice", questions: [q("aliasing"), q("Nyquist", 1), q("quantisation", 2), q("reconstruction")] });
    const filters = await changeQuiz(riya, { operation: "create", offering: fixtures.offering, title: "Filter practice", questions: [q("low-pass"), q("cut-off")] });
    quizzes.push(sampling, filters);
    for (const quiz of [sampling, filters]) await changeQuiz(riya, { operation: "publish", quiz });
    for (const who of [asha, as("replacement", "faculty"), as("admin", "admin"), { ...riya, institution: fixtures.otherInstitution } as Scope])
      await assert.rejects(tagQuizOutcome(who, { quiz: sampling, outcome: weak.id, tagged: true }));
    const returned = (await owner.query<{ id: string }>(`INSERT INTO course_outcome (institution_id,course_id,code,statement,state,proposed_by,decided_by,reason)
      VALUES ($1,$2,'CO39','Returned (fictional)','returned',$3,$4,'Too broad') RETURNING id`, [i, fixtures.course, riya.account, hod.account])).rows[0].id;
    try {
      await assert.rejects(tagQuizOutcome(riya, { quiz: sampling, outcome: returned, tagged: true }), /approved outcome/);
    } finally { await owner.query("DELETE FROM course_outcome WHERE institution_id=$1 AND id=$2", [i, returned]); }
    await tagQuizOutcome(riya, { quiz: sampling, outcome: weak.id, tagged: true });
    await tagQuizOutcome(riya, { quiz: sampling, outcome: weak.id, tagged: true });
    await tagQuizOutcome(riya, { quiz: filters, outcome: practised.id, tagged: true });
    await tagQuizOutcome(riya, { quiz: filters, outcome: untouched.id, tagged: true });
    await tagQuizOutcome(riya, { quiz: filters, outcome: untouched.id, tagged: false });
    const tags = (await quizOutcomeTags(riya, filters)).filter(t => [weak.id, practised.id, untouched.id].includes(t.id));
    assert.deepEqual(tags.map(t => [t.code, t.tagged]).sort(), [[weak.code, false], [practised.code, true], [untouched.code, false]].sort());
    assert.deepEqual(await quizOutcomeTags(asha, filters), []);
    assert.deepEqual(await quizOutcomeTags(as("replacement", "faculty"), filters), []);

    // Asha scores 0 of 2 on the filter quiz: a gap from practice. Her 3 of 10 on the tagged assessment: a gap from marks.
    await changeQuiz(asha, { operation: "attempt", quiz: filters, answers: [2, 2] });
    const marksBefore = await marksOf(asha.account), attemptsBefore = await attemptsOf(asha.account);
    const evidenceBefore = (await myOutcomeEvidenceDetail(asha)).filter(e => e.outcome_id === weak.id);
    const gaps = (await recoveryGaps(asha)).filter(g => [weak.id, practised.id, untouched.id].includes(g.outcome_id));
    assert.deepEqual(gaps.map(g => [g.code, g.source, g.before, g.pool, g.assessment_percent, g.quiz_percent]).sort(),
      [[weak.code, "assessment", 30, 4, 30, null], [practised.code, "quiz", 0, 2, null, 0]].sort());
    assert.equal((await recoveryGaps(neel)).filter(g => g.outcome_id === weak.id && g.offering_id === fixtures.offering).length, 0);
    assert.deepEqual(await recoveryGaps(riya), []);

    // Only a real gap of one's own can be picked.
    await assert.rejects(changeRecovery(asha, { operation: "start", offering: fixtures.offering, outcome: untouched.id }), /below 60%/);
    await assert.rejects(changeRecovery(neel, { operation: "start", offering: fixtures.offering, outcome: weak.id }), /below 60%/);
    await assert.rejects(changeRecovery(riya, { operation: "start", offering: fixtures.offering, outcome: weak.id }), /unavailable|out of date|can do this/);
    await assert.rejects(changeRecovery({ ...asha, institution: fixtures.otherInstitution }, { operation: "start", offering: fixtures.offering, outcome: weak.id }));
    await assert.rejects(changeRecovery(asha, { operation: "start", offering: "nope", outcome: weak.id }));

    const recovery = await changeRecovery(asha, { operation: "start", offering: fixtures.offering, outcome: weak.id });
    await assert.rejects(changeRecovery(asha, { operation: "start", offering: fixtures.offering, outcome: weak.id }), /already have/);
    let detail = (await recoveryDetail(asha, recovery))!;
    assert.deepEqual([detail.state, detail.before_percent, detail.gap_source, detail.practice.length, detail.reassess.length], ["practising", 30, "assessment", 2, 0]);
    assert.ok(detail.practice.every(x => x.answer === null && x.explanation === null), "answers stay hidden until practice is checked");
    assert.equal(await recoveryDetail(neel, recovery), null, "another student cannot open it");
    assert.equal(await recoveryDetail(riya, recovery), null, "nor can the teacher");
    await assert.rejects(changeRecovery(neel, { operation: "practice", recovery, answers: [0, 0] }), /unavailable|out of date|can do this/);
    await assert.rejects(changeRecovery(asha, { operation: "reassess", recovery, answers: [0, 0] }), /unavailable|out of date|can do this/, "reassess before practice");
    await assert.rejects(changeRecovery(asha, { operation: "practice", recovery, answers: [0] }), /Answer every question/);
    await assert.rejects(changeRecovery(asha, { operation: "practice", recovery, answers: [0, -1] }), /Answer every question/);

    // Practice: one right, one wrong. Explanations appear; the reassessment uses the other two questions.
    const practiceKey = await key(recovery, "practice");
    await changeRecovery(asha, { operation: "practice", recovery, answers: [practiceKey[0], (practiceKey[1] + 1) % 3] });
    await assert.rejects(changeRecovery(asha, { operation: "practice", recovery, answers: practiceKey }), /unavailable|out of date|can do this/, "practice is checked once");
    detail = (await recoveryDetail(asha, recovery))!;
    assert.deepEqual([detail.state, detail.practice_score, detail.practice_total, detail.reassess.length], ["reassessing", 1, 2, 2]);
    assert.ok(detail.practice.every(x => x.answer !== null && x.explanation!.startsWith("Because of")));
    assert.ok(detail.reassess.every(x => x.answer === null && x.chosen === null));
    const practicePrompts = detail.practice.map(x => x.prompt), reassessPrompts = detail.reassess.map(x => x.prompt);
    assert.equal(new Set([...practicePrompts, ...reassessPrompts]).size, 4, "reassessment questions differ from practice questions");

    // Reassessment: both right. The new evidence is recorded next to the old.
    await changeRecovery(asha, { operation: "reassess", recovery, answers: await key(recovery, "reassess") });
    await assert.rejects(changeRecovery(asha, { operation: "reassess", recovery, answers: [0, 0] }), /unavailable|out of date|can do this/);
    await assert.rejects(changeRecovery(asha, { operation: "stop", recovery }), /unavailable|out of date|can do this/, "a completed recovery cannot be stopped");
    detail = (await recoveryDetail(asha, recovery))!;
    assert.deepEqual([detail.state, detail.before_percent, detail.after_score, detail.after_total, detail.after_percent], ["completed", 30, 2, 2, 100]);
    assert.ok(detail.reassess.every(x => x.answer !== null && x.chosen === x.answer));

    // Marks, quiz attempts and outcome evidence are unchanged.
    assert.deepEqual(await marksOf(asha.account), marksBefore);
    assert.equal(await attemptsOf(asha.account), attemptsBefore);
    assert.deepEqual((await myOutcomeEvidenceDetail(asha)).filter(e => e.outcome_id === weak.id), evidenceBefore);
    assert.ok((await recoveryGaps(asha)).some(g => g.outcome_id === weak.id && g.open === null), "the outcome stays a gap until marks change; a new practice may start");

    // Stopping, and a teacher withdrawing a quiz mid-practice.
    const second = await changeRecovery(asha, { operation: "start", offering: fixtures.offering, outcome: practised.id });
    detail = (await recoveryDetail(asha, second))!;
    assert.deepEqual([detail.gap_source, detail.before_percent, detail.practice.length], ["quiz", 0, 1]);
    await changeRecovery(asha, { operation: "stop", recovery: second });
    await assert.rejects(changeRecovery(asha, { operation: "stop", recovery: second }), /unavailable|out of date|can do this/);
    await assert.rejects(changeRecovery(asha, { operation: "practice", recovery: second, answers: [0] }), /unavailable|out of date|can do this/);
    assert.deepEqual((await recoveryDetail(asha, second))!.practice, [], "nothing answered, nothing shown");
    const third = await changeRecovery(asha, { operation: "start", offering: fixtures.offering, outcome: practised.id });
    await changeQuiz(riya, { operation: "withdraw", quiz: filters });
    await assert.rejects(changeRecovery(asha, { operation: "practice", recovery: third, answers: [0] }), /withdrawn/);
    await changeRecovery(asha, { operation: "stop", recovery: third });
    assert.ok(!(await recoveryGaps(asha)).some(g => g.outcome_id === practised.id), "no live practice evidence left for that outcome");

    // Leaving the course closes the practice.
    const mech = await changeQuiz(riya, { operation: "create", offering: temp.offering, title: "Temp practice", questions: [q("one"), q("two"), q("three")] });
    quizzes.push(mech);
    await changeQuiz(riya, { operation: "publish", quiz: mech });
    await tagQuizOutcome(riya, { quiz: mech, outcome: untouched.id, tagged: true });
    await changeQuiz(neel, { operation: "attempt", quiz: mech, answers: [1, 1, 1] });
    const neels = await changeRecovery(neel, { operation: "start", offering: temp.offering, outcome: untouched.id });
    assert.deepEqual([(await recoveryDetail(neel, neels))!.practice.length, (await recoveryDetail(neel, neels))!.before_percent], [2, 0]);
    await temp.end(neel.account);
    assert.equal(await recoveryDetail(neel, neels), null);
    await assert.rejects(changeRecovery(neel, { operation: "practice", recovery: neels, answers: [0, 0] }), /unavailable|out of date|can do this/);

    // Each student's records list only their own.
    const list = await myRecoveries(asha);
    assert.deepEqual(list.filter(r => [recovery, second, third].includes(r.id)).map(r => r.state), ["stopped", "stopped", "completed"]);
    assert.ok(!(await myRecoveries(neel)).some(r => r.id === recovery));
    assert.deepEqual(await myRecoveries(riya), []);

    assert.deepEqual(await auditActions(owner, [recovery, second, third]), ["recovery.practice", "recovery.reassess", "recovery.start", "recovery.stop"]);
    assert.ok((await auditActions(owner, [sampling, filters])).includes("quiz.outcome_tagged"));
    assert.ok((await auditActions(owner, [filters])).includes("quiz.outcome_untagged"));
  } finally {
    await dropLearningRecords(owner, { outcomes: [weak.id, practised.id, untouched.id], quizzes, assignments: [assessment], students: [asha.account, neel.account] });
    await temp.drop();
  }
});
