import { WorkflowError } from "../../assignments";
import { researchProjects } from "../../faculty-records";
import { actionMeasures, createAction, improvementActions } from "../../improvement";
import { meetings } from "../../meetings";
import { institutionOpportunities, kinds } from "../../opportunities";
import { courseOutcomes, offeringAttainment, outcomeChoices, programmeOutcomes } from "../../outcomes";
import { publishedPolicies, type PolicyKind } from "../../policies";
import { campusOperations, institutionSummary, latestDigest, operationsReport, qualityIndicators, resourcePlanning } from "../../reporting";
import { institutionOpenings } from "../../research-openings";
import { z } from "zod";
import { count, defineAgent, formatDate, localDate, optionalText, plural, type AgentTool, type CatalogAgent, type PreviewItem, type PreviewSection } from "./types";
import { collegeDay } from "../../time-format";

// AURA catalog · leadership (AGEX). Principal-facing agents over records leadership may already read.

const operations: AgentTool<Awaited<ReturnType<typeof operationsReport>>> = {
  name: "read_service_queue", domainService: "operationsReport", permission: "Principal or office membership",
  run: ({ scope }) => operationsReport(scope), count: row => (row ? 1 : 0),
};
const estate: AgentTool<Awaited<ReturnType<typeof campusOperations>>> = {
  name: "read_estate_repairs", domainService: "campusOperations", permission: "Principal or office membership",
  run: ({ scope }) => campusOperations(scope), count: row => row?.critical.length ?? 0,
};
const actions: AgentTool<Awaited<ReturnType<typeof improvementActions>>> = {
  name: "read_improvement_actions", domainService: "improvementActions", permission: "Creator, owner or principal",
  run: ({ scope }) => improvementActions(scope),
};
const summaryTool: AgentTool<Awaited<ReturnType<typeof institutionSummary>>> = {
  name: "read_institution_summary", domainService: "institutionSummary", permission: "Principal membership",
  run: ({ scope }) => institutionSummary(scope),
};
const indicatorsTool: AgentTool<Awaited<ReturnType<typeof qualityIndicators>>> = {
  name: "read_quality_indicators", domainService: "qualityIndicators", permission: "Principal or office membership",
  run: ({ scope }) => qualityIndicators(scope),
};
const digestTool: AgentTool<Awaited<ReturnType<typeof latestDigest>>> = {
  name: "read_weekly_digest", domainService: "latestDigest", permission: "Principal or office membership",
  run: ({ scope }) => latestDigest(scope), count: row => (row ? 1 : 0),
};
const roomsTool: AgentTool<Awaited<ReturnType<typeof resourcePlanning>>> = {
  name: "read_room_planning", domainService: "resourcePlanning", permission: "Principal or office membership",
  run: ({ scope }) => resourcePlanning(scope), count: row => row?.rooms.length ?? 0,
};
const policiesTool: AgentTool<Awaited<ReturnType<typeof publishedPolicies>>> = {
  name: "read_published_policies", domainService: "publishedPolicies", permission: "Current member; approved versions only",
  run: ({ scope }) => publishedPolicies(scope),
};
const programmeTool: AgentTool<Awaited<ReturnType<typeof programmeOutcomes>>> = {
  name: "read_programme_outcomes", domainService: "programmeOutcomes", permission: "Current member",
  run: ({ scope }) => programmeOutcomes(scope),
};
const courseOutcomesTool: AgentTool<Awaited<ReturnType<typeof courseOutcomes>>> = {
  name: "read_course_outcomes", domainService: "courseOutcomes", permission: "Teacher, department head, office or principal",
  run: ({ scope }) => courseOutcomes(scope),
};
const offeringsTool: AgentTool<Awaited<ReturnType<typeof outcomeChoices>>> = {
  name: "read_outcome_offerings", domainService: "outcomeChoices", permission: "Teacher, department head or principal",
  run: ({ scope }) => outcomeChoices(scope), count: row => row.offerings.length,
};
const attainmentTool: AgentTool<Awaited<ReturnType<typeof offeringAttainment>>> = {
  name: "read_outcome_attainment", domainService: "offeringAttainment", permission: "Teacher of the offering, department head or principal",
  run: ({ scope }, offering) => offeringAttainment(scope, String(offering)), count: rows => rows?.length ?? 0,
};
const listingsTool: AgentTool<Awaited<ReturnType<typeof institutionOpportunities>>> = {
  name: "read_open_opportunities", domainService: "institutionOpportunities", permission: "Principal or office membership; open verified listings",
  run: ({ scope }) => institutionOpportunities(scope),
};
const openingsTool: AgentTool<Awaited<ReturnType<typeof institutionOpenings>>> = {
  name: "read_research_openings", domainService: "institutionOpenings", permission: "Principal; openings disclosed to the institution",
  run: ({ scope }) => institutionOpenings(scope),
};
const projectsTool: AgentTool<Awaited<ReturnType<typeof researchProjects>>> = {
  name: "read_research_projects", domainService: "researchProjects", permission: "Principal; approved projects disclosed to the institution",
  run: ({ scope }) => researchProjects(scope),
};
const meetingsTool: AgentTool<Awaited<ReturnType<typeof meetings>>> = {
  name: "read_meetings", domainService: "meetings", permission: "Organizer or participant",
  run: ({ scope }) => meetings(scope),
};

const unavailableRecords = () => new WorkflowError("These records are unavailable in this workspace.");
const clip = (value: string, max: number) => value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;
/** Today's date in the college's time zone, as YYYY-MM-DD. */
const today = (now: Date, timezone = "Asia/Kolkata") => new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(now);
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);
const hoursText = (hours: number | null) => hours === null ? "no records" : `${hours} hours`;
const daysText = (hours: number | null) => hours === null ? "" : `, oldest waiting ${Math.round(hours / 24)} days`;

/** Plain text of the sections, for a briefing that can be copied as it stands. */
const asText = (title: string, summary: string, sections: PreviewSection[]) => clip([title, "", summary, ...sections.flatMap(section =>
  ["", section.heading, ...(section.items.length ? section.items.map(item => `- ${item.title}: ${item.detail}`) : [`- ${section.empty ?? "Nothing recorded."}`])])].join("\n"), 6000);

/** AGEX-001: a dated, factual briefing built only from leadership's existing reports, each figure with what it counts. */
export const executiveBriefing = defineAgent({
  id: "aura.leadership.executive-briefing", registryId: "AGEX-001", area: "leadership", version: 1,
  label: "Executive briefing", description: "A dated, factual briefing on teaching, quality, services, estate and improvement work, each figure with what it counts.",
  roles: ["principal"], generation: "deterministic",
  input: z.object({}).strict(), fields: [], tools: [summaryTool, operations, indicatorsTool, estate, actions, digestTool], maxToolCalls: 6,
  async prepare({ call, query, now }) {
    const [[institution], queue, indicators, repairs, plan, digest] = await Promise.all([call(summaryTool), call(operations), call(indicatorsTool),
      call(estate), call(actions), call(digestTool)]);
    if (!institution || !queue || !repairs) throw unavailableRecords();
    const measures = actionMeasures(plan);
    const overdue = plan.filter(action => action.overdue);
    const dated = formatDate(now);
    const sections: PreviewSection[] = [
      { heading: "Teaching and results", items: [
        { title: `Published assignments: ${institution.assignments}`, detail: "Assignments released to students, all time.", href: `/overview?${query}` },
        { title: `Submissions: ${institution.submissions}`, detail: "Student submissions received, all time.", href: `/overview?${query}` },
        { title: `Submissions with a published result: ${institution.results}`, detail: "Submissions that have at least one published result, all time.", href: `/overview?${query}` },
      ] },
      { heading: "Quality indicators", empty: "No indicator could be calculated.", items: indicators.map(indicator => ({
        title: `${indicator.name}: ${indicator.value}`, detail: clip(`${indicator.definition} Limit: ${indicator.limitation}`, 590), href: `/overview?${query}`, tone: "info" as const })) },
      { heading: "Service requests", items: [
        { title: `Open now: ${queue.open}`, detail: `${queue.unassigned} with nobody assigned${daysText(queue.oldest_open_hours)}. Open means submitted or in progress.`,
          href: `/requests?${query}`, tone: queue.unassigned ? "attention" : "ok" },
        { title: `Closed in the last 30 days: ${queue.resolved_30d + queue.declined_30d}`, detail: `${queue.resolved_30d} resolved and ${queue.declined_30d} declined; median time to an outcome ${hoursText(queue.median_resolution_hours)}.`,
          href: `/requests?${query}` },
        { title: `Corrections in the last 30 days: ${queue.attendance_corrections_30d + queue.grade_corrections_30d}`,
          detail: `${queue.attendance_corrections_30d} attendance corrections and ${queue.grade_corrections_30d} result corrections; ${plural(queue.reopened_30d, "case")} reopened.`,
          href: `/overview?${query}`, tone: queue.reopened_30d ? "attention" : "info" },
      ] },
      { heading: "Estate repairs", items: [
        { title: `Open repairs: ${repairs.open}`, detail: `${repairs.reopened_open} reopened after a fix${repairs.oldest_open_days !== null ? `, oldest open ${Math.round(repairs.oldest_open_days)} days` : ""}.`,
          href: `/cases?${query}&kind=facility`, tone: repairs.reopened_open ? "attention" : "ok" },
        { title: `Resolved in the last 30 days: ${repairs.resolved_30d}`, detail: `${repairs.verified_30d} of them have held for at least 14 days; median time to close ${hoursText(repairs.median_close_hours)}.`,
          href: `/cases?${query}&kind=facility` },
      ] },
      { heading: "Improvement actions", items: [
        { title: `Open: ${measures.open}, overdue: ${measures.overdue}`, detail: "Open actions you can see; overdue means still open after the due date.",
          href: `/improvement?${query}`, tone: measures.overdue ? "attention" : "ok" },
        { title: `Completed: ${measures.done}, on time: ${measures.onTime}`, detail: "Actions closed as done; on time means closed on or before the due date.", href: `/improvement?${query}` },
        ...overdue.slice(0, 10).map(action => ({ title: action.title, detail: `Overdue · ${action.owner} · due ${formatDate(action.due_on)} · ${action.progress}% done`,
          href: `/improvement?${query}`, tone: "attention" as const })),
      ] },
      { heading: "Latest weekly digest", empty: "No weekly digest has been generated yet.", items: digest ? [
        { title: `Week starting ${formatDate(digest.period_start)}`, detail: `${digest.metrics.submitted} requests submitted, ${digest.metrics.resolved} resolved, ${digest.metrics.declined} declined, ${digest.metrics.open_at_end} open at the end of the week; median resolution ${hoursText(digest.metrics.median_resolution_hours)}.`,
          href: `/overview?${query}` },
        { title: "Corrections that week", detail: `${digest.metrics.attendance_corrections} attendance corrections and ${digest.metrics.result_corrections} result corrections.`, href: `/overview?${query}` },
      ] : [] },
    ];
    const summary = `Briefing for ${dated}: ${plural(queue.open, "open service request")}, ${plural(repairs.open, "open estate repair")} and ${measures.overdue} of ${measures.open} open improvement actions overdue.`;
    const title = `Executive briefing · ${dated}`;
    return {
      summary, sections, draft: { title, body: asText(title, summary, sections) },
      sources: ["Assignments, submissions and published results", "Quality indicators", "Service requests", "Estate repair cases", "Improvement actions", "Weekly operations digest"],
      assumptions: ["Figures are read from records at the time of this briefing; nothing is estimated.", "Service and repair figures cover the last 30 days unless a line says otherwise."],
    };
  },
});

// AGEX-002 input: options one per line, criteria as "name; weight; one score per option".
const nonEmptyLines = (value: string) => value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
type Criterion = { name: string; weight: number; scores: number[] };
function parseCriterion(line: string, optionCount: number): Criterion | string {
  const [name, weight, scores, ...rest] = line.split(";").map(part => part.trim());
  if (!name || name.length > 60 || weight === undefined || scores === undefined || rest.length) return "Write each criterion as: name; weight; scores, for example Cost; 30; 6, 8, 4.";
  const w = Number(weight);
  if (!Number.isInteger(w) || w < 1 || w > 100) return `Give "${clip(name, 40)}" a whole-number weight from 1 to 100.`;
  const values = scores.split(",").map(score => score.trim() === "" ? NaN : Number(score.trim()));
  if (values.length !== optionCount || values.some(score => !Number.isFinite(score) || score < 0 || score > 10))
    return `Give "${clip(name, 40)}" one score from 0 to 10 for each of the ${optionCount} options, in the order listed.`;
  return { name, weight: w, scores: values };
}
const planningInput = z.object({
  question: optionalText(160),
  options: z.string().max(400),
  criteria: z.string().max(1500),
}).strict().superRefine((value, ctx) => {
  const options = nonEmptyLines(value.options);
  if (options.length < 2 || options.length > 4) ctx.addIssue({ code: "custom", path: ["options"], message: "List 2 to 4 options, one per line." });
  if (options.some(option => option.length > 80)) ctx.addIssue({ code: "custom", path: ["options"], message: "Keep each option under 80 characters." });
  if (new Set(options.map(option => option.toLowerCase())).size !== options.length) ctx.addIssue({ code: "custom", path: ["options"], message: "Give each option a different name." });
  const criteria = nonEmptyLines(value.criteria);
  if (criteria.length < 2 || criteria.length > 5) ctx.addIssue({ code: "custom", path: ["criteria"], message: "List 2 to 5 criteria, one per line." });
  if (new Set(criteria.map(line => line.split(";")[0].trim().toLowerCase())).size !== criteria.length) ctx.addIssue({ code: "custom", path: ["criteria"], message: "Give each criterion a different name." });
  for (const line of criteria) {
    const parsed = parseCriterion(line, options.length);
    if (typeof parsed === "string") ctx.addIssue({ code: "custom", path: ["criteria"], message: parsed });
  }
});
const criteriaOf = (raw: string, optionCount: number) => nonEmptyLines(raw).map(line => parseCriterion(line, optionCount) as Criterion);

/** Weighted totals on a 0–10 scale, highest first; equal totals keep the typed order. */
export function weightedRanking(options: string[], criteria: Criterion[]) {
  const total = criteria.reduce((sum, criterion) => sum + criterion.weight, 0);
  return options.map((name, index) => ({ name, index,
    score: criteria.reduce((sum, criterion) => sum + criterion.weight * criterion.scores[index], 0) / total }))
    .sort((a, b) => (Math.abs(b.score - a.score) < 1e-9 ? 0 : b.score - a.score) || a.index - b.index);
}

/** AGEX-002: rank the options the principal typed on weighted criteria, test each weight ±20%, and show current indicators. */
export const strategicPlanning = defineAgent({
  id: "aura.leadership.strategic-planning", registryId: "AGEX-002", area: "leadership", version: 1,
  label: "Compare institutional options", description: "Rank two to four options on weighted criteria you set, and check whether the choice holds when any weight moves by a fifth.",
  roles: ["principal"], generation: "deterministic",
  input: planningInput,
  fields: [
    { name: "question", label: "What is being decided", type: "text", max: 160, placeholder: "Where to add laboratory space next year" },
    { name: "options", label: "Options", type: "textarea", required: true, max: 400, hint: "Two to four options, one per line.", example: "Option A\nOption B" },
    { name: "criteria", label: "Criteria, weights and scores", type: "textarea", required: true, max: 1500,
      hint: "Two to five lines, each: name; weight from 1 to 100; one score from 0 to 10 per option in the order above. Higher scores are better.",
      placeholder: "Cost; 30; 6, 8, 4", example: "Cost; 30; 6, 8\nQuality; 70; 7, 5" },
  ],
  tools: [indicatorsTool, actions], maxToolCalls: 2,
  async prepare({ call, query }, input) {
    const options = nonEmptyLines(input.options);
    const criteria = criteriaOf(input.criteria, options.length);
    const [indicators, plan] = await Promise.all([call(indicatorsTool), call(actions)]);
    const ranking = weightedRanking(options, criteria);
    const [first, second] = ranking;
    const tied = Math.abs(first.score - second.score) < 1e-9;
    const total = criteria.reduce((sum, criterion) => sum + criterion.weight, 0);
    const sensitivity = criteria.map((criterion, index) => {
      const shifted = (factor: number) => weightedRanking(options, criteria.map((other, j) => j === index ? { ...other, weight: other.weight * factor } : other))[0].name;
      const [lower, higher] = [shifted(0.8), shifted(1.2)];
      return { criterion, lower, higher, holds: lower === first.name && higher === first.name };
    });
    const robust = sensitivity.every(row => row.holds);
    const strongest = (index: number) => criteria.reduce((top, criterion) => criterion.scores[index] * criterion.weight > top.scores[index] * top.weight ? criterion : top).name;
    const measures = actionMeasures(plan);
    return {
      summary: clip(`${input.question ? `${input.question}: ` : ""}${tied ? `${first.name} and ${second.name} tie on ${round(first.score)} of 10.`
        : `${first.name} ranks first with ${round(first.score)} of 10, ${round(first.score - second.score)} ahead of ${second.name}.`} The first place ${robust ? "holds" : "does not hold"} when any single weight moves by 20%.`, 400),
      sections: [
        { heading: "Ranking", items: ranking.map((row, rank) => ({ title: `${rank + 1}. ${row.name}`, detail: `Weighted score ${round(row.score)} of 10 · contributes most on ${strongest(row.index)}`,
          tone: rank === 0 ? "ok" as const : undefined })) },
        { heading: "Scores you entered", items: criteria.map(criterion => ({ title: `${criterion.name} · weight ${round(100 * criterion.weight / total, 1)}%`,
          detail: options.map((option, index) => `${option} ${criterion.scores[index]}`).join(" · ") })) },
        { heading: "Does the choice hold?", items: sensitivity.map(row => ({
          title: `${row.criterion.name}: weight ${row.criterion.weight} moved to ${round(row.criterion.weight * 0.8, 1)} or ${round(row.criterion.weight * 1.2, 1)}`,
          detail: row.holds ? `${first.name} stays first both ways.` : `Lower weight: ${row.lower} first. Higher weight: ${row.higher} first.`,
          tone: row.holds ? "ok" as const : "attention" as const })) },
        { heading: "Current indicators for context", empty: "No indicator could be calculated.", items: [
          ...indicators.map(indicator => ({ title: `${indicator.name}: ${indicator.value}`, detail: indicator.definition, href: `/overview?${query}`, tone: "info" as const })),
          { title: `Improvement actions: ${measures.open} open, ${measures.overdue} overdue`, detail: "Work already committed that a new option would compete with.", href: `/improvement?${query}`, tone: "info" as const },
        ] },
      ],
      sources: ["Options, criteria, weights and scores you entered", "Quality indicators", "Improvement actions"],
      assumptions: [
        "The options, weights and scores are yours; AURA did not score anything.",
        "Weights are turned into shares of 100% and each option's score is the weighted mean of its criterion scores.",
        "Higher scores are better on every criterion, so score a cheaper option higher on cost.",
        "Equal totals keep the order you typed the options in.",
        "The check moves one weight at a time by 20% down and up, leaving the others unchanged.",
      ],
    };
  },
});

type Planning = NonNullable<Awaited<ReturnType<typeof resourcePlanning>>>;
export type RoomScenario = { hoursChange: number; extraHours: number; sizeChange: number; openHours: number; offline?: string };
/** AGEX-003: projected room use for one scenario. Moved and added hours are spread over the remaining rooms in proportion to their current use. */
export function simulateRooms(plan: Planning, scenario: RoomScenario) {
  const offlineIndex = scenario.offline ? plan.rooms.findIndex(room => room.name === scenario.offline) : -1;
  const remaining = plan.rooms.filter((_, index) => index !== offlineIndex);
  const baseHours = round(plan.rooms.reduce((sum, room) => sum + room.hours, 0), 1);
  const projectedHours = round(baseHours * (1 + scenario.hoursChange / 100) + scenario.extraHours, 1);
  const remainingBase = remaining.reduce((sum, room) => sum + room.hours, 0);
  const projectedRooms = remaining.map(room => ({ ...room,
    projected: round(remainingBase > 0 ? room.hours * projectedHours / remainingBase : projectedHours / remaining.length, 1) }));
  const grow = (students: number) => Math.ceil(students * (1 + scenario.sizeChange / 100) - 1e-9);
  const largestRoom = Math.max(0, ...remaining.map(room => room.capacity ?? 0));
  const utilisation = (hours: number, rooms: number) => rooms ? round(100 * hours / (rooms * scenario.openHours), 1) : null;
  return {
    offline: offlineIndex >= 0 ? plan.rooms[offlineIndex] : null,
    baseline: { rooms: plan.rooms.length, hours: baseHours, utilisation: utilisation(baseHours, plan.rooms.length) },
    projected: { rooms: remaining.length, hours: projectedHours, utilisation: utilisation(projectedHours, remaining.length) },
    overloaded: projectedRooms.filter(room => room.projected > scenario.openHours).sort((a, b) => b.projected - a.projected),
    tooSmall: remaining.filter(room => room.capacity !== null && room.largest !== null && grow(room.largest) > room.capacity)
      .map(room => ({ name: room.name, capacity: room.capacity!, students: grow(room.largest!) })),
    oversized: plan.oversized.map(section => ({ ...section, students: grow(section.students) })).filter(section => section.students > largestRoom),
    largestRoom,
  };
}

/** AGEX-003: what-if on room supply against scheduled demand, with the assumptions stated. */
export const resourceSimulation = defineAgent({
  id: "aura.leadership.resource-simulation", registryId: "AGEX-003", area: "leadership", version: 1,
  label: "Room scenario", description: "Test a change in teaching hours, section sizes or rooms against next week's room use, and see which rooms and sections would not fit.",
  roles: ["principal", "admin"], generation: "deterministic",
  input: z.object({
    hoursChange: count(-50, 100).default(0), extraHours: count(0, 200).default(0), sizeChange: count(-50, 100).default(0),
    openHours: count(10, 84).default(45), offline: optionalText(160),
  }).strict(),
  fields: [
    { name: "hoursChange", label: "Change in scheduled room hours (%)", type: "number", min: -50, max: 100, hint: "For example 10 for a tenth more classes, exams and bookings." },
    { name: "extraHours", label: "Extra teaching hours in the week", type: "number", min: 0, max: 200 },
    { name: "sizeChange", label: "Change in section size (%)", type: "number", min: -50, max: 100, hint: "For example 15 if intake grows by 15%." },
    { name: "openHours", label: "Hours each room is usable in the week", type: "number", min: 10, max: 84, hint: "45 if rooms are open nine hours a day, five days a week." },
    { name: "offline", label: "Room taken out of use", type: "select",
      options: async scope => [...new Set((await resourcePlanning(scope))?.rooms.map(room => room.name) ?? [])].map(name => ({ value: name, label: name })) },
  ],
  tools: [roomsTool], maxToolCalls: 1,
  async prepare({ call, query }, input) {
    const plan = await call(roomsTool);
    if (!plan) throw unavailableRecords();
    if (!plan.rooms.length) throw new WorkflowError("No rooms are recorded for this college yet.");
    if (input.offline && !plan.rooms.some(room => room.name === input.offline)) throw new WorkflowError("Choose a room from the list.");
    const result = simulateRooms(plan, input);
    const pct = (value: number | null) => value === null ? "no rooms left" : `${value}%`;
    const fits = !result.overloaded.length && !result.tooSmall.length && !result.oversized.length;
    return {
      summary: `Room use moves from ${pct(result.baseline.utilisation)} to ${pct(result.projected.utilisation)} of usable hours across ${plural(result.projected.rooms, "room")}; ${fits ? "every room and section still fits"
        : `${plural(result.overloaded.length, "room")} over its usable hours and ${plural(result.tooSmall.length + result.oversized.length, "section")} without a large enough room`}.`,
      sections: [
        { heading: "Before and after", items: [
          { title: `Now: ${result.baseline.hours} hours in ${plural(result.baseline.rooms, "room")}`, detail: `${pct(result.baseline.utilisation)} of ${result.baseline.rooms * input.openHours} usable hours in the next 7 days.`, href: `/overview?${query}` },
          { title: `Scenario: ${result.projected.hours} hours in ${plural(result.projected.rooms, "room")}`, detail: `${pct(result.projected.utilisation)} of ${result.projected.rooms * input.openHours} usable hours${result.offline ? `, with ${result.offline.name} out of use` : ""}.`,
            tone: (result.projected.utilisation ?? 101) > 100 ? "attention" : "info" },
        ] },
        { heading: "Rooms over their usable hours", empty: "No room would exceed its usable hours.", items: result.overloaded.slice(0, 40).map(room => ({
          title: room.name, detail: `${room.projected} hours projected against ${input.openHours} usable (now ${room.hours}).`, tone: "attention" as const })) },
        { heading: "Sections too large for their room", empty: "Every timetabled section would still fit its room.", items: result.tooSmall.slice(0, 40).map(room => ({
          title: room.name, detail: `Largest section would be ${room.students} students; the room seats ${room.capacity}.`, tone: "attention" as const })) },
        { heading: "Sections larger than every room", empty: "No section would be larger than the largest room.", items: result.oversized.slice(0, 40).map(section => ({
          title: `${section.course} · ${section.section}`, detail: `${section.students} students; the largest room left seats ${result.largestRoom}.`, tone: "attention" as const })) },
      ],
      sources: ["Rooms and their capacity", "Scheduled classes, exam sittings and confirmed bookings in the next 7 days", "Current class enrolment"],
      assumptions: [
        `Each room is usable for ${input.openHours} hours in the week.`,
        `Scheduled room hours change by ${input.hoursChange}%, plus ${input.extraHours} extra hours.`,
        "Hours of a room taken out of use, and any added hours, are spread over the remaining rooms in proportion to how busy they are now.",
        `Section sizes change by ${input.sizeChange}% and are rounded up; each timetabled section is checked against the room it uses now.`,
        "Rooms without a recorded seating capacity are not checked for fit.",
        ...(result.offline ? [`${result.offline.name} is taken out of use; if two rooms share that name, the busier one is.`] : []),
      ],
    };
  },
});

const policyKinds: Record<PolicyKind, string> = { general: "General", attendance: "Attendance", service: "Service", integrity: "Academic integrity" };
const audiences: Record<string, string> = { everyone: "everyone", staff: "staff", students: "students" };
const evidenceClasses = 6;

/** AGEX-004: an evidence pack by criterion from approved and published records only, with the gaps listed. Read-only. */
export const accreditationEvidence = defineAgent({
  id: "aura.leadership.accreditation-evidence", registryId: "AGEX-004", area: "leadership", version: 1,
  label: "Accreditation evidence", description: "Organise approved policies, outcome attainment, completed improvement work and quality indicators by criterion, and list what is missing.",
  roles: ["principal"], generation: "deterministic",
  input: z.object({}).strict(), fields: [],
  tools: [policiesTool, programmeTool, courseOutcomesTool, offeringsTool, attainmentTool, actions, indicatorsTool], maxToolCalls: 6 + evidenceClasses,
  async prepare({ call, query, now }) {
    const [policies, pos, cos, choices, plan, indicators] = await Promise.all([call(policiesTool), call(programmeTool), call(courseOutcomesTool),
      call(offeringsTool), call(actions), call(indicatorsTool)]);
    const approved = cos.filter(outcome => outcome.state === "approved");
    const approvedCourses = new Set(approved.map(outcome => outcome.course_id));
    const candidates = choices.offerings.filter(offering => approvedCourses.has(offering.course_id));
    const included = candidates.slice(0, evidenceClasses);
    const attainment = await Promise.all(included.map(offering => call(attainmentTool, offering.id).then(rows => ({ offering, rows: rows ?? [] }))));
    const mapping = new Map(approved.map(outcome => [outcome.id, outcome.mapping]));
    const levels = new Map<string, { weighted: number; weight: number }>();
    for (const { rows } of attainment) for (const row of rows) for (const link of mapping.get(row.outcome_id) ?? []) {
      const total = levels.get(link.code) ?? { weighted: 0, weight: 0 };
      total.weighted += link.level * row.level;
      total.weight += link.level;
      levels.set(link.code, total);
    }
    const mappedCodes = new Set(approved.flatMap(outcome => outcome.mapping.map(link => link.code)));
    const done = plan.filter(action => action.state === "done").sort((a, b) => +new Date(b.closed_at!) - +new Date(a.closed_at!));
    const inForce = [...policies].sort((a, b) => +new Date(b.approved_at) - +new Date(a.approved_at));
    const gaps: PreviewItem[] = [];
    const missingKinds = (Object.keys(policyKinds) as PolicyKind[]).filter(kind => !policies.some(policy => policy.kind === kind));
    if (missingKinds.length) gaps.push({ title: "Policy areas without an approved policy", detail: missingKinds.map(kind => policyKinds[kind]).join(", "), href: `/policies?${query}`, tone: "attention" });
    if (!pos.length) gaps.push({ title: "No programme outcomes recorded", detail: "Programme outcomes are needed before attainment can be shown.", href: `/outcomes?${query}`, tone: "attention" });
    const unmapped = pos.filter(po => !mappedCodes.has(po.code));
    if (unmapped.length) gaps.push({ title: "Programme outcomes with no approved course outcome mapped", detail: clip(unmapped.map(po => po.code).join(", "), 590), href: `/outcomes?${query}`, tone: "attention" });
    const unassessed = pos.filter(po => mappedCodes.has(po.code) && !levels.has(po.code));
    if (unassessed.length) gaps.push({ title: "Programme outcomes mapped but not yet assessed in the classes included", detail: clip(unassessed.map(po => po.code).join(", "), 590), href: `/outcomes?${query}`, tone: "attention" });
    const silent = attainment.filter(entry => !entry.rows.length);
    if (silent.length) gaps.push({ title: "Classes with approved outcomes but no published evidence", detail: clip(silent.map(entry => entry.offering.label).join(", "), 590), href: `/outcomes?${query}`, tone: "attention" });
    const pending = cos.filter(outcome => outcome.state === "proposed");
    if (pending.length) gaps.push({ title: "Course outcomes still awaiting a decision", detail: `${plural(pending.length, "course outcome")} cannot be used as evidence until approved.`, href: `/outcomes?${query}` });
    if (!done.length) gaps.push({ title: "No completed improvement action", detail: "Closed improvement work is the evidence of acting on results.", href: `/improvement?${query}`, tone: "attention" });
    if (candidates.length > included.length) gaps.push({ title: "Classes not included in this pack", detail: `${plural(candidates.length - included.length, "more class", "more classes")} with approved outcomes; open the outcomes page for them.`, href: `/outcomes?${query}` });
    const assessedPos = pos.filter(po => levels.has(po.code)).length;
    return {
      summary: `Evidence as of ${formatDate(now)}: ${plural(policies.length, "approved policy", "approved policies")}, ${assessedPos} of ${plural(pos.length, "programme outcome")} with attainment, ${plural(done.length, "completed improvement action")}; ${plural(gaps.length, "gap")} to close.`,
      sections: [
        { heading: "Governance: policies in force", empty: "No approved policy is published.", items: inForce.slice(0, 40).map(policy => ({
          title: `${policy.title} · version ${policy.version}`, detail: `${policyKinds[policy.kind]} policy for ${audiences[policy.audience] ?? "everyone"}, approved ${formatDate(policy.approved_at)}.`, href: `/policies?${query}` })) },
        { heading: "Programme outcome attainment", empty: "No programme outcome is recorded.", items: pos.slice(0, 40).map(po => {
          const total = levels.get(po.code);
          return { title: `${po.code}: ${total ? `level ${round(total.weighted / total.weight)} of 3` : "not yet assessed"}`, detail: clip(po.statement, 590),
            href: `/outcomes?${query}`, tone: total ? "info" as const : "attention" as const };
        }) },
        { heading: "Course outcome attainment", empty: "No published results on outcome-tagged assessments yet.", items: attainment.flatMap(({ offering, rows }) => rows.map(row => ({
          title: `${offering.label} · ${row.code}`, detail: `Level ${row.level} of 3 · ${row.attained} of ${plural(row.assessed, "assessed student")} attained it (${row.percent}%).`,
          href: `/outcomes?${query}&offering=${offering.id}`, tone: row.level >= 2 ? "ok" as const : "attention" as const }))).slice(0, 40) },
        { heading: "Continuous improvement: completed actions", empty: "No improvement action has been completed.", items: done.slice(0, 40).map(action => ({
          title: action.title, detail: clip(`${action.owner} · closed ${formatDate(action.closed_at!)}${collegeDay(new Date(action.closed_at!)) <= action.due_on ? " on time" : " after the due date"} · measure: ${action.measure}`, 590),
          href: `/improvement?${query}` })) },
        { heading: "Quality indicators", empty: "No indicator could be calculated.", items: indicators.map(indicator => ({
          title: `${indicator.name}: ${indicator.value}`, detail: clip(`${indicator.definition} Limit: ${indicator.limitation}`, 590), href: `/overview?${query}`, tone: "info" as const })) },
        { heading: "Gaps to close", empty: "No gap found in the records read.", items: gaps },
      ],
      sources: ["Approved policy versions", "Programme outcomes", "Approved course outcomes and their mapping", "Published results on outcome-tagged assessments", "Completed improvement actions", "Quality indicators"],
      assumptions: [
        "Only approved policy versions, approved course outcomes, published results and completed actions are used; drafts and open work are left out.",
        "A student attains a course outcome with at least 60% of the available marks on assessments tagged with it; level 3 when 70% of assessed students attain it, 2 at 60%, 1 at 50%.",
        "A programme outcome's level here is the mapping-weighted mean of its course outcome levels across the classes included.",
        `At most ${evidenceClasses} classes with approved outcomes are included in one pack, in the order the outcomes page lists them.`,
      ],
    };
  },
});

const kindLabels: Record<typeof kinds[number], string> = { internship: "Internship", scholarship: "Scholarship", competition: "Competition", job: "Job", placement: "Placement",
  hackathon: "Hackathon", fellowship: "Fellowship", research: "Research call", course: "Course" };
const institutional = ["research", "fellowship", "scholarship", "competition", "hackathon"] as const;
const sourceHost = (url: string) => { try { return new URL(url).host; } catch { return "the listed source"; } };

/** AGEX-006: open research, fellowship, scholarship and competition calls, research openings and approved projects, soonest deadline first. */
export const institutionalOpportunity = defineAgent({
  id: "aura.leadership.institutional-opportunity", registryId: "AGEX-006", area: "leadership", version: 1,
  label: "Grant and partnership options", description: "Find open research, fellowship, scholarship and competition calls, research openings and approved projects that could anchor a partnership, soonest deadline first.",
  roles: ["principal"], generation: "deterministic",
  input: z.object({ withinDays: count(7, 365).default(120), kind: z.enum(institutional).optional() }).strict(),
  fields: [
    { name: "withinDays", label: "Closing within (days)", type: "number", min: 7, max: 365, hint: "Calls closing later than this are left out." },
    { name: "kind", label: "Kind of call", type: "select", options: institutional.map(kind => ({ value: kind, label: kindLabels[kind] })) },
  ],
  tools: [listingsTool, openingsTool, projectsTool], maxToolCalls: 3,
  async prepare({ call, query, now }, input) {
    const [listings, openings, projects] = await Promise.all([call(listingsTool), call(openingsTool), call(projectsTool)]);
    const day = today(now);
    const last = addDays(day, input.withinDays);
    const wanted: readonly string[] = input.kind ? [input.kind] : institutional;
    const rank = (kind: string) => (institutional as readonly string[]).indexOf(kind);
    const calls = listings.filter(listing => wanted.includes(listing.kind) && listing.deadline <= last)
      .sort((a, b) => a.deadline.localeCompare(b.deadline) || rank(a.kind) - rank(b.kind) || a.title.localeCompare(b.title));
    const individual = listings.filter(listing => rank(listing.kind) < 0).length;
    const current = openings.filter(opening => opening.deadline <= last);
    const anchors = projects.filter(project => project.state === "approved");
    const closing = (deadline: string) => { const days = daysBetween(day, deadline); return days <= 0 ? "closes today" : `closes ${formatDate(deadline)} (in ${plural(days, "day")})`; };
    return {
      summary: clip(`${plural(calls.length, "open call")} and ${plural(current.length, "research opening")} close within ${input.withinDays} days${calls[0] ? `; the first is ${calls[0].title}, which ${closing(calls[0].deadline)}` : ""}. ${plural(anchors.length, "approved project")} could anchor a partnership.`, 400),
      sections: [
        { heading: "Open calls by deadline", empty: "No matching open call closes in this period.", items: calls.slice(0, 40).map(listing => ({
          title: listing.title, detail: clip(`${kindLabels[listing.kind]} · ${listing.sponsor} · ${closing(listing.deadline)}${listing.department ? ` · ${listing.department}` : ""} · source: ${sourceHost(listing.source_url)} · ${listing.eligibility}`, 590),
          tone: daysBetween(day, listing.deadline) <= 14 ? "attention" as const : "info" as const })) },
        { heading: "Research openings on approved projects", empty: "No research opening closes in this period.", items: current.slice(0, 40).map(opening => ({
          title: opening.title, detail: clip(`${opening.department} · led by ${opening.lead} · ${closing(opening.deadline)} · ${opening.summary}`, 590), href: `/growth?${query}` })) },
        { heading: "Approved projects that could anchor a partnership", empty: "No approved project has been disclosed to the institution.", items: anchors.slice(0, 40).map(project => {
          const next = project.milestones.find(milestone => !milestone.done_at);
          return { title: project.title, detail: clip(`${project.department} · led by ${project.lead}${next ? ` · next milestone ${next.title}, due ${formatDate(next.due_on)}` : " · no open milestone"}`, 590), href: `/growth?${query}` };
        }) },
        ...(individual ? [{ heading: "Left out", items: [{ title: `${plural(individual, "listing")} for individual students`, detail: "Internships, jobs and placements are for students to apply to themselves, so they are not ranked here.", tone: "info" as const }] }] : []),
      ],
      sources: ["Verified opportunity listings", "Research openings", "Approved research projects disclosed to the institution"],
      assumptions: [`Calls and openings closing within ${input.withinDays} days of today are included.`, "Listings were verified by the administration when published; check the sponsor's own terms before applying.",
        ...(input.kind ? [`Only ${kindLabels[input.kind].toLowerCase()} listings are shown.`] : [])],
    };
  },
});

type FollowUp = { owner: string; ownerId: string; title: string; due: string; overdue: boolean; detail: string; href: string };
const followDue = (now: Date) => addDays(today(now), 7);

/** AGEX-007: overdue and soon-due approved work grouped by owner, with a reminder per owner; confirming saves a follow-up task. */
export const leadershipFollowUp = defineAgent({
  id: "aura.leadership.follow-up", registryId: "AGEX-007", area: "leadership", version: 1,
  label: "Follow-up reminders", description: "Group overdue and soon-due improvement actions and meeting actions by owner, with a reminder for each owner to send yourself.",
  roles: ["principal"], generation: "deterministic",
  input: z.object({ withinDays: count(1, 60).default(14), due: localDate.default(() => followDue(new Date())) }).strict(),
  fields: [
    { name: "withinDays", label: "Due within (days)", type: "number", min: 1, max: 60, hint: "Overdue work is always included." },
    { name: "due", label: "Follow up by", type: "date", hint: "Due date of the follow-up task saved for you. Defaults to a week from today." },
  ],
  tools: [actions, meetingsTool], maxToolCalls: 2,
  async prepare({ call, query, now, scope }, input) {
    const [plan, held] = await Promise.all([call(actions), call(meetingsTool)]);
    const day = today(now);
    const last = addDays(day, input.withinDays);
    const status = (due: string, overdue: boolean) => overdue ? `overdue since ${formatDate(due)}` : due === day ? "due today" : `due ${formatDate(due)}`;
    const items: FollowUp[] = [
      ...plan.filter(action => action.state === "open" && (action.overdue || action.due_on <= last)).map(action => ({
        owner: action.owner, ownerId: action.owner_id, title: action.title, due: action.due_on, overdue: action.overdue,
        detail: `Improvement action · ${action.progress}% done`, href: `/improvement?${query}` })),
      ...held.filter(meeting => meeting.organizer_id === scope.account).flatMap(meeting => meeting.actions
        .filter(action => !action.done_at && action.due_on <= last).map(action => ({
          owner: action.owner, ownerId: action.owner_id, title: action.title, due: action.due_on, overdue: action.due_on < day,
          detail: `From the meeting ${meeting.title}`, href: `/meetings?${query}` }))),
    ].sort((a, b) => a.due.localeCompare(b.due) || a.title.localeCompare(b.title));
    const owners = [...new Map(items.map(item => [item.ownerId, item.owner])).entries()]
      .map(([id, name]) => ({ id, name, own: id === scope.account, items: items.filter(item => item.ownerId === id) }))
      .sort((a, b) => b.items.filter(i => i.overdue).length - a.items.filter(i => i.overdue).length || a.name.localeCompare(b.name));
    const list = (owner: typeof owners[number]) => owner.items.map(item => `"${item.title}" (${status(item.due, item.overdue)})`).join("; ");
    const reminder = (owner: typeof owners[number]) => clip(owner.own ? `Note to self: ${list(owner)}.`
      : `Dear ${owner.name}, a reminder on work agreed with the principal's office. Please post progress or close each item by ${formatDate(input.due)}, or tell me what is blocking it: ${list(owner)}.`, 590);
    const overdue = items.filter(item => item.overdue).length;
    const title = clip(`Follow up with ${plural(owners.length, "owner")} on ${plural(items.length, "item")}`, 160);
    return {
      summary: items.length ? `${plural(items.length, "item")} for ${plural(owners.length, "owner")} need follow-up: ${overdue} overdue and ${items.length - overdue} due within ${input.withinDays} days.`
        : `Nothing is overdue or due within ${input.withinDays} days.`,
      sections: [
        { heading: "Reminder for each owner", empty: "No owner needs a reminder.", items: owners.slice(0, 40).map(owner => ({
          title: `${owner.own ? "You" : owner.name} · ${plural(owner.items.length, "item")}`, detail: reminder(owner), tone: owner.items.some(item => item.overdue) ? "attention" as const : "info" as const })) },
        { heading: "Items to follow up", empty: "No open item falls in this period.", items: items.slice(0, 40).map(item => ({
          title: item.title, detail: clip(`${item.owner} · ${status(item.due, item.overdue)} · ${item.detail}`, 590), href: item.href, tone: item.overdue ? "attention" as const : undefined })) },
      ],
      ...(items.length ? { draft: { title, body: clip(owners.map(owner => `${owner.own ? "You" : owner.name}\n${reminder(owner)}`).join("\n\n"), 6000) } } : {}),
      sources: ["Improvement actions you can see", "Actions from meetings you organised"],
      assumptions: [`Open work due within ${input.withinDays} days, and all overdue work, is included.`, "The reminders are text for you to send or adapt; AURA sends nothing.",
        `Confirming saves one follow-up task for you, due ${formatDate(input.due)}.`],
    };
  },
  write: {
    action: "save_follow_up_task", label: "Save follow-up task", domainService: "createAction", resultHref: () => "/improvement",
    effect: "Saves one open improvement action owned by you to track these reminders; nothing is sent, and each owner still updates and closes their own work.",
    async run(scope, input, preview) {
      if (!preview.draft) throw new WorkflowError("Nothing is waiting for follow-up.");
      const names = preview.sections[0].items.map(item => item.title.split(" · ")[0]).join(", ");
      const ref = await createAction(scope, { title: preview.draft.title, owner: scope.account, due: input.due,
        measure: clip(`Each owner posts progress or closes their item by ${formatDate(input.due)}: ${names}.`, 500) });
      return { kind: "improvement_action", ref };
    },
  },
});

/** AGEX-005: unresolved institutional issues, oldest and most repeated first, each linked to where it is handled. */
export const institutionalOperations = defineAgent({
  id: "aura.leadership.institutional-operations", registryId: "AGEX-005", area: "leadership", version: 1,
  label: "Unresolved issues", description: "Find what is still open across service requests, estate repairs and improvement actions, oldest first.",
  roles: ["principal"], generation: "deterministic",
  input: z.object({}).strict(), fields: [], tools: [operations, estate, actions], maxToolCalls: 3,
  async prepare({ call, query }) {
    const [queue, repairs, plan] = await Promise.all([call(operations), call(estate), call(actions)]);
    if (!queue || !repairs) throw new WorkflowError("These records are unavailable in this workspace.");
    const overdue = plan.filter(action => action.overdue);
    const queueItems: PreviewItem[] = [
      { title: "Open service requests", detail: `${queue.open} open, ${queue.unassigned} with nobody assigned${queue.oldest_open_hours !== null ? `, oldest waiting ${Math.round(queue.oldest_open_hours / 24)} days` : ""}`,
        href: `/requests?${query}`, tone: queue.unassigned ? "attention" : "ok" },
    ];
    if (queue.reopened_30d) queueItems.push({ title: "Cases reopened in 30 days", detail: plural(queue.reopened_30d, "case"), href: `/cases?${query}`, tone: "attention" });
    return {
      summary: `${plural(queue.open + repairs.open + overdue.length, "unresolved item")}: ${queue.open} service requests, ${repairs.open} estate repairs and ${overdue.length} overdue improvement actions.`,
      sections: [
        { heading: "Service requests", items: queueItems },
        { heading: "Estate repairs needing attention", empty: "No repair is reopened, unassigned or older than a week.",
          items: repairs.critical.map(item => ({ title: item.title, detail: `${item.age_days} days open · ${item.owner ?? "Nobody assigned"}${item.reopened ? ` · reopened ${item.reopened}×` : ""}`,
            href: `/cases?${query}&kind=facility`, tone: "attention" as const })) },
        { heading: "Overdue improvement actions", empty: "No improvement action is overdue.",
          items: overdue.map(action => ({ title: action.title, detail: `${action.owner} · due ${formatDate(action.due_on)} · ${action.progress}% done`,
            href: `/improvement?${query}`, tone: "attention" as const })) },
      ],
      sources: ["Service requests", "Estate repair cases", "Improvement actions"],
    };
  },
});

export const leadershipAgents: CatalogAgent[] = [executiveBriefing, strategicPlanning, resourceSimulation, accreditationEvidence,
  institutionalOperations, institutionalOpportunity, leadershipFollowUp];
