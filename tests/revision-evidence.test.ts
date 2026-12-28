// covers: PL-006
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeLearning, myLearning } from "../lib/learning";
import { changeQuiz } from "../lib/quizzes";
import { blockEvidence, revisionSuggestions, scheduleRevision } from "../lib/revision-evidence";
import { fixtures } from "../scripts/fixtures";
import { approvedOutcome, auditActions, dropLearningRecords, gradedAssessment, i, personas, tempOffering } from "./learning-tools-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
let as: Awaited<ReturnType<typeof personas>>;
before(async () => { as = await personas(owner); });
after(async () => { await Promise.all([db.end(), owner.end()]); });

const q = (prompt: string) => ({ prompt, options: ["Right", "Wrong", "Also wrong"], answer: 0, explanation: `Because of ${prompt}.` });
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));
const noteDate = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
const attemptDate = async (attempt: string) => noteDate.format((await owner.query<{ created_at: Date }>("SELECT created_at FROM quiz_attempt WHERE institution_id=$1 AND id=$2", [i, attempt])).rows[0].created_at);

test("a student schedules revision from their own released evidence; it stays private and reads improved once newer evidence is good", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student"), riya = as("faculty", "faculty"), hod = as("hod", "hod");
  const tag = randomUUID().slice(0, 6);
  const weak = await approvedOutcome(owner, riya.account, hod.account, `Explain sampling ${tag} (fictional)`);
  const hidden = await approvedOutcome(owner, riya.account, hod.account, `Describe noise ${tag} (fictional)`);
  const assignments = [await gradedAssessment(owner, fixtures.offering, weak.id, asha.account, riya.account, 3)];
  // An assessment on another outcome whose grade is not published yet: never evidence.
  const draftGrade = randomUUID();
  assignments.push(draftGrade);
  await owner.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
    VALUES ($1,$2,$3,$4,'Fictional',now()-interval '2 days',10,now()-interval '5 days')`, [i, draftGrade, fixtures.offering, `Unreleased check ${tag}`]);
  const { rows: [sub] } = await owner.query<{ id: string }>(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id)
    VALUES ($1,$2,$3,'Fictional',now()-interval '3 days',gen_random_uuid()) RETURNING id`, [i, draftGrade, asha.account]);
  await owner.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback) VALUES ($1,$2,1,1,'Fictional')", [i, sub.id]);
  await owner.query("INSERT INTO assessment_outcome (institution_id,assignment_id,course_outcome_id,tagged_by) VALUES ($1,$2,$3,$4)", [i, draftGrade, hidden.id, riya.account]);

  const quizzes: string[] = [];
  const temp = await tempOffering(owner, [[neel.account, "student"], [riya.account, "faculty"]]);
  const cleanBlocks = () => owner.query("DELETE FROM study_block WHERE institution_id=$1 AND student_id=ANY($2) AND (evidence_kind IS NOT NULL OR topic LIKE $3)",
    [i, [asha.account, neel.account], `%${tag}%`]);
  try {
    const title = `Sampling check ${tag}`;
    const sampling = await changeQuiz(riya, { operation: "create", offering: fixtures.offering, title, questions: ["a", "b", "c", "d", "e"].map(q) });
    const withdrawn = await changeQuiz(riya, { operation: "create", offering: fixtures.offering, title: `Withdrawn check ${tag}`, questions: [q("x"), q("y")] });
    const draft = await changeQuiz(riya, { operation: "create", offering: fixtures.offering, title: `Draft check ${tag}`, questions: [q("z")] });
    quizzes.push(sampling, withdrawn, draft);
    for (const quiz of [sampling, withdrawn]) await changeQuiz(riya, { operation: "publish", quiz });
    // Asha gets 2 of 5 on the sampling quiz and 0 of 2 on a quiz the teacher then withdraws.
    const first = await changeQuiz(asha, { operation: "attempt", quiz: sampling, answers: [0, 0, 1, 1, 1] });
    await changeQuiz(asha, { operation: "attempt", quiz: withdrawn, answers: [1, 1] });
    await changeQuiz(riya, { operation: "withdraw", quiz: withdrawn });
    // A try recorded on a draft quiz (written straight to the table) is not released evidence either.
    await owner.query("INSERT INTO quiz_attempt (institution_id,quiz_id,student_id,answers,score,total) VALUES ($1,$2,$3,'{1}',0,1)", [i, draft, asha.account]);
    await assert.rejects(changeQuiz(asha, { operation: "attempt", quiz: draft, answers: [0] }), /unavailable|out of date|can do this/);

    // Suggestions: her own weak quiz try and her own low published marks; nothing unreleased.
    const mine = (list: Awaited<ReturnType<typeof revisionSuggestions>>) => list.filter(s => [`quiz:${sampling}`, `quiz:${withdrawn}`, `quiz:${draft}`,
      `outcome:${fixtures.offering}:${weak.id}`, `outcome:${fixtures.offering}:${hidden.id}`].includes(s.key));
    let list = mine(await revisionSuggestions(asha));
    assert.deepEqual(list.map(s => [s.key, s.kind, s.percent]).sort(), [[`quiz:${sampling}`, "quiz", 40], [`outcome:${fixtures.offering}:${weak.id}`, "outcome", 30]].sort());
    const quizSuggestion = list.find(s => s.kind === "quiz")!, outcomeSuggestion = list.find(s => s.kind === "outcome")!;
    assert.equal(quizSuggestion.evidence, `You missed 3 of 5 questions in your last try of the practice quiz "${title}" (${quizSuggestion.course}) on ${await attemptDate(first)}.`);
    assert.equal(quizSuggestion.topic, `Revise: ${title}`);
    assert.equal(outcomeSuggestion.evidence, `Your published marks on ${weak.code} in ${outcomeSuggestion.course} add up to 30%, below the 60% line.`);
    assert.equal(outcomeSuggestion.detail, `Explain sampling ${tag} (fictional)`);
    assert.deepEqual(list.map(s => s.planned), [[], []]);

    // Teachers, other students, other colleges and accounts without a membership see nothing and cannot schedule.
    assert.deepEqual(await revisionSuggestions(riya), []);
    assert.deepEqual(await revisionSuggestions(as("admin", "admin")), []);
    assert.equal(mine(await revisionSuggestions(neel)).length, 0, "another student never sees Asha's evidence");
    assert.deepEqual(mine(await revisionSuggestions({ ...asha, institution: fixtures.otherInstitution })), []);
    const plan = { evidence: `quiz:${sampling}`, day: ist(1), start: "18:00", minutes: 45 };
    await assert.rejects(scheduleRevision(riya, plan), /unavailable|out of date|can do this/);
    await assert.rejects(scheduleRevision(as("admin", "admin"), plan), /unavailable|out of date|can do this/);
    await assert.rejects(scheduleRevision(as("tenant", "student", fixtures.otherInstitution), plan), /unavailable|no longer/);
    await assert.rejects(scheduleRevision({ ...asha, institution: fixtures.otherInstitution }, plan), /unavailable|out of date|can do this/);
    await assert.rejects(scheduleRevision({ institution: i, account: `nobody-${tag}`, role: "student" }, plan), /unavailable|out of date|can do this/);
    await assert.rejects(scheduleRevision(neel, plan), /no longer in your results/, "Neel has no such evidence of his own");
    await assert.rejects(scheduleRevision(asha, { ...plan, evidence: `quiz:${withdrawn}` }), /no longer in your results/, "withdrawn quiz");
    await assert.rejects(scheduleRevision(asha, { ...plan, evidence: `quiz:${draft}` }), /no longer in your results/, "unpublished quiz");
    await assert.rejects(scheduleRevision(asha, { ...plan, evidence: `outcome:${fixtures.offering}:${hidden.id}` }), /no longer in your results/, "unpublished marks");
    await assert.rejects(scheduleRevision(asha, { ...plan, evidence: "quiz:not-a-uuid" }));
    await assert.rejects(scheduleRevision(asha, { ...plan, evidence: `attempt:${first}` }));
    await assert.rejects(scheduleRevision(asha, { ...plan, day: ist(-1) }), /Choose today/);
    await assert.rejects(scheduleRevision(asha, { ...plan, start: "25:00" }));

    // A goal of her own may be linked; a goal of someone else's or a finished one may not.
    const goal = await changeLearning(asha, { operation: "goal-add", title: `Pass sampling ${tag}` });
    const neelsGoal = await changeLearning(neel, { operation: "goal-add", title: `Neel goal ${tag}` });
    await assert.rejects(scheduleRevision(asha, { ...plan, goal: neelsGoal }), /open goal/);
    const quizBlock = await scheduleRevision(asha, { ...plan, goal, topic: `Sampling redo ${tag}` });
    const outcomeBlock = await scheduleRevision(asha, { evidence: `outcome:${fixtures.offering}:${weak.id}`, day: ist(2), start: "07:30", minutes: 60 });

    // Persisted with the evidence reference, the note and the goal.
    const { rows: stored } = await owner.query<{ id: string; evidence_kind: string; evidence_attempt_id: string | null; evidence_outcome_id: string | null;
      evidence_percent: number; evidence_note: string; goal_id: string | null; topic: string }>(`SELECT id,evidence_kind,evidence_attempt_id,evidence_outcome_id,evidence_percent,evidence_note,goal_id,topic
      FROM study_block WHERE institution_id=$1 AND student_id=$2 AND id=ANY($3::uuid[]) ORDER BY day`, [i, asha.account, [quizBlock, outcomeBlock]]);
    assert.deepEqual(stored.map(b => [b.id, b.evidence_kind, b.evidence_attempt_id, b.evidence_outcome_id, b.evidence_percent, b.evidence_note, b.goal_id, b.topic]), [
      [quizBlock, "quiz", first, null, 40, quizSuggestion.evidence, goal, `Sampling redo ${tag}`],
      [outcomeBlock, "outcome", null, weak.id, 30, outcomeSuggestion.evidence, null, `Revise ${weak.code}: ${outcomeSuggestion.course}`]]);
    let blocks = (await myLearning(asha))!.plan.filter(b => [quizBlock, outcomeBlock].includes(b.id));
    assert.deepEqual(blocks.map(b => [b.goal, b.evidence?.note, b.evidence?.improved]), [
      [`Pass sampling ${tag}`, quizSuggestion.evidence, false], [null, outcomeSuggestion.evidence, false]]);
    list = mine(await revisionSuggestions(asha));
    assert.deepEqual(list.find(s => s.kind === "quiz")!.planned, [{ id: quizBlock, day: ist(1), start: "18:00" }]);
    assert.deepEqual(list.find(s => s.kind === "outcome")!.planned, [{ id: outcomeBlock, day: ist(2), start: "07:30" }]);

    // Nobody else reads why it was scheduled.
    assert.equal(await myLearning(riya), null);
    assert.equal((await blockEvidence(riya, [quizBlock])).size, 0);
    assert.equal((await blockEvidence(neel, [quizBlock, outcomeBlock])).size, 0);
    assert.ok(!(await myLearning(neel))!.plan.some(b => b.id === quizBlock));
    await assert.rejects(changeLearning(neel, { operation: "plan-remove", block: quizBlock }), /unavailable|out of date|can do this/);

    // A later try at 3 of 5 (60%, the line) resolves the quiz weakness: the suggestion drops off and the session reads "Evidence improved".
    await changeQuiz(asha, { operation: "attempt", quiz: sampling, answers: [0, 0, 0, 1, 1] });
    assert.equal(mine(await revisionSuggestions(asha)).filter(s => s.kind === "quiz").length, 0);
    const evidence = (await myLearning(asha))!.plan.find(b => b.id === quizBlock)!.evidence!;
    assert.equal(evidence.improved, true);
    assert.match(evidence.latest!, /3 of 5 right/);
    assert.equal(evidence.note, quizSuggestion.evidence, "the reason it was scheduled stays");
    await assert.rejects(scheduleRevision(asha, plan), /no longer in your results/);
    // A worse try after that brings it back as a fresh suggestion; the earlier session no longer reads improved.
    await changeQuiz(asha, { operation: "attempt", quiz: sampling, answers: [1, 1, 1, 1, 1] });
    assert.equal(mine(await revisionSuggestions(asha)).find(s => s.kind === "quiz")!.percent, 0);
    assert.equal((await myLearning(asha))!.plan.find(b => b.id === quizBlock)!.evidence!.improved, false);
    await changeQuiz(asha, { operation: "attempt", quiz: sampling, answers: [0, 0, 0, 0, 0] });

    // Newer published marks lift the outcome to 65%: same result for the outcome session.
    assignments.push(await gradedAssessment(owner, fixtures.offering, weak.id, asha.account, riya.account, 10));
    assert.equal(mine(await revisionSuggestions(asha)).length, 0);
    blocks = (await myLearning(asha))!.plan.filter(b => [quizBlock, outcomeBlock].includes(b.id));
    assert.deepEqual(blocks.map(b => b.evidence?.improved), [true, true]);
    assert.match(blocks[1].evidence!.latest!, /65%/);

    // Withdrawn evidence is no longer shown; the session itself stays in her plan.
    await changeQuiz(riya, { operation: "withdraw", quiz: sampling });
    blocks = (await myLearning(asha))!.plan.filter(b => [quizBlock, outcomeBlock].includes(b.id));
    assert.deepEqual(blocks.map(b => [b.id, b.evidence === null]), [[quizBlock, true], [outcomeBlock, false]]);

    // Leaving the course: Neel's suggestion and the reason on his planned session disappear.
    const mech = await changeQuiz(riya, { operation: "create", offering: temp.offering, title: `Temp check ${tag}`, questions: [q("one"), q("two")] });
    quizzes.push(mech);
    await changeQuiz(riya, { operation: "publish", quiz: mech });
    await changeQuiz(neel, { operation: "attempt", quiz: mech, answers: [1, 1] });
    assert.deepEqual((await revisionSuggestions(neel)).filter(s => s.key === `quiz:${mech}`).map(s => s.percent), [0]);
    assert.equal((await revisionSuggestions(asha)).filter(s => s.key === `quiz:${mech}`).length, 0, "Asha is not on that course");
    const neels = await scheduleRevision(neel, { evidence: `quiz:${mech}`, day: ist(1), start: "20:00", minutes: 30 });
    assert.ok((await myLearning(neel))!.plan.find(b => b.id === neels)!.evidence);
    await temp.end(neel.account);
    assert.equal((await revisionSuggestions(neel)).filter(s => s.key === `quiz:${mech}`).length, 0);
    assert.equal((await myLearning(neel))!.plan.find(b => b.id === neels)!.evidence, null);
    await assert.rejects(scheduleRevision(neel, { evidence: `quiz:${mech}`, day: ist(1), start: "20:00", minutes: 30 }), /no longer in your results/);

    // A study block cannot point at another student's quiz try, even written straight to the table.
    await assert.rejects(owner.query(`INSERT INTO study_block (institution_id,student_id,day,starts_at,minutes,topic,evidence_kind,evidence_offering_id,evidence_attempt_id,evidence_percent,evidence_note)
      VALUES ($1,$2,$3,'18:00',30,'Borrowed','quiz',$4,$5,40,'Not mine')`, [i, neel.account, ist(1), fixtures.offering, first]), /foreign key/);

    assert.deepEqual(await auditActions(owner, [quizBlock, outcomeBlock, neels]), ["learning.plan-revision"]);
  } finally {
    await cleanBlocks();
    await owner.query("DELETE FROM learning_goal WHERE institution_id=$1 AND student_id=ANY($2) AND title LIKE $3", [i, [asha.account, neel.account], `%${tag}`]);
    await dropLearningRecords(owner, { outcomes: [weak.id, hidden.id], quizzes, assignments, students: [] });
    await temp.drop();
  }
});
