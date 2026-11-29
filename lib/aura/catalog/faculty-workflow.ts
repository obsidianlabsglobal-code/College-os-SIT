import { z } from "zod";
import { assignments, createAssignment, offerings, WorkflowError } from "../../assignments";
import { coursePlan, courseResources } from "../../course-delivery";
import { courseOutcomes } from "../../outcomes";
import { bankQuestions, type BankQuestion } from "../../question-bank";
import { clip, isoDay, plural, when } from "./format";
import { defineAgent, type AgentContext, type AgentItem, type CatalogAgent } from "./types";

// AI-018 Faculty Workflow Assistant. A teacher picks a course section they currently teach; AURA prepares an editable
// assignment draft from that section's course plan, approved course outcomes, materials and (optionally) the teacher's
// question bank, and cites each record it used. It is deterministic: no model is ever asked (AI-016 level L1, draft only).
// Nothing is written until the teacher edits and confirms (level L2); the save re-checks that they still teach the
// section and goes through createAssignment, which re-checks the roster inside its own transaction, records the
// assignment unpublished and audits it. Publishing stays with the teacher on the assignment page.

const words = (text: string) => [...new Set(text.toLowerCase().split(/[^a-z0-9]+/).filter(word => word.length > 3))];
const overlaps = (text: string, terms: string[]) => { const lower = text.toLowerCase(); return terms.some(term => lower.includes(term)); };
// The institution's wall clock as "YYYY-MM-DDTHH:MM", so a local due time can be compared as text.
const wallNow = (timezone: string) => new Intl.DateTimeFormat("sv-SE", { timeZone: timezone, dateStyle: "short", timeStyle: "short" })
  .format(new Date()).replace(" ", "T");
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const dueText = /^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;
const realDay = (date: string) => !Number.isNaN(Date.parse(`${date}T00:00:00Z`)) && new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
const questionRef = /^Q([1-9]\d?)$/;
const outcomeCode = /^CO[0-9]{1,2}$/;
const unavailableSection = () => new WorkflowError("You no longer teach this course section, so nothing was saved.");

async function taughtSection(context: AgentContext, id: string) {
  const found = (await context.call("list_taught_offerings", () => offerings(context.scope))).find(row => row.id === id);
  if (!found) throw new WorkflowError("Choose a course section you currently teach.");
  return found;
}

const assignmentAssistant = defineAgent({
  id: "AI-018", key: "assignment-drafting", area: "faculty", version: 1, mode: "deterministic", roles: ["faculty"],
  label: "Assignment drafting",
  purpose: "Prepares an assignment for a course section you teach from its course plan, outcomes and materials. You edit it, save it unpublished and publish it yourself.",
  tools: [
    { name: "list_taught_offerings", domainService: "offerings", permission: "Course sections you currently teach" },
    { name: "read_course_plan", domainService: "coursePlan", permission: "Teacher of the course" },
    { name: "list_course_outcomes", domainService: "courseOutcomes", permission: "Outcomes of courses you teach" },
    { name: "list_course_materials", domainService: "courseResources", permission: "Teacher of the course" },
    { name: "list_question_bank", domainService: "bankQuestions", permission: "Your questions and your department's shared questions" },
    { name: "list_course_assignments", domainService: "assignments", permission: "Teacher of the course" },
  ],
  maxToolCalls: 6,
  fields: [
    { name: "offering", label: "Course section", kind: "select", optionsFrom: "offerings", required: true },
    { name: "topic", label: "Topic", kind: "text", max: 200, help: "Leave empty to use the next course plan topic not yet taught." },
    { name: "task", label: "What students should do", kind: "textarea", max: 1000, help: "Optional. For example: a one-page lab report on your results." },
    { name: "due", label: "Due date and time", kind: "datetime", help: "Default: a week from today at 17:00." },
    { name: "marks", label: "Maximum marks", kind: "number", help: "Default: the suggested questions' total, or 10." },
    { name: "questions", label: "Bank questions to suggest", kind: "number", help: "Between 0 and 10. Default 3." },
    { name: "title", label: "Assignment title", kind: "text", max: 160 },
  ],
  input: z.object({
    offering: z.uuid(), topic: z.string().trim().min(2).max(200).optional(), task: z.string().trim().max(1000).optional(),
    due: z.string().trim().regex(dueText, "Enter the due date and time.").optional(),
    marks: z.coerce.number().int().min(1).max(10000).optional(), questions: z.coerce.number().int().min(0).max(10).default(3),
    title: z.string().trim().max(160).optional(),
  }).strict(),
  async options(scope) { return { offerings: (await offerings(scope)).map(row => ({ value: row.id, label: row.label })) }; },
  async plan(context, input) {
    const { scope, timezone } = context;
    const section = await taughtSection(context, input.offering);
    const now = wallNow(timezone);
    const [, dueDay, hour, minute] = dueText.exec(input.due ?? `${addDays(now.slice(0, 10), 7)} 17:00`)!;
    const due = `${dueDay} ${hour}:${minute}`;
    if (!realDay(dueDay)) throw new WorkflowError("Enter a real due date.");
    if (due.replace(" ", "T") <= now) throw new WorkflowError("Choose a due date and time in the future.");

    const plan = await context.call("read_course_plan", () => coursePlan(scope, input.offering));
    if (!plan) throw new WorkflowError("Choose a course section you currently teach.");
    const typed = input.topic?.toLowerCase();
    const planned = typed ? plan.items.find(item => item.topic.toLowerCase().includes(typed) || overlaps(item.topic, words(typed)))
      : plan.items.find(item => item.delivered === 0) ?? plan.items.at(-1);
    const topic = input.topic ?? planned?.topic;
    const planState = { none: "no plan yet", draft: "draft plan", submitted: "plan waiting for department approval", approved: "approved plan", returned: "plan returned for changes" }[plan.state];

    const outcomes = (await context.call("list_course_outcomes", () => courseOutcomes(scope)))
      .filter(row => row.course_id === section.course_id && row.state === "approved");
    const materials = await context.call("list_course_materials", () => courseResources(scope, input.offering));
    const bank = input.questions && topic ? await context.call("list_question_bank", () => bankQuestions(scope)) : [];
    const existing = await context.call("list_course_assignments", () => assignments(scope, undefined, input.offering));

    const terms = topic ? words(topic) : [];
    const usedMaterials = materials.filter(item => overlaps(`${item.title} ${item.note ?? ""}`, terms));
    const picked = bank.filter(item => overlaps(`${item.topic} ${item.prompt}`, terms))
      .sort((a, b) => Number(b.mine) - Number(a.mine) || a.marks - b.marks || a.id.localeCompare(b.id)).slice(0, input.questions);
    const refs = Object.fromEntries(picked.map((item, index) => [`Q${index + 1}`, item.id]));
    const ownOutcomes = (item: BankQuestion) => item.outcomes.filter(outcome => outcome.course_id === section.course_id);
    const fromQuestions = new Set(picked.flatMap(item => ownOutcomes(item).map(outcome => outcome.code)));
    const linked = outcomes.filter(row => fromQuestions.has(row.code) || overlaps(row.statement, terms));
    const marks = input.marks ?? (picked.length ? picked.reduce((sum, item) => sum + item.marks, 0) : 10);
    const clash = existing.filter(item => isoDay(item.deadline, timezone) === dueDay);

    const authority: AgentItem = { title: section.label, detail: `You teach this section now. AURA only prepares the draft; it checks again that you still teach it when you save, and publishing stays with you.`,
      href: `/courses/${input.offering}`, source: "Course sections you currently teach" };
    const sections = [
      { heading: "Your authority for this draft", items: [authority] },
      { heading: "Course plan topic used", empty: topic ? `"${topic}" is not in this section's course plan, so the draft uses the topic you entered.` : "This section has no planned topics yet.",
        items: planned && topic ? [{ title: `${planned.sequence}. ${planned.topic}`, detail: `${planned.delivered ? `Taught in ${plural(planned.delivered, "class", "classes")}` : "Not taught yet"} · ${planState}`,
          href: `/courses/${input.offering}`, source: "Course plan" }] : [] },
      { heading: "Course outcomes", empty: "This course has no approved outcomes yet.",
        items: outcomes.slice(0, 20).map(row => ({ title: `${row.code}${linked.includes(row) ? " · linked in the draft" : ""}`, detail: clip(row.statement, 400),
          href: "/outcomes", source: "Approved course outcomes" })) },
      { heading: "Course materials used", empty: materials.length ? "No course material mentions this topic." : "No materials are shared on this section yet.",
        items: usedMaterials.slice(0, 10).map(item => ({ title: item.title, detail: `Version ${item.version}${item.note ? ` · ${clip(item.note, 200)}` : ""}`,
          href: `/courses/${input.offering}`, source: "Course materials" })) },
      { heading: "Bank questions you may use", empty: input.questions ? "No question in your bank matches this topic." : "You asked for no bank questions.",
        items: picked.map((item, index) => ({ title: `Q${index + 1} · ${item.topic} · ${plural(item.marks, "mark")}`, detail: clip(item.prompt, 400), href: "/questions",
          source: `${item.mine ? "Your question bank" : "Question bank shared in your department"}, version ${item.version}` })) },
      { heading: "Already set in this section", empty: "No other assignments in this section.",
        items: existing.filter(item => item.deadline.getTime() > Date.now()).slice(0, 10).map(item => ({ title: item.title,
          detail: `${item.published_at ? "Published" : "Not yet published"} · Due ${when(item.deadline, timezone)}`, href: `/assignments/${item.id}`, source: "Course assignments" })) },
    ];
    if (!topic) return {
      summary: `No topic to prepare from: ${section.label} has no planned topics yet. Enter a topic to prepare an assignment.`, sections };

    const instructions = [
      `Topic: ${topic}.`,
      `Task: ${input.task ?? (picked.length ? "Answer the questions below, showing your working and explaining each step in your own words."
        : "Write a short response on this topic, showing your working and explaining each step in your own words.")}`,
      usedMaterials.length ? `Use these course materials: ${usedMaterials.slice(0, 5).map(item => item.title).join(", ")}.` : "",
      linked.length ? `This assignment assesses: ${linked.map(row => `${row.code} (${row.statement})`).join("; ")}.` : "",
      "Submit your work on the assignment page before the deadline shown there.",
    ].filter(Boolean).join("\n\n");
    return {
      summary: `An assignment on ${clip(topic, 120)} for ${section.label} is ready for you to edit, due ${dueDay} at ${hour}:${minute}, out of ${plural(marks, "mark")}`
        + `${picked.length ? `, with ${plural(picked.length, "bank question")}` : ""}.${clash.length ? ` ${plural(clash.length, "other assignment is", "other assignments are")} due the same day.` : ""}`,
      sections,
      draft: {
        label: "Assignment", target: `Saved as an unpublished assignment in ${section.label}. Students see it only after you publish it from the assignment page`,
        fields: { offering: input.offering, title: input.title || clip(`${topic} assignment`, 160), due, marks: String(marks), instructions,
          outcomes: linked.map(row => `${row.code} · ${clip(row.statement, 120)}`).join("\n"),
          questions: picked.map((item, index) => `Q${index + 1} · ${item.topic} · ${plural(item.marks, "mark")} · ${clip(item.prompt, 80)}`).join("\n") },
        fieldLabels: { offering: "Course section", title: "Title", due: "Due (date and 24-hour time)", marks: "Maximum marks", instructions: "Instructions for students",
          outcomes: "Course outcomes it assesses (one code per line, from the list above)",
          questions: "Bank questions to include (remove a line to leave one out)" },
        fixed: { offering: section.label },
        hidden: { questions: JSON.stringify(refs) },
      },
    };
  },
  async commit(scope, draft) {
    const offering = z.uuid().parse(draft.fields.offering);
    const title = z.string().trim().min(1, "Enter a title.").max(160, "Keep the title to 160 characters.").parse(draft.fields.title);
    const due = dueText.exec(String(draft.fields.due ?? "").trim());
    if (!due || !realDay(due[1])) throw new WorkflowError("Enter the due date and time like 2026-12-10 17:00.");
    const marks = String(draft.fields.marks ?? "").trim();
    if (!/^\d{1,5}$/.test(marks) || +marks < 1 || +marks > 10000) throw new WorkflowError("Enter maximum marks between 1 and 10000.");
    const instructions = z.string().trim().min(1, "Enter the instructions for students.").max(8000).parse(draft.fields.instructions);
    // Current authority, not the authority at preparation time: a teacher removed from the section is refused here,
    // and createAssignment checks the roster again under lock in its own transaction.
    const [section] = await offerings(scope, offering);
    if (!section) throw unavailableSection();
    const lines = (value: unknown) => String(value ?? "").split(/\r?\n/).map(line => line.trim().split(/\s/)[0]).filter(Boolean);

    const approved = new Map((await courseOutcomes(scope)).filter(row => row.course_id === section.course_id && row.state === "approved").map(row => [row.code, row.id]));
    const codes = [...new Set(lines(draft.fields.outcomes).map(code => code.toUpperCase()))];
    const unknownCode = codes.find(code => !outcomeCode.test(code) || !approved.has(code));
    if (unknownCode) throw new WorkflowError(`${clip(unknownCode, 20)} is not an approved outcome of this course. Use a code from the outcomes list.`);

    const refs = z.record(z.string(), z.uuid()).parse(JSON.parse(draft.hidden?.questions ?? "{}"));
    const kept = [...new Set(lines(draft.fields.questions).map(ref => ref.toUpperCase()))];
    const strange = kept.find(ref => !questionRef.test(ref) || !refs[ref]);
    if (strange) throw new WorkflowError(`${clip(strange, 20)} is not one of the suggested questions. Remove that line or run the assistant again.`);
    const visible = new Map((await bankQuestions(scope)).map(item => [item.id, item]));
    const chosen = kept.map(ref => ({ ref, question: visible.get(refs[ref]) }));
    const gone = chosen.find(item => !item.question);
    if (gone) throw new WorkflowError(`${gone.ref} is no longer in a question bank you can use. Remove that line and try again.`);

    const description = [instructions, ...chosen.length ? ["Questions", ...chosen.map(({ question }, index) =>
      `${index + 1}. ${question!.prompt} (${plural(question!.marks, "mark")} · bank: ${question!.topic} v${question!.version})`)] : []].join("\n\n");
    if (description.length > 10000) throw new WorkflowError("The instructions and questions are too long. Shorten the instructions or leave out a question.");
    const id = await createAssignment(scope, { offering, title, description, deadline: `${due[1]}T${due[2]}:${due[3]}`, marks: Number(marks), file: null,
      outcomes: codes.map(code => approved.get(code)!) });
    return { entity: id, href: `/assignments/${id}`, message: "Unpublished assignment saved. Check it and publish it from the assignment page when it is ready." };
  },
});

export const facultyWorkflowAgents: CatalogAgent[] = [assignmentAssistant];
