// covers: AGST-004
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db } from "../lib/db";
import { myTopicPractice } from "../lib/quizzes";
import { agentRun, runAgent } from "../lib/aura/catalog/runtime";
import type { AgentPreview } from "../lib/aura/catalog/types";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { actor, clearRuns, owner } from "./aura-catalog-support";

// Fictional course, exam and quiz only, removed in after(). The plan lists topic A before topic B; the student got both
// topic-B practice questions wrong, so exam preparation should put topic B first.
const tag = randomUUID().slice(0, 8), i = f.institution;
const ids = { course: randomUUID(), offering: randomUUID(), room: randomUUID(), exam: randomUUID(), quiz: randomUUID(), draftQuiz: randomUUID() };
const topicA = `Sampling theorem ${tag}`, topicB = `Fourier series ${tag}`;
let student: Scope, outsider: Scope, faculty: Scope, tenant: Scope;
const section = (preview: AgentPreview | null | undefined, heading: string) => preview?.sections.find(part => part.heading === heading)?.items ?? [];

before(async () => {
  const [hod, admin, replacement] = await Promise.all([actor("hod", "hod"), actor("admin", "admin"), actor("replacement", "faculty")]);
  [student, outsider, faculty] = await Promise.all([actor("student", "student"), actor("outsider", "student"), actor("faculty", "faculty")]);
  tenant = { ...student, institution: f.otherInstitution };
  const q = (sql: string, values: unknown[]) => owner.query(sql, values);
  await q("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, ids.course, f.department, `Signals ${tag}`]);
  await q("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, ids.offering, ids.course, f.section, f.term]);
  await q("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student'),($1,$2,$4,'faculty')", [i, ids.offering, student.account, faculty.account]);
  await q(`INSERT INTO course_plan (institution_id,offering_id,state,decided_by,decided_at,decision_reason) VALUES ($1,$2,'approved',$3,now(),'Fictional approval')`, [i, ids.offering, hod.account]);
  await q("INSERT INTO course_plan_item (institution_id,offering_id,sequence,topic) VALUES ($1,$2,1,$3),($1,$2,2,$4)", [i, ids.offering, topicA, topicB]);
  await q("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional exam block',60)", [i, ids.room, `Topic exam hall ${tag}`]);
  await q(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at)
    VALUES ($1,$2,$3,$4,'internal',$5,tstzrange(now()+interval '6 days 3 hours',now()+interval '6 days 4 hours'),$6,$7,'published',$8,now())`,
  [i, ids.exam, ids.offering, f.section, `Signals CIE ${tag}`, ids.room, replacement.account, admin.account]);
  await q("INSERT INTO practice_quiz (institution_id,id,offering_id,author_id,title,published_at) VALUES ($1,$2,$3,$4,$5,now()),($1,$6,$3,$4,$7,NULL)",
    [i, ids.quiz, ids.offering, faculty.account, `Signals practice ${tag}`, ids.draftQuiz, `Unpublished signals ${tag}`]);
  for (const [quiz, position, topic] of [[ids.quiz, 1, topicA], [ids.quiz, 2, topicB], [ids.quiz, 3, topicB], [ids.draftQuiz, 1, topicA]] as const) {
    await q("INSERT INTO practice_question (institution_id,quiz_id,position,prompt,options,answer,explanation) VALUES ($1,$2,$3,'Fictional question',$4,0,'Fictional.')",
      [i, quiz, position, ["Right", "Wrong"]]);
    await q("INSERT INTO practice_question_topic (institution_id,quiz_id,position,topic,tagged_by) VALUES ($1,$2,$3,$4,$5)", [i, quiz, position, topic, faculty.account]);
  }
  // An older try with everything right, then the latest try: topic A right, both topic B questions wrong.
  await q("INSERT INTO quiz_attempt (institution_id,quiz_id,student_id,answers,score,total,created_at) VALUES ($1,$2,$3,'{0,0,0}',3,3,now()-interval '1 day'),($1,$2,$3,'{0,1,1}',1,3,now())",
    [i, ids.quiz, student.account]);
});

after(async () => {
  const q = (sql: string, values: unknown[]) => owner.query(sql, values);
  try {
    await q("DELETE FROM quiz_attempt WHERE institution_id=$1 AND quiz_id=ANY($2)", [i, [ids.quiz, ids.draftQuiz]]);
    await q("DELETE FROM practice_question_topic WHERE institution_id=$1 AND quiz_id=ANY($2)", [i, [ids.quiz, ids.draftQuiz]]);
    await q("DELETE FROM practice_question WHERE institution_id=$1 AND quiz_id=ANY($2)", [i, [ids.quiz, ids.draftQuiz]]);
    await q("DELETE FROM practice_quiz WHERE institution_id=$1 AND id=ANY($2)", [i, [ids.quiz, ids.draftQuiz]]);
    await q("DELETE FROM exam_sitting WHERE institution_id=$1 AND id=$2", [i, ids.exam]);
    await q("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, ids.room]);
    await q("DELETE FROM course_plan_item WHERE institution_id=$1 AND offering_id=$2", [i, ids.offering]);
    await q("DELETE FROM course_plan WHERE institution_id=$1 AND offering_id=$2", [i, ids.offering]);
    await q("DELETE FROM roster WHERE institution_id=$1 AND offering_id=$2", [i, ids.offering]);
    await q("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [i, ids.offering]);
    await q("DELETE FROM course WHERE institution_id=$1 AND id=$2", [i, ids.course]);
    await clearRuns([student, outsider]);
  } finally {
    await Promise.all([owner.end(), db.end()]);
  }
});

test("a student's own latest answers are read by topic from published practice only", async () => {
  const rows = await myTopicPractice(student, ids.offering);
  assert.deepEqual(rows.map(({ topic, questions, answered, wrong }) => ({ topic, questions, answered, wrong })),
    [{ topic: topicB, questions: 2, answered: 2, wrong: 2 }, { topic: topicA, questions: 1, answered: 1, wrong: 0 }].sort((a, b) => a.topic.localeCompare(b.topic)));
  assert.ok(rows.every(row => row.quizzes.every(quiz => quiz.id === ids.quiz)), "an unpublished quiz is not used");
  assert.deepEqual(await myTopicPractice(outsider, ids.offering), [], "a student not on the course sees nothing");
  assert.deepEqual(await myTopicPractice(faculty, ids.offering), [], "this reader is for students' own answers");
  assert.deepEqual(await myTopicPractice(tenant, ids.offering), [], "another college sees nothing");
});

test("exam preparation puts the topics answered wrong first and lists practice by topic", async () => {
  await clearRuns([student]);
  const run = await agentRun(student, await runAgent(student, "exam-preparation", { course: ids.offering, days: "7" }));
  assert.ok(run?.tools.includes("list_practice_by_topic"));
  assert.equal(run?.model_calls, 0);
  const plan = section(run?.preview, "Revision plan");
  assert.ok(plan.length >= 2);
  assert.match(plan[0].detail, new RegExp(`^Signals ${tag}: Fourier series ${tag} · practise with Signals practice ${tag}`), "the weak topic comes first");
  assert.match(plan[1].detail, new RegExp(`^Signals ${tag}: Sampling theorem ${tag}`));
  const practice = section(run?.preview, "Practice by topic");
  assert.deepEqual(practice.map(item => item.title), [topicB, topicA]);
  assert.match(practice[0].detail, /^2 practice questions · 2 wrong of 2 you answered in your latest tries · In Signals practice/);
  assert.equal(practice[0].href, `/courses/${ids.offering}/quizzes/${ids.quiz}`);
  assert.equal(run?.draft?.fields.topic, plan[0].detail.split(" · before ")[0], "the first session offered is the weak topic");
  // Another student on no roster of this course gets no plan for it.
  await clearRuns([outsider]);
  const other = await agentRun(outsider, await runAgent(outsider, "exam-preparation", {}));
  assert.ok(!JSON.stringify(other?.preview ?? {}).includes(tag));
});
