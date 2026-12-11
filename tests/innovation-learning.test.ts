// covers: INV-003, INV-004, INV-005, INV-013
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db } from "../lib/db";
import { measurableOfferings } from "../lib/course-delivery";
import { decideExperiment, experimentsFor, measurement, participation, runExperiment, setParticipation } from "../lib/innovation/runtime";
import type { ExperimentResult } from "../lib/innovation/types";
import { bankLadderQuestions } from "../lib/question-bank";
import type { Scope } from "../lib/scope";
import { fixtures } from "../scripts/fixtures";
import { actor, owner } from "./aura-catalog-support";

// Fictional records only. Five students on the first offering (Asha Sen and four fictional learners), Neel Das on the
// second offering of the same department, practice quizzes, outcome-tagged graded work, course materials and a plan.
after(async () => { await Promise.all([owner.end(), db.end()]); });
const i = fixtures.institution, o1 = fixtures.offering, o2 = fixtures.otherOffering;
const mine = ["INV-003", "INV-004", "INV-005", "INV-013"];
const day = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * day);

async function measure(scope: Scope, key: string, input: Record<string, unknown>): Promise<ExperimentResult & { id: string; tools: string[] }> {
  const id = await runExperiment(scope, key, input);
  const row = await measurement(scope, id);
  assert.ok(row, "the measurement can be read back by its author");
  return { ...row.result, id, tools: row.tools };
}
const comparison = (result: ExperimentResult, measure: string) => {
  const row = result.comparisons.find(item => item.measure === measure);
  assert.ok(row, `comparison ${measure}`);
  return [row.baseline.value, row.prototype.value];
};
const guard = (result: ExperimentResult, label: string) => result.guardrails.find(item => item.label === label)?.ok;

async function cleanMeasurements() {
  await owner.query("DELETE FROM innovation_decision WHERE institution_id=$1 AND experiment=ANY($2)", [i, mine]);
  await owner.query("DELETE FROM innovation_measurement WHERE institution_id=$1 AND experiment=ANY($2)", [i, mine]);
  await owner.query("DELETE FROM innovation_participation WHERE experiment=ANY($1)", [mine]);
}

test("learning experiments measure baseline and prototype from scoped records, with opt-in, privacy and decisions", async () => {
  const [faculty, replacement, student, outsider, hod, admin, principal, tenant] = await Promise.all([
    actor("faculty", "faculty"), actor("replacement", "faculty"), actor("student", "student"), actor("outsider", "student"),
    actor("hod", "hod"), actor("admin", "admin"), actor("principal", "principal"), actor("tenant", "student", fixtures.otherInstitution)]);
  const learners = [1, 2, 3, 4].map(() => randomUUID());
  const [s1, s2, s3, s4] = learners;
  const ids = { q0: randomUUID(), q1: randomUUID(), q3: randomUUID(), a0: randomUUID(), a1: randomUUID(), co1: randomUUID(), co2: randomUUID(),
    m1: randomUUID(), pdf: randomUUID(), bank: [randomUUID(), randomUUID(), randomUUID(), randomUUID()] };
  let planInserted = false;
  await cleanMeasurements();
  try {
    // ---- Fictional records ----
    for (const [n, account] of learners.entries()) {
      await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [account, `Fictional learner ${n + 1}`, `${account}@nexus.example.invalid`]);
      await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')", [i, account]);
      await owner.query("INSERT INTO roster(institution_id,offering_id,account_id,role) VALUES($1,$2,$3,'student')", [i, o1, account]);
    }
    const quiz = async (id: string, offering: string, title: string, published: boolean, questions: [string, number][]) => {
      await owner.query("INSERT INTO practice_quiz (institution_id,id,offering_id,author_id,title,created_at,published_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [i, id, offering, faculty.account, title, ago(40), published ? ago(39) : null]);
      for (const [n, [prompt, answer]] of questions.entries())
        await owner.query("INSERT INTO practice_question (institution_id,quiz_id,position,prompt,options,answer,explanation) VALUES ($1,$2,$3,$4,$5,$6,'Fictional explanation.')",
          [i, id, n + 1, prompt, ["Option A", "Option B", "Option C"], answer]);
    };
    await quiz(ids.q0, o1, "Warm-up", true, [["How does recursion reach its base case?", 0], ["What does a for loop repeat?", 1]]);
    await quiz(ids.q1, o1, "Recursion and arrays", true, [["What does a recursive function need so that it stops?", 0], ["Which loop runs at least once?", 1],
      ["What is the index of the first array element?", 0], ["Which keyword returns a value from a function?", 2]]);
    await quiz(ids.q3, o2, "Other section check", true, [["Which loop runs at least once?", 1]]);
    const attempt = async (quizId: string, who: string, answers: number[], key: number[], days: number) =>
      owner.query("INSERT INTO quiz_attempt (institution_id,quiz_id,student_id,answers,score,total,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
        [i, quizId, who, answers, answers.filter((a, n) => a === key[n]).length, key.length, ago(days)]);
    const k0 = [0, 1], k1 = [0, 1, 0, 2];
    await attempt(ids.q0, student.account, [0, 0], k0, 25);
    await attempt(ids.q0, s1, [0, 0], k0, 25);
    await attempt(ids.q1, student.account, [0, 0, 1, 2], k1, 10);   // 2 of 4: low; practised, then 4 of 4
    await attempt(ids.q1, s1, [1, 0, 1, 0], k1, 10);                // 0 of 4: low; practised, then 2 of 4
    await attempt(ids.q1, s2, [0, 1, 0, 1], k1, 10);                // 3 of 4: not low
    await attempt(ids.q1, s3, [1, 1, 1, 1], k1, 10);                // 1 of 4: low; no second try
    await attempt(ids.q1, s4, [1, 0, 1, 0], k1, 10);                // 0 of 4: low; never joins
    await attempt(ids.q1, student.account, [0, 1, 0, 2], k1, 8);
    await attempt(ids.q1, s1, [0, 1, 1, 0], k1, 8);
    await attempt(ids.q3, outsider.account, [0], [1], 10);

    // Approved outcome CO91 tagged on graded work before (A0) and after (A1) the changes; CO92 still awaits approval.
    await owner.query(`INSERT INTO course_outcome (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason)
      VALUES ($1,$2,$3,'CO91','Write recursive functions and loops that process arrays','approved',$4,$5,'Fictional approval'),
             ($1,$6,$3,'CO92','Analyse sorting algorithms','proposed',$4,NULL,NULL)`, [i, ids.co1, fixtures.course, faculty.account, hod.account, ids.co2]);
    for (const [id, title, days] of [[ids.a0, "Early lab", 20], [ids.a1, "Recursion lab", 5]] as const) {
      await owner.query("INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at) VALUES ($1,$2,$3,$4,'Fictional work',$5,10,$6)",
        [i, id, o1, title, ago(days), ago(days + 5)]);
      await owner.query("INSERT INTO assessment_outcome (institution_id,assignment_id,course_outcome_id,tagged_by) VALUES ($1,$2,$3,$4)", [i, id, ids.co1, faculty.account]);
    }
    const grade = async (assignment: string, who: string, marks: number) => {
      const { rows: [s] } = await owner.query<{ id: string }>("INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id) VALUES ($1,$2,$3,'Fictional answer',$4,$5) RETURNING id",
        [i, assignment, who, ago(6), randomUUID()]);
      await owner.query("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,$3,'Fictional feedback',$4)", [i, s.id, marks, ago(4)]);
    };
    for (const [who, marks] of [[student.account, 5], [s1, 3], [s2, 8], [s3, 6]] as const) await grade(ids.a0, who, marks);
    for (const [who, marks] of [[student.account, 8], [s1, 4], [s2, 9], [s3, 7], [s4, 2]] as const) await grade(ids.a1, who, marks);

    // Course materials: a text material revised to version 2 (a change), and a PDF. An approved plan at revision 2 (a change).
    const text = "Recursion means a function calls itself. Every recursive function needs a base case that stops the calls. Without a base case the calls never end. "
      + "The weather today is pleasant. Loops repeat a block of statements. A for loop visits each element of an array in order. "
      + "Arrays store values by index starting at zero. Students often enjoy the lab sessions.";
    await owner.query("INSERT INTO course_resource (institution_id,id,offering_id,title,created_by,created_at) VALUES ($1,$2,$3,'Recursion notes',$4,$5),($1,$6,$3,'Lab sheet',$4,$5)",
      [i, ids.m1, o1, faculty.account, ago(30), ids.pdf]);
    await owner.query(`INSERT INTO course_resource_version (institution_id,resource_id,version,filename,mime,bytes,note,uploaded_by,uploaded_at) VALUES
      ($1,$2,1,'notes.txt','text/plain',$3,NULL,$4,$5),($1,$2,2,'notes.txt','text/plain',$6,'Added worked base case examples',$4,$7),
      ($1,$8,1,'lab.pdf','application/pdf',$9,NULL,$4,$5)`,
    [i, ids.m1, Buffer.from("Old notes."), faculty.account, ago(30), Buffer.from(text), ago(15), ids.pdf, Buffer.from("%PDF-1.4 fictional")]);
    await owner.query(`INSERT INTO course_plan (institution_id,offering_id,revision,state,submitted_by,decided_by,decided_at,decision_reason)
      VALUES ($1,$2,2,'approved',$3,$4,$5,'Fictional approval after revision')`, [i, o1, faculty.account, hod.account, ago(12)]);
    planInserted = true;
    await owner.query("INSERT INTO course_plan_item (institution_id,offering_id,sequence,topic) SELECT $1,$2,n,t FROM unnest($3::text[]) WITH ORDINALITY AS u(t,n)",
      [i, o1, ["Recursion and base cases", "Loops", "Arrays and indexing"]]);
    await owner.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,occurred_at) VALUES ($1,$2,$3,'rubric.set',$4)", [i, faculty.account, ids.a1, ago(6)]);

    // Question bank: shared Recursion and Arrays questions, and a private Loops question only its author sees.
    const bank = [[ids.bank[0], "Recursion", "department", "Write a recursive function for factorial.", 4], [ids.bank[1], "Recursion", "department", "Trace a recursive call for n = 3.", 2],
      [ids.bank[2], "Loops", "private", "Write a loop that sums an array.", 3], [ids.bank[3], "Arrays", "department", "Find the largest element of an array.", 2]] as const;
    for (const [id, topic, visibility, prompt, marks] of bank) {
      await owner.query("INSERT INTO bank_question (institution_id,id,owner_id,department_id,topic,visibility) VALUES ($1,$2,$3,$4,$5,$6)", [i, id, faculty.account, fixtures.department, topic, visibility]);
      await owner.query("INSERT INTO bank_question_version (institution_id,question_id,version,prompt,marks) VALUES ($1,$2,1,$3,$4)", [i, id, prompt, marks]);
    }

    // ---- Who can see and measure ----
    assert.deepEqual(experimentsFor("student").map(item => item.id).filter(id => mine.includes(id)), ["INV-003"]);
    for (const role of ["faculty", "hod", "admin", "principal"] as const) assert.deepEqual(experimentsFor(role).map(item => item.id).filter(id => mine.includes(id)), mine);
    const fixed = (rows: { id: string }[]) => rows.map(row => row.id).filter(id => [o1, o2, fixtures.otherDepartmentOffering].includes(id)).sort();
    assert.deepEqual(fixed(await measurableOfferings(faculty)), [o1]);
    assert.deepEqual(fixed(await measurableOfferings(hod)), [o1, o2].sort());
    assert.deepEqual(fixed(await measurableOfferings(admin)), [o1, o2, fixtures.otherDepartmentOffering].sort());
    assert.deepEqual(await measurableOfferings(student), []);
    assert.deepEqual(await measurableOfferings({ ...admin, institution: fixtures.otherInstitution }), []);
    for (const key of ["learning-recovery", "blind-spot-navigator", "knowledge-compression", "teaching-improvement"]) {
      await assert.rejects(runExperiment(student, key, {}), /unavailable/);
      await assert.rejects(runExperiment(tenant, key, {}), /unavailable/);
      await assert.rejects(runExperiment({ ...principal, institution: fixtures.otherInstitution }, key, {}), /unavailable/);
      await assert.rejects(runExperiment(replacement, key, { offering: o1 }), /Choose a course you can measure/);
      await assert.rejects(runExperiment(faculty, key, { offering: o2 }), /Choose a course you can measure/);
      await assert.rejects(runExperiment(faculty, key, { offering: "not-a-course" }));
      await assert.rejects(runExperiment(faculty, key, { offering: o1, extra: "x" }));
    }
    await assert.rejects(runExperiment(faculty, "learning-recovery", { offering: o1, threshold: "0" }));
    await assert.rejects(runExperiment(faculty, "knowledge-compression", { offering: o1, share: "90" }));

    // ---- INV-003: opt-in gating, recovery and outcome comparison ----
    await assert.rejects(setParticipation(faculty, "learning-recovery", true), /unavailable/);
    assert.equal(await participation(faculty, "learning-recovery"), null);
    assert.deepEqual((await participation(student, "learning-recovery"))?.active, false);
    const nobody = await measure(faculty, "learning-recovery", { offering: o1 });
    assert.equal(nobody.sampleSize, 0);
    assert.match(nobody.guardrails[0].detail, /7 first tries by students who have not joined/);
    await setParticipation(student, "learning-recovery", true);
    await setParticipation(student, "learning-recovery", true); // joining again is idempotent
    for (const account of [s1, s2, s3]) await owner.query("INSERT INTO innovation_participation (institution_id,experiment,account_id,role) VALUES ($1,'INV-003',$2,'student')", [i, account]);
    assert.equal((await participation(student, "learning-recovery"))?.active, true);
    const recovery = await measure(faculty, "learning-recovery", { offering: o1, threshold: "60" });
    assert.equal(recovery.sampleSize, 6);
    assert.match(recovery.summary, /^5 of 6 first tries .* below 60%\. 2 were followed by targeted practice .*; 3 were not\./);
    assert.deepEqual(comparison(recovery, "Course outcome results met on later graded work"), [100, 50]);
    assert.deepEqual(comparison(recovery, "Missed questions right on the next try"), [null, 66.7]);
    assert.deepEqual(comparison(recovery, "Low first tries brought up to the threshold"), [null, 50]);
    assert.deepEqual(comparison(recovery, "Average change in practice score"), [null, 50]);
    assert.equal(guard(recovery, "Groups are large enough to compare"), false);
    assert.equal(guard(recovery, "No names leave the aggregate"), true);
    assert.match(recovery.guardrails[0].detail, /4 students joined\. 1 first try by students who have not joined/);
    assert.deepEqual(recovery.sections[0].items.slice(0, 2).map(item => item.title), ["Recursion and arrays · question 3", "Recursion and arrays · question 4"]);
    assert.deepEqual(recovery.tools, ["measurable_offerings", "practice_recovery", "first_try_questions"]);
    // The department head sees the other section too, where nobody has joined.
    const section2 = await measure(hod, "learning-recovery", { offering: o2 });
    assert.equal(section2.sampleSize, 0);
    assert.match(section2.guardrails[0].detail, /1 first try by students who have not joined/);
    // Withdrawal and an ended membership take effect at once.
    await setParticipation(student, "learning-recovery", false);
    await owner.query("UPDATE membership SET ended_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2", [i, s3]);
    const narrowed = await measure(admin, "learning-recovery", { offering: o1 });
    assert.equal(narrowed.sampleSize, 3);
    assert.deepEqual(comparison(narrowed, "Low first tries brought up to the threshold"), [null, 0]);
    assert.deepEqual(comparison(narrowed, "Course outcome results met on later graded work"), [null, 0]);
    assert.match(narrowed.guardrails[0].detail, /2 students joined\. 4 first tries/);
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [i, s3]);

    // ---- INV-004: weak spots grouped by topic, ladders from approved sources only ----
    const ladders = await measure(faculty, "blind-spot-navigator", { offering: o1 });
    assert.equal(ladders.sampleSize, 24);
    assert.ok(ladders.needsModel);
    assert.deepEqual(comparison(ladders, "Weak spots a teacher has to review"), [5, 4]);
    assert.deepEqual(comparison(ladders, "Wrong first answers linked to a course topic"), [0, 75]);
    assert.deepEqual(comparison(ladders, "Weak topics with a ready question ladder"), [null, 100]);
    assert.equal(guard(ladders, "Every ladder step has an approved source"), true);
    assert.equal(guard(ladders, "Each topic link shows its shared words"), true);
    assert.equal(guard(ladders, "Weak spots rest on at least 3 first tries"), false);
    const recursion = ladders.sections[0].items.find(item => item.title.startsWith("Recursion"))!;
    assert.match(recursion.detail, /Ladder: 1\. Outcome: CO91: Write recursive .* 2\. Question: Trace a recursive call .* 3\. Question: Write a recursive function/);
    assert.ok(!JSON.stringify(ladders).includes("Analyse sorting"), "outcomes awaiting approval never enter a ladder");
    assert.deepEqual(ladders.sections[1].items.map(item => item.title), ["Recursion and arrays · question 4"]);
    const hodLadders = await measure(hod, "blind-spot-navigator", { offering: o1 });
    assert.deepEqual(comparison(hodLadders, "Weak spots a teacher has to review"), [5, 5]);
    assert.deepEqual(comparison(hodLadders, "Wrong first answers linked to a course topic"), [0, 43.8]);
    assert.ok(!JSON.stringify(hodLadders).includes("sums an array"), "a private bank question stays with its author");
    assert.ok(!(await bankLadderQuestions(student)).length);
    assert.deepEqual((await bankLadderQuestions(admin)).filter(row => (ids.bank as string[]).includes(row.id)).map(row => row.topic), ["Arrays", "Recursion", "Recursion"]);

    // ---- INV-005: compressed outlines and fidelity ----
    const short = await measure(faculty, "knowledge-compression", { offering: o1 });
    assert.equal(short.sampleSize, 1);
    assert.ok(short.needsModel);
    assert.deepEqual(comparison(short, "Words to read"), [61, 11]);
    assert.deepEqual(comparison(short, "Course outcome terms covered"), [80, 40]);
    assert.deepEqual(comparison(short, "Approved plan topics mentioned"), [100, 33.3]);
    assert.equal(guard(short, "The outline keeps at least 80% of the outcome terms the materials cover"), false);
    assert.equal(guard(short, "Every outline line is quoted from a current material"), true);
    assert.match(short.guardrails[2].detail, /^1 outcome awaiting or returned/);
    assert.equal(short.sections[0].items[0].detail, "Every recursive function needs a base case that stops the calls.");
    assert.equal(short.sections[0].items[0].href, `/courses/${o1}`);
    assert.deepEqual(short.sections[1].items.map(item => item.title), ["Lab sheet (version 1)"]);
    const longer = await measure(admin, "knowledge-compression", { offering: o1, share: "50" });
    assert.deepEqual(comparison(longer, "Words to read"), [61, 28]);
    assert.deepEqual(comparison(longer, "Course outcome terms covered"), [80, 80]);
    assert.deepEqual(comparison(longer, "Approved plan topics mentioned"), [100, 100]);
    assert.equal(guard(longer, "The outline keeps at least 80% of the outcome terms the materials cover"), true);
    assert.equal(longer.sections[0].items[0].href, undefined);
    assert.ok(!longer.sections[0].items[0].detail.includes("weather"));

    // ---- INV-013: source-linked changes and before/after evidence ----
    const loop = await measure(faculty, "teaching-improvement", { offering: o1 });
    assert.deepEqual(comparison(loop, "Practice answers right on the first try"), [50, 30]);
    assert.deepEqual(comparison(loop, "Course outcome results met on graded work"), [50, 60]);
    assert.equal(loop.sampleSize, 33);
    assert.deepEqual(loop.sections[0].items.map(item => item.title), ["Course material “Recursion notes” revised to version 2",
      "Course plan revised (revision 2) and approved", "Rubric changed on “Recursion lab”"]);
    assert.match(loop.sections[0].items[0].detail, /Added worked base case examples/);
    assert.ok(loop.sections[0].items.every(item => item.href === `/courses/${o1}`));
    for (const label of ["Every change links to its source record", "Each course is compared with itself", "Evidence exists on both sides of a change"])
      assert.equal(guard(loop, label), true);
    // Row 335: the teaching loop states the same numbers as the comparison.
    assert.equal(loop.visual?.kind, "loop");
    if (loop.visual?.kind === "loop") assert.deepEqual(loop.visual.steps.map(step => step.value).slice(0, 3),
      ["50% right first try · 50% outcomes met", "3 changes in 1 course", "30% right first try · 60% outcomes met"]);
    const hodLoop = await measure(hod, "teaching-improvement", { offering: o1 });
    assert.deepEqual(hodLoop.comparisons, loop.comparisons);
    assert.ok(hodLoop.sections[0].items.every(item => item.href === undefined));
    const quiet = await measure(hod, "teaching-improvement", { offering: o2 });
    assert.equal(quiet.sampleSize, 0);
    assert.equal(quiet.visual, undefined, "no change recorded, no loop drawn");
    assert.equal(guard(quiet, "Every change links to its source record"), null);

    // ---- Privacy: no names, emails or account ids in any stored result ----
    const { rows: stored } = await owner.query<{ result: unknown }>("SELECT result FROM innovation_measurement WHERE institution_id=$1 AND experiment=ANY($2)", [i, mine]);
    const everything = JSON.stringify(stored);
    for (const secret of ["Asha Sen", "Neel Das", "Riya Rao", "Dev Iyer", "Fictional learner", "nexus.example.invalid", student.account, outsider.account, faculty.account, ...learners])
      assert.ok(!everything.includes(secret), `results must not contain ${secret}`);

    // ---- Decisions: once, by the principal or office only ----
    const decision = await measure(principal, "teaching-improvement", { offering: o1 });
    await assert.rejects(decideExperiment(faculty, decision.id, { decision: "retain", reason: "Fictional reason" }), /unavailable/);
    await assert.rejects(decideExperiment(principal, decision.id, { decision: "retain", reason: "no" }));
    assert.ok(await decideExperiment(principal, decision.id, { decision: "revise", reason: "Needs a second term of evidence" }));
    await assert.rejects(decideExperiment(admin, decision.id, { decision: "stop", reason: "Fictional second decision" }), /already recorded/);
    assert.equal((await measurement(admin, decision.id))?.decision, "revise");
    await assert.rejects(decideExperiment({ ...admin, institution: fixtures.otherInstitution }, decision.id, { decision: "stop", reason: "Other tenant" }), /unavailable/);
  } finally {
    await cleanMeasurements();
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='rubric.set'", [i, ids.a1]);
    await owner.query("DELETE FROM grade WHERE institution_id=$1 AND submission_id IN (SELECT id FROM submission WHERE institution_id=$1 AND assignment_id=ANY($2::uuid[]))", [i, [ids.a0, ids.a1]]);
    await owner.query("DELETE FROM submission WHERE institution_id=$1 AND assignment_id=ANY($2::uuid[])", [i, [ids.a0, ids.a1]]);
    await owner.query("DELETE FROM assessment_outcome WHERE institution_id=$1 AND assignment_id=ANY($2::uuid[])", [i, [ids.a0, ids.a1]]);
    await owner.query("DELETE FROM assignment WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, [ids.a0, ids.a1]]);
    await owner.query("DELETE FROM course_outcome WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, [ids.co1, ids.co2]]);
    await owner.query("DELETE FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=ANY($2::uuid[])", [i, [ids.q0, ids.q1, ids.q3]]);
    await owner.query("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=ANY($2::uuid[])", [i, [ids.q0, ids.q1, ids.q3]]);
    await owner.query("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, [ids.q0, ids.q1, ids.q3]]);
    await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=ANY($2::uuid[])", [i, [ids.m1, ids.pdf]]);
    await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, [ids.m1, ids.pdf]]);
    if (planInserted) {
      await owner.query("DELETE FROM course_plan_item WHERE institution_id=$1 AND offering_id=$2", [i, o1]);
      await owner.query("DELETE FROM course_plan WHERE institution_id=$1 AND offering_id=$2", [i, o1]);
    }
    await owner.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id=ANY($2::uuid[])", [i, ids.bank]);
    await owner.query("DELETE FROM bank_question WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, ids.bank]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND actor_id=$2 AND action LIKE 'innovation.%.INV-003'", [i, student.account]);
    await owner.query("DELETE FROM roster WHERE institution_id=$1 AND account_id=ANY($2)", [i, learners]);
    await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", [i, learners]);
    await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [learners]);
  }
});
