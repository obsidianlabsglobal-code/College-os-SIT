import { z } from "zod";
import { WorkflowError } from "../assignments";
import { approvedPlanTopics, instructionalChanges, materialTexts, measurableOfferings, type MeasurableOffering } from "../course-delivery";
import { courseOutcomes, outcomeAttainmentWindows } from "../outcomes";
import { bankLadderQuestions } from "../question-bank";
import { firstTryQuestions, firstTryRates, practiceRecovery } from "../quizzes";
import type { AgentItem } from "../aura/catalog/types";
import type { Scope } from "../scope";
import { defineExperiment, type Comparison, type Experiment, type ExperimentContext, type Metric } from "./types";
import { viewerLocale } from "../locale-format";

// INV-003, INV-004, INV-005, INV-013: learning experiments. Each reads only through access-checked domain readers that
// return counts or course content within the caller's scope, and reports aggregates. None claims its hypothesis is proven.

const measurers = ["faculty", "hod", "admin", "principal"] as const;
const offeringField = { name: "offering", label: "Course", kind: "select", optionsFrom: "offerings", help: "Leave empty to measure every course you can see." } as const;
const offeringOptions = async (scope: Scope) => ({ offerings: (await measurableOfferings(scope)).map(row => ({ value: row.id, label: row.label })) });
const percentInput = (fallback: number, min = 1, max = 100) => z.coerce.number().int().min(min).max(max).default(fallback);

const percent = (part: number, whole: number) => whole ? Math.round(1000 * part / whole) / 10 : null;
const rate = (part: number, whole: number, what: string, detail: string): Metric => ({ value: percent(part, whole), unit: "%", detail: whole ? detail : `No ${what} to count yet.` });
const none = (detail: string): Metric => ({ value: null, unit: "", detail });
const cut = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// The courses a measurement covers: one chosen course, or every course the caller may measure.
async function coursesFor(context: ExperimentContext, offering: string | undefined) {
  const all = await context.call("measurable_offerings", () => measurableOfferings(context.scope));
  if (offering && !all.some(row => row.id === offering)) throw new WorkflowError("Choose a course you can measure.");
  return new Map<string, MeasurableOffering>(all.map(row => [row.id, row]));
}

// Deterministic word matching for topics and outcome terms: lower case, common words dropped, a short stem so that
// "recursion" and "recursive" match. Explainable by listing the shared words.
const stop = new Set(("a an and are as at be by can do does for from has have how in into is it its of on or that the their them then this to was what when "
  + "where which who why will with use using used able student students explain describe identify apply course write given each").split(" "));
const stem = (word: string) => (word.length > 4 ? word.replace(/(es|s)$/, "") : word).slice(0, 6);
function terms(text: string) {
  const found = new Map<string, string>();
  for (const word of text.toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []) if (word.length >= 3 && !stop.has(word) && !found.has(stem(word))) found.set(stem(word), word);
  return found;
}
const shared = (a: Map<string, string>, b: Map<string, string>) => [...a.keys()].filter(key => b.has(key)).map(key => a.get(key)!);

// ---- INV-003 Learning Recovery Engine ----
const recovery = defineExperiment({
  id: "INV-003", key: "learning-recovery", label: "Learning recovery",
  hypothesis: "Students who score low on a first practice try and then practise the questions they missed recover more than students who get only the usual support.",
  baseline: "Today a low practice score stays as it is unless the student chooses to try again; teachers see only overall counts per question.",
  prototype: "Each low first try becomes a targeted practice set of the questions the student missed; a second try reassesses exactly those questions, and later graded work on the course outcomes is compared for students who practised and those who did not.",
  failureCondition: "Students who practised the missed questions show no better reassessment or outcome attainment than students who did not.",
  roles: measurers,
  participation: { roles: ["student"], explanation: "If you join, your practice quiz tries and your later marks on course outcomes are counted, only as part of totals, to test whether targeted practice helps. Nobody sees your name in the results. You can withdraw at any time and your records stop counting at once." },
  version: 1, mode: "deterministic",
  tools: ["measurable_offerings", "practice_recovery", "first_try_questions"],
  fields: [offeringField, { name: "threshold", label: "Low score below (%)", kind: "number", help: "First tries scoring below this percentage need recovery. Usually 60." }],
  input: z.object({ offering: z.uuid().optional(), threshold: percentInput(60) }).strict(),
  options: offeringOptions,
  async measure(context, input) {
    await coursesFor(context, input.offering);
    const students = (await context.participants()).filter(row => row.role === "student").map(row => row.account);
    const data = await context.call("practice_recovery", () => practiceRecovery(context.scope, { offering: input.offering, threshold: input.threshold, students }));
    const questions = await context.call("first_try_questions", () => firstTryQuestions(context.scope, { offering: input.offering, students }));
    const { practised, usual } = data;
    const comparisons: Comparison[] = [
      { measure: "Course outcome results met on later graded work", better: "higher",
        baseline: rate(usual.outcome.attained, usual.outcome.assessed, "graded outcome results", `${usual.outcome.attained} of ${usual.outcome.assessed} results, ${plural(usual.students, "student")} who did not practise again`),
        prototype: rate(practised.outcome.attained, practised.outcome.assessed, "graded outcome results", `${practised.outcome.attained} of ${practised.outcome.assessed} results, ${plural(practised.students, "student")} who practised`) },
      { measure: "Missed questions right on the next try", better: "higher",
        baseline: none("Without another try there is no new evidence on the missed questions."),
        prototype: rate(practised.missedNowCorrect, practised.missed, "missed questions", `${practised.missedNowCorrect} of ${practised.missed} missed questions`) },
      { measure: "Low first tries brought up to the threshold", better: "higher",
        baseline: none("With usual support the low first try remains the latest evidence."),
        prototype: rate(practised.recovered, practised.pairs, "practised tries", `${practised.recovered} of ${practised.pairs} low first tries`) },
      { measure: "Average change in practice score", better: "higher",
        baseline: none("No reassessment, so no change can be measured."),
        prototype: practised.pairs ? { value: Math.round(10 * practised.gainPoints / practised.pairs) / 10, unit: "points", detail: `Across ${plural(practised.pairs, "reassessment")}` } : none("No reassessments yet.") },
    ];
    const missedMost = questions.filter(row => row.attempted > row.correct)
      .sort((a, b) => (b.attempted - b.correct) - (a.attempted - a.correct) || a.position - b.position).slice(0, 8);
    const sections = [{ heading: "Questions most often missed on the first try", empty: "No missed questions among students who joined.",
      items: missedMost.map(row => ({ title: `${row.title} · question ${row.position}`, detail: `${cut(row.prompt, 300)} Missed on ${row.attempted - row.correct} of ${row.attempted} first tries.`, source: "Practice quiz results" })) }];
    const serialized = JSON.stringify(sections);
    return {
      summary: `${data.below} of ${plural(data.firstTries, "first try", "first tries")} by students who joined scored below ${input.threshold}%. ${practised.pairs} were followed by targeted practice and a second try; ${usual.pairs} were not.`,
      comparisons,
      guardrails: [
        { label: "Only students who joined are counted", ok: true, detail: `${plural(students.length, "student")} joined. ${plural(data.excludedFirstTries, "first try", "first tries")} by students who have not joined were left out.` },
        { label: "Groups are large enough to compare", ok: practised.students >= 5 && usual.students >= 5,
          detail: `${plural(practised.students, "student")} practised and ${plural(usual.students, "student")} did not; at least 5 in each are needed before a difference means anything.` },
        { label: "No names leave the aggregate", ok: students.every(account => !serialized.includes(account)), detail: "The result holds counts and question text only." },
      ],
      sections, sampleSize: data.firstTries,
      limits: [
        "Students chose whether to practise again, so the two groups may differ in ways these numbers cannot show; a difference is not proof that practice caused recovery.",
        "Needs an opt-in pilot with enough students in both groups to evaluate learning gains.",
        "Only teacher-published practice quizzes and published marks on outcome-tagged work are counted.",
      ],
    };
  },
});

// ---- INV-004 Socratic Blind-Spot Navigator ----
type Ladder = { topic: string; label: string; steps: { kind: "outcome" | "question"; id: string; text: string }[]; weak: { attempted: number; correct: number }[] };
const navigator = defineExperiment({
  id: "INV-004", key: "blind-spot-navigator", label: "Blind-spot question ladders",
  hypothesis: "Grouping first-try mistakes by course topic and answering each weak topic with a ladder of approved questions reveals concept gaps that teachers can correct.",
  baseline: "Today a teacher sees how many students got each practice question right on the first try, one question at a time, with no link to a course topic.",
  prototype: "Each practice question is linked to a question bank topic by shared words; each weak topic gets a ladder that starts from the matching approved course outcome and climbs through approved bank questions from fewest to most marks.",
  failureCondition: "The topic links are wrong too often, or the ladders do not lead students to correct the gaps they reveal.",
  roles: measurers, version: 1, mode: "model",
  tools: ["measurable_offerings", "first_try_questions", "bank_ladder_questions", "course_outcomes"],
  fields: [offeringField, { name: "threshold", label: "Weak below (%)", kind: "number", help: "Questions answered right on the first try by fewer than this percentage of students are weak spots. Usually 60." }],
  input: z.object({ offering: z.uuid().optional(), threshold: percentInput(60) }).strict(),
  options: offeringOptions,
  async measure(context, input) {
    const byId = await coursesFor(context, input.offering);
    const questions = (await context.call("first_try_questions", () => firstTryQuestions(context.scope, { offering: input.offering }))).filter(row => row.attempted > 0);
    const bank = await context.call("bank_ladder_questions", () => bankLadderQuestions(context.scope));
    const outcomes = (await context.call("course_outcomes", () => courseOutcomes(context.scope))).filter(row => row.state === "approved");
    const approvedOutcomes = new Set(outcomes.map(row => row.id)), bankIds = new Set(bank.map(row => row.id));
    const topics = new Map<string, { topic: string; words: Map<string, string> }[]>();
    for (const row of bank) {
      const list = topics.get(row.department_id) ?? [];
      if (!list.some(item => item.topic === row.topic)) list.push({ topic: row.topic, words: terms(row.topic) });
      topics.set(row.department_id, list);
    }
    const weak = (row: { attempted: number; correct: number }) => 100 * row.correct / row.attempted < input.threshold;
    const ladders = new Map<string, Ladder>(), unmatched: typeof questions = [], links: string[][] = [];
    let wrong = 0, traced = 0;
    for (const row of questions) {
      const course = byId.get(row.offering_id);
      wrong += row.attempted - row.correct;
      const words = terms(row.prompt);
      const best = course && (topics.get(course.department_id) ?? []).map(item => ({ ...item, common: shared(item.words, words) }))
        .filter(item => item.common.length).sort((a, b) => b.common.length - a.common.length || a.topic.localeCompare(b.topic))[0];
      if (!best || !course) { if (weak(row)) unmatched.push(row); continue; }
      traced += row.attempted - row.correct;
      links.push(best.common);
      if (!weak(row)) continue;
      const key = `${course.course_id}|${course.department_id}|${best.topic}`;
      let ladder = ladders.get(key);
      if (!ladder) {
        const steps: Ladder["steps"] = outcomes.filter(item => item.course_id === course.course_id && shared(best.words, terms(item.statement)).length)
          .slice(0, 2).map(item => ({ kind: "outcome" as const, id: item.id, text: `${item.code}: ${item.statement}` }));
        for (const item of bank.filter(q => q.department_id === course.department_id && q.topic === best.topic).slice(0, 4))
          steps.push({ kind: "question", id: item.id, text: `${item.prompt} (${plural(item.marks, "mark")})` });
        ladder = { topic: best.topic, label: course.label.split(" · ")[0], steps, weak: [] };
        ladders.set(key, ladder);
      }
      ladder.weak.push(row);
    }
    const weakTopics = [...ladders.values()], weakRows = questions.filter(weak);
    const ready = weakTopics.filter(item => item.steps.length >= 2 && item.steps.some(step => step.kind === "question")).length;
    const steps = weakTopics.flatMap(item => item.steps);
    const ladderItems: AgentItem[] = weakTopics.map(item => {
      const attempted = item.weak.reduce((sum, row) => sum + row.attempted, 0), right = item.weak.reduce((sum, row) => sum + row.correct, 0);
      const path = item.steps.length ? item.steps.map((step, i) => `${i + 1}. ${step.kind === "outcome" ? "Outcome" : "Question"}: ${step.text}`).join(" ") : "No approved question on this topic yet.";
      return { title: `${item.topic} · ${item.label}`, detail: cut(`${attempted - right} of ${attempted} first answers were wrong across ${plural(item.weak.length, "question")}. Ladder: ${path}`, 600),
        source: "Question bank topic, approved course outcomes and practice quiz results" };
    });
    return {
      summary: `${plural(weakRows.length, "practice question")} fell below ${input.threshold}% right on the first try; they group into ${plural(weakTopics.length, "weak topic")}, ${ready} with a ready question ladder.`,
      comparisons: [
        { measure: "Weak spots a teacher has to review", better: "lower",
          baseline: { value: weakRows.length, unit: "", detail: "Weak questions, each reviewed on its own" },
          prototype: { value: weakTopics.length + unmatched.length, unit: "", detail: `${plural(weakTopics.length, "weak topic")} and ${plural(unmatched.length, "question")} with no matching topic` } },
        { measure: "Wrong first answers linked to a course topic", better: "higher",
          baseline: wrong ? { value: 0, unit: "%", detail: "Practice questions carry no topic today." } : none("No wrong first answers yet."),
          prototype: rate(traced, wrong, "wrong first answers", `${traced} of ${wrong} wrong first answers`) },
        { measure: "Weak topics with a ready question ladder", better: "higher",
          baseline: none("No follow-up question path is assembled today."),
          prototype: rate(ready, weakTopics.length, "weak topics", `${ready} of ${weakTopics.length} weak topics have at least two steps, one a bank question`) },
      ],
      guardrails: [
        { label: "Every ladder step has an approved source", ok: steps.length ? steps.every(step => step.kind === "outcome" ? approvedOutcomes.has(step.id) : bankIds.has(step.id)) : null,
          detail: "Steps come only from approved course outcomes and question bank questions released to you." },
        { label: "Each topic link shows its shared words", ok: links.length ? links.every(words => words.length > 0) : null,
          detail: links.length ? `${plural(links.length, "question")} linked; every link names at least one word shared with its topic.` : "No question was linked to a topic." },
        { label: "Weak spots rest on at least 3 first tries", ok: weakRows.length ? weakRows.every(row => row.attempted >= 3) : null,
          detail: `${plural(weakRows.filter(row => row.attempted < 3).length, "weak question")} with fewer than 3 first tries.` },
      ],
      sections: [
        { heading: "Weak topics and their question ladders", items: ladderItems.slice(0, 40), empty: "No weak topic was found." },
        { heading: "Weak questions with no matching topic", empty: "Every weak question was linked to a topic.",
          items: unmatched.slice(0, 20).map(row => ({ title: `${row.title} · question ${row.position}`, detail: `Right on ${row.correct} of ${row.attempted} first tries. No question bank topic shares its words.`, source: "Practice quiz results" })) },
      ],
      sampleSize: questions.reduce((sum, row) => sum + row.attempted, 0),
      limits: [
        "Whether guided questioning helps students correct the gaps needs an opt-in pilot with students.",
        "Topic links use shared words, so they can miss a link or make a wrong one; teachers should check each link.",
        "Only first tries of published practice quizzes are counted.",
      ],
      needsModel: "Turning a ladder into a guided conversation that adapts to each answer needs an approved AI model. The weak topics and question order shown here are computed without one.",
    };
  },
});

// ---- INV-005 Knowledge Compression and Learning Studio ----
const sentencesOf = (text: string) => text.split(/(?<=[.!?])\s+|\n+/).map(line => line.trim()).filter(Boolean);
const wordCount = (text: string) => (text.match(/\S+/g) ?? []).length;
type Coverage = { terms: Map<string, string>; full: Set<string>; outline: Set<string>; topics: { words: Map<string, string>; full: boolean; outline: boolean }[] };
const compression = defineExperiment({
  id: "INV-005", key: "knowledge-compression", label: "Compressed course outlines",
  hypothesis: "A short outline drawn from approved course materials keeps most of what the course outcomes ask for while cutting how much a student must read.",
  baseline: "Today students read each course material in full; nothing shows which parts carry the course outcomes.",
  prototype: "Each current text material is cut to an outline of its own sentences that carry the most approved outcome terms and plan topics, within a set share of its length, and checked for how many outcome terms it keeps.",
  failureCondition: "Outlines drop too many outcome terms or plan topics to stay faithful, or students understand no more from them.",
  roles: measurers, version: 1, mode: "model",
  tools: ["measurable_offerings", "material_texts", "approved_plan_topics", "course_outcomes"],
  fields: [offeringField, { name: "share", label: "Outline length (% of the original)", kind: "number", help: "Between 10 and 60. Usually 25." }],
  input: z.object({ offering: z.uuid().optional(), share: percentInput(25, 10, 60) }).strict(),
  options: offeringOptions,
  async measure(context, input) {
    await coursesFor(context, input.offering);
    const materials = await context.call("material_texts", () => materialTexts(context.scope, input.offering));
    const plans = await context.call("approved_plan_topics", () => approvedPlanTopics(context.scope, input.offering));
    const allOutcomes = await context.call("course_outcomes", () => courseOutcomes(context.scope));
    const outcomes = allOutcomes.filter(row => row.state === "approved");
    const readable = materials.filter(row => row.text?.trim()), unread = materials.filter(row => !row.text?.trim());
    const coverage = new Map<string, Coverage>(), items: AgentItem[] = [];
    let fullWords = 0, outlineWords = 0, quoted = true;
    for (const material of readable) {
      let course = coverage.get(material.offering_id);
      if (!course) {
        course = { terms: new Map(outcomes.filter(row => row.course_id === material.course_id).flatMap(row => [...terms(row.statement)])), full: new Set(), outline: new Set(),
          topics: plans.filter(row => row.offering_id === material.offering_id).map(row => ({ words: terms(row.topic), full: false, outline: false })) };
        coverage.set(material.offering_id, course);
      }
      const known = course, text = material.text!, topicWords = new Set(known.topics.flatMap(topic => [...topic.words.keys()]));
      const sentences = sentencesOf(text).map((line, index) => {
        const keys = [...terms(line).keys()];
        return { line, index, keys, words: wordCount(line), score: 2 * keys.filter(key => known.terms.has(key)).length + keys.filter(key => topicWords.has(key)).length };
      });
      const words = sentences.reduce((sum, row) => sum + row.words, 0), budget = Math.max(1, Math.round(words * input.share / 100));
      const chosen: typeof sentences = [];
      let used = 0;
      for (const row of [...sentences].sort((a, b) => b.score - a.score || a.index - b.index)) {
        if (row.score === 0) break;
        if (!chosen.length || used + row.words <= budget) { chosen.push(row); used += row.words; }
      }
      if (!chosen.length && sentences.length) { chosen.push(sentences[0]); used = sentences[0].words; }
      chosen.sort((a, b) => a.index - b.index);
      quoted &&= chosen.every(row => text.includes(row.line));
      fullWords += words; outlineWords += used;
      const fullKeys = new Set(sentences.flatMap(row => row.keys)), outlineKeys = new Set(chosen.flatMap(row => row.keys));
      for (const key of fullKeys) if (known.terms.has(key)) known.full.add(key);
      for (const key of outlineKeys) if (known.terms.has(key)) known.outline.add(key);
      for (const topic of known.topics) {
        topic.full ||= [...topic.words.keys()].some(key => fullKeys.has(key));
        topic.outline ||= [...topic.words.keys()].some(key => outlineKeys.has(key));
      }
      items.push({ title: `${material.title} (version ${material.version})`, detail: cut(chosen.map(row => row.line).join(" "), 600),
        source: `Course material, version ${material.version}, cut from ${words} to ${used} words`,
        ...(context.scope.role === "faculty" ? { href: `/courses/${material.offering_id}` } : {}) });
    }
    const courses = [...coverage.values()], topics = courses.flatMap(row => row.topics);
    const totalTerms = courses.reduce((sum, row) => sum + row.terms.size, 0), fullTerms = courses.reduce((sum, row) => sum + row.full.size, 0);
    const outlineTerms = courses.reduce((sum, row) => sum + row.outline.size, 0), left = allOutcomes.length - outcomes.length;
    const topicsFull = topics.filter(row => row.full).length, topicsOutline = topics.filter(row => row.outline).length;
    return {
      summary: `${plural(readable.length, "text material")} cut from ${fullWords} to ${outlineWords} words, keeping ${outlineTerms} of the ${fullTerms} outcome terms the materials cover.`,
      comparisons: [
        { measure: "Words to read", better: "lower", baseline: { value: fullWords, unit: "words", detail: "The full current materials" },
          prototype: { value: outlineWords, unit: "words", detail: `Outlines at about ${input.share}% of the original` } },
        { measure: "Course outcome terms covered", better: "higher",
          baseline: rate(fullTerms, totalTerms, "approved outcome terms", `${fullTerms} of ${totalTerms} terms from approved outcomes`),
          prototype: rate(outlineTerms, totalTerms, "approved outcome terms", `${outlineTerms} of ${totalTerms} terms from approved outcomes`) },
        { measure: "Approved plan topics mentioned", better: "higher",
          baseline: rate(topicsFull, topics.length, "approved plan topics", `${topicsFull} of ${topics.length} topics`),
          prototype: rate(topicsOutline, topics.length, "approved plan topics", `${topicsOutline} of ${topics.length} topics`) },
      ],
      guardrails: [
        { label: "Every outline line is quoted from a current material", ok: readable.length ? quoted : null, detail: "Outlines only select sentences; they add no words of their own." },
        { label: "The outline keeps at least 80% of the outcome terms the materials cover", ok: fullTerms ? outlineTerms >= 0.8 * fullTerms : null,
          detail: fullTerms ? `${outlineTerms} of ${fullTerms} kept.` : "The materials contain no approved outcome terms yet." },
        { label: "Only approved outcomes and plans are used", ok: true,
          detail: `${plural(left, "outcome")} awaiting or returned by the department ${left === 1 ? "was" : "were"} left out; plan topics count only once approved.` },
      ],
      sections: [
        { heading: "Compressed outlines", items: items.slice(0, 40), empty: "No current text material to outline." },
        { heading: "Materials not read", empty: "Every current material was read.",
          items: unread.slice(0, 40).map(row => ({ title: `${row.title} (version ${row.version})`, detail: "PDF materials are counted but not read in this measurement.", source: "Course material" })) },
      ],
      sampleSize: readable.length,
      limits: [
        "Coverage of outcome terms stands in for fidelity; it cannot show whether the meaning is kept.",
        "Whether students understand more from an outline needs an opt-in pilot with comprehension checks.",
        "PDF materials are not read.",
      ],
      needsModel: "Plain-language summaries, worked examples and comprehension questions need an approved AI model. These outlines only select sentences already in the approved materials.",
    };
  },
});

// ---- INV-013 Faculty Teaching Improvement Loop ----
const changeTitle = (kind: "material" | "plan" | "rubric", title: string, version: number | null) => kind === "material" ? `Course material “${title}” revised to version ${version}`
  : kind === "plan" ? `Course plan revised (revision ${version}) and approved` : `Rubric changed on “${title}”`;
const changeSources = { material: "Course material version history", plan: "Course plan approval", rubric: "Assignment rubric record" } as const;
const teaching = defineExperiment({
  id: "INV-013", key: "teaching-improvement", label: "Teaching improvement loop",
  hypothesis: "Instructional changes linked to their source records are followed by better first-try practice results and outcome attainment in the same course.",
  baseline: "Today material versions, plan revisions and rubric changes sit in separate records, with no view of how students did before and after them.",
  prototype: "Every dated change is linked to its source record, and each course is split at its first change to compare first-try practice results and outcome attainment before and after.",
  failureCondition: "Results after source-linked changes are no better than before, or changes cannot be traced to their sources.",
  roles: measurers, version: 1, mode: "deterministic",
  tools: ["measurable_offerings", "instructional_changes", "first_try_rates", "outcome_attainment"],
  fields: [offeringField],
  input: z.object({ offering: z.uuid().optional() }).strict(),
  options: offeringOptions,
  async measure(context, input) {
    const byId = await coursesFor(context, input.offering);
    const changes = await context.call("instructional_changes", () => instructionalChanges(context.scope, input.offering));
    const first = new Map<string, Date>();
    for (const change of changes) if (!first.has(change.offering_id) || change.at < first.get(change.offering_id)!) first.set(change.offering_id, change.at);
    const splits = [...first].map(([offering, at], index) => ({ offering, at, index }));
    const windows = splits.flatMap(row => [{ group: `before-${row.index}`, offering: row.offering, from: null, until: row.at },
      { group: `after-${row.index}`, offering: row.offering, from: row.at, until: null }]);
    const rates = await context.call("first_try_rates", () => firstTryRates(context.scope, windows));
    const attainment = await context.call("outcome_attainment", () => outcomeAttainmentWindows(context.scope, windows.map(row => ({ ...row, student: null }))));
    const side = (prefix: "before" | "after", index?: number) => {
      const match = (group: string) => index === undefined ? group.startsWith(`${prefix}-`) : group === `${prefix}-${index}`;
      const r = rates.filter(row => match(row.group)), a = attainment.filter(row => match(row.group));
      return { answers: r.reduce((s, row) => s + row.answers, 0), correct: r.reduce((s, row) => s + row.correct, 0),
        assessed: a.reduce((s, row) => s + row.assessed, 0), attained: a.reduce((s, row) => s + row.attained, 0) };
    };
    const before = side("before"), after = side("after");
    const date = (value: Date) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: context.timezone }).format(value);
    const link = (offering: string) => context.scope.role === "faculty" ? { href: `/courses/${offering}` } : {};
    const course = (offering: string) => byId.get(offering)?.label ?? "Course";
    const show = (part: number, whole: number) => whole ? `${percent(part, whole)}%` : "none yet";
    return {
      summary: `${plural(changes.length, "instructional change")} across ${plural(splits.length, "course")}, each course compared before and after its first change.`,
      comparisons: [
        { measure: "Practice answers right on the first try", better: "higher",
          baseline: rate(before.correct, before.answers, "first-try answers before a change", `${before.correct} of ${before.answers} answers before the first change`),
          prototype: rate(after.correct, after.answers, "first-try answers after a change", `${after.correct} of ${after.answers} answers after it`) },
        { measure: "Course outcome results met on graded work", better: "higher",
          baseline: rate(before.attained, before.assessed, "graded outcome results before a change", `${before.attained} of ${before.assessed} results on work due before the first change`),
          prototype: rate(after.attained, after.assessed, "graded outcome results after a change", `${after.attained} of ${after.assessed} results on work due after it`) },
      ],
      guardrails: [
        { label: "Every change links to its source record", ok: changes.length ? changes.every(row => Boolean(row.source_id && row.title && changeSources[row.kind])) : null,
          detail: "Material versions, approved plan revisions and rubric records only." },
        { label: "Each course is compared with itself", ok: splits.length ? windows.every(row => first.has(row.offering)) : null,
          detail: "Before and after come from the same course, split at its first recorded change." },
        { label: "Evidence exists on both sides of a change", ok: splits.length ? before.answers + before.assessed > 0 && after.answers + after.assessed > 0 : null,
          detail: `${plural(before.answers + before.assessed, "result")} before and ${plural(after.answers + after.assessed, "result")} after.` },
      ],
      sections: [
        { heading: "Instructional changes", empty: "No instructional change has been recorded yet.",
          items: changes.slice(-40).map(row => ({ title: changeTitle(row.kind, row.title, row.version), detail: `${course(row.offering_id)} · ${date(row.at)}${row.note ? ` · ${cut(row.note, 300)}` : ""}`,
            source: changeSources[row.kind], ...link(row.offering_id) })) },
        { heading: "Each course before and after its first change", empty: "No course has a recorded change yet.",
          items: splits.slice(0, 40).map(row => {
            const b = side("before", row.index), a = side("after", row.index);
            return { title: course(row.offering), detail: `First change ${date(row.at)}. Right on the first try: ${show(b.correct, b.answers)} before, ${show(a.correct, a.answers)} after. Outcome results met: ${show(b.attained, b.assessed)} before, ${show(a.attained, a.assessed)} after.`,
              source: "Practice quiz results and published marks on outcome-tagged work", ...link(row.offering) };
          }) },
      ],
      sampleSize: before.answers + after.answers + before.assessed + after.assessed,
      // Design Bible row 335: the teaching loop, measured before a change, the change, measured after, then a person decides.
      visual: changes.length ? { kind: "loop" as const, title: "Teaching loop: measure, change, measure again",
        note: "The same courses on both sides, split at each course's first recorded change. The loop closes with a person's decision, not with these numbers.",
        steps: [{ label: "Before a change", value: `${show(before.correct, before.answers)} right first try · ${show(before.attained, before.assessed)} outcomes met` },
          { label: "Change recorded", value: `${plural(changes.length, "change")} in ${plural(splits.length, "course")}` },
          { label: "After the change", value: `${show(after.correct, after.answers)} right first try · ${show(after.attained, after.assessed)} outcomes met` },
          { label: "Decide", value: "Keep, revise or stop the change" }] } : undefined,
      limits: [
        "Other things change at the same time (students, term timing, assessment difficulty), so a difference is not proof that the change helped.",
        "Rubric changes are known only from when this system recorded them; plan revisions are dated by their approval.",
        "Needs a pilot over several terms with teachers who choose which changes to test.",
      ],
    };
  },
});

export const learningExperiments: Experiment[] = [recovery, navigator, compression, teaching];
