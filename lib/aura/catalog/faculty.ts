import { twelveHourText } from "../../time-format";
import { z } from "zod";
import { timetable } from "../../academic-day";
import { assignments, offerings, submissions, WorkflowError } from "../../assignments";
import { isBelow } from "../../attendance-insights";
import { attendanceShare } from "../../attendance-math";
import { openCase, supportStudents } from "../../cases";
import { classChangeRequests, classRoomOptions, changeableClasses, dutyChangeRequests, dutyColleagues, requestClassChange, requestDutyChange } from "../../class-change-requests";
import { classRoster, sessionAttendance } from "../../class-roster";
import { draftNotice, notices, noticeTargets } from "../../connected";
import { coursePlan, courseResources, savePlan } from "../../course-delivery";
import { exams } from "../../exams";
import { assignmentProgress, evaluationLabels, evaluationQueue, evaluationState, evaluationTotals, missingWork } from "../../faculty";
import { researchProjects } from "../../faculty-records";
import { facultyOpenings } from "../../research-openings";
import { meetings, moveMeeting } from "../../meetings";
import { addMentoringRecord, mentorships } from "../../mentoring";
import { offeringAttainment } from "../../outcomes";
import { publishedPolicies } from "../../policies";
import { bankQuestions, composeAssessment, type BankQuestion } from "../../question-bank";
import { quizQuestionResults } from "../../quizzes";
import { researchTeams } from "../../research-teams";
import { rubric, rubricScores, scoreByRubric } from "../../rubrics";
import type { Scope } from "../../scope";
import { projectTeams } from "../../teams";
import { clip, day, isoDay, plural, when } from "./format";
import { defineAgent, type AgentContext, type AgentDraft, type AgentItem, type CatalogAgent, type FieldOption, type ModelMaterial } from "./types";
import { localeDateFormat } from "../../locale-format";

// AGFT-001..012 faculty agents. Every read goes through an access-checked domain reader that limits a teacher to the
// courses they currently teach (active faculty roster and membership). Saves go through the existing domain service,
// only after the teacher confirms, and only as drafts or records the normal workflow continues from: nothing here
// publishes, grades, approves, changes a timetable or messages anyone.

const DAY = 86_400_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const percent = (part: number, whole: number) => whole ? Math.round(100 * part / whole) : null;
const shown = (value: number | null) => value === null ? "no records yet" : `${value}%`;

// ---- Shared reads ----

const offeringTool = { name: "list_taught_offerings", domainService: "offerings", permission: "Courses you currently teach" } as const;
const taught = (context: AgentContext) => context.call("list_taught_offerings", () => offerings(context.scope));
async function course(context: AgentContext, id: string) {
  const found = (await taught(context)).find(row => row.id === id);
  if (!found) throw new WorkflowError("Choose a course you currently teach.");
  return found;
}
const courseOptions = async (scope: Scope) => (await offerings(scope)).map(row => ({ value: row.id, label: row.label }));
const courseField = (required: boolean) => ({ name: "offering", label: "Course", kind: "select" as const, optionsFrom: "offerings", required });

// Submissions in courses the teacher teaches, as "assignment.submission" so the agent re-reads both through the
// assignment's roster check.
const submissionValue = z.string().regex(/^[0-9a-f-]{36}\.[0-9a-f-]{36}$/i, "Choose a submission.");
async function submissionOptions(scope: Scope, withGrade: boolean): Promise<FieldOption[]> {
  const { items } = await evaluationQueue(scope, { status: "all", sort: "newest", pageSize: 100 });
  return items.filter(item => !withGrade || item.state !== "pending")
    .map(item => ({ value: `${item.assignment}.${item.submission}`, label: `${item.title} · ${item.section} · ${item.student} · ${evaluationLabels[item.state]}` }));
}
async function readSubmission(context: AgentContext, value: string) {
  const [assignmentId, submissionId] = value.split(".");
  const [assignment] = await context.call("read_assignment", () => assignments(context.scope, assignmentId));
  const [submission] = assignment ? await context.call("read_submission", () => submissions(context.scope, assignmentId, submissionId)) : [];
  if (!assignment || !submission) throw new WorkflowError("Choose a submission from a course you currently teach.");
  return { assignment, submission };
}

// Institution wall-clock helpers for planning a week.
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
function offsetMs(at: Date, timezone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at).map(part => [part.type, part.value]));
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(at.getTime() / 1000) * 1000;
}
function wallTime(date: string, minutes: number, timezone: string) {
  const guess = Date.parse(`${date}T00:00:00Z`) + minutes * 60_000;
  const first = offsetMs(new Date(guess), timezone);
  return new Date(guess - offsetMs(new Date(guess - first), timezone));
}
const clock = (value: Date, timezone: string) => localeDateFormat({ timeStyle: "short", timeZone: timezone }).format(value);

// ---- AGFT-001 Teaching preparation ----

const teachingPreparation = defineAgent({
  id: "AGFT-001", key: "teaching-preparation", area: "faculty", version: 1, mode: "model", roles: ["faculty"],
  label: "Teaching preparation", purpose: "Lines up your next classes with the course plan, materials and coming assessments, and drafts the plan topics for you to check.",
  tools: [offeringTool,
    { name: "list_upcoming_classes", domainService: "timetable", permission: "Your own published classes" },
    { name: "read_course_plan", domainService: "coursePlan", permission: "Teacher of the course" },
    { name: "list_course_materials", domainService: "courseResources", permission: "Teacher of the course" },
    { name: "list_course_assignments", domainService: "assignments", permission: "Teacher of the course" }],
  maxToolCalls: 6,
  fields: [courseField(true), { name: "classes", label: "How many classes to plan", kind: "number", help: "Between 1 and 10. Default 5." }],
  input: z.object({ offering: z.uuid(), classes: z.coerce.number().int().min(1).max(10).default(5) }).strict(),
  async options(scope) { return { offerings: await courseOptions(scope) }; },
  async plan(context, input) {
    const { scope, timezone } = context;
    const chosen = await course(context, input.offering);
    const today = isoDay(new Date(), timezone);
    const sessions = [
      ...await context.call("list_upcoming_classes", () => timetable(scope, today, 7)),
      ...await context.call("list_upcoming_classes", () => timetable(scope, addDays(today, 7), 7)),
    ].filter(row => row.offering_id === input.offering && row.state === "published" && row.start.getTime() > Date.now()).slice(0, input.classes);
    const plan = await context.call("read_course_plan", () => coursePlan(scope, input.offering));
    if (!plan) throw new WorkflowError("Choose a course you currently teach.");
    const materials = await context.call("list_course_materials", () => courseResources(scope, input.offering));
    const work = await context.call("list_course_assignments", () => assignments(scope, undefined, input.offering));
    const pending = plan.items.filter(item => item.delivered === 0);
    const upcomingWork = work.filter(item => item.deadline.getTime() > Date.now());
    const related = (topic: string) => {
      const words = topic.toLowerCase().split(/\W+/).filter(word => word.length > 3);
      return materials.filter(item => words.some(word => item.title.toLowerCase().includes(word)));
    };
    const outline: AgentItem[] = sessions.map((session, index) => {
      const topic = pending[index]?.topic;
      const next = sessions[index + 1]?.start.getTime() ?? Infinity;
      const due = upcomingWork.filter(item => item.deadline.getTime() >= session.start.getTime() && item.deadline.getTime() < next);
      const use = topic ? related(topic) : [];
      return { title: `${when(session.start, timezone)} · ${session.room}`,
        detail: [topic ? `Topic: ${topic}` : "No planned topic left: use it for revision or questions",
          use.length ? `Use: ${use.map(item => item.title).join(", ")}` : "",
          due.length ? `Before this is due: ${due.map(item => item.title).join(", ")}` : ""].filter(Boolean).join(" · ").slice(0, 600),
        href: `/timetable?session=${session.id}`, source: "Your published timetable and course plan" };
    });
    const editable = plan.state === "none" || plan.state === "draft" || plan.state === "returned";
    const topics = plan.items.length ? plan.items.map(item => item.topic)
      : [...materials.map(item => item.title), ...work.map(item => `Prepare for: ${item.title}`)].map(topic => clip(topic, 200));
    const stateText = { none: "no plan yet", draft: "draft, not yet submitted", submitted: "waiting for department approval", approved: "approved", returned: "returned for changes" }[plan.state];
    const materialsForModel: ModelMaterial[] = [
      ...plan.items.map(item => ({ id: `topic-${item.sequence}`, title: `Planned topic ${item.sequence}`, text: item.topic })),
      ...materials.map(item => ({ id: `material-${item.id}`, title: item.title, text: item.note ?? item.title })),
      ...upcomingWork.map(item => ({ id: `assessment-${item.id}`, title: item.title, text: clip(item.description, 1000) })),
    ];
    const generated = await context.generate({ maxWords: 250, materials: materialsForModel,
      instruction: `Write a short teaching narrative for the next ${plural(sessions.length || input.classes, "class", "classes")} of ${chosen.course}: what to cover in each, how the listed materials support it and how it prepares students for the listed assessments. Use only the supplied materials.` });
    return {
      summary: `${plural(sessions.length, "upcoming class", "upcoming classes")} in ${chosen.label}, ${plural(pending.length, "planned topic")} not yet taught and ${plural(upcomingWork.length, "assessment")} ahead.`,
      sections: [
        { heading: "Lesson outline for your next classes", empty: "No published classes for this course in the next two weeks.", items: outline },
        { heading: `Course plan: ${stateText}`, empty: "No topics are planned yet.",
          items: plan.items.slice(0, 40).map(item => ({ title: `${item.sequence}. ${item.topic}`, detail: item.delivered ? `Taught in ${plural(item.delivered, "class", "classes")}` : "Not taught yet",
            href: `/courses/${input.offering}`, source: "Course plan" })) },
        { heading: "Course materials", empty: "No materials are shared on this course yet.",
          items: materials.slice(0, 40).map(item => ({ title: item.title, detail: `Version ${item.version}${item.note ? ` · ${clip(item.note, 160)}` : ""}`,
            href: `/courses/${input.offering}`, source: "Course materials" })) },
        { heading: "Assessments to prepare for", empty: "No assessments with a future deadline.",
          items: upcomingWork.slice(0, 40).map(item => ({ title: item.title, detail: `${item.published_at ? "Published" : "Not yet published"} · Due ${when(item.deadline, timezone)}`,
            href: `/assignments/${item.id}`, source: "Course assignments" })) },
      ],
      generated: generated ?? undefined,
      needsModel: generated ? undefined : "A written teaching narrative needs an approved AI model. The outline above is built from your course records.",
      draft: editable && topics.length ? { label: "Course plan", target: `Saved as the draft course plan for ${chosen.label}. It goes to the department only when you submit it from the course page`,
        fields: { offering: input.offering, topics: topics.join("\n") }, fieldLabels: { offering: "Course", topics: "Topics, one per line in teaching order" }, fixed: { offering: chosen.label } } : undefined,
    };
  },
  async commit(scope, draft) {
    const offering = z.uuid().parse(draft.fields.offering);
    const topics = z.string().parse(draft.fields.topics).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (!topics.length) throw new WorkflowError("Enter at least one topic.");
    await savePlan(scope, { offering, topics });
    return { entity: offering, href: `/courses/${offering}`, message: "Draft course plan saved. Submit it from the course page when it is ready." };
  },
});

// ---- AGFT-002 Assessment creation ----

const weights = { any: [1, 100], light: [1, 3], medium: [4, 7], heavy: [8, 100] } as const;
const weightLabels = { any: "Any marks", light: "Short (1 to 3 marks)", medium: "Medium (4 to 7 marks)", heavy: "Long (8 marks or more)" } as const;
const levelLabels = { any: "Any difficulty", mix: "A mix of easy, medium and hard", easy: "Easy", medium: "Medium", hard: "Hard" } as const;
const levelRank = { easy: 0, medium: 1, hard: 2 } as const;
const levelText = (item: BankQuestion) => item.difficulty ? levelLabels[item.difficulty].toLowerCase() : "difficulty not set";

const assessmentCreation = defineAgent({
  id: "AGFT-002", key: "assessment-creation", area: "faculty", version: 2, mode: "model", roles: ["faculty"],
  label: "Assessment creation", purpose: "Picks questions from your question bank by topic and size and drafts an unpublished assignment from them.",
  tools: [offeringTool, { name: "list_question_bank", domainService: "bankQuestions", permission: "Your questions and your department's shared questions" }],
  maxToolCalls: 2,
  fields: [courseField(true),
    { name: "topic", label: "Topic", kind: "select", optionsFrom: "topics" },
    { name: "weight", label: "Question size", kind: "select", options: Object.entries(weightLabels).map(([value, label]) => ({ value, label })) },
    { name: "level", label: "Difficulty", kind: "select", options: Object.entries(levelLabels).map(([value, label]) => ({ value, label })),
      help: "Uses the difficulty you recorded on each question. Questions without one are left out unless you choose any difficulty." },
    { name: "count", label: "Number of questions", kind: "number", help: "Between 1 and 20. Default 5." },
    { name: "title", label: "Assignment title", kind: "text", max: 160 },
    { name: "deadline", label: "Due date", kind: "date" }],
  input: z.object({ offering: z.uuid(), topic: z.string().trim().max(120).optional(), weight: z.enum(["any", "light", "medium", "heavy"]).default("any"),
    level: z.enum(["any", "mix", "easy", "medium", "hard"]).default("any"), count: z.coerce.number().int().min(1).max(20).default(5), title: z.string().trim().max(160).optional(), deadline: z.iso.date().optional() }).strict(),
  async options(scope) {
    const [courses, bank] = await Promise.all([courseOptions(scope), bankQuestions(scope)]);
    return { offerings: courses, topics: [...new Set(bank.map(item => item.topic))].sort().map(topic => ({ value: topic, label: topic })) };
  },
  async plan(context, input) {
    const chosen = await course(context, input.offering);
    const bank = await context.call("list_question_bank", () => bankQuestions(context.scope));
    const [low, high] = weights[input.weight];
    const sized = bank.filter(item => (!input.topic || item.topic.toLowerCase() === input.topic.toLowerCase()) && item.marks >= low && item.marks <= high);
    const matching = sized.filter(item => input.level === "any" || (input.level === "mix" ? item.difficulty : item.difficulty === input.level))
      .sort((a, b) => Number(b.mine) - Number(a.mine) || a.topic.localeCompare(b.topic) || a.marks - b.marks);
    const unrated = sized.filter(item => !item.difficulty).length;
    // A mix takes easy, medium and hard in turn, so the draft rises in difficulty and no level crowds out the others.
    const byLevel = (["easy", "medium", "hard"] as const).map(level => matching.filter(item => item.difficulty === level));
    const picked = input.level !== "mix" ? matching.slice(0, input.count)
      : Array.from({ length: input.count }, (_, turn) => byLevel.map(list => list[turn]).filter(Boolean)).flat().slice(0, input.count)
        .sort((a, b) => levelRank[a.difficulty!] - levelRank[b.difficulty!]);
    const rest = matching.filter(item => !picked.includes(item));
    const total = picked.reduce((sum, item) => sum + item.marks, 0);
    const source = (mine: boolean) => mine ? "Your question bank" : "Question bank shared in your department";
    const deadline = input.deadline ?? addDays(isoDay(new Date(), context.timezone), 7);
    const generated = picked.length ? await context.generate({ maxWords: 300,
      materials: picked.map(item => ({ id: `question-${item.id}`, title: `${item.topic} (${item.marks} marks)`, text: item.prompt })),
      instruction: "Write two new questions on the same topics and at a similar level as the supplied questions, each with suggested marks. Do not copy them." }) : null;
    return {
      summary: picked.length ? `${plural(picked.length, "question")} worth ${total} marks selected for ${chosen.label}, out of ${plural(matching.length, "matching question")}.`
        : "No questions in your bank match this topic, size and difficulty.",
      sections: [
        { heading: "Selected questions", empty: "Nothing matched. Add questions on the Questions page or widen the topic or size.",
          items: picked.map((item, index) => ({ title: `${index + 1}. ${item.topic} · ${plural(item.marks, "mark")} · ${levelText(item)}`, detail: clip(item.prompt, 400), href: "/questions", source: `${source(item.mine)}, version ${item.version}` })) },
        ...(input.level !== "any" && unrated ? [{ heading: "Difficulty not recorded", items: [{ title: `${plural(unrated, "question")} left out`,
          detail: "These questions match the topic and size but have no difficulty recorded. Set one on the Questions page to include them.", href: "/questions", source: "Your question bank" }] }] : []),
        { heading: "Other matching questions", empty: "No other matching questions.",
          items: rest.slice(0, 15).map(item => ({ title: `${item.topic} · ${plural(item.marks, "mark")} · ${levelText(item)}`, detail: clip(item.prompt, 300), href: "/questions", source: source(item.mine) })) },
      ],
      generated: generated ?? undefined,
      needsModel: generated || !picked.length ? undefined : "Writing new questions needs an approved AI model. The draft uses only questions already in your bank.",
      draft: picked.length ? { label: "Assignment draft", target: `Saved as an unpublished assignment in ${chosen.label}. Students see it only after you publish it from the assignment page`,
        fields: { offering: input.offering, title: input.title || `${input.topic ?? "Mixed topics"} assessment`, deadline: `${deadline} 17:00`,
          questions: picked.map(item => `${item.id} · ${item.topic} · ${item.marks} marks · ${levelText(item)} · ${clip(item.prompt, 80)}`).join("\n") },
        fieldLabels: { offering: "Course", title: "Title", deadline: "Due (date and 24-hour time)", questions: "Questions (remove a line to leave a question out)" }, fixed: { offering: chosen.label } } : undefined,
    };
  },
  async commit(scope, draft) {
    const offering = z.uuid().parse(draft.fields.offering);
    const title = z.string().trim().min(1, "Enter a title.").max(160).parse(draft.fields.title);
    const due = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/.exec(String(draft.fields.deadline).trim());
    if (!due) throw new WorkflowError("Enter the due date and time like 2026-12-10 17:00.");
    const questions = String(draft.fields.questions).split(/\r?\n/).map(line => line.trim().split(/\s/)[0]).filter(id => uuid.test(id));
    if (!questions.length) throw new WorkflowError("Keep at least one question.");
    const id = await composeAssessment(scope, { offering, title, deadline: `${due[1]}T${due[2]}`, questions });
    return { entity: id, href: `/assignments/${id}`, message: "Unpublished assignment saved. Check it and publish it from the assignment page." };
  },
});

// ---- AGFT-003 Rubric assistant ----

const rubricTools = [
  { name: "read_assignment", domainService: "assignments", permission: "Teacher of the course" },
  { name: "read_submission", domainService: "submissions", permission: "Teacher of the course" },
  { name: "list_rubric", domainService: "rubric", permission: "Teacher of the course" },
  { name: "read_rubric_scores", domainService: "rubricScores", permission: "Teacher of the course" },
] as const;

const rubricAssistant = defineAgent({
  id: "AGFT-003", key: "rubric-assistant", area: "faculty", version: 1, mode: "model", roles: ["faculty"],
  label: "Rubric assistant", purpose: "Sets out a submission's rubric as a scoring sheet so you can mark it criterion by criterion. It never enters marks.",
  tools: rubricTools, maxToolCalls: 4,
  fields: [{ name: "submission", label: "Submission", kind: "select", optionsFrom: "submissions", required: true }],
  input: z.object({ submission: submissionValue }).strict(),
  async options(scope) { return { submissions: await submissionOptions(scope, false) }; },
  async plan(context, input) {
    const { assignment, submission } = await readSubmission(context, input.submission);
    const criteria = await context.call("list_rubric", () => rubric(context.scope, assignment.id));
    const scores = await context.call("read_rubric_scores", () => rubricScores(context.scope, submission.id));
    const saved = new Map(scores.map(score => [score.criterion_id, score]));
    const state = evaluationState(submission);
    const href = `/assignments/${assignment.id}?submission=${submission.id}`;
    const work = submission.body?.trim() ?? "";
    const generated = criteria.length && work ? await context.generate({ maxWords: 350,
      materials: [{ id: "assignment", title: assignment.title, text: clip(assignment.description, 2000) },
        ...criteria.map(item => ({ id: `criterion-${item.id}`, title: `${item.name} (out of ${item.points})`, text: item.descriptor || item.name })),
        { id: "submission", title: "Submitted work", text: work }],
      instruction: "For each rubric criterion, say what in the submitted work meets or falls short of its description, quoting briefly. Do not suggest marks; the teacher decides." }) : null;
    return {
      summary: criteria.length ? `${plural(criteria.length, "criterion", "criteria")} worth ${assignment.max_marks} marks for ${assignment.title}. Current state: ${evaluationLabels[state].toLowerCase()}.`
        : `${assignment.title} has no rubric yet. Set one on the assignment page before marking by criterion.`,
      sections: [
        { heading: "Rubric criteria", empty: "This assignment has no rubric.",
          items: criteria.map(item => ({ title: `${item.position}. ${item.name} · out of ${item.points}`, detail: item.descriptor || "No description given.", href, source: "Assignment rubric" })) },
        { heading: "Scoring sheet", empty: "Nothing to score until a rubric is set.",
          items: criteria.map(item => {
            const score = saved.get(item.id);
            return { title: `${item.name}: ${score ? score.points : "___"} of ${item.points}`,
              detail: score ? `Saved score${score.comment ? ` · ${clip(score.comment, 200)}` : ""}` : "Not scored yet. Enter the score on the assignment page.", href,
              source: score ? "Saved rubric scores" : "Assignment rubric" };
          }) },
        { heading: "Submission", items: [{ title: `Submitted ${when(submission.submitted_at, context.timezone)}`,
          detail: `${work ? `${plural(work.split(/\s+/).length, "word")} written` : "No written response; check any attached file"} · ${evaluationLabels[state]}`, href, source: "Course submissions" }] },
      ],
      generated: generated ?? undefined,
      needsModel: generated || !criteria.length ? undefined
        : "Reading the work against each criterion needs an approved AI model. The rubric and scoring sheet are shown; marks are always entered by you.",
    };
  },
});

// ---- AGFT-004 Feedback drafting ----

function feedbackText(scores: { name: string; max: number; points: number; comment: string }[], descriptors: Map<string, string>, max: number) {
  const total = scores.reduce((sum, item) => sum + item.points, 0);
  const lines = scores.map(item => {
    const ratio = item.max ? item.points / item.max : 0;
    const level = ratio >= 0.9 ? "Meets this criterion fully." : ratio >= 0.6 ? "Mostly meets this criterion." : ratio >= 0.3 ? "Partly meets this criterion." : "Does not yet meet this criterion.";
    const aim = ratio < 0.9 && descriptors.get(item.name) ? ` To reach full marks: ${descriptors.get(item.name)}` : "";
    return `${item.name} (${item.points} of ${item.max}): ${level}${item.comment ? ` ${item.comment}` : ""}${aim}`;
  });
  const ranked = [...scores].sort((a, b) => b.points / b.max - a.points / a.max);
  const closing = scores.length > 1 ? [`Strongest area: ${ranked[0].name}. Focus next on: ${ranked[ranked.length - 1].name}.`] : [];
  return [`Total: ${total} out of ${max}.`, ...lines, ...closing].join("\n");
}

const feedbackDrafting = defineAgent({
  id: "AGFT-004", key: "feedback-drafting", area: "faculty", version: 1, mode: "deterministic", roles: ["faculty"],
  label: "Feedback drafting", purpose: "Turns the rubric scores you entered into feedback you can edit, saved as an unpublished grade draft.",
  tools: rubricTools, maxToolCalls: 4,
  fields: [{ name: "submission", label: "Submission", kind: "select", optionsFrom: "submissions", required: true }],
  input: z.object({ submission: submissionValue }).strict(),
  async options(scope) { return { submissions: await submissionOptions(scope, true) }; },
  async plan(context, input) {
    const { assignment, submission } = await readSubmission(context, input.submission);
    const criteria = await context.call("list_rubric", () => rubric(context.scope, assignment.id));
    const scores = await context.call("read_rubric_scores", () => rubricScores(context.scope, submission.id));
    const href = `/assignments/${assignment.id}?submission=${submission.id}`;
    if (!scores.length) return {
      summary: `No rubric scores are saved for this submission of ${assignment.title} yet. Score it by rubric on the assignment page first.`,
      sections: [{ heading: "Rubric criteria", empty: "This assignment has no rubric.",
        items: criteria.map(item => ({ title: `${item.name} · out of ${item.points}`, detail: item.descriptor || "No description given.", href, source: "Assignment rubric" })) }],
    };
    const text = feedbackText(scores, new Map(criteria.map(item => [item.name, item.descriptor])), assignment.max_marks);
    const draft = submission.draft as { revision: number; reason: string | null; feedback: string } | null;
    const published = submission.published as { feedback: string } | null;
    const saved = draft ?? published;
    return {
      summary: draft ? "Feedback drafted from your rubric scores. Edit it, then save it to the unpublished grade draft."
        : "This result is already published. Copy the feedback below if you make a correction from the assignment page.",
      sections: [
        { heading: "Rubric scores used", items: scores.map(item => ({ title: `${item.name}: ${item.points} of ${item.max}`, detail: item.comment || "No comment entered.", href,
          source: draft ? "Saved grade draft" : "Published result" })) },
        { heading: "Feedback saved now", empty: "No feedback saved yet.",
          items: saved ? [{ title: draft ? "Unpublished draft" : "Published", detail: clip(saved.feedback, 600), href, source: "Grade record" }] : [] },
        ...(draft ? [] : [{ heading: "Feedback you can copy", items: text.split("\n").map(line => ({ title: clip(line, 300), detail: "", source: "Built from your rubric scores" })) }]),
      ],
      draft: draft ? { label: "Grade feedback", target: "Saved to the unpublished grade draft for this submission, with the same rubric scores. The student sees it only after you publish it from the assignment page",
        fields: { assignment: assignment.id, submission: submission.id, revision: draft.revision, ...(draft.reason ? { reason: draft.reason } : {}), feedback: text },
        fieldLabels: { assignment: "Assignment", submission: "Submission", revision: "Draft revision", reason: "Correction reason", feedback: "Feedback" },
        fixed: { assignment: assignment.title, submission: "The submission you chose", revision: `Revision ${draft.revision}` } } : undefined,
    };
  },
  async commit(scope, draft) {
    const assignment = z.uuid().parse(draft.fields.assignment), submission = z.uuid().parse(draft.fields.submission);
    const expected = z.number().int().min(1).parse(draft.fields.revision);
    const feedback = z.string().trim().min(1, "Enter the feedback.").max(8000).parse(draft.fields.feedback);
    const reason = draft.fields.reason === undefined ? undefined : z.string().trim().min(1).max(1000).parse(draft.fields.reason);
    // The scores are re-read under the teacher's live access; the revision check rejects a grade that changed since.
    const scores = await rubricScores(scope, submission);
    if (!scores.length) throw new WorkflowError("Score this submission by rubric first.");
    await scoreByRubric(scope, { assignment, submission, expected, expectedDraft: true, feedback, reason,
      scores: scores.map(item => ({ criterion: item.criterion_id, points: item.points, comment: item.comment })) });
    return { entity: submission, href: `/assignments/${assignment}?submission=${submission}`, message: "Feedback saved to the unpublished grade draft. Publish it from the assignment page when ready." };
  },
});

// ---- AGFT-005 Classroom understanding ----

const classroomUnderstanding = defineAgent({
  id: "AGFT-005", key: "classroom-understanding", area: "faculty", version: 2, mode: "deterministic", roles: ["faculty"],
  label: "Classroom understanding", purpose: "Shows which questions and course outcomes your class finds hardest, and attendance class by class, as counts only.",
  tools: [offeringTool,
    { name: "list_quiz_results", domainService: "quizQuestionResults", permission: "Teacher of the course; counts only" },
    { name: "read_outcome_attainment", domainService: "offeringAttainment", permission: "Teacher of the course; counts only" },
    { name: "list_class_attendance", domainService: "sessionAttendance", permission: "Teacher of the course; counts only" },
    { name: "list_question_bank", domainService: "bankQuestions", permission: "Your questions and your department's shared questions" }],
  maxToolCalls: 5,
  fields: [courseField(true)],
  input: z.object({ offering: z.uuid() }).strict(),
  async options(scope) { return { offerings: await courseOptions(scope) }; },
  async plan(context, input) {
    const { scope, timezone } = context;
    const chosen = await course(context, input.offering);
    const questions = await context.call("list_quiz_results", () => quizQuestionResults(scope, input.offering));
    const outcomes = (await context.call("read_outcome_attainment", () => offeringAttainment(scope, input.offering))) ?? [];
    const classes = await context.call("list_class_attendance", () => sessionAttendance(scope, input.offering));
    const asked = questions.filter(item => item.attempted > 0).map(item => ({ ...item, share: percent(item.correct, item.attempted)! }));
    // AGFT-005: first-try answers summed over the quiz questions linked to each question-bank topic, with follow-up questions in the bank.
    const bank = asked.some(item => item.topic) ? await context.call("list_question_bank", () => bankQuestions(scope)) : [];
    const topics = [...Map.groupBy(asked.filter(item => item.topic), item => item.topic!.toLowerCase()).values()].map(list => {
      const correct = list.reduce((sum, item) => sum + item.correct, 0), attempted = list.reduce((sum, item) => sum + item.attempted, 0);
      const followUp = bank.filter(item => item.topic.toLowerCase() === list[0].topic!.toLowerCase()).length;
      return { share: percent(correct, attempted)!, item: { title: `Topic: ${list[0].topic}`,
        detail: `${correct} of ${attempted} first-try answers correct (${percent(correct, attempted)}%) over ${plural(list.length, "quiz question")} · ${plural(followUp, "question")} on this topic in your bank for follow-up`,
        href: "/questions", source: "Practice quiz results by question-bank topic" } };
    }).sort((a, b) => a.share - b.share);
    const unlinked = asked.filter(item => !item.topic).length;
    const concepts = [...topics,
      ...asked.map(item => ({ share: item.share, item: { title: `${item.title} · question ${item.position}`,
        detail: `${item.correct} of ${item.attempted} correct on first try (${item.share}%) · ${clip(item.prompt, 160)}`,
        href: `/courses/${input.offering}/quizzes/${item.quiz_id}`, source: "Practice quiz results" } })),
      ...outcomes.map(item => ({ share: item.percent, item: { title: `${item.code}: ${clip(item.statement, 120)}`, detail: `${item.attained} of ${item.assessed} students attained (${item.percent}%)`,
        href: "/outcomes", source: "Course outcome attainment from published results" } })),
    ].sort((a, b) => a.share - b.share);
    const weakest = concepts.filter(item => item.share < 60).slice(0, 8);
    const present = classes.reduce((sum, item) => sum + item.present, 0), recorded = classes.reduce((sum, item) => sum + item.recorded, 0);
    const attendance = `Attendance: ${shown(attendanceShare(present, recorded))} over ${plural(classes.length, "recorded class", "recorded classes")}.`;
    return {
      summary: concepts.length ? `${plural(weakest.length, "concept")} below 60% in ${chosen.label}${weakest[0] ? `; weakest: ${weakest[0].item.title}` : ""}. ${attendance}`
        : `No quiz or outcome results yet for ${chosen.label}. ${attendance}`,
      sections: [
        { heading: "Weakest concepts", empty: "Nothing is below 60% yet.", items: weakest.map(item => item.item) },
        { heading: "Results by question-bank topic", items: topics.map(item => item.item),
          empty: asked.length ? "No attempted quiz question is linked to a question-bank topic yet. Link them from each quiz's answer key." : "No practice quiz has been attempted yet." },
        ...(topics.length && unlinked ? [{ heading: "Not linked to a topic", items: [{ title: `${plural(unlinked, "attempted quiz question")} without a topic`,
          detail: "Link them to a question-bank topic from each quiz's answer key to include them above.", href: `/courses/${input.offering}`, source: "Practice quiz results" }] }] : []),
        { heading: "Practice quiz questions", empty: "No practice quiz has been attempted yet.",
          items: asked.slice(0, 40).map(item => ({ title: `${item.title} · question ${item.position}`, detail: `${item.correct} of ${item.attempted} correct (${item.share}%)${item.topic ? ` · Topic: ${item.topic}` : ""}`,
            href: `/courses/${input.offering}/quizzes/${item.quiz_id}`, source: "Practice quiz results" })) },
        { heading: "Course outcomes", empty: "No approved outcome has published results yet.",
          items: outcomes.map(item => ({ title: item.code, detail: `${item.attained} of ${item.assessed} attained (${item.percent}%) · level ${item.level}`, href: "/outcomes", source: "Course outcome attainment" })) },
        { heading: "Attendance by class", empty: "No attendance recorded yet.",
          items: classes.map(item => ({ title: when(item.start, timezone), detail: `${item.present} of ${item.recorded} present (${shown(attendanceShare(item.present, item.recorded))})`,
            href: `/timetable?session=${item.session}`, source: "Attendance records" })) },
      ],
    };
  },
});

// ---- AGFT-006 Academic intervention ----

function activity(low: boolean, missed: string[]) {
  if (low && missed.length) return "Open a support case so attendance and catch-up work are followed up together.";
  if (low) return "Talk with the student about attendance and check for approved leave first.";
  if (missed.length > 1) return `Hold a short catch-up meeting covering ${plural(missed.length, "missed assignment")}.`;
  return `Offer a dated catch-up plan for ${missed[0]}.`;
}
const activityKind = (low: boolean, missed: string[]) => low && missed.length ? "Open a support case for attendance and catch-up work"
  : low ? "Talk about attendance after checking approved leave" : missed.length > 1 ? "Hold a catch-up meeting for several missed assignments" : "Offer a dated catch-up plan for one missed assignment";

const academicIntervention = defineAgent({
  id: "AGFT-006", key: "academic-intervention", area: "faculty", version: 1, mode: "deterministic", roles: ["faculty"],
  label: "Academic intervention", purpose: "Finds students in your courses below the attendance minimum or with missing work, suggests support, and drafts a support case.",
  tools: [offeringTool,
    { name: "read_attendance_policy", domainService: "publishedPolicies", permission: "Published staff policies" },
    { name: "read_class_list", domainService: "classRoster", permission: "Teacher of the course" },
    { name: "list_missing_work", domainService: "missingWork", permission: "Courses you currently teach" },
    { name: "list_support_students", domainService: "supportStudents", permission: "Students in your own classes" }],
  maxToolCalls: 10,
  fields: [courseField(false),
    { name: "student", label: "Prepare a support case for", kind: "select", optionsFrom: "students", help: "Leave empty to only review your classes." },
    { name: "note", label: "Anything to add to the case", kind: "textarea", max: 1000 }],
  input: z.object({ offering: z.uuid().optional(), student: z.string().regex(/^[0-9a-f-]{36}:.{1,100}$/i).optional(), note: z.string().trim().max(1000).optional() }).strict(),
  async options(scope) {
    const [courses, students] = await Promise.all([courseOptions(scope), supportStudents(scope)]);
    return { offerings: courses, students: students.map(item => ({ value: `${item.department}:${item.id}`, label: `${item.name} · ${item.department_name}` })) };
  },
  async plan(context, input) {
    const { scope, timezone } = context;
    const list = await taught(context);
    const courses = input.offering ? list.filter(item => item.id === input.offering) : list.slice(0, 6);
    if (input.offering && !courses.length) throw new WorkflowError("Choose a course you currently teach.");
    const policy = (await context.call("read_attendance_policy", () => publishedPolicies(scope)))
      .filter(item => item.kind === "attendance" && item.attendance_threshold !== null).sort((a, b) => b.approved_at.getTime() - a.approved_at.getTime())[0];
    const missing = await context.call("list_missing_work", () => missingWork(scope, { offering: input.offering }));
    const flagged: { student: string; name: string; course: string; offering: string; rate: number | null; minimum: number | null; low: boolean; missed: string[] }[] = [];
    for (const offering of courses) {
      const roster = await context.call("read_class_list", () => classRoster(scope, offering.id), value => value?.members.length ?? 0);
      if (!roster) continue;
      const minimum = policy?.attendance_threshold ?? roster.target;
      for (const member of roster.members) {
        const rate = attendanceShare(member.present, member.recorded);
        const low = minimum !== null && isBelow(member.present, member.recorded, minimum);
        const missed = missing.filter(item => item.offering_id === offering.id && item.student_id === member.id).map(item => item.title);
        if (low || missed.length) flagged.push({ student: member.id, name: member.name, course: offering.label, offering: offering.id, rate, minimum, low, missed });
      }
    }
    const counts = new Map<string, number>();
    for (const item of flagged) counts.set(activityKind(item.low, item.missed), (counts.get(activityKind(item.low, item.missed)) ?? 0) + 1);
    let draft;
    if (input.student) {
      const department = input.student.slice(0, 36), student = input.student.slice(37);
      const allowed = (await context.call("list_support_students", () => supportStudents(scope))).find(item => item.id === student && item.department === department);
      if (!allowed) throw new WorkflowError("Choose a current student from your own classes.");
      const concerns = flagged.filter(item => item.student === student);
      const body = clip([
        ...concerns.map(item => `${item.course}: attendance ${item.rate === null ? "not recorded" : `${item.rate}%`}${item.minimum !== null ? ` (minimum ${item.minimum}%)` : ""}`
          + `${item.missed.length ? `; missing ${item.missed.join(", ")}` : ""}. Suggested: ${activity(item.low, item.missed)}`),
        ...(concerns.length ? [] : ["No attendance or missing-work concern is recorded in your courses right now."]),
        ...(input.note ? [`Teacher's note: ${input.note}`] : []),
        `Prepared ${day(new Date(), timezone)} from attendance and submission records.`,
      ].join("\n"), 4000);
      draft = { label: "Support case", target: `Opened as an academic support case for ${allowed.name} that you own. The department head can see it; the student does not`,
        fields: { student, department, title: `Academic support: ${allowed.name}`, body },
        fieldLabels: { student: "Student", department: "Department", title: "Case title", body: "What the case is about" },
        fixed: { student: allowed.name, department: "The student's department" } };
    }
    return {
      summary: `${plural(flagged.length, "student")} in ${plural(courses.length, "course")} may need support${policy ? ` (attendance minimum ${policy.attendance_threshold}% from ${policy.title})` : ""}.`,
      sections: [
        { heading: "Students who may need support", empty: "No student is below the attendance minimum or missing work.",
          items: flagged.slice(0, 40).map(item => ({ title: `${item.name} · ${item.course}`,
            detail: [item.rate === null ? "Attendance not recorded" : `Attendance ${item.rate}%${item.minimum !== null ? ` (minimum ${item.minimum}%)` : ""}`,
              item.missed.length ? `Missing: ${clip(item.missed.join(", "), 300)}` : "", `Suggested: ${activity(item.low, item.missed)}`].filter(Boolean).join(" · "),
            href: `/courses/${item.offering}`, source: "Class list, attendance and submissions" })) },
        { heading: "Support activities to plan", empty: "Nothing to plan.",
          items: [...counts].map(([text, count]) => ({ title: text, detail: plural(count, "student"), source: "Suggested from the records above" })) },
        ...(policy ? [] : [{ heading: "Attendance minimum", items: [{ title: "No approved attendance policy",
          detail: "Each course's planning target is used where one is set; otherwise attendance is not flagged.", href: "/policies", source: "Published policies" }] }]),
      ],
      draft,
    };
  },
  async commit(scope, draft) {
    const fields = z.object({ student: z.string().min(1).max(100), department: z.uuid(), title: z.string().trim().min(1).max(160), body: z.string().trim().min(1).max(4000) })
      .parse(draft.fields);
    const id = await openCase(scope, { kind: "support", ...fields });
    return { entity: id, href: "/cases?kind=support", message: "Support case opened. You own it; the department head can see it." };
  },
});

// ---- AGFT-007 Faculty scheduling ----

type Commitment = { key: string; title: string; detail: string; start: Date; end: Date; href: string; source: string };

const facultyScheduling = defineAgent({
  id: "AGFT-007", key: "faculty-scheduling", area: "faculty", version: 2, mode: "deterministic", roles: ["faculty"],
  label: "Faculty scheduling", purpose: "Puts your classes, invigilation and meetings for a week side by side, finds clashes and suggests free time. It can prepare one change for you to check: a class time or room request for the office, an invigilation swap or new time for the exam cell, or a new time for a meeting you organize. Requests change nothing until they are approved.",
  tools: [{ name: "list_week_classes", domainService: "timetable", permission: "Your own published classes" },
    { name: "list_exam_duties", domainService: "exams", permission: "Published exams you invigilate" },
    { name: "list_meetings", domainService: "meetings", permission: "Meetings you organize or attend" },
    { name: "list_changeable_classes", domainService: "changeableClasses", permission: "Your own scheduled classes in the next 21 days" },
    { name: "list_change_requests", domainService: "classChangeRequests", permission: "Class-change requests you sent" },
    { name: "list_duty_requests", domainService: "dutyChangeRequests", permission: "Invigilation requests you sent" },
    { name: "list_class_rooms", domainService: "classRoomOptions", permission: "Rooms approved as alternatives for your classes' rooms" },
    { name: "list_colleagues", domainService: "dutyColleagues", permission: "Current teachers you could swap a duty with" }],
  maxToolCalls: 8,
  fields: [{ name: "week", label: "Week", kind: "select", options: [{ value: "this", label: "This week" }, { value: "next", label: "Next week" }] },
    { name: "length", label: "Free time needed", kind: "select", options: [{ value: "30", label: "30 minutes" }, { value: "60", label: "1 hour" }, { value: "90", label: "90 minutes" }] },
    { name: "session", label: "Ask the office to move", kind: "select", optionsFrom: "classes", help: "Leave as Any to only review your week. Choose one class, duty or meeting at a time." },
    { name: "room", label: "New room for that class", kind: "select", optionsFrom: "rooms", help: "Rooms the college approved as alternatives. Leave as Any to keep the room." },
    { name: "duty", label: "Invigilation to change", kind: "select", optionsFrom: "duties" },
    { name: "swap", label: "Swap that duty with", kind: "select", optionsFrom: "colleagues", help: "Or give a new start and end to ask for another time." },
    { name: "meeting", label: "Meeting you organize to move", kind: "select", optionsFrom: "meetings" },
    { name: "start", label: "New start", kind: "datetime", help: "For the class, duty or meeting you chose." },
    { name: "end", label: "New end", kind: "datetime" },
    { name: "reason", label: "Reason the office will see", kind: "text", max: 500 }],
  input: z.object({ week: z.enum(["this", "next"]).default("this"), length: z.enum(["30", "60", "90"]).default("60"), session: z.uuid().optional(),
    room: z.uuid().optional(), duty: z.uuid().optional(), swap: z.string().min(1).max(100).optional(), meeting: z.uuid().optional(),
    start: z.iso.datetime({ local: true, precision: -1 }).optional(), end: z.iso.datetime({ local: true, precision: -1 }).optional(),
    reason: z.string().trim().max(500).optional() }).strict(),
  async options(scope) {
    const [classes, rooms, duties, colleagues, met] = await Promise.all([changeableClasses(scope), classRoomOptions(scope), exams(scope), dutyColleagues(scope), meetings(scope)]);
    const now = Date.now();
    return { classes: classes.map(item => ({ value: item.id, label: item.label })),
      rooms: [...new Map(rooms.map(item => [item.id, { value: item.id, label: item.label }])).values()],
      duties: duties.filter(item => item.invigilator_id === scope.account && item.state === "published" && item.start.getTime() > now)
        .map(item => ({ value: item.id, label: `${item.title} · ${item.course} · ${item.start.toISOString().slice(0, 10)}` })),
      colleagues: colleagues.map(item => ({ value: item.id, label: item.name })),
      meetings: met.filter(item => item.organizer_id === scope.account && new Date(item.starts_at).getTime() > now && !item.minutes)
        .map(item => ({ value: item.id, label: item.title })) };
  },
  async plan(context, input) {
    const { scope, timezone } = context;
    if ([input.session, input.duty, input.meeting].filter(Boolean).length > 1) throw new WorkflowError("Prepare one change at a time: a class, a duty or a meeting.");
    if (input.room && !input.session) throw new WorkflowError("Choose the class that should move to the new room.");
    if (input.swap && !input.duty) throw new WorkflowError("Choose the invigilation duty to swap.");
    if (!input.start !== !input.end || (input.start && input.end && input.end <= input.start)) throw new WorkflowError("Choose a start and a later end.");
    const today = isoDay(new Date(), timezone);
    const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
    const monday = addDays(today, -weekday + (input.week === "next" ? 7 : 0));
    const from = wallTime(monday, 0, timezone), to = wallTime(addDays(monday, 7), 0, timezone);
    const inWeek = (start: Date) => start >= from && start < to;
    const classes = await context.call("list_week_classes", () => timetable(scope, monday, 7));
    const ownDuties = (await context.call("list_exam_duties", () => exams(scope))).filter(item => item.invigilator_id === scope.account && item.state === "published");
    const duties = ownDuties.filter(item => inWeek(item.start));
    const allMeetings = await context.call("list_meetings", () => meetings(scope));
    const met = allMeetings.filter(item => inWeek(new Date(item.starts_at)));
    const meetingEnd = (item: { starts_at: Date; duration_minutes: number }) => new Date(new Date(item.starts_at).getTime() + item.duration_minutes * 60_000);
    const busy: Commitment[] = [
      ...classes.filter(item => item.state === "published" || item.state === "conducted").map(item => ({ key: item.id, title: `Class: ${item.course} · ${item.section}`, detail: item.room,
        start: item.start, end: item.finish, href: `/timetable?session=${item.id}`, source: "Your published timetable" })),
      ...duties.map(item => ({ key: item.id, title: `Invigilation: ${item.title}`, detail: `${item.course} · ${item.room}`, start: item.start, end: item.finish, href: "/exams", source: "Published exam schedule" })),
      ...met.map(item => ({ key: item.id, title: `Meeting: ${item.title}`, detail: `${item.duration_minutes} minutes`, start: new Date(item.starts_at),
        end: meetingEnd(item), href: "/meetings", source: "Your meetings" })),
    ].sort((a, b) => a.start.getTime() - b.start.getTime());
    const clashes: AgentItem[] = [];
    for (const [index, item] of busy.entries()) for (const other of busy.slice(index + 1)) {
      if (other.start < item.end && item.start < other.end) clashes.push({ title: `${item.title} and ${other.title}`,
        detail: `Overlap from ${when(other.start > item.start ? other.start : item.start, timezone)}. Ask whoever owns the later booking to move it.`, href: item.href, source: `${item.source}; ${other.source}` });
    }
    const need = Number(input.length) * 60_000, free: AgentItem[] = [];
    for (let offset = 0; offset < 5; offset += 1) {
      const date = addDays(monday, offset);
      let cursor = wallTime(date, 9 * 60, timezone);
      const close = wallTime(date, 17 * 60, timezone);
      const blocks = [...busy.filter(item => item.end > cursor && item.start < close), { start: close, end: close }];
      for (const block of blocks) {
        const start = new Date(Math.max(cursor.getTime(), Date.now()));
        const end = block.start < close ? block.start : close;
        if (end.getTime() - start.getTime() >= need) free.push({ title: `${day(start, timezone)}, ${clock(start, timezone)} to ${clock(end, timezone)}`,
          detail: "No class, invigilation or meeting recorded", source: "Your timetable, exam duties and meetings" });
        if (block.end > cursor) cursor = block.end;
      }
    }
    const changeable = await context.call("list_changeable_classes", () => changeableClasses(scope));
    const requests = await context.call("list_change_requests", () => classChangeRequests(scope));
    const dutyRequests = await context.call("list_duty_requests", () => dutyChangeRequests(scope));
    // The proposed time as an instant, and what else in this week's records it overlaps (other than the thing being moved).
    const minutes = (value: string) => Number(value.slice(11, 13)) * 60 + Number(value.slice(14, 16));
    const proposed = input.start && input.end ? { start: wallTime(input.start.slice(0, 10), minutes(input.start), timezone),
      end: wallTime(input.end.slice(0, 10), minutes(input.end), timezone) } : null;
    const overlapNote = (key: string) => {
      const overlaps = proposed ? busy.filter(item => item.key !== key && item.start < proposed.end && proposed.start < item.end) : [];
      return overlaps.length ? ` The new time overlaps ${overlaps.map(item => item.title).join(", ")} in this week's records.` : "";
    };
    let draft: AgentDraft | undefined, note = "";
    if (input.session) {
      const chosen = changeable.find(item => item.id === input.session);
      if (!chosen) throw new WorkflowError("Choose one of your own scheduled classes in the next 21 days.");
      const room = input.room ? (await context.call("list_class_rooms", () => classRoomOptions(scope))).find(item => item.session === chosen.id && item.id === input.room) : undefined;
      if (input.room && !room) throw new WorkflowError("Choose a room the college has approved as an alternative for this class's room.");
      if (!proposed && !room) note = " Add a new start and end, a new room or both to prepare a change request.";
      else if (input.start && input.start.slice(0, 10) !== input.end!.slice(0, 10)) throw new WorkflowError("Choose a start and a later end on the same day.");
      else {
        note = overlapNote(chosen.id);
        draft = { label: "Class-change request", target: "Sent to the office. The office approves or declines it; your class changes only after approval",
          fields: { class: chosen.label, start: input.start ?? "", end: input.end ?? "", room: room?.label ?? "Keep the current room", reason: input.reason || "" },
          fieldLabels: { class: "Class", start: "New start", end: "New end", room: "New room", reason: "Reason the office will see" },
          fixed: { class: chosen.label, room: room?.label ?? "Keep the current room" }, hidden: { kind: "class", session: chosen.id, ...(room ? { room: room.id } : {}) } };
      }
    } else if (input.duty) {
      const duty = ownDuties.find(item => item.id === input.duty && item.start.getTime() > Date.now());
      if (!duty) throw new WorkflowError("Choose one of your own upcoming invigilation duties.");
      const label = `${duty.title} · ${duty.course} · ${when(duty.start, timezone)}`;
      if (input.swap && proposed) throw new WorkflowError("Choose either a teacher to swap with or a new time.");
      const colleague = input.swap ? (await context.call("list_colleagues", () => dutyColleagues(scope))).find(item => item.id === input.swap) : undefined;
      if (input.swap && !colleague) throw new WorkflowError("Choose another current teacher to swap with.");
      if (!colleague && !proposed) note = " Choose a teacher to swap with or a new start and end to prepare an invigilation request.";
      else {
        note = colleague ? "" : overlapNote(duty.id);
        const change = colleague ? `Swap with ${colleague.name}` : "Move the sitting to a new time";
        draft = { label: "Invigilation request", target: "Sent to the exam cell. It approves or declines it; your duty changes only after approval",
          fields: colleague ? { duty: label, change, reason: input.reason || "" } : { duty: label, change, start: input.start!, end: input.end!, reason: input.reason || "" },
          fieldLabels: { duty: "Invigilation", change: "Change", start: "New start", end: "New end", reason: "Reason the exam cell will see" },
          fixed: { duty: label, change }, hidden: { kind: "duty", sitting: duty.id, ...(colleague ? { swap: colleague.id } : {}) } };
      }
    } else if (input.meeting) {
      const meeting = allMeetings.find(item => item.id === input.meeting && item.organizer_id === scope.account && new Date(item.starts_at).getTime() > Date.now() && !item.minutes);
      if (!meeting) throw new WorkflowError("Choose an upcoming meeting you organize.");
      if (!proposed) note = " Add a new start and end to move the meeting.";
      else {
        note = overlapNote(meeting.id);
        const others = meeting.participants.filter(person => person.id !== scope.account).length;
        draft = { label: "Meeting time", target: `Your meeting moves as soon as you confirm; ${plural(others, "participant")} ${others === 1 ? "is" : "are"} told in their inbox`,
          fields: { meeting: meeting.title, start: input.start!, end: input.end! }, fieldLabels: { meeting: "Meeting", start: "New start", end: "New end" },
          fixed: { meeting: meeting.title }, hidden: { kind: "meeting", meeting: meeting.id, was: new Date(meeting.starts_at).toISOString() } };
      }
    }
    const pendingWord = { pending: "waiting", approved: "approved", rejected: "not approved" } as const;
    return {
      summary: `${plural(busy.length, "commitment")} in the week of ${day(from, timezone)}, ${plural(clashes.length, "clash", "clashes")} and ${plural(free.length, "free slot")} of at least ${input.length} minutes on weekdays between 9 AM and 5 PM.${draft ? ` A ${draft.label.toLowerCase()} is ready for you to check.` : ""}${note}`,
      sections: [
        { heading: "Your commitments", empty: "Nothing recorded for this week.",
          items: busy.slice(0, 40).map(item => ({ title: item.title, detail: `${when(item.start, timezone)} to ${clock(item.end, timezone)} · ${item.detail}`, href: item.href, source: item.source })) },
        { heading: "Clashes", empty: "No overlapping commitments.", items: clashes.slice(0, 40) },
        { heading: "Free time you could offer", empty: "No free slot of that length on weekdays between 9 AM and 5 PM.", items: free.slice(0, 25) },
        { heading: "Your class-change requests", empty: "You have no class-change requests waiting or decided in the last 30 days.",
          items: requests.slice(0, 20).map(item => ({ title: `${item.course} · ${item.section}`, href: "/timetable#class-changes", source: "Class-change requests",
            detail: `${when(item.current_start, timezone)} to ${[item.requested_start && `${twelveHourText(item.requested_start.replace("T", " "))}–${twelveHourText(item.requested_end!.slice(11))}`, item.requested_room && `room ${item.requested_room}`].filter(Boolean).join(", ")} · ${{ pending: "waiting for the office", approved: "approved and changed", rejected: `not approved${item.decision_reason ? `: ${clip(item.decision_reason, 160)}` : ""}` }[item.state]}` })) },
        { heading: "Your invigilation requests", empty: "You have no invigilation requests waiting or decided in the last 30 days.",
          items: dutyRequests.filter(item => item.requested_by === scope.account).slice(0, 20).map(item => ({ title: item.title, href: "/timetable#duty-changes", source: "Invigilation requests",
            detail: `${item.kind === "swap" ? `Swap with ${item.swap_with}` : `Move to ${twelveHourText(item.requested_start?.replace("T", " ") ?? "")}`} · ${pendingWord[item.state]}${item.decision_reason ? `: ${clip(item.decision_reason, 160)}` : ""}` })) },
        { heading: "How to make a change", items: [
          { title: "Class times and rooms", detail: "Choose a class, a new start and end, an approved room or both, and a reason above to prepare a request. The office decides; your class stays as it is until then.", href: "/timetable#class-changes", source: "Timetable workflow" },
          { title: "Invigilation", detail: "Choose a duty and either a teacher to swap with or a new time to prepare a request. The exam cell decides; your duty stays as it is until then.", href: "/timetable#duty-changes", source: "Exam workflow" },
          { title: "Meetings", detail: "Choose a meeting you organize and a new start and end to move it; participants are told in their inbox. Ask the organizer to move anyone else's meeting.", href: "/meetings", source: "Meetings" }] },
      ],
      draft,
    };
  },
  async commit(scope, draft) {
    const optional = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;
    const kind = draft.hidden?.kind ?? "class";
    if (kind === "meeting") {
      const fields = z.object({ start: z.string(), end: z.string() }).parse(draft.fields);
      const id = await moveMeeting(scope, { meeting: draft.hidden?.meeting, start: fields.start, end: fields.end, was: draft.hidden?.was });
      return { entity: id, href: "/meetings", message: "Meeting moved. Participants are told in their inbox." };
    }
    const fields = z.object({ start: z.string().optional(), end: z.string().optional(), reason: z.string().trim().min(1, "Give a reason the office will see.").max(500) })
      .parse(draft.fields);
    if (kind === "duty") {
      const id = await requestDutyChange(scope, { sitting: draft.hidden?.sitting, swap: draft.hidden?.swap, start: draft.hidden?.swap ? undefined : optional(fields.start),
        end: draft.hidden?.swap ? undefined : optional(fields.end), reason: fields.reason });
      return { entity: id, href: "/timetable#duty-changes", message: "Invigilation request sent to the exam cell. Your duty stays as it is until it is approved." };
    }
    const id = await requestClassChange(scope, { session: draft.hidden?.session, room: draft.hidden?.room, start: optional(fields.start), end: optional(fields.end), reason: fields.reason });
    return { entity: id, href: "/timetable#class-changes", message: "Class-change request sent to the office. Your class stays where it is until the office approves it." };
  },
});

// ---- AGFT-008 Student mentorship ----

const studentMentorship = defineAgent({
  id: "AGFT-008", key: "student-mentorship", area: "faculty", version: 1, mode: "deterministic", roles: ["faculty"],
  label: "Student mentorship", purpose: "Shows which mentees are due a follow-up and drafts one for you to check and save.",
  tools: [{ name: "list_mentees", domainService: "mentorships", permission: "Your current mentees" }],
  maxToolCalls: 1,
  fields: [{ name: "mentee", label: "Draft a follow-up for", kind: "select", optionsFrom: "mentees", help: "Leave empty to only review your mentees." },
    { name: "note", label: "What you discussed or agreed", kind: "textarea", max: 1000 }],
  input: z.object({ mentee: z.uuid().optional(), note: z.string().trim().max(1000).optional() }).strict(),
  async options(scope) { return { mentees: (await mentorships(scope)).map(item => ({ value: item.id, label: item.student })) }; },
  async plan(context, input) {
    const { timezone } = context;
    const mentees = await context.call("list_mentees", () => mentorships(context.scope));
    const now = Date.now();
    const status = mentees.map(item => {
      const last = item.records[0]?.created_at ?? null;
      const open = item.records.filter(record => record.kind === "goal" && !record.agreed_at);
      const flags = [
        !last ? "No record yet" : now - last.getTime() > 30 * DAY ? `No record for ${Math.floor((now - last.getTime()) / DAY)} days` : "",
        ...open.filter(record => now - record.created_at.getTime() > 14 * DAY).map(record => `Goal not agreed after two weeks: ${clip(record.body, 80)}`),
      ].filter(Boolean);
      return { item, last, open, flags };
    });
    const chosen = input.mentee ? status.find(entry => entry.item.id === input.mentee) : undefined;
    if (input.mentee && !chosen) throw new WorkflowError("Choose one of your current mentees.");
    const body = input.note || (chosen?.open[0] ? `Follow-up on the goal "${clip(chosen.open[0].body, 200)}": [add progress and the next step].`
      : "Check-in: [add what you discussed and the agreed next step].");
    return {
      summary: `${plural(status.filter(entry => entry.flags.length).length, "mentee")} of ${mentees.length} due a follow-up.`,
      sections: [
        { heading: "Due a follow-up", empty: "Every mentee has a recent record.",
          items: status.filter(entry => entry.flags.length).slice(0, 40).map(entry => ({ title: entry.item.student, detail: entry.flags.join(" · "), href: "/mentoring", source: "Your mentoring records" })) },
        { heading: "All mentees", empty: "You have no current mentees.",
          items: status.slice(0, 40).map(entry => ({ title: entry.item.student,
            detail: `Last record ${entry.last ? day(entry.last, timezone) : "none"} · ${plural(entry.open.length, "goal")} not yet agreed · ${plural(entry.item.records.filter(record => record.kind === "followup").length, "follow-up")}`,
            href: "/mentoring", source: "Your mentoring records" })) },
        ...(chosen ? [{ heading: `Recent records with ${chosen.item.student}`, empty: "No records yet.",
          items: chosen.item.records.slice(0, 10).map(record => ({ title: `${record.kind === "goal" ? "Goal" : "Follow-up"} · ${day(record.created_at, timezone)}`,
            detail: `${clip(record.body, 300)}${record.kind === "goal" ? record.agreed_at ? " · Agreed" : " · Not yet agreed" : ""}`, href: "/mentoring", source: "Your mentoring records" })) }] : []),
      ],
      draft: chosen ? { label: "Mentoring follow-up", target: `Saved as a follow-up in your mentoring records with ${chosen.item.student}. The student can read it there`,
        fields: { mentorship: chosen.item.id, body }, fieldLabels: { mentorship: "Mentee", body: "Follow-up" }, fixed: { mentorship: chosen.item.student } } : undefined,
    };
  },
  async commit(scope, draft) {
    const assignment = z.uuid().parse(draft.fields.mentorship);
    const body = z.string().trim().min(1, "Write the follow-up.").max(1000).parse(draft.fields.body);
    if (body.includes("[add")) throw new WorkflowError("Replace the bracketed part with what you discussed.");
    const id = await addMentoringRecord(scope, { assignment, kind: "followup", body });
    return { entity: id, href: "/mentoring", message: "Follow-up saved to your mentoring records." };
  },
});

// ---- AGFT-009 Project supervision ----

const projectSupervision = defineAgent({
  id: "AGFT-009", key: "project-supervision", area: "faculty", version: 1, mode: "deterministic", roles: ["faculty"],
  label: "Project supervision", purpose: "Reviews milestones for the course project teams and research projects you supervise: evidence to review, overdue and coming up.",
  tools: [offeringTool,
    { name: "list_project_teams", domainService: "projectTeams", permission: "Teacher of the course" },
    { name: "list_research_projects", domainService: "researchProjects", permission: "Research projects you lead" },
    { name: "list_research_teams", domainService: "researchTeams", permission: "Teams on research projects you lead" }],
  maxToolCalls: 10,
  fields: [courseField(false)],
  input: z.object({ offering: z.uuid().optional() }).strict(),
  async options(scope) { return { offerings: await courseOptions(scope) }; },
  async plan(context, input) {
    const { scope, timezone } = context;
    const list = await taught(context);
    const courses = input.offering ? list.filter(item => item.id === input.offering) : list.slice(0, 7);
    if (input.offering && !courses.length) throw new WorkflowError("Choose a course you currently teach.");
    const now = Date.now(), soon = now + 14 * DAY;
    const review: AgentItem[] = [], overdue: AgentItem[] = [], upcoming: AgentItem[] = [];
    for (const offering of courses) {
      const { teams, milestones } = await context.call("list_project_teams", () => projectTeams(scope, offering.id), value => value.teams.length);
      for (const team of teams) for (const milestone of milestones) {
        const latest = team.evidence.find(item => item.milestone_id === milestone.id);
        const href = `/courses/${offering.id}`, source = "Course project teams", title = `${team.name} · ${milestone.title}`;
        if (latest?.review === "pending") review.push({ title, detail: `${offering.course} · Submitted ${when(latest.submitted_at, timezone)} · ${clip(latest.body, 160)}`, href, source });
        if (latest?.review === "accepted") continue;
        const state = latest?.review === "changes_requested" ? "Changes requested" : latest ? "Waiting for your review" : "No evidence yet";
        const due = new Date(milestone.due_at).getTime();
        const item = { title, detail: `${offering.course} · Due ${when(milestone.due_at, timezone)} · ${state}`, href, source };
        if (due < now) overdue.push(item); else if (due <= soon) upcoming.push(item);
      }
    }
    const projects = (await context.call("list_research_projects", () => researchProjects(scope))).filter(item => item.lead_id === scope.account);
    const teams = projects.length ? await context.call("list_research_teams", () => researchTeams(scope, 1, projects.map(item => item.id))) : [];
    const today = isoDay(new Date(), timezone), horizon = addDays(today, 14);
    for (const project of projects) for (const milestone of project.milestones.filter(item => !item.done_at)) {
      const item = { title: `${project.title} · ${milestone.title}`, detail: `Research project · Due ${day(`${milestone.due_on}T12:00:00Z`, timezone)}`, href: "/growth", source: "Research projects you lead" };
      if (milestone.due_on < today) overdue.push(item); else if (milestone.due_on <= horizon) upcoming.push(item);
    }
    return {
      summary: `${plural(review.length, "piece")} of evidence to review, ${plural(overdue.length, "overdue milestone")} and ${plural(upcoming.length, "milestone")} due in the next two weeks.`,
      sections: [
        { heading: "Evidence waiting for your review", empty: "No evidence is waiting.", items: review.slice(0, 40) },
        { heading: "Overdue milestones", empty: "Nothing is overdue.", items: overdue.slice(0, 40) },
        { heading: "Due in the next two weeks", empty: "Nothing is due in the next two weeks.", items: upcoming.slice(0, 40) },
        { heading: "Research projects you lead", empty: "You lead no research projects.",
          items: projects.slice(0, 40).map(project => {
            const team = teams.find(item => item.project_id === project.id);
            const done = project.milestones.filter(item => item.done_at).length;
            return { title: project.title, detail: `${project.state} · ${done} of ${plural(project.milestones.length, "milestone")} done${team ? ` · team of ${team.size}` : ""}`, href: "/growth", source: "Research projects you lead" };
          }) },
      ],
    };
  },
});

// ---- AGFT-010 Faculty research ----

const facultyResearch = defineAgent({
  id: "AGFT-010", key: "faculty-research", area: "faculty", version: 2, mode: "model", roles: ["faculty"],
  label: "Faculty research", purpose: "Gathers the research projects you can read, with their summaries and milestone evidence, for a written synthesis.",
  tools: [{ name: "list_research_projects", domainService: "researchProjects", permission: "Your projects and approved projects in departments you teach in" },
    { name: "list_research_teams", domainService: "researchTeams", permission: "Teams on research projects you lead" },
    { name: "list_research_openings", domainService: "facultyOpenings", permission: "Current openings in departments you teach in" }],
  maxToolCalls: 3,
  fields: [{ name: "project", label: "Project", kind: "select", optionsFrom: "projects", help: "Leave empty to use every project you can read." },
    { name: "question", label: "What should the synthesis answer", kind: "textarea", max: 500 }],
  input: z.object({ project: z.uuid().optional(), question: z.string().trim().max(500).optional() }).strict(),
  async options(scope) { return { projects: (await researchProjects(scope)).map(item => ({ value: item.id, label: `${item.title} · ${item.department}` })) }; },
  async plan(context, input) {
    const all = await context.call("list_research_projects", () => researchProjects(context.scope));
    const projects = input.project ? all.filter(item => item.id === input.project) : all.slice(0, 10);
    if (input.project && !projects.length) throw new WorkflowError("Choose a research project you can read.");
    const own = projects.filter(item => item.lead_id === context.scope.account);
    const teams = own.length ? await context.call("list_research_teams", () => researchTeams(context.scope, 1, own.map(item => item.id))) : [];
    const openings = await context.call("list_research_openings", () => facultyOpenings(context.scope));
    const evidence = projects.flatMap(project => project.milestones.filter(item => item.evidence).map(item => ({ project, item })));
    const references = projects.flatMap(project => project.references.map(item => ({ project, item })));
    const materials: ModelMaterial[] = [
      ...projects.map(item => ({ id: `project-${item.id}`, title: item.title, text: item.summary })),
      ...evidence.map(({ project, item }) => ({ id: `milestone-${item.id}`, title: `${project.title}: ${item.title}`, text: item.evidence! })),
      ...references.slice(0, 40).map(({ project, item }) => ({ id: `reference-${item.id}`, title: `${project.title}: reference`, text: item.citation })),
    ];
    const generated = await context.generate({ maxWords: 350, materials,
      instruction: `Write a short synthesis of the supplied research project summaries, milestone evidence and recorded references${input.question ? `, answering: ${input.question}` : ""}. Say where the sources agree, where they differ and what is not yet shown. Use only the supplied sources.` });
    return {
      summary: `${plural(projects.length, "research project")}, ${plural(evidence.length, "piece")} of recorded evidence, ${plural(references.length, "reference")} and ${plural(openings.length, "current research opening")} you can read.`,
      sections: [
        { heading: "Research projects", empty: "No research project is visible to you.",
          items: projects.map(item => {
            const team = teams.find(row => row.project_id === item.id);
            return { title: item.title, detail: `${item.department} · ${item.state}${item.lead_id === context.scope.account ? " · You lead it" : ""}${team ? ` · team of ${team.size}` : ""} · ${clip(item.summary, 300)}`,
              href: "/growth", source: "Departmental research projects" };
          }) },
        { heading: "Milestone evidence", empty: "No milestone evidence is recorded yet.",
          items: evidence.slice(0, 40).map(({ project, item }) => ({ title: `${project.title} · ${item.title}`, detail: clip(item.evidence!, 400), href: "/growth", source: "Research milestone evidence" })) },
        { heading: "Reference list", empty: "No reference is recorded for these projects yet. The project lead adds them on Development and research.",
          items: references.slice(0, 40).map(({ project, item }) => ({ title: clip(item.citation, 300), detail: `${project.title}${item.link ? ` · ${clip(item.link, 200)}` : ""}`,
            href: "/growth", source: "Reference list kept by the project lead" })) },
        { heading: "Research openings in your departments", empty: "No research opening is open in the departments you teach in.",
          items: openings.slice(0, 20).map(item => ({ title: item.title, detail: `${item.department} · Lead ${item.lead} · Closes ${item.deadline} · ${clip(item.summary, 300)}`,
            href: "/growth", source: "Research opening published by the department head" })) },
      ],
      generated: generated ?? undefined,
      needsModel: generated ? undefined : "A written synthesis needs an approved AI model. Here are the project summaries, evidence and references it would use.",
    };
  },
});

// ---- AGFT-011 Faculty reporting ----

const facultyReporting = defineAgent({
  id: "AGFT-011", key: "faculty-reporting", area: "faculty", version: 1, mode: "deterministic", roles: ["faculty"],
  label: "Faculty reporting", purpose: "Prepares a course report for each course you teach: enrolment, assignments, submissions, evaluation and attendance.",
  tools: [offeringTool,
    { name: "list_assignment_progress", domainService: "assignmentProgress", permission: "Courses you currently teach" },
    { name: "read_evaluation_totals", domainService: "evaluationTotals", permission: "Courses you currently teach" },
    { name: "read_class_list", domainService: "classRoster", permission: "Teacher of the course" }],
  maxToolCalls: 9,
  fields: [courseField(false)],
  input: z.object({ offering: z.uuid().optional() }).strict(),
  async options(scope) { return { offerings: await courseOptions(scope) }; },
  async plan(context, input) {
    const { scope } = context;
    const list = await taught(context);
    const courses = input.offering ? list.filter(item => item.id === input.offering) : list.slice(0, 6);
    if (input.offering && !courses.length) throw new WorkflowError("Choose a course you currently teach.");
    const progress = await context.call("list_assignment_progress", () => assignmentProgress(scope, { view: "all", limit: 200 }), value => value.rows.length);
    const totals = await context.call("read_evaluation_totals", () => evaluationTotals(scope), value => value.byOffering.size);
    const reports = [];
    for (const offering of courses) {
      const roster = await context.call("read_class_list", () => classRoster(scope, offering.id), value => value?.members.length ?? 0);
      const rows = progress.rows.filter(item => item.offering_id === offering.id);
      const evaluation = totals.byOffering.get(offering.id);
      const present = roster?.members.reduce((sum, item) => sum + item.present, 0) ?? 0, recorded = roster?.members.reduce((sum, item) => sum + item.recorded, 0) ?? 0;
      const href = `/courses/${offering.id}`;
      reports.push({ heading: offering.label, items: [
        { title: `${plural(roster?.members.length ?? 0, "student")} enrolled`, detail: "Current class list", href, source: "Class list" },
        { title: `${rows.filter(item => item.published_at).length} of ${plural(rows.length, "assignment")} published`, detail: `${rows.reduce((sum, item) => sum + item.submitted, 0)} submissions received`,
          href, source: "Assignment progress" },
        { title: `${evaluation?.published ?? 0} results published`, detail: `${evaluation?.pending ?? 0} awaiting evaluation · ${evaluation?.awaiting ?? 0} drafts awaiting publication`,
          href: `/grading?offering=${offering.id}`, source: "Evaluation records" },
        { title: `Attendance: ${shown(attendanceShare(present, recorded))}`, detail: `${present} present of ${recorded} marks recorded across ${plural(roster?.activity.conducted ?? 0, "class", "classes")}`,
          href, source: "Attendance records" },
        { title: `${plural(roster?.activity.unrecorded ?? 0, "class", "classes")} without attendance`, detail: `${roster?.activity.upcoming ?? 0} upcoming`, href: "/timetable", source: "Your published timetable" },
      ] });
    }
    return {
      summary: `Course report for ${plural(courses.length, "course")} you teach.${list.length > courses.length && !input.offering ? ` Showing the first ${courses.length}; choose a course for the others.` : ""}`,
      sections: [...reports, { heading: "How these are counted", items: [
        { title: "Submissions", detail: "Every submission received, including from students who have since left the course.", source: "Assignment progress" },
        { title: "Attendance", detail: "Present marks over all marks recorded for current students, on each class's latest attendance record.", source: "Attendance records" },
      ] }],
    };
  },
});

// ---- AGFT-012 Faculty communication ----

const purposes = { general: "A general message", deadlines: "Upcoming deadlines", classes: "Classes in the next seven days" } as const;

const facultyCommunication = defineAgent({
  id: "AGFT-012", key: "faculty-communication", area: "faculty", version: 1, mode: "deterministic", roles: ["faculty"],
  label: "Faculty communication", purpose: "Drafts a notice for a course you teach from your message or its deadlines and classes. It is saved unpublished for you to publish.",
  tools: [{ name: "list_notice_audiences", domainService: "noticeTargets", permission: "Courses you currently teach" },
    { name: "list_recent_notices", domainService: "notices", permission: "Notices you can read and your own drafts" },
    { name: "list_course_assignments", domainService: "assignments", permission: "Teacher of the course" },
    { name: "list_upcoming_classes", domainService: "timetable", permission: "Your own published classes" }],
  maxToolCalls: 3,
  fields: [{ name: "audience", label: "Course", kind: "select", optionsFrom: "audiences", required: true },
    { name: "purpose", label: "What is it about", kind: "select", options: Object.entries(purposes).map(([value, label]) => ({ value, label })) },
    { name: "title", label: "Title", kind: "text", max: 160 },
    { name: "message", label: "Message", kind: "textarea", max: 4000, help: "Needed for a general message; added to the others." }],
  input: z.object({ audience: z.uuid(), purpose: z.enum(["general", "deadlines", "classes"]).default("general"), title: z.string().trim().max(160).optional(),
    message: z.string().trim().max(4000).optional() }).strict(),
  async options(scope) { return { audiences: (await noticeTargets(scope)).map(item => ({ value: item.id, label: item.name })) }; },
  async plan(context, input) {
    const { scope, timezone } = context;
    const target = (await context.call("list_notice_audiences", () => noticeTargets(scope))).find(item => item.id === input.audience);
    if (!target) throw new WorkflowError("Choose a course you currently teach.");
    const recent = (await context.call("list_recent_notices", () => notices(scope, "all", 30))).filter(item => target.name.startsWith(`${item.audience} · `));
    let used: AgentItem[] = [], lines: string[] = [];
    if (input.purpose === "deadlines") {
      const due = (await context.call("list_course_assignments", () => assignments(scope, undefined, input.audience)))
        .filter(item => item.published_at && item.deadline.getTime() > Date.now()).slice(0, 15);
      used = due.map(item => ({ title: item.title, detail: `Due ${when(item.deadline, timezone)}`, href: `/assignments/${item.id}`, source: "Published assignments" }));
      lines = due.length ? ["Upcoming deadlines:", ...due.map(item => `- ${item.title}: due ${when(item.deadline, timezone)}`)] : [];
    } else if (input.purpose === "classes") {
      const classes = (await context.call("list_upcoming_classes", () => timetable(scope, isoDay(new Date(), timezone), 7)))
        .filter(item => item.offering_id === input.audience && item.start.getTime() > Date.now()).slice(0, 15);
      used = classes.map(item => ({ title: when(item.start, timezone), detail: item.state === "cancelled" ? `Cancelled${item.change_reason ? `: ${item.change_reason}` : ""}` : item.room,
        href: `/timetable?session=${item.id}`, source: "Your published timetable" }));
      lines = classes.length ? ["Classes in the next seven days:", ...classes.map(item => `- ${when(item.start, timezone)}: ${item.state === "cancelled" ? "cancelled" : item.room}`)] : [];
    }
    const body = [...(input.message ? [input.message] : []), ...lines.length ? [lines.join("\n")] : []].join("\n\n").trim();
    const title = input.title || (input.purpose === "general" ? clip(input.message ?? "", 80) : purposes[input.purpose]);
    return {
      summary: body ? `A notice for ${target.name} is ready for you to check. It is saved unpublished; publishing stays with you.`
        : input.purpose === "general" ? "Write a message to prepare a notice." : `No records to announce for ${target.name}. Add a message instead.`,
      sections: [
        { heading: "Who will see it", items: [{ title: target.name, detail: "Students and teachers of this course, once you publish it.", source: "Courses you currently teach" }] },
        ...(input.purpose === "general" ? [] : [{ heading: "Records used", empty: "Nothing found.", items: used }]),
        { heading: "Recent notices for this course", empty: "No notices for this course yet.",
          items: recent.slice(0, 10).map(item => ({ title: item.title, detail: `${item.published_at ? `Published ${day(item.published_at, timezone)}` : "Unpublished draft"} · ${clip(item.body, 160)}`,
            href: item.published_at ? "/notices" : "/notices?filter=draft", source: "Notices" })) },
      ],
      draft: body ? { label: "Notice", target: `Saved as an unpublished notice for ${target.name}. It reaches students only when you publish it from Notices`,
        fields: { audience: input.audience, title, body }, fieldLabels: { audience: "Course", title: "Title", body: "Notice" }, fixed: { audience: target.name } } : undefined,
    };
  },
  async commit(scope, draft) {
    const audience = z.uuid().parse(draft.fields.audience);
    const title = z.string().trim().min(1, "Enter a title.").max(160).parse(draft.fields.title);
    const body = z.string().trim().min(1, "Enter the notice.").max(8000).parse(draft.fields.body);
    const id = await draftNotice(scope, title, body, audience);
    return { entity: id, href: "/notices?filter=draft", message: "Notice saved unpublished. Publish it from Notices when ready." };
  },
});

export const facultyAgents: CatalogAgent[] = [teachingPreparation, assessmentCreation, rubricAssistant, feedbackDrafting, classroomUnderstanding,
  academicIntervention, facultyScheduling, studentMentorship, projectSupervision, facultyResearch, facultyReporting, facultyCommunication];
