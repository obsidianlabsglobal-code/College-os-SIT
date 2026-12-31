// Refusal cases for learning, teaching, marks, outcomes and mentoring.
import { randomUUID } from "node:crypto";
import { fixtures as f } from "../../../scripts/fixtures";
import { at, day, newest, on, type Case, type World } from "../action-cases";

const tutor = on("actions/course-tutor.ts#tutorAction"), course = on("actions/courses.ts#courseAction"), lab = on("actions/lab-records.ts#labRecordAction"), outcome = on("actions/outcomes.ts#outcomesAction"),
  concept = on("actions/learning-tools.ts#conceptAction"), hub = on("actions/learning-tools.ts#hubAction"), suggestion = on("actions/learning-tools.ts#suggestionAction"), recovery = on("actions/learning-tools.ts#recoveryAction"),
  learn = on("actions/learning.ts#learningAction"), work = on("actions/workflow.ts#workflow"), quiz = on("actions/quizzes.ts#quizAction"), marks = on("actions/internal-marks.ts#internalMarksAction"),
  talk = on("actions/discussions.ts#discussionAction"), degree = on("actions/degree-records.ts#degreeRecordAction"), round = on("actions/course-feedback.ts#feedbackAction");
const stay = async () => undefined, mine = { others: ["student2"] }, theirs = { others: ["faculty2"] };
const pdf = () => new File([Buffer.from("%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n")], "proof.pdf", { type: "application/pdf" });
const student = (world: World, file: string, fields: Record<string, string>) => world.send(file, "student", "student", fields);

export const teachingCases: Case[] = [
  // Notes and guided questions
  tutor("note-create", "faculty", { offering: f.offering, concept: "Loops", explanation: "They repeat." }, { ...theirs, makes: true, keep: newest("concept_note", "note") }),
  tutor("note-edit", "faculty", ({ id }) => ({ note: id.note, concept: "Loops", explanation: "They repeat work." }), theirs),
  tutor("note-publish", "faculty", ({ id }) => ({ note: id.note }), { ...theirs, keep: stay }),
  tutor("note-withdraw", "faculty", ({ id }) => ({ note: id.note }), theirs),
  tutor("guided-publish", "faculty", ({ id }) => ({ set: id.guided }), { ...theirs, first: async world => {
    await world.send("actions/course-tutor.ts#tutorAction", "faculty", "faculty", { operation: "guided-create", offering: f.offering, topic: "Loops", intro: "", count: "1", "s0-prompt": "Why loop?", "s0-hint": "Repeat", "s0-p0-label": "Repeats", "s0-p0-phrases": "repeat, again" });
    await newest("guided_set", "guided")(world);
  }, keep: stay }),
  tutor("guided-start", "student", ({ id }) => ({ set: id.guided }), { ...mine, redirects: true, keep: newest("guided_attempt", "guidedAttempt") }),
  tutor("guided-answer", "student", ({ id }) => ({ attempt: id.guidedAttempt, position: "1", answer: "To repeat" }), { ...mine, redirects: true }),
  tutor("guided-withdraw", "faculty", ({ id }) => ({ set: id.guided }), theirs),
  tutor("keep", "student", { kind: "question", question: "What is a loop?", offering: f.offering }, { ...mine, makes: true, also: ["faculty"] }),
  // The course
  course("resource-revise", "faculty", ({ id }) => ({ resource: id.reading2, note: "Corrected", file: pdf() }), { ...theirs, also: ["hod", "admin", "principal"], first: async world => {
    await world.send("actions/courses.ts#courseAction", "faculty", "faculty", { operation: "resource-add", offering: f.offering, title: "Unit two", file: pdf() });
    await newest("course_resource", "reading2")(world);
  } }),
  course("plan-save", "faculty", { offering: f.offering, topics: "Loops\nArrays" }, { ...theirs, makes: true, keep: stay }),
  course("plan-submit", "faculty", { offering: f.offering }, { ...theirs, makes: true, keep: stay }),
  course("plan-decide", "hod", { offering: f.offering, decision: "approve", reason: "Clear" }, { others: ["hod2"], makes: true, keep: stay }),
  course("delivery", "faculty", ({ id }) => ({ session: id.held, item: "", summary: "Loops" }), theirs),
  course("mentor-assign-class", "admin", ({ who }) => ({ section: f.section, mentor: who.faculty2.id, replace: "on" }), { makes: true }),
  course("mentor-record", "faculty", ({ id }) => ({ assignment: id.pair, kind: "goal", body: "Finish the lab book" }), { ...theirs, first: async ({ q, id, who }) => {
    [{ id: id.pair }] = await q<{ id: string }>("SELECT id FROM mentor_assignment WHERE student_id=$1 AND mentor_id=$2 AND ended_at IS NULL LIMIT 1", [who.student.id, who.faculty.id]);
  }, keep: newest("mentoring_record", "pairGoal") }),
  course("goal-agree", "student", ({ id }) => ({ record: id.pairGoal }), mine),
  // Assignments, marks and quizzes
  work("rubric", "faculty", ({ id }) => ({ assignment: id.draftWork, criteria: "Works | 20 | Runs" }), { ...theirs, first: async world => {
    await world.send("actions/workflow.ts#workflow", "faculty", "faculty", { operation: "create", offering: f.offering, title: "Arrays", description: "Write three arrays.", deadline: at(9), marks: "20", rubric: "" });
    await newest("assignment", "draftWork", "title='Arrays'")(world);
  } }),
  work("publish-grade", "faculty", async ({ id }) => ({ assignment: id.assignment, submission: id.submission, revision: "1", "is-draft": "true" }), { ...theirs, keep: stay, first: async world => {
    await world.send("actions/workflow.ts#workflow", "faculty", "faculty", { operation: "grade", assignment: world.id.assignment, submission: world.id.submission, revision: "0", "is-draft": "false", marks: "5", feedback: "Good", reason: "" });
  } }),
  quiz("withdraw", "faculty", ({ id }) => ({ quiz: id.quiz }), theirs),
  marks("marks-delete", "faculty", ({ id }) => ({ assessment: id.emptyTest }), { ...theirs, first: async world => {
    await world.send("actions/internal-marks.ts#internalMarksAction", "faculty", "faculty", { operation: "marks-start", offering: f.offering, name: "Wrong test", max_marks: "20", weight: "" });
    await newest("internal_assessment", "emptyTest", "name='Wrong test'")(world);
  } }),
  lab("lab-experiment", "faculty", { offering: f.offering, number: "1", title: "Ohm's law" }, { ...theirs, makes: true, redirects: true, first: async world => {
    await world.send("actions/lab-records.ts#labRecordAction", "faculty", "faculty", { operation: "lab-scheme", offering: f.offering, conduct_max: "10", record_max: "10", viva_max: "5" });
  }, keep: newest("lab_experiment", "experiment1") }),
  lab("lab-marks", "faculty", ({ id, who }) => ({ experiment: id.experiment1, [`c:${who.student.id}`]: "8", [`r:${who.student.id}`]: "9", [`v:${who.student.id}`]: "4" }), { ...theirs, keep: stay }),
  lab("lab-copy", "faculty", { offering: f.offering }, { ...theirs, makes: true, first: async world => {
    const cie = randomUUID();
    await world.q("INSERT INTO cie_plan (institution_id,id,offering_id,version,state,proposed_by,decided_by,decided_at,reason) VALUES ($1,$2,$3,99,'approved',$4,$5,now(),'Fine')", [f.institution, cie, f.offering, world.who.faculty.id, world.who.hod.id]);
    await world.q("INSERT INTO cie_component (institution_id,plan_id,position,name,kind,max_marks,weight) VALUES ($1,$2,1,'Lab work','lab',25,100)", [f.institution, cie]);
  } }),
  talk("reply", "student", ({ id }) => ({ thread: id.thread, body: "They stop at the test" }), { also: ["faculty"], others: ["student2", "faculty2"] }),
  // Outcomes and concepts
  outcome("tag", "faculty", ({ id }) => ({ assignment: id.draftWork, outcome: id.outcome }), { ...theirs, keep: stay }),
  outcome("untag", "faculty", ({ id }) => ({ assignment: id.draftWork, outcome: id.outcome }), theirs),
  outcome("corrective", "hod", ({ id, who }) => ({ offering: f.offering, outcome: id.outcome, title: "Extra class", measure: "All can loop", owner: who.faculty.id, due: day(30) }), { others: ["hod2"],
    first: async world => { await world.send("actions/outcomes.ts#outcomesAction", "faculty", "faculty", { operation: "tag", assignment: world.id.assignment, outcome: world.id.outcome }); } }),
  outcome("concept-add", "faculty", ({ id }) => ({ outcome: id.outcome, name: "While loop", description: "" }), { ...theirs, keep: newest("course_concept", "courseConcept") }),
  outcome("concept-decide", "hod", ({ id }) => ({ concept: id.courseConcept, decision: "approved", reason: "Clear" }), { others: ["hod2"], keep: stay }),
  outcome("concept-tag", "faculty", ({ id }) => ({ quiz: id.quiz2, position: "1", concept: id.courseConcept }), { ...theirs, first: async world => {
    await world.send("actions/quizzes.ts#quizAction", "faculty", "faculty", { operation: "create", offering: f.offering, title: "Loop check", count: "2", "q0-prompt": "2+3?", "q0-option0": "5", "q0-option1": "6", "q0-answer": "0", "q0-explanation": "Add.", "q1-prompt": "3+3?", "q1-option0": "6", "q1-option1": "7", "q1-answer": "0", "q1-explanation": "Add." });
    await newest("practice_quiz", "quiz2", "title='Loop check'")(world);
  }, keep: stay }),
  outcome("concept-untag", "faculty", ({ id }) => ({ quiz: id.quiz2, position: "1", concept: id.courseConcept }), theirs),
  recovery("untag", "faculty", ({ id }) => ({ quiz: id.quiz2, outcome: id.outcome }), { ...theirs, first: async world => { await world.send("actions/learning-tools.ts#recoveryAction", "faculty", "faculty", { operation: "tag", quiz: world.id.quiz2, outcome: world.id.outcome }); } }),
  recovery("start", "student", ({ id }) => ({ offering: f.offering, outcome: id.outcome }), { ...mine, redirects: true, first: async world => {
    await world.send("actions/learning-tools.ts#recoveryAction", "faculty", "faculty", { operation: "tag", quiz: world.id.quiz2, outcome: world.id.outcome });
    for (const id of [world.id.quiz2]) await world.q("UPDATE practice_quiz SET published_at=now() WHERE id=$1", [id]);
    await student(world, "actions/quizzes.ts#quizAction", { operation: "attempt", quiz: world.id.quiz2, offering: f.offering, count: "2", a0: "1", a1: "1" });
  }, keep: newest("learning_recovery", "recovery") }),
  recovery("practice", "student", ({ id }) => ({ recovery: id.recovery, count: "1", a0: "0" }), { ...mine, redirects: true, keep: stay }),
  recovery("reassess", "student", ({ id }) => ({ recovery: id.recovery, count: "1", a0: "0" }), { ...mine, redirects: true }),
  recovery("stop", "student", ({ id }) => ({ recovery: id.recovery }), mine),
  // A student's own study things
  concept("link-add", "student", ({ id }) => ({ from: id.concept, to: id.concept2, label: "leads to" }), { ...mine, first: async world => {
    await student(world, "actions/learning-tools.ts#conceptAction", { operation: "concept-add", title: "Current" });
    await newest("concept", "concept2", "title='Current'")(world);
  }, keep: stay }),
  concept("link-remove", "student", ({ id }) => ({ from: id.concept, to: id.concept2 }), mine),
  concept("goal-link", "student", ({ id }) => ({ concept: id.concept, goal: id.goal }), { ...mine, keep: stay }),
  concept("goal-unlink", "student", ({ id }) => ({ concept: id.concept, goal: id.goal }), mine),
  concept("source-add", "student", ({ id }) => ({ concept: id.concept, resource: id.reading2 }), { ...mine, keep: stay }),
  concept("source-remove", "student", ({ id }) => ({ concept: id.concept, resource: id.reading2 }), mine),
  concept("concept-remove", "student", ({ id }) => ({ concept: id.concept2 }), mine),
  hub("link-add", "student", ({ id }) => ({ collection: id.collection, url: "https://example.com/loops", title: "Loops", note: "", tags: "" }), { ...mine, keep: newest("knowledge_reference", "hubLink") }),
  hub("reference-edit", "student", ({ id }) => ({ reference: id.hubLink, note: "Read twice", tags: "loops" }), mine),
  hub("reference-remove", "student", ({ id }) => ({ reference: id.hubLink }), mine),
  hub("reference-add", "student", ({ id }) => ({ collection: id.collection, kind: "material", target: id.reading2, note: "", tags: "" }), mine),
  hub("collection-remove", "student", ({ id }) => ({ collection: id.collection }), mine),
  suggestion("dismiss", "student", ({ id }) => ({ input: `outcome:${id.outcome}`, target: `material:${id.reading2}` }), { makes: true }),
  suggestion("understood", "student", ({ id }) => ({ input: `outcome:${id.outcome}` }), { makes: true }),
  learn("card-add", "student", { deck: "Loops", front: "While", back: "Repeats" }, { makes: true, keep: newest("flashcard", "card") }),
  learn("card-edit", "student", ({ id }) => ({ card: id.card, deck: "Loops", front: "While loop", back: "Repeats" }), mine),
  learn("card-review", "student", ({ id }) => ({ card: id.card, knew: "true" }), mine),
  learn("deck-rename", "student", { deck: "Loops", name: "Programming" }, { makes: true, ...mine }),
  learn("card-remove", "student", ({ id }) => ({ card: id.card }), mine),
  learn("focus", "student", { minutes: "25", topic: "Loops" }, { makes: true }),
  learn("plan-done", "student", ({ id }) => ({ block: id.block }), mine),
  learn("plan-remove", "student", ({ id }) => ({ block: id.block }), mine),
  learn("reflect", "student", { body: "I understood loops" }, { makes: true, keep: newest("learning_reflection", "reflection") }),
  learn("reflection-share", "student", ({ id }) => ({ reflection: id.reflection, shared: "true" }), mine),
  learn("save", "student", ({ id }) => ({ resource: id.reading2 }), { ...mine, keep: stay }),
  learn("unsave", "student", ({ id }) => ({ resource: id.reading2 }), mine),
  // Course feedback: a round for a class of nine, a student's answer, the round's end, the teacher's line
  round("open", "hod", { course: f.offering, opens: day(0), closes: day(6) }, { others: ["hod2"], first: async ({ q }) => {
    await q(`WITH u AS (INSERT INTO "user" (id,name,email,"emailVerified") SELECT 'refusals-fb-'||n,'Made Up',('refusals-fb-'||n)||'@nexus.example.invalid',true FROM generate_series(1,8) n RETURNING id), m AS (INSERT INTO membership (institution_id,account_id,role) SELECT $1,id,'student' FROM u)
      INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,$2,id,'student' FROM u`, [f.institution, f.offering]);
  }, keep: async world => { await newest("course_feedback_course", "feedbackCourse")(world); await newest("course_feedback_round", "feedbackRound")(world); } }),
  { action: "actions/course-feedback.ts#answerFeedbackAction", name: "answer", as: "student", ...mine, redirects: true, form: ({ id }) => ({ operation: "answer", course: id.feedbackCourse, clear: "1", pace: "3", doubts: "2", returned: "4", time: "1", words: "Keep the examples" }), keep: stay },
  { action: "actions/course-feedback.ts#answerFeedbackAction", name: "take back", as: "student", ...mine, redirects: true, form: ({ id }) => ({ operation: "take-back", course: id.feedbackCourse }) },
  round("stop", "hod", ({ id }) => ({ round: id.feedbackRound }), { others: ["hod2"] }),
  round("reply", "faculty", ({ id }) => ({ course: id.feedbackCourse, words: "More worked examples" }), { ...theirs, first: async ({ q, id }) => {
    await q("INSERT INTO course_feedback_answer (institution_id,course_id,code,a1,a2,a3,a4,a5) SELECT $1,$2,md5(n::text)||md5(n::text),1,3,1,1,1 FROM generate_series(1,8) n", [f.institution, id.feedbackCourse]);
    await q("UPDATE course_feedback_round SET opens_on=opens_on-9,closes_on=closes_on-9 WHERE id=$1", [id.feedbackRound]); await q("SELECT course_feedback_close()");
  }, // The eight leave again: the cases after this one count the class.
    keep: async ({ q }) => { await q("DELETE FROM roster WHERE account_id LIKE 'refusals-fb-%'"); } }),
  // Activity points
  degree("withdraw", "student", ({ id }) => ({ id: id.activityPoint }), { ...mine, first: async world => {
    await world.send("actions/degree-records.ts#degreeRecordAction", "student", "student", { operation: "add", kind: "activity", title: "Tree planting", organisation: "NSS", started_on: day(-20), points: "5", category: "nss", proof: pdf() });
    await newest("student_record_entry", "activityPoint")(world);
  } }),
  degree("decide", "hod", ({ id }) => ({ id: id.activityPoint, decision: "approve", points: "5", note: "Seen" }), { others: ["hod2"], also: ["faculty", "admin", "principal"] }),
  degree("target", "student", { target: "75" }, { makes: true }),
];
