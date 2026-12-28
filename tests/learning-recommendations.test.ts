// covers: PL-012
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { addResource } from "../lib/course-delivery";
import { changeLearning } from "../lib/learning";
import { changeQuiz } from "../lib/quizzes";
import { changeRecovery, tagQuizOutcome } from "../lib/learning-recovery";
import { correctSuggestions, learningSuggestions, suggestionSource } from "../lib/learning-recommendations";
import { fixtures } from "../scripts/fixtures";
import { approvedOutcome, auditActions, dropLearningRecords, gradedAssessment, i, personas } from "./learning-tools-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
let as: Awaited<ReturnType<typeof personas>>;
before(async () => { as = await personas(owner); });
after(async () => { await Promise.all([db.end(), owner.end()]); });

const q = (prompt: string) => ({ prompt, options: ["Right", "Wrong"], answer: 0, explanation: `Because of ${prompt}.` });
const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));

test("suggestions come from the student's own records with a reason, and the student corrects their inputs", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student"), riya = as("faculty", "faculty"), hod = as("hod", "hod");
  const tag = randomUUID().slice(0, 6);
  const outcome = await approvedOutcome(owner, riya.account, hod.account, "Explain sampling (fictional)");
  const assessment = await gradedAssessment(owner, fixtures.offering, outcome.id, asha.account, riya.account, 3);
  const due = randomUUID(), done = randomUUID();
  for (const [id, title] of [[due, `Lab report ${tag}`], [done, `Already sent ${tag}`]])
    await owner.query(`INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at)
      VALUES ($1,$2,$3,$4,'Fictional',now()+interval '3 days',10,now()-interval '1 day')`, [i, id, fixtures.offering, title]);
  await owner.query(`INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id) VALUES ($1,$2,$3,'Fictional',now(),gen_random_uuid())`, [i, done, asha.account]);
  const material = await addResource(riya, { offering: fixtures.offering, title: `Sampling handout ${tag}` }, { filename: "s.txt", mime: "text/plain", bytes: Buffer.from("x") });
  const quizzes: string[] = [];
  const block = (await owner.query<{ id: string }>(`INSERT INTO study_block (institution_id,student_id,day,starts_at,minutes,topic) VALUES ($1,$2,$3,'18:00',45,$4) RETURNING id`,
    [i, asha.account, ist(-1), `Convolution ${tag}`])).rows[0].id;
  const deck = `Signals ${tag}`;
  await changeLearning(asha, { operation: "card-add", deck, front: "Nyquist?", back: "Twice the highest frequency." });
  try {
    const quiz = await changeQuiz(riya, { operation: "create", offering: fixtures.offering, title: `Sampling check ${tag}`, questions: [q("aliasing"), q("Nyquist")] });
    quizzes.push(quiz);
    await changeQuiz(riya, { operation: "publish", quiz });
    await tagQuizOutcome(riya, { quiz, outcome: outcome.id, tagged: true });
    await changeQuiz(asha, { operation: "attempt", quiz, answers: [1, 1] });

    assert.equal(await learningSuggestions(riya), null);
    assert.equal(await learningSuggestions({ ...asha, institution: fixtures.otherInstitution }), null);
    const mine = (keys: string[]) => (s: { input: string }) => keys.includes(s.input);
    const inputs = [`deadline:${due}`, `deadline:${done}`, `outcome:${outcome.id}`, `quiz:${quiz}`, `plan:${block}`];
    let view = (await learningSuggestions(asha))!;
    const ours = view.suggestions.filter(s => inputs.includes(s.input) || s.action.includes(deck));

    // Upcoming, unsubmitted deadline -> the course's newest materials.
    const deadline = ours.filter(s => s.input === `deadline:${due}`);
    assert.ok(deadline.some(s => s.target === `material:${material}` && s.action === `Read “Sampling handout ${tag}”`));
    assert.match(deadline[0].reason, new RegExp(`“Lab report ${tag}” in Introduction to Programming is due on .+ and you have not submitted it yet\\.`));
    assert.ok(!ours.some(s => s.input === `deadline:${done}`), "a submitted assignment is not suggested");
    // Low outcome evidence -> recovery practice, the tagged quiz and course materials.
    const gap = ours.filter(s => s.input === `outcome:${outcome.id}`);
    assert.deepEqual(gap.slice(0, 2).map(s => s.target), [`recovery:${outcome.id}`, `quiz:${quiz}`]);
    assert.ok(gap.some(s => s.target === `material:${material}`));
    assert.equal(gap[0].reason, `Your published marks on assessments tagged ${outcome.code} (Explain sampling (fictional)) are 30%, below the 60% needed to attain it.`);
    assert.equal(suggestionSource(gap[0].source), "Outcome evidence");
    // Low quiz score, missed study block and due flashcards.
    assert.deepEqual(ours.filter(s => s.input === `quiz:${quiz}`).map(s => [s.action, s.reason]),
      [[`Try “Sampling check ${tag}” again`, `Your latest score on “Sampling check ${tag}” in Introduction to Programming is 0 of 2.`]]);
    assert.match(ours.find(s => s.input === `plan:${block}`)!.reason, new RegExp(`You planned “Convolution ${tag}” for .+ and did not mark it done\\.`));
    const deckSuggestion = ours.find(s => s.action === `Review your ${deck} cards`)!;
    assert.equal(deckSuggestion.reason, `1 card is in ${deck} due today.`);
    for (const s of ours) {
      assert.doesNotMatch(`${s.action} ${s.reason}`, /[0-9a-f]{8}-[0-9a-f]{4}|\b[a-z]+_[a-z]+\b|undefined|null/, "plain language");
      assert.ok(s.href.startsWith("/"));
    }
    // Another student's suggestions never include Asha's records.
    assert.ok(!(await learningSuggestions(neel))!.suggestions.some(mine(inputs)));

    // Correct an input: the topic is already understood. Every suggestion from it goes; the rest stay.
    await assert.rejects(correctSuggestions(riya, { operation: "understood", input: `outcome:${outcome.id}` }), /unavailable|out of date|can do this/);
    await assert.rejects(correctSuggestions(neel, { operation: "understood", input: `outcome:${outcome.id}` }), /no longer shown/);
    await assert.rejects(correctSuggestions(asha, { operation: "understood", input: `deadline:${due}` }), /no longer shown/, "a deadline is not a topic");
    await assert.rejects(correctSuggestions(asha, { operation: "understood", input: "outcome:not-a-key" }));
    await assert.rejects(correctSuggestions(asha, { operation: "dismiss", input: `plan:${block}`, target: "plan:../x" }));
    const understood = await correctSuggestions(asha, { operation: "understood", input: `outcome:${outcome.id}` });
    await assert.rejects(correctSuggestions(asha, { operation: "understood", input: `outcome:${outcome.id}` }), /already made/);
    view = (await learningSuggestions(asha))!;
    assert.ok(!view.suggestions.some(s => s.input === `outcome:${outcome.id}`));
    assert.ok(view.suggestions.some(s => s.input === `quiz:${quiz}`) && view.suggestions.some(s => s.input === `deadline:${due}`));
    assert.equal(view.corrections.find(c => c.id === understood)!.label, `Already understood: Introduction to Programming · ${outcome.code}`);

    // Dismiss one suggestion only.
    const dismissed = await correctSuggestions(asha, { operation: "dismiss", input: `plan:${block}`, target: `plan:${block}` });
    view = (await learningSuggestions(asha))!;
    assert.ok(!view.suggestions.some(s => s.input === `plan:${block}`));
    assert.equal(view.corrections.find(c => c.id === dismissed)!.label, `Dismissed: Plan “Convolution ${tag}” again`);

    // Undo restores; only the owner can undo, once.
    await assert.rejects(correctSuggestions(neel, { operation: "undo", correction: understood }), /unavailable|out of date|can do this/);
    await correctSuggestions(asha, { operation: "undo", correction: understood });
    await assert.rejects(correctSuggestions(asha, { operation: "undo", correction: understood }), /unavailable|out of date|can do this/);
    view = (await learningSuggestions(asha))!;
    assert.ok(view.suggestions.some(s => s.input === `outcome:${outcome.id}`));
    assert.ok(!view.corrections.some(c => c.id === understood));

    // New records change the suggestion: an open recovery is offered to continue; marking a study block done removes it.
    const recovery = await changeRecovery(asha, { operation: "start", offering: fixtures.offering, outcome: outcome.id });
    view = (await learningSuggestions(asha))!;
    assert.equal(view.suggestions.find(s => s.input === `outcome:${outcome.id}`)!.target, `recovery:${recovery}`);
    await correctSuggestions(asha, { operation: "undo", correction: dismissed });
    assert.ok((await learningSuggestions(asha))!.suggestions.some(s => s.input === `plan:${block}`));
    await owner.query("UPDATE study_block SET done_at=now() WHERE institution_id=$1 AND id=$2", [i, block]);
    assert.ok(!(await learningSuggestions(asha))!.suggestions.some(s => s.input === `plan:${block}`));

    assert.deepEqual(await auditActions(owner, [understood, dismissed]), ["suggestion.dismiss", "suggestion.understood", "suggestion.undo"]);
  } finally {
    await owner.query("DELETE FROM study_block WHERE institution_id=$1 AND id=$2", [i, block]);
    await owner.query("DELETE FROM flashcard WHERE institution_id=$1 AND student_id=$2 AND deck=$3", [i, asha.account, deck]);
    await dropLearningRecords(owner, { outcomes: [outcome.id], quizzes, assignments: [assessment, due, done], students: [asha.account, neel.account] });
    await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=$2", [i, material]);
    await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND id=$2", [i, material]);
  }
});

