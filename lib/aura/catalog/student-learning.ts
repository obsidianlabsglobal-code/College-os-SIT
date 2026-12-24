import { wallTime } from "../../time-format";
import { z } from "zod";
import { attendanceSummary } from "../../academic-day";
import { attendancePercentage } from "../../attendance-math";
import { assignments, files, offerings, pendingStudentAssignments, studentAssignmentSummaries, submissions, WorkflowError } from "../../assignments";
import { eligibility, myApplications, saveApplication, trackListing } from "../../careers";
import { courseCatalog, seatsText } from "../../catalog";
import { coursePlan, courseResources, resourceFile } from "../../course-delivery";
import { exams } from "../../exams";
import { changeLearning, myLearning } from "../../learning";
import { kinds, opportunities } from "../../opportunities";
import { myOutcomeEvidence } from "../../outcomes";
import { courseQuizzes, myTopicPractice } from "../../quizzes";
import { rubric } from "../../rubrics";
import { portfolioCandidates, readProfile } from "../../student-life";
import type { Scope } from "../../scope";
import { clip, day, isoDay, plural, when } from "./format";
import { defineAgent, type AgentItem, type CatalogAgent, type ModelMaterial } from "./types";
import { viewerLocale } from "../../locale-format";

// AGST-002..008 student learning and career agents. Every read goes through the student's own access-checked readers;
// the two saves (a study session, a draft application) go through the existing services after the owner confirms.

const stop = new Set(["the", "and", "for", "with", "from", "into", "about", "that", "this", "your", "you", "are", "was", "want", "wants", "like",
  "become", "more", "some", "what", "how", "why", "when", "who", "get", "good", "have", "will", "can", "also", "which", "our", "their", "its",
  "not", "but", "all", "any", "per", "via", "use", "using", "explain", "please", "help", "need", "learn", "understand", "work", "make", "does"]);
/** Plain keywords of a typed goal or question: lower case, three letters or more, common words removed. */
export function keywords(text: string) {
  return [...new Set(text.toLowerCase().split(/[^a-z0-9+#]+/).filter(word => word.length >= 3 && !stop.has(word)))].slice(0, 20);
}
/** Keywords found in the text; a long keyword also matches on its first five letters (programming, program). */
export function matches(keys: string[], text: string) {
  const hay = text.toLowerCase();
  return keys.filter(key => hay.includes(key) || (key.length > 5 && hay.includes(key.slice(0, 5))));
}
const matchNote = (hits: string[]) => hits.length ? ` · Matches: ${hits.join(", ")}` : "";
// Calendar dates (YYYY-MM-DD) carry no time of day, so they are shown as written.
const dateOnly = (iso: string) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
const addDays = (iso: string, days: number) => isoDay(new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86_400_000), "UTC");
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
const daysLeft = (count: number) => count <= 0 ? "closes today" : `${plural(count, "day")} left`;
const optionalText = (max: number) => z.string().trim().max(max).optional();
const kindLabel = (kind: string) => kind.charAt(0).toUpperCase() + kind.slice(1);

// ---- AGST-002 Learning assistant ----

const learningAssistant = defineAgent({
  id: "AGST-002", key: "learning-assistant", area: "student", version: 1, mode: "model", roles: ["student"],
  label: "Learning assistant", purpose: "Finds the materials your teachers published for a topic and explains it using only those materials.",
  tools: [
    { name: "list_my_courses", domainService: "offerings", permission: "Current course roster" },
    { name: "list_course_materials", domainService: "courseResources", permission: "Current course roster; withdrawn materials excluded" },
    { name: "read_course_topics", domainService: "coursePlan", permission: "Current course roster; department-approved plan only" },
    { name: "read_material_text", domainService: "resourceFile", permission: "Current course roster; latest published version only" },
  ],
  maxToolCalls: 4,
  fields: [
    { name: "course", label: "Course", kind: "select", required: true, optionsFrom: "courses" },
    { name: "topic", label: "Topic", kind: "text", max: 120, help: "For example: recursion, loops, pointers." },
    { name: "question", label: "What would you like explained", kind: "textarea", max: 500, help: "Leave empty to only list the approved materials." },
  ],
  input: z.object({ course: z.uuid(), topic: optionalText(120), question: optionalText(500) }).strict(),
  async options(scope) {
    return { courses: (await offerings(scope)).map(row => ({ value: row.id, label: row.label })) };
  },
  async plan(context, input) {
    const { scope, timezone } = context;
    const [course] = await context.call("list_my_courses", () => offerings(scope, input.course));
    if (!course) throw new WorkflowError("Choose one of your current courses.");
    const materials = await context.call("list_course_materials", () => courseResources(scope, course.id));
    const plan = await context.call("read_course_topics", () => coursePlan(scope, course.id), value => value?.items.length ?? 0);
    const query = [input.topic, input.question].filter(Boolean).join(" ");
    const keys = keywords(query);
    const ranked = materials.map(material => ({ material, hits: matches(keys, `${material.title} ${material.note ?? ""} ${material.filename}`) }))
      .sort((a, b) => b.hits.length - a.hits.length || a.material.title.localeCompare(b.material.title));
    const relevant = keys.length ? ranked.filter(row => row.hits.length) : ranked;
    const topics = (plan?.items ?? []).map(item => ({ item, hits: matches(keys, item.topic) }));
    const relevantTopics = keys.length ? topics.filter(row => row.hits.length) : topics;
    const href = `/courses/${course.id}`;
    const materialItem = ({ material, hits }: (typeof ranked)[number]): AgentItem => ({ title: material.title,
      detail: clip(`Version ${material.version} · ${material.filename}${material.note ? ` · ${material.note}` : ""} · Updated ${day(material.uploaded_at, timezone)}${matchNote(hits)}`, 600),
      href, source: "Course materials your teacher published" });
    const sections = [
      { heading: keys.length ? "Approved materials for this topic" : "Approved materials", items: relevant.slice(0, 20).map(materialItem),
        empty: keys.length ? "No published material in this course mentions this topic in its title or note." : "Your teachers have not published materials for this course yet." },
      { heading: "Approved course topics", items: relevantTopics.slice(0, 20).map(({ item, hits }) => ({ title: item.topic,
        detail: `Topic ${item.sequence} · ${item.delivered ? `Covered in ${plural(item.delivered, "class", "classes")}` : "Not yet covered in class"}${matchNote(hits)}`,
        href, source: "Department-approved course plan" })),
        empty: plan?.items.length ? "No approved topic matches." : "The course plan has not been approved yet." },
      ...(keys.length ? [{ heading: "Other materials in this course", items: ranked.filter(row => !row.hits.length).slice(0, 10).map(materialItem), empty: "No other materials." }] : []),
    ];
    if (!query) return { summary: `${plural(materials.length, "approved material")} in ${course.course}. Add a topic or question to get an explanation.`, sections };
    const chosen = (relevant.length ? relevant : ranked).slice(0, 3);
    if (!chosen.length && !relevantTopics.length)
      return { summary: `No approved materials in ${course.course} yet. Ask your teacher where to read about this topic.`, sections };
    // Only the latest published version of a material the student can open; text files contribute their content.
    const texts = new Map<string, string>();
    if (chosen.length) {
      const read = await context.call("read_material_text", () => Promise.all(chosen.map(row => resourceFile(scope, row.material.id))), value => value.filter(Boolean).length);
      read.forEach((file, index) => { if (file && /^text\//.test(file.mime)) texts.set(chosen[index].material.id, file.bytes.toString("utf8")); });
    }
    const supplied: ModelMaterial[] = [
      ...chosen.map(({ material }) => ({ id: material.id, title: material.title,
        text: [`Course: ${course.course}`, material.note ? `Teacher's note: ${material.note}` : "", `File: ${material.filename} (version ${material.version})`, texts.get(material.id) ?? ""].filter(Boolean).join("\n") })),
      ...(relevantTopics.length ? [{ id: `topics-${course.id}`, title: `Approved topics for ${course.course}`, text: relevantTopics.map(({ item }) => `${item.sequence}. ${item.topic}`).join("\n") }] : []),
    ];
    const generated = await context.generate({ maxWords: 300, materials: supplied,
      instruction: `Explain this to a student in plain words, using only the supplied course materials, and cite the material ids you used: ${query}` });
    return {
      summary: `${plural(relevant.length, "approved material")} in ${course.course} ${keys.length ? "match this topic" : "found"}.`,
      sections, generated: generated ?? undefined,
      needsModel: generated ? undefined : "Explanations need an approved AI model. Here are the approved materials it would use.",
    };
  },
});

// ---- AGST-003 Assignment preparation ----

/** Instruction lines and sentences become checklist steps, without the bullets or numbering the teacher typed. */
function steps(text: string) {
  return text.split(/\r?\n/).flatMap(line => line.split(/(?<=[.!?])\s+(?=[A-Z0-9])/))
    .map(part => part.replace(/^\s*(?:[-*•]+|\d+[.)]|\([a-z0-9]\))\s*/i, "").trim()).filter(part => part.length >= 4).slice(0, 15);
}

const assignmentPreparation = defineAgent({
  id: "AGST-003", key: "assignment-preparation", area: "student", version: 1, mode: "model", roles: ["student"],
  label: "Assignment preparation", purpose: "Turns an open assignment into a checklist from its instructions, rubric and deadline, and can review your draft against the rubric. It never submits anything.",
  tools: [
    { name: "list_my_assignments", domainService: "studentAssignmentSummaries", permission: "Current course roster; published assignments only" },
    { name: "read_assignment", domainService: "assignments", permission: "Current course roster; published assignment" },
    { name: "read_rubric", domainService: "rubric", permission: "Current course roster; published assignment" },
    { name: "read_own_submission", domainService: "submissions", permission: "Own submission only" },
    { name: "list_assignment_files", domainService: "files", permission: "Teacher's attachments and own submission files" },
  ],
  maxToolCalls: 5,
  fields: [
    { name: "assignment", label: "Assignment", kind: "select", optionsFrom: "assignments", help: "Leave as Any to use the open assignment due first." },
    { name: "draft", label: "Your draft (optional)", kind: "textarea", max: 6000, help: "Paste your draft to check it against the rubric. Nothing is submitted." },
  ],
  input: z.object({ assignment: z.uuid().optional(), draft: optionalText(6000) }).strict(),
  async options(scope) {
    return { assignments: (await studentAssignmentSummaries(scope)).filter(row => row.accepting).map(row => ({ value: row.id, label: `${row.title} · ${row.course}` })) };
  },
  async plan(context, input) {
    const { scope, timezone } = context;
    const mine = await context.call("list_my_assignments", () => studentAssignmentSummaries(scope));
    const open = mine.filter(row => row.accepting);
    const chosen = input.assignment ? open.find(row => row.id === input.assignment) : open.find(row => !row.submitted) ?? open[0];
    if (!chosen) {
      if (input.assignment) throw new WorkflowError("Choose one of your open assignments.");
      return { summary: "You have no open assignments right now.", sections: [] };
    }
    const [assignment] = await context.call("read_assignment", () => assignments(scope, chosen.id));
    if (!assignment) throw new WorkflowError("Choose one of your open assignments.");
    const criteria = await context.call("read_rubric", () => rubric(scope, assignment.id));
    const [submitted] = await context.call("read_own_submission", () => submissions(scope, assignment.id));
    const attached = (await context.call("list_assignment_files", () => files(scope, assignment.id))).filter(file => !file.submission_id);
    const href = `/assignments/${assignment.id}`;
    const hoursLeft = Math.max(0, Math.round((assignment.deadline.getTime() - Date.now()) / 3_600_000));
    const instructionSteps = steps(assignment.description);
    const rubricText = !criteria.length && assignment.rubric ? steps(assignment.rubric) : [];
    const draft = input.draft;
    const draftWords = draft ? draft.split(/\s+/).filter(Boolean).length : 0;
    const coverage = draft ? criteria.map(criterion => ({ criterion, hits: matches(keywords(`${criterion.name} ${criterion.descriptor}`), draft) })) : [];
    const sections = [
      { heading: "Checklist from the instructions", items: instructionSteps.map((step, index) => ({ title: clip(step, 300), detail: `Step ${index + 1}`, href, source: "Assignment instructions" })),
        empty: "The instructions have no separate steps; read them on the assignment page." },
      { heading: "How it will be marked", items: [
        ...criteria.map(criterion => ({ title: `${criterion.name} · ${plural(criterion.points, "point")}`, detail: clip(criterion.descriptor || "No description given.", 600), href, source: "Rubric set by your teacher" })),
        ...rubricText.map(line => ({ title: clip(line, 300), detail: "Marking guidance", href, source: "Rubric set by your teacher" })),
        { title: `Marked out of ${assignment.max_marks}`, detail: criteria.length ? `${plural(criteria.length, "criterion", "criteria")} add up to the maximum.` : "No separate criteria.", href, source: "Assignment details" },
      ] },
      { heading: "Deadline and submission rules", items: [
        { title: `Due ${when(assignment.deadline, timezone)}`, detail: hoursLeft >= 48 ? `${plural(Math.floor(hoursLeft / 24), "day")} left` : `${plural(hoursLeft, "hour")} left`, href, source: "Assignment details" },
        { title: "Submit before the deadline", detail: "Submissions close at the deadline; a late submission is not accepted.", href, source: "Submission rules" },
        { title: "One submission", detail: "You can submit once. It cannot be changed afterwards, so check it first.", href, source: "Submission rules" },
        { title: "Text, a file, or both", detail: "Type a response, attach a file, or do both.", href, source: "Submission rules" },
        ...attached.map(file => ({ title: `Read the attached file ${file.filename}`, detail: "Attached by your teacher", href, source: "Assignment attachments" })),
      ] },
      { heading: "Your submission", items: [submitted
        ? { title: `Submitted ${when(submitted.submitted_at, timezone)}`, detail: submitted.published ? `Result published: ${submitted.published.marks}/${assignment.max_marks}` : "Not yet marked or not yet published.", href, source: "Your submission" }
        : { title: "Not submitted yet", detail: `Submit on the assignment page before ${when(assignment.deadline, timezone)}.`, href, source: "Your submission" }] },
      ...(draft ? [{ heading: "Quick check of your draft", items: [
        { title: plural(draftWords, "word"), detail: "Counted from the draft you pasted. It is not saved or submitted.", source: "Your pasted draft" },
        ...coverage.map(({ criterion, hits }) => ({ title: criterion.name, detail: hits.length ? `Your draft mentions ${hits.join(", ")}.` : "Your draft does not obviously address this criterion yet.", href, source: "Rubric compared with your draft" })),
      ] }] : []),
    ];
    const summary = `${assignment.title} (${assignment.course}): ${plural(instructionSteps.length, "step")}, ${plural(criteria.length, "rubric criterion", "rubric criteria")}, ${submitted ? "already submitted" : `due ${when(assignment.deadline, timezone)}`}.`;
    if (!draft) return { summary, sections };
    // The review sees the instructions, the rubric and the student's own draft; never marks, names or other submissions.
    const supplied: ModelMaterial[] = [
      { id: assignment.id, title: `Instructions: ${assignment.title}`, text: [assignment.description, assignment.rubric ?? ""].filter(Boolean).join("\n\n") },
      ...criteria.map(criterion => ({ id: criterion.id, title: `Rubric: ${criterion.name} (${criterion.points} points)`, text: criterion.descriptor || criterion.name })),
      { id: "your-draft", title: "Your draft", text: draft },
    ];
    const generated = await context.generate({ maxWords: 350, materials: supplied,
      instruction: "Review the student's draft against the instructions and each rubric criterion. For each criterion say what is already there and what to improve. Do not give a mark or rewrite the draft. Cite the material ids you used." });
    return { summary, sections, generated: generated ?? undefined,
      needsModel: generated ? undefined : "Draft reviews need an approved AI model. Use the checklist and rubric above to check your draft yourself." };
  },
});

// ---- AGST-004 Exam preparation ----

const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 18:00.");
const sessionFields = z.object({ day: z.iso.date(), start: timeOfDay, minutes: z.coerce.number().int().min(15).max(240), topic: z.string().trim().min(1).max(120) });

const examPreparation = defineAgent({
  id: "AGST-004", key: "exam-preparation", area: "student", version: 2, mode: "deterministic", roles: ["student"],
  label: "Exam preparation", purpose: "Builds a revision plan from your published exams, course topics, practice quizzes, attendance and open work, puts the topics you got wrong in practice first, and can add the first session to your study plan.",
  tools: [
    { name: "list_my_exams", domainService: "exams", permission: "Current course roster; published sittings only" },
    { name: "list_course_topics", domainService: "coursePlan", permission: "Current course roster; department-approved plan only" },
    { name: "list_practice_quizzes", domainService: "courseQuizzes", permission: "Current course roster; live quizzes and own scores" },
    { name: "list_practice_by_topic", domainService: "myTopicPractice", permission: "Current course roster; own latest answers to live quiz questions linked to topics" },
    { name: "list_my_attendance", domainService: "attendanceSummary", permission: "Own recorded marks for current enrollment" },
    { name: "list_pending_work", domainService: "pendingStudentAssignments", permission: "Own unsubmitted work on current roster" },
    { name: "read_my_study_plan", domainService: "myLearning", permission: "Own private learning space" },
  ],
  maxToolCalls: 7,
  fields: [
    { name: "course", label: "Course", kind: "select", optionsFrom: "courses", help: "Leave as Any to plan for all your upcoming exams." },
    { name: "days", label: "Plan ahead for", kind: "select", options: [{ value: "14", label: "14 days" }, { value: "7", label: "7 days" }] },
    { name: "minutes", label: "Minutes per session", kind: "select", options: ["60", "30", "45", "90"].map(value => ({ value, label: `${value} minutes` })) },
    { name: "start", label: "Usual start time", kind: "text", max: 5, help: "24-hour time, for example 18:00." },
  ],
  input: z.object({ course: z.uuid().optional(), days: z.enum(["7", "14"]).default("14"), minutes: z.coerce.number().int().min(15).max(240).default(60),
    start: timeOfDay.default("18:00") }).strict(),
  async options(scope) {
    return { courses: (await offerings(scope)).map(row => ({ value: row.id, label: row.label })) };
  },
  async plan(context, input) {
    const { scope, timezone } = context;
    const now = Date.now();
    const sittings = (await context.call("list_my_exams", () => exams(scope)))
      .filter(exam => exam.state === "published" && exam.start.getTime() > now && (!input.course || exam.offering_id === input.course));
    const offeringIds = [...new Set(sittings.map(exam => exam.offering_id))];
    const plans = await context.call("list_course_topics", () => Promise.all(offeringIds.map(id => coursePlan(scope, id))), value => value.reduce((n, plan) => n + (plan?.items.length ?? 0), 0));
    const quizzes = await context.call("list_practice_quizzes", () => Promise.all(offeringIds.map(id => courseQuizzes(scope, id))), value => value.flat().length);
    const byTopic = await context.call("list_practice_by_topic", () => Promise.all(offeringIds.map(id => myTopicPractice(scope, id))), value => value.flat().length);
    const attendance = await context.call("list_my_attendance", () => attendanceSummary(scope));
    const pending = await context.call("list_pending_work", () => pendingStudentAssignments(scope, 50));
    const learning = await context.call("read_my_study_plan", () => myLearning(scope), value => value?.plan.length ?? 0);
    const norm = (value: string) => value.trim().toLowerCase();
    const practiceFor = new Map(offeringIds.map((id, index) => [id, new Map((byTopic[index] ?? []).map(row => [norm(row.topic), row]))]));
    // Topics with wrong answers in your latest tries come first (most wrong first), then topics with practice you have not
    // tried, then the rest in the course plan's order.
    const weight = (id: string, topic: string) => { const row = practiceFor.get(id)!.get(norm(topic)); return !row ? 0 : row.wrong ? 2 + row.wrong : row.answered < row.questions ? 1 : 0; };
    const topicsFor = new Map(offeringIds.map((id, index) => [id, (plans[index]?.items ?? []).map((item, order) => ({ topic: item.topic, order }))
      .sort((a, b) => weight(id, b.topic) - weight(id, a.topic) || a.order - b.order).map(item => item.topic)]));
    const quizzesFor = new Map(offeringIds.map((id, index) => [id, quizzes[index] ?? []]));
    const today = isoDay(new Date(now), timezone);
    const window = Number(input.days);
    const withPractice = (id: string, topic: string) => { const row = practiceFor.get(id)!.get(norm(topic));
      return row ? `${topic} · practise with ${row.quizzes.map(quiz => quiz.title).join(", ")}` : topic; };
    const queue = new Map(sittings.map(exam => [exam.id, 0]));
    const sessions: { date: string; topic: string; exam: (typeof sittings)[number] }[] = [];
    // One session a day, for the nearest exam still ahead; the day before an exam is for practice.
    for (let offset = 1; offset <= window; offset += 1) {
      const date = addDays(today, offset);
      const exam = sittings.find(item => isoDay(item.start, timezone) > date);
      if (!exam) break;
      const practice = quizzesFor.get(exam.offering_id)!.find(quiz => quiz.best === null || quiz.best < quiz.questions);
      const topics = topicsFor.get(exam.offering_id)!;
      const next = queue.get(exam.id)!;
      const topic = addDays(isoDay(exam.start, timezone), -1) === date
        ? practice ? `Practice quiz: ${practice.title}` : "Full revision of all topics"
        : topics.length ? withPractice(exam.offering_id, topics[next % topics.length]) : `Review notes and materials (part ${next + 1})`;
      queue.set(exam.id, next + 1);
      sessions.push({ date, topic: clip(`${exam.course}: ${topic}`, 120), exam });
    }
    const planned = learning?.plan.filter(block => !block.done) ?? [];
    const dueCards = learning?.cards.filter(card => card.due).length ?? 0;
    const sections = [
      { heading: "Upcoming exams", empty: input.course ? "No published exam is coming up for this course." : "No published exam is coming up.",
        items: sittings.slice(0, 20).map(exam => {
          const days = daysBetween(today, isoDay(exam.start, timezone));
          return { title: `${exam.title} · ${exam.course}`, detail: `${exam.kind === "internal" ? "Internal" : "External"} exam · ${when(exam.start, timezone)} · ${exam.room} · ${days <= 0 ? "today" : `in ${plural(days, "day")}`}`,
            href: "/exams", source: "Published exam timetable" };
        }) },
      { heading: "Revision plan", empty: sittings.length ? "No days are left before the exam to plan sessions." : "Nothing to plan until an exam is published.",
        items: sessions.map(session => ({ title: `${dateOnly(session.date)} at ${wallTime(input.start)} · ${input.minutes} minutes`,
          detail: `${session.topic} · before ${session.exam.title} on ${day(session.exam.start, timezone)}`, href: "/learning", source: "Plan built from your published exams and approved course topics" })) },
      { heading: "Practice", empty: "No practice quizzes or flashcards are waiting.",
        items: [
          ...offeringIds.flatMap(id => quizzesFor.get(id)!.map(quiz => ({ title: quiz.title,
            detail: `${plural(quiz.questions, "question")} · ${quiz.best === null ? "Not tried yet" : `Your best: ${quiz.best}/${quiz.questions}`}`,
            href: `/courses/${id}/quizzes/${quiz.id}`, source: "Practice quizzes your teacher published" }))).slice(0, 15),
          ...(dueCards ? [{ title: `${plural(dueCards, "flashcard")} due for review`, detail: "From your own decks in My learning", href: "/learning", source: "Your flashcards" }] : []),
        ] },
      { heading: "Practice by topic", empty: "Your teachers have not linked practice questions to topics for these courses yet.",
        items: offeringIds.flatMap(id => [...practiceFor.get(id)!.values()].sort((a, b) => b.wrong - a.wrong || a.topic.localeCompare(b.topic)).map(row => ({ title: row.topic,
          detail: `${plural(row.questions, "practice question")} · ${row.answered ? `${row.wrong} wrong of ${row.answered} you answered in your latest tries` : "Not tried yet"} · In ${row.quizzes.map(quiz => quiz.title).join(", ")}`,
          href: `/courses/${id}/quizzes/${row.quizzes[0].id}`, source: "Practice quiz questions your teacher linked to this topic; your own latest answers" }))).slice(0, 20) },
      { heading: "Attendance in these courses", empty: "No recorded attendance for these courses yet.",
        items: attendance.filter(row => offeringIds.includes(row.offering_id)).map(row => ({ title: row.course,
          detail: `${attendancePercentage(row.present, row.recorded)}% (${row.present} of ${plural(row.recorded, "class", "classes")})${row.target ? ` · Target ${row.target}%` : ""}${row.target && 100 * row.present / row.recorded < row.target ? " · Below target" : ""}`,
          href: "/timetable", source: "Your recorded attendance" })) },
      { heading: "Open work due before your exams", empty: "No open work is due before these exams.",
        items: pending.filter(work => sittings.some(exam => exam.course === work.course && work.deadline.getTime() <= exam.start.getTime())).slice(0, 15)
          .map(work => ({ title: work.title, detail: `${work.course} · Due ${when(work.deadline, timezone)}`, href: `/assignments/${work.id}`, source: "Your open assignments" })) },
      { heading: "Already in your study plan", empty: "No study sessions planned for the next two weeks.",
        items: planned.slice(0, 15).map(block => ({ title: `${dateOnly(block.day)} at ${wallTime(block.start)} · ${block.minutes} minutes`, detail: block.topic, href: "/learning", source: "Your study plan" })) },
    ];
    const first = sessions[0];
    return {
      summary: sittings.length ? `${plural(sittings.length, "upcoming exam")} and ${plural(sessions.length, "revision session")} planned over the next ${window} days.` : "No published exams are coming up, so there is nothing to revise for yet.",
      sections,
      draft: first ? { label: "Study session", target: "Added to the study plan in My learning; you can mark it done or remove it there",
        fields: { day: first.date, start: input.start, minutes: input.minutes, topic: first.topic },
        fieldLabels: { day: "Day", start: "Start time", minutes: "Minutes", topic: "Topic" } } : undefined,
    };
  },
  async commit(scope, draft) {
    const fields = sessionFields.parse(draft.fields);
    const id = await changeLearning(scope, { operation: "plan-add", ...fields });
    return { entity: id, href: "/learning", message: "Study session added to your plan in My learning." };
  },
});

// ---- AGST-005 Course discovery ----

const courseDiscovery = defineAgent({
  id: "AGST-005", key: "course-discovery", area: "student", version: 2, mode: "deterministic", roles: ["student"],
  label: "Course discovery", purpose: "Compares the courses in your college's catalog with a goal you type and ranks the closest matches.",
  tools: [
    { name: "list_course_catalog", domainService: "courseCatalog", permission: "Current member; offerings the office lists or your own" },
    { name: "read_my_goals", domainService: "myLearning", permission: "Own private learning goals" },
  ],
  maxToolCalls: 2,
  fields: [{ name: "goal", label: "What do you want to learn or become", kind: "text", max: 300, help: "Leave empty to use the goals in My learning." }],
  input: z.object({ goal: optionalText(300) }).strict(),
  async plan(context, input) {
    const { scope } = context;
    const entries = await context.call("list_course_catalog", () => courseCatalog(scope));
    let goal = input.goal ?? "";
    if (!goal) {
      const learning = await context.call("read_my_goals", () => myLearning(scope), value => value?.goals.length ?? 0);
      goal = (learning?.goals ?? []).filter(item => !item.done_at).map(item => item.title).join(" ");
    }
    const keys = keywords(goal);
    type Course = { course: string; department: string; terms: Set<string>; sections: Set<string>; seats: string[]; open: boolean; faculty: Set<string>; mine?: string; credits: string | null; prerequisites: string[] };
    const grouped = new Map<string, Course>();
    for (const entry of entries) {
      const key = `${entry.department}\u0000${entry.course}`;
      const row: Course = grouped.get(key) ?? { course: entry.course, department: entry.department, terms: new Set(), sections: new Set(), seats: [], open: false, faculty: new Set(),
        credits: entry.credits, prerequisites: entry.prerequisites };
      row.terms.add(`${entry.term} · ${entry.scheme}`);
      row.sections.add(entry.section);
      row.seats.push(`${entry.section} (${seatsText(entry)})`);
      // A section counts as open unless the office recorded a limit that the current roster has reached.
      if (entry.seat_limit === null || entry.enrolled < entry.seat_limit || entry.mine) row.open = true;
      entry.faculty.forEach(name => row.faculty.add(name));
      if (entry.mine) row.mine = entry.offering;
      grouped.set(key, row);
    }
    // A prerequisite counts as on your record only while you are on a current roster of it; the catalog keeps no past grades.
    const taking = new Set([...grouped.values()].filter(row => row.mine).map(row => row.course));
    const ranked = [...grouped.values()].map(row => ({ row, hits: matches(keys, `${row.course} ${row.department}`), missing: row.prerequisites.filter(name => !taking.has(name)) }))
      .sort((a, b) => b.hits.length - a.hits.length || Number(b.row.open) - Number(a.row.open) || a.missing.length - b.missing.length || a.row.course.localeCompare(b.row.course));
    const needs = (row: Course, missing: string[]) => !row.prerequisites.length ? " · No prerequisites recorded"
      : ` · Prerequisites: ${row.prerequisites.map(name => missing.includes(name) ? name : `${name} (you take this)`).join(", ")}${missing.length ? ` · Check with the department that you have completed ${missing.join(", ")}` : ""}`;
    const item = ({ row, hits, missing }: (typeof ranked)[number]): AgentItem => ({ title: row.course,
      detail: clip(`${row.department}${row.credits ? ` · ${Number(row.credits)} credits` : " · Credits not recorded"} · ${[...row.terms].join(", ")} · Sections ${row.seats.join(", ")}${row.faculty.size ? ` · Taught by ${[...row.faculty].join(", ")}` : ""}${row.mine ? " · You take this course" : ""}${needs(row, missing)}${matchNote(hits)}`, 600),
      href: row.mine ? `/courses/${row.mine}` : "/catalog", source: "Your college's course catalog" });
    const best = ranked.filter(entry => entry.hits.length);
    const unrecorded = [...grouped.values()].filter(row => !row.credits).length;
    const noSeats = entries.filter(entry => entry.seat_limit === null).length;
    return {
      summary: !keys.length ? `${plural(grouped.size, "course")} in the catalog. Type a goal to rank them.`
        : best.length ? `${plural(best.length, "course")} match your goal out of ${grouped.size} in the catalog.` : `No catalog course matches your goal; ${plural(grouped.size, "course")} are listed below.`,
      sections: [
        { heading: "Best matches for your goal", items: best.slice(0, 15).map(item), empty: keys.length ? "No course name or department mentions your goal's words." : "Type a goal to see matches." },
        { heading: "Other courses in the catalog", items: ranked.filter(entry => !entry.hits.length).slice(0, 20).map(item), empty: "No other courses." },
        ...(unrecorded || noSeats ? [{ heading: "Not recorded in the catalog", items: [{ title: "Credits and seats",
          detail: `The office has not recorded ${[unrecorded ? `credits for ${plural(unrecorded, "course")}` : "", noSeats ? `seats for ${plural(noSeats, "section")}` : ""].filter(Boolean).join(" or ")}. Ask the department before you plan on them.`,
          href: "/catalog", source: "Your college's course catalog" }] }] : []),
      ],
    };
  },
});

// ---- AGST-006 Internship discovery ----

const internshipDiscovery = defineAgent({
  id: "AGST-006", key: "internship-discovery", area: "student", version: 1, mode: "deterministic", roles: ["student"],
  label: "Internship discovery", purpose: "Compares openings the office has verified by deadline, fit with your interest and whether you are eligible.",
  tools: [
    { name: "list_verified_openings", domainService: "opportunities", permission: "Current student; open verified listings only" },
    { name: "check_eligibility", domainService: "eligibility", permission: "Current student; own enrollment only" },
    { name: "list_my_applications", domainService: "myApplications", permission: "Own tracked applications" },
  ],
  maxToolCalls: 3,
  fields: [
    { name: "interest", label: "What are you interested in", kind: "text", max: 200, help: "For example: embedded systems, data analysis." },
    { name: "kind", label: "Kind of opening", kind: "select",
      options: [{ value: "internship", label: "Internships" }, ...kinds.filter(kind => kind !== "internship").map(kind => ({ value: kind, label: kindLabel(kind) })), { value: "any", label: "All kinds" }] },
  ],
  input: z.object({ interest: optionalText(200), kind: z.enum([...kinds, "any"]).default("internship") }).strict(),
  async plan(context, input) {
    const { scope, timezone } = context;
    const { rows, more } = await context.call("list_verified_openings", () => opportunities(scope, { kind: input.kind === "any" ? undefined : input.kind, query: "", page: 1 }), value => value.rows.length);
    const checks = await context.call("check_eligibility", () => Promise.all(rows.map(row => eligibility(scope, row.id))), value => value.filter(Boolean).length);
    const tracked = new Set((await context.call("list_my_applications", () => myApplications(scope))).filter(row => row.state !== "withdrawn").map(row => row.listing_id));
    const keys = keywords(input.interest ?? "");
    const today = isoDay(new Date(), timezone);
    const ranked = rows.map((row, index) => ({ row, check: checks[index], hits: matches(keys, `${row.title} ${row.sponsor} ${row.eligibility} ${row.kind}`) }))
      .sort((a, b) => b.hits.length - a.hits.length || Number(b.check?.eligible ?? false) - Number(a.check?.eligible ?? false) || a.row.deadline.localeCompare(b.row.deadline));
    const item = ({ row, check, hits }: (typeof ranked)[number]): AgentItem => ({ title: `${row.title} · ${row.sponsor}`,
      detail: clip(`${kindLabel(row.kind)} · Apply by ${dateOnly(row.deadline)} (${daysLeft(daysBetween(today, row.deadline))}) · ${check?.explanation ?? "Eligibility could not be checked."}${tracked.has(row.id) ? " · You track this" : ""}${matchNote(hits)} · Requirement: ${row.eligibility}`, 600),
      href: "/opportunities", source: `Verified by the office on ${day(row.verified_at, timezone)}` });
    const eligible = ranked.filter(entry => entry.check?.eligible);
    const fitting = keys.length ? eligible.filter(entry => entry.hits.length) : eligible;
    return {
      summary: rows.length ? `${plural(rows.length, "verified opening")}${more ? " (the 20 closing first)" : ""}; ${eligible.length} open to you${keys.length ? `, ${fitting.length} matching your interest` : ""}.`
        : "No verified openings of this kind are open right now.",
      sections: [
        { heading: keys.length ? "Best fit for your interest" : "Open to you, closing first", items: fitting.slice(0, 15).map(item),
          empty: keys.length ? "No eligible opening mentions your interest." : "No opening is open to you right now." },
        ...(keys.length ? [{ heading: "Other openings you can apply for", items: eligible.filter(entry => !entry.hits.length).slice(0, 15).map(item), empty: "None." }] : []),
        { heading: "Not open to you right now", items: ranked.filter(entry => !entry.check?.eligible).slice(0, 15).map(item), empty: "You meet the requirement of every opening listed." },
      ],
    };
  },
});

// ---- AGST-007 Career pathway ----

type Evidence = AgentItem & { text: string; attained?: boolean };

const careerPathway = defineAgent({
  id: "AGST-007", key: "career-pathway", area: "student", version: 1, mode: "deterministic", roles: ["student"],
  label: "Career pathway", purpose: "Maps a career goal to the verified records you already have and lists the evidence that is still missing.",
  tools: [
    { name: "read_my_goals", domainService: "myLearning", permission: "Own private learning goals" },
    { name: "read_my_profile", domainService: "readProfile", permission: "Own profile" },
    { name: "list_verified_records", domainService: "portfolioCandidates", permission: "Own issued certificates, accepted milestones, published results and fixtures" },
    { name: "list_outcome_evidence", domainService: "myOutcomeEvidence", permission: "Own published marks on current courses" },
    { name: "list_my_applications", domainService: "myApplications", permission: "Own tracked applications" },
  ],
  maxToolCalls: 5,
  fields: [{ name: "goal", label: "Your career goal", kind: "text", max: 300, help: "For example: embedded systems engineer. Leave empty to use your goals and interests." }],
  input: z.object({ goal: optionalText(300) }).strict(),
  async plan(context, input) {
    const { scope } = context;
    const learning = await context.call("read_my_goals", () => myLearning(scope), value => value?.goals.length ?? 0);
    const profile = await context.call("read_my_profile", () => readProfile(scope, scope.account));
    const records = await context.call("list_verified_records", () => portfolioCandidates(scope));
    const outcomes = await context.call("list_outcome_evidence", () => myOutcomeEvidence(scope));
    const applications = (await context.call("list_my_applications", () => myApplications(scope))).filter(row => row.state !== "withdrawn");
    const goals = (learning?.goals ?? []).filter(goal => !goal.done_at);
    const keys = keywords(input.goal ?? [...goals.map(goal => goal.title), profile?.interests ?? ""].join(" "));
    const evidence: (Evidence & { hits: string[] })[] = ([
      ...records.map(record => ({ title: record.title, detail: `${record.detail}${record.included ? " · In your portfolio" : " · Not in your portfolio yet"}`,
        text: `${record.title} ${record.detail}`, href: "/profile", source: "Your verified records" })),
      ...outcomes.map(outcome => ({ title: `${outcome.code} · ${outcome.course}`, detail: `${outcome.statement} · ${outcome.percent}% ${outcome.attained ? "attained" : "not yet attained"}`,
        text: `${outcome.statement} ${outcome.course}`, href: "/outcomes", source: "Your course outcome evidence", attained: outcome.attained })),
      ...applications.map(row => ({ title: `${row.title} · ${row.sponsor}`, detail: `${kindLabel(row.kind)} · ${row.state}`, text: `${row.title} ${row.sponsor} ${row.kind}`,
        href: "/careers", source: "Your tracked applications" })),
    ] as Evidence[]).map(entry => ({ ...entry, hits: matches(keys, entry.text) }));
    const supporting = evidence.filter(entry => entry.hits.length && entry.attained !== false);
    const covered = new Set(supporting.flatMap(entry => entry.hits));
    const show = ({ title, detail, href, source, hits }: (typeof evidence)[number]): AgentItem => ({ title, detail: clip(`${detail}${matchNote(hits)}`, 600), href, source });
    const gaps: AgentItem[] = [
      ...keys.filter(key => !covered.has(key)).slice(0, 8).map(key => ({ title: `Nothing yet shows "${key}"`,
        detail: "No verified record, attained outcome or tracked application mentions this part of your goal.", href: "/opportunities", source: "Compared with your verified records" })),
      ...(!records.some(record => record.source === "certificate") ? [{ title: "No issued certificate", detail: "Certificates the office issues become verified evidence.", href: "/certificates", source: "Your verified records" }] : []),
      ...(!records.some(record => record.source === "milestone") ? [{ title: "No accepted project milestone", detail: "Project work your teacher accepts counts as evidence.", href: "/groups", source: "Your verified records" }] : []),
      ...outcomes.filter(outcome => !outcome.attained).slice(0, 8).map(outcome => ({ title: `${outcome.code} in ${outcome.course} not yet attained`,
        detail: `${outcome.percent}% so far on assessments for: ${clip(outcome.statement, 200)}`, href: "/outcomes", source: "Your course outcome evidence" })),
      ...(!applications.length ? [{ title: "No tracked opening", detail: "Track an internship or opening related to your goal.", href: "/opportunities", source: "Your tracked applications" }] : []),
      ...(records.length && !records.some(record => record.included) ? [{ title: "Portfolio is empty", detail: "Add your verified records to your portfolio so they appear in your résumé draft.", href: "/profile", source: "Your verified records" }] : []),
    ];
    return {
      summary: keys.length ? `${plural(supporting.length, "record")} support your goal; ${plural(gaps.length, "gap")} to work on.` : "Type a career goal, or add goals in My learning, to map your evidence.",
      sections: [
        { heading: "Your goal", empty: "No goal given yet.", items: [
          ...(input.goal ? [{ title: input.goal, detail: "The goal you typed", source: "This request" }] : []),
          ...goals.slice(0, 10).map(goal => ({ title: goal.title, detail: goal.target_on ? `Target ${dateOnly(goal.target_on)}` : "No target date", href: "/learning", source: "Your learning goals" })),
          ...(profile?.interests ? [{ title: "Interests", detail: clip(profile.interests, 300), href: "/profile", source: "Your profile" }] : []),
        ] },
        { heading: "Evidence that supports your goal", items: supporting.slice(0, 20).map(show), empty: keys.length ? "No verified record mentions your goal yet." : "Add a goal to compare." },
        { heading: "Other verified records", items: evidence.filter(entry => !supporting.includes(entry)).slice(0, 20).map(show), empty: "No other verified records yet." },
        { heading: "Missing evidence", items: gaps.slice(0, 20), empty: "No gaps found against your goal." },
      ],
    };
  },
});

// ---- AGST-008 Application preparation ----

const applicationFields = z.object({ listing: z.uuid(), statement: z.string().trim().min(1, "Write a statement before saving.").max(3000) });

/** An open verified listing the student can see, looked up page by page through the directory reader. */
async function openListing(scope: Scope, id: string) {
  for (let page = 1; page <= 5; page += 1) {
    const { rows, more } = await opportunities(scope, { query: "", page });
    const found = rows.find(row => row.id === id);
    if (found || !more) return found ?? null;
  }
  return null;
}

const applicationPreparation = defineAgent({
  id: "AGST-008", key: "application-preparation", area: "student", version: 1, mode: "deterministic", roles: ["student"],
  label: "Application preparation", purpose: "Gathers your verified records for an opening into a checklist and saves a draft application for you to review. You submit it yourself.",
  tools: [
    { name: "read_opening", domainService: "opportunities", permission: "Current student; open verified listings only" },
    { name: "check_eligibility", domainService: "eligibility", permission: "Current student; own enrollment only" },
    { name: "list_my_applications", domainService: "myApplications", permission: "Own tracked applications" },
    { name: "list_verified_records", domainService: "portfolioCandidates", permission: "Own issued certificates, accepted milestones, published results and fixtures" },
    { name: "read_my_profile", domainService: "readProfile", permission: "Own profile" },
  ],
  maxToolCalls: 5,
  fields: [
    { name: "listing", label: "Opening", kind: "select", required: true, optionsFrom: "listings" },
    { name: "statement", label: "Your statement (optional)", kind: "textarea", max: 3000, help: "Leave empty to start from your saved draft or a statement built from your records." },
  ],
  input: z.object({ listing: z.uuid(), statement: optionalText(3000) }).strict(),
  async options(scope) {
    const { rows } = await opportunities(scope, { query: "", page: 1 });
    return { listings: rows.map(row => ({ value: row.id, label: `${row.title} · ${row.sponsor} · by ${dateOnly(row.deadline)}` })) };
  },
  async plan(context, input) {
    const { scope, timezone } = context;
    const listing = await context.call("read_opening", () => openListing(scope, input.listing));
    const check = await context.call("check_eligibility", () => eligibility(scope, input.listing));
    const application = (await context.call("list_my_applications", () => myApplications(scope))).find(row => row.listing_id === input.listing);
    if (!listing && !application) throw new WorkflowError("Choose an open listing from Opportunities.");
    const records = await context.call("list_verified_records", () => portfolioCandidates(scope));
    const profile = await context.call("read_my_profile", () => readProfile(scope, scope.account));
    const title = listing?.title ?? application!.title, sponsor = listing?.sponsor ?? application!.sponsor, deadline = listing?.deadline ?? application!.deadline;
    const open = Boolean(listing) && (application?.open ?? true);
    const left = daysBetween(isoDay(new Date(), timezone), deadline);
    const portfolio = records.filter(record => record.included);
    const template = [`I am applying for ${title} with ${sponsor}.`, profile?.interests ? `My interests: ${profile.interests}.` : "",
      portfolio.length ? `Verified records: ${portfolio.map(record => `${record.title} (${record.detail})`).join("; ")}.` : "",
      "Add a few sentences in your own words about why this opening fits you."].filter(Boolean).join("\n\n");
    const statement = clip(input.statement || application?.statement || template, 3000);
    const editable = open && (!application || application.state === "saved");
    const host = listing ? new URL(listing.source_url).host : null;
    const checklist: AgentItem[] = [
      { title: check?.eligible ? "You meet the requirement" : "You do not meet the requirement yet", detail: check?.explanation ?? "Eligibility could not be checked.", href: "/opportunities", source: "Eligibility check on your current courses" },
      { title: `Apply by ${dateOnly(deadline)}`, detail: open ? daysLeft(left) : "This listing is closed or withdrawn.", href: "/opportunities", source: "Verified listing" },
      ...(listing ? [{ title: "Requirement stated by the sponsor", detail: clip(listing.eligibility, 600), href: "/opportunities", source: `Verified listing · official source ${host}` }] : []),
      { title: input.statement ? "Statement written by you" : application?.statement ? "Your saved statement" : "Statement started from your records", detail: "Review and edit it in the draft below before saving.", source: "This packet" },
      { title: profile?.interests ? "Profile interests set" : "Add your interests to your profile", detail: profile?.interests ? clip(profile.interests, 300) : "Interests appear in your résumé draft.", href: "/profile", source: "Your profile" },
      { title: application ? `Application ${application.state}` : "Not tracked yet", detail: application ? "Shown in Careers" : "Saving the draft also tracks this opening in Careers.", href: "/careers", source: "Your tracked applications" },
      { title: "You submit it yourself", detail: `After review, submit on Careers${host ? `, or apply at the official source (${host}) for outside listings` : ""}. NEXUS never submits for you.`, href: "/careers", source: "Application rules" },
    ];
    return {
      summary: `${title} · ${sponsor}: ${check?.eligible ? "eligible" : "not eligible yet"}, ${open ? daysLeft(left) : "closed"}, ${plural(portfolio.length, "verified record")} in your portfolio.`,
      sections: [
        { heading: "Packet checklist", items: checklist },
        { heading: "Verified records in your portfolio", items: portfolio.slice(0, 20).map(record => ({ title: record.title, detail: record.detail, href: "/profile", source: "Your verified records" })),
          empty: "None yet. Add verified records to your portfolio on My profile." },
        { heading: "Verified records you could add", items: records.filter(record => !record.included).slice(0, 20).map(record => ({ title: record.title, detail: record.detail, href: "/profile", source: "Your verified records" })),
          empty: "No other verified records." },
      ],
      draft: editable ? { label: "Draft application", target: "Saved as a draft application in Careers. It is not submitted; you submit it yourself.",
        fields: { listing: input.listing, statement }, fieldLabels: { listing: "Opening", statement: "Statement" }, fixed: { listing: `${title} · ${sponsor}` } } : undefined,
    };
  },
  async commit(scope, draft) {
    const fields = applicationFields.parse(draft.fields);
    // Both services re-check the student, the open listing and the saved state; the application is never submitted here.
    const tracked = (await myApplications(scope)).some(row => row.listing_id === fields.listing);
    if (!tracked) await trackListing(scope, fields.listing);
    await saveApplication(scope, { listing: fields.listing, statement: fields.statement, submit: false });
    return { entity: fields.listing, href: "/careers", message: "Draft application saved in Careers. Review and submit it yourself." };
  },
});

export const studentLearningAgents: CatalogAgent[] = [learningAssistant, assignmentPreparation, examPreparation, courseDiscovery, internshipDiscovery, careerPathway, applicationPreparation];
