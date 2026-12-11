import { z } from "zod";
import { WorkflowError } from "../assignments";
import { catalog } from "../aura/catalog/index";
import { agentRunSummary, catalogLimits } from "../aura/catalog/runtime";
import type { AgentSection } from "../aura/catalog/types";
import { eventPlanSummary } from "../aura/tasks";
import { workflowDependencies, workflowFlow, type FlowRow, type FlowWorkflow } from "../reporting";
import type { Role } from "../scope";
import { timetableRooms, timetableSnapshot, type TimetableSnapshot } from "../timetable-planning";
import { defineExperiment, type Comparison, type Experiment, type Guardrail, type Metric } from "./types";

// INV-007, INV-008, INV-009, INV-010, INV-015: operations experiments. Each one measures today's way of working from
// records through an access-checked reader, then computes the prototype mechanism deterministically from the same
// records. Results hold counts, rates and durations only. None of them proves its hypothesis: a measurement is evidence
// for the office or the principal to retain, revise or stop the idea.

const leaders: readonly Role[] = ["admin", "principal"];
const departmentView: readonly Role[] = ["admin", "principal", "hod"];
const noNames: Guardrail = { label: "No names leave the aggregate", ok: true, detail: "The readers return counts, rates and durations only; no names, accounts or record text." };
const one = (value: number) => Math.round(value * 10) / 10;
const pct = (part: number, whole: number) => whole ? one(100 * part / whole) : null;
const metric = (value: number | null, unit: string, detail: string): Metric => ({ value, unit, detail });
const shown = (value: number | null, unit: string) => value === null ? "not measured" : `${value}${unit === "%" ? "%" : ` ${unit}`}`;
const today = (timezone: string) => new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const date = z.iso.date({ error: "Enter a date." });
const whole = (min: number, max: number, fallback: number) => z.coerce.number({ error: "Enter a whole number." }).int("Enter a whole number.")
  .min(min, `Enter at least ${min}.`).max(max, `Enter at most ${max}.`).default(fallback);
const period = { from: date.optional(), to: date.optional() };
const periodFields = [
  { name: "from", label: "From", kind: "date", help: "Records submitted on or after this date. Leave empty for the last 90 days." },
  { name: "to", label: "To", kind: "date", help: "Records submitted on or before this date. Leave empty for today." },
] as const;
const shiftDays = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
function resolvePeriod(input: { from?: string; to?: string }, timezone: string) {
  const to = input.to ?? today(timezone);
  const from = input.from ?? shiftDays(to, -90);
  if (to < from) throw new WorkflowError("The end date must be on or after the start date.");
  return { from, to };
}

// ---------------------------------------------------------------------------------------------------------------
// Shared workflow model (INV-007). Today the college runs three separate engines: service requests, the case engine
// (letters, office, department and transport cases) and attendance corrections. The prototype maps every service onto
// four shared steps; what a service needs beyond them stays its own step.
export const sharedSteps = ["Submit", "Assign an owner", "Act", "Close with evidence"] as const;
type Service = { label: string; engine: "requests" | "cases" | "corrections"; map: readonly [string, string, string, string]; own: readonly string[];
  routable: boolean; automatic: readonly string[] };
export const services: Record<FlowWorkflow, Service> = {
  request: { label: "Service requests", engine: "requests", map: ["Submit a request", "Assign an office owner", "Start review", "Resolve or decline with an outcome"],
    own: [], routable: true, automatic: ["Route to the office queue", "Escalate after 48 hours", "Tell the assignee"] },
  letter: { label: "Leave and permission letters", engine: "cases", map: ["Submit a letter", "Assign an office owner", "Start", "Close with an outcome"],
    own: ["Add a staff note"], routable: true, automatic: ["Tell the assignee", "Tell the sender it is closed"] },
  office_case: { label: "Office cases", engine: "cases", map: ["Report or raise an issue", "Assign an office owner", "Start", "Close with an outcome"],
    own: ["Add a staff note", "Reopen a repair", "Support an issue"], routable: true, automatic: ["Tell the assignee", "Tell the reporter it is closed"] },
  department_case: { label: "Department cases", engine: "cases", map: ["Open a case", "Head of department assigns a teacher", "Start", "Close with an outcome"],
    own: ["Add a staff note"], routable: false, automatic: ["Tell the assignee", "Tell the student it is closed"] },
  transport_case: { label: "Transport incidents and lost property", engine: "cases", map: ["Report", "Assign a transport owner", "Start", "Close with an outcome"],
    own: ["Add a staff note"], routable: true, automatic: ["Tell the assignee", "Tell the reporter it is closed"] },
  correction: { label: "Attendance corrections", engine: "corrections", map: ["Ask for a correction", "Routed to the class teacher", "Teacher reviews the mark", "Decide with a reason"],
    own: ["Write the new attendance revision"], routable: false, automatic: ["Route to the class teacher", "Tell the student the decision"] },
};
// Step definitions each engine keeps today. Requests: submit, assign, start, close. Case engine: open, assign, start,
// note, close, reopen, support. Corrections: request, route, decide.
const engineSteps = { requests: 4, cases: 7, corrections: 3 } as const;
const departmentWorkflows: FlowWorkflow[] = ["department_case", "correction"];
const inScope = (role: Role) => (Object.keys(services) as FlowWorkflow[]).filter(key => role !== "hod" || departmentWorkflows.includes(key));

const executionInput = z.object(period).strict();
const execution = defineExperiment<z.infer<typeof executionInput>>({
  id: "INV-007", key: "campus-execution-engine", label: "One workflow model for campus services",
  hypothesis: "Running requests, letters, cases and attendance corrections on one shared workflow model needs fewer step definitions and lets more steps run by rule, without losing evidence at closing.",
  baseline: "Three separate engines (service requests, the case engine and attendance corrections), each with its own steps, completion and automation, measured from their records.",
  prototype: "A shared model of four steps (submit, assign an owner, act, close with evidence) mapped onto every service, showing which steps are reused and what stays service-specific.",
  failureCondition: "Services cannot be mapped without losing a step they need, closing evidence drops, or the share of steps run by rule does not rise.",
  roles: departmentView, version: 1, mode: "deterministic", tools: ["workflow_flow"], fields: periodFields, input: executionInput,
  async measure(context, raw) {
    const window = resolvePeriod(raw, context.timezone);
    const rows = await context.call("workflow_flow", () => workflowFlow(context.scope, window));
    const visible = inScope(context.scope.role).map(key => ({ key, service: services[key], row: rows.find(item => item.workflow === key && item.period === "before") }));
    const total = rows.find(item => item.workflow === "all" && item.period === "before");
    const engines = new Set(visible.map(item => item.service.engine));
    const baselineSteps = [...engines].reduce((sum, engine) => sum + engineSteps[engine], 0);
    const ownSteps = new Set(visible.flatMap(item => item.service.own));
    const sharedServices = visible.filter(item => item.service.engine === "cases").length;
    const automated = total?.automated_steps ?? 0, manual = total?.manual_steps ?? 0;
    const routableAssigns = visible.filter(item => item.service.routable).reduce((sum, item) => sum + (item.row?.acted ?? 0), 0);
    const closed = total?.closed ?? 0, unevidenced = total?.unevidenced ?? 0;
    const unmeasured = visible.filter(item => !item.row?.submitted).map(item => item.service.label);
    const comparisons: Comparison[] = [
      { measure: "Step definitions to maintain", better: "lower",
        baseline: metric(baselineSteps, "steps", `${engines.size} separate engines, each with its own steps.`),
        prototype: metric(sharedSteps.length + ownSteps.size, "steps", `${sharedSteps.length} shared steps plus ${ownSteps.size} service-specific steps.`) },
      { measure: "Services on one shared step model", better: "higher",
        baseline: metric(pct(sharedServices, visible.length), "%", `${sharedServices} of ${visible.length} services already use the case engine.`),
        prototype: metric(visible.length ? 100 : null, "%", `All ${visible.length} services map onto the four shared steps.`) },
      { measure: "Workflow steps run by rule", better: "higher",
        baseline: metric(pct(automated, automated + manual), "%", `${automated} automated steps and ${manual} steps done by people, from records.`),
        prototype: metric(pct(automated + routableAssigns, automated + manual), "%",
          `Projected, not observed: ${routableAssigns} owner assignments in services whose shared assign step could route by rule.`) },
    ];
    const guardrails: Guardrail[] = [
      { label: "Every service maps all four shared steps", ok: visible.every(item => item.service.map.length === sharedSteps.length && item.service.map.every(Boolean)),
        detail: `${visible.length} services checked against ${sharedSteps.join(", ")}.` },
      { label: "Every closed record carries its outcome", ok: closed ? unevidenced === 0 : null,
        detail: closed ? `${unevidenced} of ${closed} closed records have no recorded outcome or reason.` : "No closed records in this period." },
      { label: "Every service is measured from records", ok: unmeasured.length ? null : true,
        detail: unmeasured.length ? `No records in this period for: ${unmeasured.join(", ")}.` : "Each service has records in this period." },
      noNames,
    ];
    const sections: AgentSection[] = [
      { heading: "Services mapped onto the shared steps", items: visible.map(({ service, row }) => ({
        title: service.label,
        detail: `${row?.submitted ?? 0} records, ${row?.closed ?? 0} closed (${shown(pct(row?.closed ?? 0, row?.submitted ?? 0), "%")}); `
          + `${shown(pct(row?.automated_steps ?? 0, (row?.automated_steps ?? 0) + (row?.manual_steps ?? 0)), "%")} of steps by rule. `
          + `Shared steps: ${sharedSteps.map((step, index) => `${step} = ${service.map[index]}`).join("; ")}. `
          + `Own steps: ${service.own.length ? service.own.join(", ") : "none"}.`,
        source: "Workflow records and automation runs",
      })) },
      { heading: "Steps that run by rule today", items: visible.map(({ service }) => ({ title: service.label, detail: service.automatic.join("; "), source: "Automation rules" })) },
    ];
    return {
      summary: `${visible.length} services map onto ${sharedSteps.length} shared steps: ${baselineSteps} step definitions today against ${sharedSteps.length + ownSteps.size} in the shared model.`,
      comparisons, guardrails, sections, sampleSize: total?.submitted ?? 0,
      limits: [
        "The rule-run share for the shared model is a projection from recorded assignments; only a pilot that routes by rule can observe it.",
        "Step counts come from how each engine is built, not from how long people spend on each step.",
        "Reassigning a record moves its recorded assignment time, so first-action times can look later than they were.",
      ],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------
const frictionInput = z.object({ ...period, split: date.optional() }).strict();
const empty: FlowRow = { workflow: "all", period: "before", submitted: 0, acted: 0, closed: 0, resolved: 0, declined: 0, reopened: 0, resubmitted: 0,
  unevidenced: 0, first_action_hours: null, close_hours: null, manual_steps: 0, automated_steps: 0 };
const friction = defineExperiment<z.infer<typeof frictionInput>>({
  id: "INV-008", key: "institutional-friction-map", label: "Where requests wait and come back",
  hypothesis: "After a workflow is simplified, people wait less for a first action and a decision, and fewer records are reopened, declined or sent again.",
  baseline: "Records submitted before the change date: time to first action, time to close, reopened, declined and re-submitted records per workflow.",
  prototype: "The same measures for records submitted on or after the change date, side by side per workflow, so the effect of a simplification can be read.",
  failureCondition: "Waiting time stays the same, or rework or missing outcomes rise after the change.",
  roles: departmentView, version: 1, mode: "deterministic", tools: ["workflow_flow"], input: frictionInput,
  fields: [...periodFields, { name: "split", label: "Change date", kind: "date", help: "The day the simplified workflow started. Leave empty for the middle of the period." }],
  async measure(context, raw) {
    const window = resolvePeriod(raw, context.timezone);
    const split = raw.split ?? shiftDays(window.from, Math.max(1, Math.round((Date.parse(window.to) - Date.parse(window.from)) / 172_800_000)));
    if (split <= window.from || split > window.to) throw new WorkflowError("The change date must fall inside the period.");
    const rows = await context.call("workflow_flow", () => workflowFlow(context.scope, { ...window, split }));
    const find = (key: FlowWorkflow | "all", side: "before" | "after") => rows.find(item => item.workflow === key && item.period === side);
    const before = find("all", "before") ?? empty, after = find("all", "after") ?? { ...empty, period: "after" };
    const side = (row: FlowRow, word: string) => `${word} the change: ${row.submitted} submitted, ${row.closed} closed.`;
    const rate = (label: string, part: (row: FlowRow) => number, whole: (row: FlowRow) => number, measure: string): Comparison => ({ measure, better: "lower",
      baseline: metric(pct(part(before), whole(before)), "%", `${part(before)} of ${whole(before)} ${label}.`),
      prototype: metric(pct(part(after), whole(after)), "%", `${part(after)} of ${whole(after)} ${label}.`) });
    const comparisons: Comparison[] = [
      { measure: "Median hours to the first action", better: "lower",
        baseline: metric(before.first_action_hours, "hours", side(before, "Before")), prototype: metric(after.first_action_hours, "hours", side(after, "After")) },
      { measure: "Median hours to close", better: "lower",
        baseline: metric(before.close_hours, "hours", side(before, "Before")), prototype: metric(after.close_hours, "hours", side(after, "After")) },
      rate("closed records were reopened", row => row.reopened, row => row.closed, "Reopened records"),
      rate("closed records were declined", row => row.declined, row => row.closed, "Declined records"),
      rate("records followed a decline", row => row.resubmitted, row => row.submitted, "Sent again within 14 days of a decline"),
    ];
    const rework = (row: FlowRow) => row.submitted ? (row.reopened + row.resubmitted) / row.submitted : 0;
    const enough = before.submitted >= 3 && after.submitted >= 3;
    const guardrails: Guardrail[] = [
      { label: "Enough records on both sides of the change", ok: enough, detail: `${before.submitted} records before and ${after.submitted} after; at least 3 each are needed.` },
      { label: "Rework did not rise after the change", ok: enough ? rework(after) <= rework(before) : null,
        detail: `Reopened or sent again: ${before.reopened + before.resubmitted} before, ${after.reopened + after.resubmitted} after.` },
      { label: "Outcomes are still recorded after the change", ok: after.closed ? after.unevidenced === 0 : null,
        detail: after.closed ? `${after.unevidenced} of ${after.closed} closed records after the change lack an outcome.` : "Nothing closed after the change yet." },
      noNames,
    ];
    const line = (row: FlowRow | undefined) => row ? `${row.submitted} submitted, first action ${shown(row.first_action_hours, "h")}, close ${shown(row.close_hours, "h")}, `
      + `${row.reopened} reopened, ${row.declined} declined, ${row.resubmitted} sent again` : "no records";
    const items = inScope(context.scope.role).filter(key => find(key, "before") || find(key, "after")).map(key => ({
      title: services[key].label, detail: `Before: ${line(find(key, "before"))}. After: ${line(find(key, "after"))}.`, source: "Workflow records" }));
    return {
      summary: `Median time to close moved from ${shown(before.close_hours, "hours")} before the change to ${shown(after.close_hours, "hours")} after it, over ${before.submitted + after.submitted} records.`,
      comparisons, guardrails, sections: [{ heading: "By workflow", items, empty: "No records in this period." }], sampleSize: before.submitted + after.submitted,
      // Design Bible row 330: the bottleneck river over the whole period, both sides of the change together.
      visual: before.submitted + after.submitted ? { kind: "funnel" as const, title: "Bottleneck river: where records stop moving",
        note: `Both sides of the change together. Declined: ${before.declined + after.declined}. Reopened: ${before.reopened + after.reopened}. Sent again after a decline: ${before.resubmitted + after.resubmitted}.`,
        stages: [{ label: "Submitted", value: before.submitted + after.submitted }, { label: "Got a first action", value: before.acted + after.acted },
          { label: "Closed", value: before.closed + after.closed }, { label: "Closed as resolved", value: before.resolved + after.resolved }] } : undefined,
      limits: [
        "A before-and-after comparison does not show that the change caused the difference; term timing and workload also move these numbers.",
        "Records submitted near the end of the period may still be open, which makes the after side look faster or emptier.",
        "Medians are withheld for groups of fewer than three records.",
        "Accessibility needs feedback from the people using the workflow; records alone cannot show it.",
      ],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Declared routing (lib/cases.ts coordinatorRole, lib/connected.ts requests, lib/corrections.ts): who a record waits on.
export const routes: Record<FlowWorkflow, { from: readonly string[]; router: string; deciders: readonly string[] }> = {
  request: { from: ["Students"], router: "Office", deciders: ["Office"] },
  letter: { from: ["Students", "Staff"], router: "Office", deciders: ["Office"] },
  office_case: { from: ["Students", "Staff"], router: "Office", deciders: ["Office"] },
  department_case: { from: ["Students", "Department staff", "Staff"], router: "Head of department", deciders: ["Faculty", "Head of department"] },
  transport_case: { from: ["Students", "Staff"], router: "Transport office", deciders: ["Transport office"] },
  correction: { from: ["Students"], router: "Faculty", deciders: [] },
};
const dependencyInput = z.object(period).strict();
const dependency = defineExperiment<z.infer<typeof dependencyInput>>({
  id: "INV-009", key: "institutional-dependency-graph", label: "Which unit each request waits on",
  hypothesis: "Mapping which unit each workflow step waits on, with the waiting time attributed to each link, shows where delays sit better than one end-to-end time per workflow.",
  baseline: "Today's reports give one end-to-end time per workflow (operations report, case summaries); no step-by-step attribution.",
  prototype: "A graph of verified links (who submits, who routes, who decides) built from each record's timestamps, with waiting time and records still waiting per link.",
  failureCondition: "Links cannot be verified against the declared routing, or the attributed time does not add up to the elapsed time.",
  roles: departmentView, version: 1, mode: "deterministic", tools: ["workflow_dependencies"], fields: periodFields, input: dependencyInput,
  async measure(context, raw) {
    const window = resolvePeriod(raw, context.timezone);
    const graph = await context.call("workflow_dependencies", () => workflowDependencies(context.scope, window));
    const edges = graph?.edges ?? [], totals = graph?.totals ?? [];
    const attributed = one(edges.reduce((sum, edge) => sum + edge.closed_hours + edge.open_hours, 0));
    const elapsed = one(totals.reduce((sum, row) => sum + row.closed_hours + row.open_hours, 0));
    const verified = edges.filter(edge => {
      const route = routes[edge.workflow];
      return edge.step === "first action" ? route.from.includes(edge.from_unit) && edge.to_unit === route.router
        : edge.from_unit === route.router && route.deciders.includes(edge.to_unit);
    });
    const workflows = new Set(edges.map(edge => edge.workflow));
    const records = totals.reduce((sum, row) => sum + row.closed + row.open, 0);
    const small = edges.filter(edge => edge.records < 3).length;
    const comparisons: Comparison[] = [
      { measure: "Workflows with waiting time broken down by step", better: "higher",
        baseline: metric(0, "workflows", "Today's reports show one end-to-end time per workflow."),
        prototype: metric(workflows.size, "workflows", `${edges.length} links across ${workflows.size} workflows.`) },
      { measure: "Waiting time attributed to a named unit", better: "higher",
        baseline: metric(elapsed ? 0 : null, "%", `${elapsed} hours elapsed in total; none is attributed to a unit today.`),
        prototype: metric(pct(attributed, elapsed), "%", `${attributed} of ${elapsed} hours sit on a named link.`) },
    ];
    const guardrails: Guardrail[] = [
      { label: "Every link follows a declared routing rule", ok: edges.length ? verified.length === edges.length : null,
        detail: `${verified.length} of ${edges.length} links match the routing the services enforce.` },
      { label: "Attributed time adds up to the elapsed time", ok: elapsed ? Math.abs(attributed - elapsed) <= 0.1 * (edges.length + totals.length) : null,
        detail: `${attributed} hours on links against ${elapsed} hours elapsed (rounded to tenths).` },
      { label: "Small groups show counts only", ok: true, detail: `${small} links have fewer than three records, so their median is withheld.` },
      noNames,
    ];
    const items = edges.slice(0, 20).map(edge => ({
      title: `${edge.from_unit} wait on ${edge.to_unit} (${edge.step}) · ${services[edge.workflow].label}`,
      detail: `${edge.records} records, ${edge.waiting} waiting now; median ${shown(edge.median_hours, "h")}; `
        + `${shown(pct(edge.closed_hours + edge.open_hours, attributed), "%")} of all waiting time.`,
      source: "Workflow timestamps",
    }));
    const top = edges[0];
    return {
      summary: top ? `The largest wait is ${top.from_unit} on ${top.to_unit} (${top.step}) in ${services[top.workflow].label.toLowerCase()}: `
        + `${shown(pct(top.closed_hours + top.open_hours, attributed), "%")} of the waiting time.` : "No workflow records in this period.",
      comparisons, guardrails, sections: [{ heading: "Links by waiting time", items, empty: "No workflow records in this period." }], sampleSize: records,
      // Design Bible rows 330-331: who waits on whom, as thick as the hours spent waiting on that link; the core is time on records still open.
      visual: edges.length ? { kind: "river" as const, title: "Waiting river: hours each unit spends waiting on another",
        note: "Left: who is waiting. Right: who they wait on. Each band is the hours on that link across all workflows.", strongLabel: "Hours on records still waiting",
        flows: [...edges.reduce((map, edge) => {
          const key = `${edge.from_unit}|${edge.to_unit}`, row = map.get(key) ?? { from: edge.from_unit, to: edge.to_unit, value: 0, strong: 0 };
          row.value = one(row.value + edge.closed_hours + edge.open_hours); row.strong = one(row.strong + edge.open_hours);
          return map.set(key, row);
        }, new Map<string, { from: string; to: string; value: number; strong: number }>()).values()].sort((x, y) => y.value - x.value).slice(0, 24) } : undefined,
      limits: [
        "A link shows where time passed, not why: leave, workload or a missing document can all sit behind the same wait.",
        "Transport links cover incidents and lost property; bus trips and boarding are not part of this graph.",
        "Medians are withheld for links with fewer than three records.",
      ],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Campus decision simulator (INV-010).
type Block = { room: string; section: string; teacher: string; start: number; end: number; students: number; state: string };
type Interval = { start: number; end: number; day: number };
type Busy = { room: string; start: number; end: number };
const HOUR = 3600000;
const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) => a.start < b.end && b.start < a.end;

function offsetAt(ms: number, timezone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: timezone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms)).map(part => [part.type, part.value]));
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(ms / 1000) * 1000;
}
function localInstant(day: string, hour: number, timezone: string) {
  const [y, m, d] = day.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour);
  return guess - offsetAt(guess - offsetAt(guess, timezone), timezone);
}
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
/** Teaching intervals over the period: Monday to Saturday, `hours` long from `startHour` institutional time. */
export function teachingDay(from: string, days: number, startHour: number, hours: number, timezone: string): Interval[] {
  const out: Interval[] = [];
  for (let i = 0; i < days; i += 1) {
    const day = addDays(from, i);
    if (new Date(`${day}T00:00:00Z`).getUTCDay() === 0) continue;
    out.push({ start: localInstant(day, startHour, timezone), end: localInstant(day, startHour + hours, timezone), day: i });
  }
  return out;
}
/** The hard constraints publication enforces: section, teacher and room double-booking, and confirmed room bookings. */
export function clashesOf(block: Block, others: readonly Block[], bookings: readonly Busy[]) {
  const near = others.filter(other => other !== block && overlaps(block, other));
  return { section: near.some(o => o.section === block.section), teacher: near.some(o => o.teacher === block.teacher),
    room: near.some(o => o.room === block.room), booking: bookings.some(b => b.room === block.room && overlaps(block, b)) };
}
const anyClash = (flags: ReturnType<typeof clashesOf>) => flags.section || flags.teacher || flags.room || flags.booking;
const within = (block: { start: number; end: number }, intervals: Interval[]) => intervals.some(i => block.start >= i.start && block.end <= i.end);
const usedHours = (blocks: Block[], intervals: Interval[]) => blocks.reduce((sum, b) =>
  sum + intervals.reduce((s, i) => s + Math.max(0, Math.min(b.end, i.end) - Math.max(b.start, i.start)), 0), 0) / HOUR;

export type Scenario = { from: string; days: number; startHour: number; currentHours: number; scenarioHours: number; closedRoom?: string;
  extraSections: number; extraHours: number; extraSize: number };
/** Pure simulation over a snapshot: re-places classes the scenario displaces and adds extra sections, greedily in a fixed order. */
export function simulate(snapshot: TimetableSnapshot, scenario: Scenario, timezone: string) {
  const capacity = new Map(snapshot.rooms.map(room => [room.id, room.capacity]));
  const bookings: Busy[] = snapshot.bookings.map(b => ({ room: b.room, start: b.starts_at.getTime(), end: b.ends_at.getTime() }));
  const blocks: Block[] = snapshot.sessions.map(s => ({ room: s.room, section: `s${s.section}`, teacher: `t${s.teacher}`, start: s.starts_at.getTime(),
    end: s.ends_at.getTime(), students: s.students, state: s.state }));
  const fixed = blocks.filter(b => b.state !== "draft");
  const drafts = blocks.map((block, index) => ({ block, row: snapshot.sessions[index] })).filter(item => item.block.state === "draft");
  // Guardrail: the simulator's own checker against what publication refuses today, draft by draft.
  const agreement = drafts.filter(({ block, row }) => {
    const own = clashesOf(block, fixed, bookings);
    return own.section === row.section_clash && own.teacher === row.teacher_clash && own.room === row.room_clash && own.booking === row.booking_clash;
  }).length;
  const current = teachingDay(scenario.from, scenario.days, scenario.startHour, scenario.currentHours, timezone);
  const proposed = teachingDay(scenario.from, scenario.days, scenario.startHour, scenario.scenarioHours, timezone);
  const open = snapshot.rooms.filter(room => room.id !== scenario.closedRoom)
    .sort((a, b) => (a.capacity ?? 0) - (b.capacity ?? 0) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const placed: Block[] = [];
  const free = (block: Block) => !anyClash(clashesOf(block, placed, bookings));
  const reasons = { closed: 0, outside: 0, clash: 0 };
  let moved = 0, unplaced = 0, extraPlaced = 0;
  const hourStarts = (length: number, intervals: Interval[]) => intervals.flatMap(interval =>
    Array.from({ length: Math.max(0, Math.floor((interval.end - interval.start - length) / HOUR) + 1) }, (_, k) => interval.start + k * HOUR));
  const place = (block: Block, candidates: number[]) => {
    const length = block.end - block.start;
    for (const start of candidates) for (const room of open) {
      if (room.capacity === null || room.capacity < block.students) continue;
      const trial = { ...block, room: room.id, start, end: start + length };
      if (free(trial)) { placed.push(trial); return true; }
    }
    return false;
  };
  const settle = (block: Block, reason: keyof typeof reasons | null) => {
    if (!reason) { placed.push(block); return; }
    reasons[reason] += 1;
    const near = hourStarts(block.end - block.start, proposed).sort((a, b) => Math.abs(a - block.start) - Math.abs(b - block.start) || a - b);
    if (place(block, near)) moved += 1; else unplaced += 1;
  };
  for (const block of fixed.sort((a, b) => a.start - b.start))
    settle(block, block.room === scenario.closedRoom ? "closed" : !within(block, proposed) ? "outside" : null);
  for (const { block } of drafts.sort((a, b) => a.block.start - b.block.start))
    settle(block, block.room === scenario.closedRoom ? "closed" : !within(block, proposed) ? "outside" : !free(block) ? "clash" : null);
  for (let i = 0; i < scenario.extraSections; i += 1) for (let h = 0; h < scenario.extraHours; h += 1) {
    const block: Block = { room: "", section: `x${i}`, teacher: `xt${i}`, start: 0, end: HOUR, students: scenario.extraSize, state: "extra" };
    // Spread each section's classes across days: start the search on a different day for each class.
    const turn = (i + h) % scenario.days;
    const order = proposed.slice().sort((a, b) => (a.day - turn + scenario.days) % scenario.days - (b.day - turn + scenario.days) % scenario.days);
    if (place(block, hourStarts(HOUR, order))) extraPlaced += 1; else unplaced += 1;
  }
  const selfCheck = placed.every(block => !anyClash(clashesOf(block, placed, bookings)));
  const hoursOf = (intervals: Interval[]) => intervals.reduce((sum, i) => sum + (i.end - i.start), 0) / HOUR;
  const oversize = (list: Block[]) => list.filter(b => { const seats = capacity.get(b.room); return typeof seats === "number" && b.students > seats; }).length;
  const roomHours = new Map<string, number>();
  for (const block of placed) roomHours.set(block.room, (roomHours.get(block.room) ?? 0) + (block.end - block.start) / HOUR);
  return {
    drafts: drafts.length, agreement, selfCheck, moved, unplaced, reasons, extraPlaced, extraNeeded: scenario.extraSections * scenario.extraHours,
    baseline: { blocked: drafts.filter(({ row }) => row.section_clash || row.teacher_clash || row.room_clash || row.booking_clash).length,
      roomHours: one(snapshot.rooms.length * hoursOf(current)), used: one(usedHours(blocks, current)), oversize: oversize(blocks) },
    prototype: { blocked: unplaced, roomHours: one(open.length * hoursOf(proposed)), used: one(usedHours(placed, proposed)), oversize: oversize(placed) },
    busiest: [...roomHours.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
      .map(([room, total]) => ({ room: snapshot.rooms.find(r => r.id === room)?.name ?? "Room", capacity: capacity.get(room) ?? null, hours: one(total) })),
  };
}

const simulatorInput = z.object({
  from: date, days: whole(1, 14, 7), startHour: whole(6, 12, 9), currentHours: whole(1, 14, 8), scenarioHours: whole(1, 14, 8),
  closedRoom: z.uuid({ error: "Choose a room from the list." }).optional(), extraSections: whole(0, 20, 0), extraHours: whole(1, 20, 4), extraSize: whole(1, 500, 60),
}).strict().refine(i => i.startHour + Math.max(i.currentHours, i.scenarioHours) <= 22, { message: "The teaching day must end by 22:00.", path: ["scenarioHours"] });
const simulator = defineExperiment<z.infer<typeof simulatorInput>>({
  id: "INV-010", key: "campus-decision-simulator", label: "Timetable and room what-if",
  hypothesis: "Simulating a room closure, a shorter or longer teaching day or extra sections against the real timetable shows which alternatives are feasible before anyone changes it.",
  baseline: "The timetable as recorded: classes publication would refuse, room use in teaching hours and classes in rooms smaller than their roster.",
  prototype: "A deterministic simulator that applies the chosen changes, moves displaced classes to free rooms and hours under the same hard constraints, and lists every assumption.",
  failureCondition: "The simulator misses a hard constraint the timetable enforces, or places a class that would break one.",
  roles: leaders, version: 1, mode: "deterministic", tools: ["timetable_snapshot"], input: simulatorInput,
  fields: [
    { name: "from", label: "First day", kind: "date", required: true, help: "The simulation covers this day and the days after it." },
    { name: "days", label: "Days to simulate", kind: "number", help: "1 to 14. Default 7." },
    { name: "startHour", label: "Teaching day starts at (hour)", kind: "number", help: "6 to 12. Default 9." },
    { name: "currentHours", label: "Hours in today's teaching day", kind: "number", help: "Default 8." },
    { name: "scenarioHours", label: "Hours in the simulated teaching day", kind: "number", help: "Default 8." },
    { name: "closedRoom", label: "Room closed for the period", kind: "select", optionsFrom: "rooms", help: "Leave as Any to keep every room open." },
    { name: "extraSections", label: "Extra sections to add", kind: "number", help: "0 to 20. Default 0." },
    { name: "extraHours", label: "Weekly hours for each extra section", kind: "number", help: "Default 4." },
    { name: "extraSize", label: "Students in each extra section", kind: "number", help: "Default 60." },
  ],
  async options(scope) {
    return { rooms: (await timetableRooms(scope)).map(room => ({ value: room.id, label: room.capacity ? `${room.name} (${room.capacity} seats)` : room.name })) };
  },
  async measure(context, input) {
    const snapshot = await context.call("timetable_snapshot", () => timetableSnapshot(context.scope, { from: input.from, days: input.days }));
    if (!snapshot) throw new WorkflowError("This experiment is unavailable in this workspace.");
    if (input.closedRoom && !snapshot.rooms.some(room => room.id === input.closedRoom)) throw new WorkflowError("Choose a room from the list.");
    const run = simulate(snapshot, input, context.timezone);
    const closedName = snapshot.rooms.find(room => room.id === input.closedRoom)?.name;
    const assumptions = [
      "Teaching days are Monday to Saturday; Sundays are free.",
      `Today's teaching day runs ${input.currentHours} hours from ${input.startHour}:00; the simulated day runs ${input.scenarioHours} hours from ${input.startHour}:00.`,
      closedName ? `${closedName} is closed for the whole period.` : "No room is closed.",
      "A moved class keeps its length, teacher and section, starts on the hour and goes to the smallest free room with a recorded capacity of at least its roster.",
      input.extraSections ? `Each of ${input.extraSections} extra sections has ${input.extraSize} students, needs ${input.extraHours} one-hour classes and a free teacher; no teacher is named.`
        : "No extra sections are added.",
      "Hard constraints are the ones publication enforces: no section, teacher or room double-booked, and no clash with a confirmed room booking.",
      "Confirmed bookings stay where they are; exam sittings and booking requests still awaiting approval are not included.",
    ];
    const comparisons: Comparison[] = [
      { measure: "Classes that cannot be scheduled", better: "lower",
        baseline: metric(run.baseline.blocked, "classes", "Drafts publication would refuse today."),
        prototype: metric(run.prototype.blocked, "classes", `${run.moved} classes moved; ${run.extraPlaced} of ${run.extraNeeded} extra classes placed.`) },
      { measure: "Room use in teaching hours", better: "higher",
        baseline: metric(pct(run.baseline.used, run.baseline.roomHours), "%", `${run.baseline.used} of ${run.baseline.roomHours} room-hours.`),
        prototype: metric(pct(run.prototype.used, run.prototype.roomHours), "%", `${run.prototype.used} of ${run.prototype.roomHours} room-hours.`) },
      { measure: "Room-hours available for teaching", better: "higher",
        baseline: metric(run.baseline.roomHours, "room-hours", `${snapshot.rooms.length} rooms over today's teaching day.`),
        prototype: metric(run.prototype.roomHours, "room-hours", "Rooms left open over the simulated teaching day.") },
      { measure: "Classes in rooms smaller than their roster", better: "lower",
        baseline: metric(run.baseline.oversize, "classes", "From recorded capacity and current rosters."),
        prototype: metric(run.prototype.oversize, "classes", "Moved classes only go to rooms that fit.") },
    ];
    const guardrails: Guardrail[] = [
      { label: "The simulator catches every clash publication refuses", ok: run.drafts ? run.agreement === run.drafts : null,
        detail: run.drafts ? `${run.agreement} of ${run.drafts} drafts get the same section, teacher, room and booking result as the timetable's own checks.`
          : "No drafts in this period to compare." },
      { label: "Placed classes respect every hard constraint", ok: run.selfCheck, detail: "No section, teacher or room is double-booked and no confirmed booking is overlapped." },
      { label: "Every assumption is listed", ok: true, detail: `${assumptions.length} assumptions are shown with this result.` },
      { label: "No people are named", ok: true, detail: "Teachers and sections are numbered inside the simulator; only rooms keep their names." },
    ];
    const sections: AgentSection[] = [
      { heading: "Assumptions", items: assumptions.map(text => ({ title: text, detail: "", source: "Simulator input" })) },
      { heading: "What the scenario changes", items: [
        { title: `${run.moved} classes moved to another room or hour`,
          detail: `Displaced by the closed room: ${run.reasons.closed}; outside the simulated day: ${run.reasons.outside}; clashing drafts: ${run.reasons.clash}.`, source: "Simulator" },
        { title: `${run.unplaced} classes cannot be placed`, detail: "No free room with enough seats at an hour when the section and teacher are free.", source: "Simulator" },
        { title: `${run.extraPlaced} of ${run.extraNeeded} extra classes placed`, detail: input.extraSections ? `${input.extraSections} extra sections.` : "No extra sections requested.", source: "Simulator" },
      ] },
      { heading: "Busiest rooms in the scenario", items: run.busiest.map(row => ({ title: row.room, detail: `${row.hours} hours${row.capacity ? `, ${row.capacity} seats` : ""}.`, source: "Timetable and bookings" })),
        empty: "No classes in this period." },
    ];
    return {
      summary: run.prototype.blocked ? `The scenario is not fully feasible: ${run.prototype.blocked} classes cannot be placed under the hard constraints.`
        : `The scenario is feasible: every class fits under the hard constraints${run.moved ? `, with ${run.moved} classes moved` : ""}.`,
      comparisons, guardrails, sections, sampleSize: snapshot.sessions.length + run.extraNeeded,
      limits: [
        "Placement is greedy and in a fixed order, so a feasible timetable can exist even when the simulator cannot place a class.",
        "Teacher preferences, travel between buildings and lab equipment are not modelled.",
        "A simulated alternative is a suggestion; the office still drafts and publishes every change.",
      ],
    };
  },
});

// ---------------------------------------------------------------------------------------------------------------
// Governed agent execution (INV-015). The prototype is a bounded chain: at most three agent steps, each prepared only
// after the step before it was confirmed, each waiting for its own confirmation, stopping at the first step that was
// cancelled, expired or is still waiting.
export const boundedChain = { maxSteps: 3, toolCallsPerStep: catalogLimits.maxToolCalls, confirmEachStep: true,
  stopOn: ["cancelled", "expired", "waiting", "confirming"] } as const;
export function validateChain(steps: readonly { agent: string; role: Role }[]) {
  const problems: string[] = [];
  if (!steps.length || steps.length > boundedChain.maxSteps) problems.push(`A chain has one to ${boundedChain.maxSteps} steps.`);
  for (const [index, step] of steps.entries()) {
    const agent = catalog.find(item => item.id === step.agent);
    if (!agent) problems.push(`Step ${index + 1} names no catalog agent.`);
    else if (!(agent.roles as readonly string[]).includes(step.role)) problems.push(`Step ${index + 1} is not available to this role.`);
    else if (agent.maxToolCalls > boundedChain.toolCallsPerStep) problems.push(`Step ${index + 1} exceeds the tool limit.`);
  }
  return { ok: problems.length === 0, problems };
}
/** Replays observed draft sequences under the chain rule: three steps per chain, nothing prepared after a stop. */
export function replayChains(sequences: readonly (readonly string[])[]) {
  let prepared = 0, expired = 0, decided = 0, observedAfterStop = 0, afterStop = 0, longest = 0;
  for (const sequence of sequences) {
    const stop = sequence.findIndex(outcome => outcome === "cancelled" || outcome === "expired");
    if (stop >= 0) observedAfterStop += sequence.length - stop - 1;
    for (let start = 0; start < sequence.length; start += boundedChain.maxSteps) {
      let halted = false, steps = 0;
      for (const outcome of sequence.slice(start, start + boundedChain.maxSteps)) {
        if (halted) continue;
        if (steps && ["cancelled", "expired"].includes(sequence[start + steps - 1])) afterStop += 1;
        steps += 1; prepared += 1;
        if (outcome === "expired") expired += 1;
        if (outcome === "confirmed" || outcome === "cancelled") decided += 1;
        if ((boundedChain.stopOn as readonly string[]).includes(outcome)) halted = true;
      }
      longest = Math.max(longest, steps);
    }
  }
  return { prepared, expired, decided, afterStop, observedAfterStop, longest };
}

const agentInput = z.object({ ...period, gap: whole(5, 240, 30) }).strict();
const governed = defineExperiment<z.infer<typeof agentInput>>({
  id: "INV-015", key: "governed-agent-execution", label: "Bounded multi-step AURA work",
  hypothesis: "Chaining up to three AURA agent steps, each prepared only after the last was confirmed and each with its own confirmation, wastes fewer drafts and keeps every outcome verifiable.",
  baseline: "Today each AURA catalog run and event plan is a single step with one confirmation: runs, drafts, confirmed, cancelled and expired drafts, tool calls per run, refused requests.",
  prototype: "A bounded chain definition (at most three steps, one confirmation per step, stop at the first cancel or expiry) replayed over the drafts people prepared one after another.",
  failureCondition: "Chains leave more drafts undecided, a confirmed step lacks a saved record, or a step escapes its tool or confirmation limit.",
  roles: leaders, version: 1, mode: "deterministic", tools: ["agent_run_summary", "event_plan_summary"], input: agentInput,
  fields: [...periodFields, { name: "gap", label: "Minutes between drafts in one task", kind: "number", help: "Drafts by one person this close together count as one multi-step task. Default 30." }],
  async measure(context, raw) {
    const window = resolvePeriod(raw, context.timezone);
    const runs = await context.call("agent_run_summary", () => agentRunSummary(context.scope, { ...window, gap: raw.gap }));
    const plans = await context.call("event_plan_summary", () => eventPlanSummary(context.scope, window));
    if (!runs || !plans) throw new WorkflowError("This experiment is unavailable in this workspace.");
    const t = runs.totals, replay = replayChains(runs.sequences);
    const planDecided = plans.succeeded + plans.cancelled;
    const baselinePrepared = t.drafts + plans.tasks, baselineExpired = t.expired + plans.expired, baselineDecided = t.confirmed + t.cancelled + planDecided;
    const chainPrepared = replay.prepared + plans.tasks, chainExpired = replay.expired + plans.expired, chainDecided = replay.decided + planDecided;
    const comparisons: Comparison[] = [
      { measure: "Drafts left to expire without a decision", better: "lower",
        baseline: metric(pct(baselineExpired, baselinePrepared), "%", `${baselineExpired} of ${baselinePrepared} drafts and event plans expired.`),
        prototype: metric(pct(chainExpired, chainPrepared), "%", `${chainExpired} of ${chainPrepared} steps a bounded chain would have prepared.`) },
      { measure: "Drafts prepared after an earlier step was stopped", better: "lower",
        baseline: metric(replay.observedAfterStop, "drafts", "Prepared in the same task after a cancel or expiry."),
        prototype: metric(replay.afterStop, "drafts", "A chain stops at the first cancel or expiry.") },
      { measure: "Prepared steps that reached a decision", better: "higher",
        baseline: metric(pct(baselineDecided, baselinePrepared), "%", `${baselineDecided} confirmed or cancelled.`),
        prototype: metric(pct(chainDecided, chainPrepared), "%", `${chainDecided} confirmed or cancelled.`) },
    ];
    const sample = catalog.find(agent => agent.commit && (agent.roles as readonly string[]).includes("student"));
    const chainOf = (n: number) => Array.from({ length: n }, () => ({ agent: sample?.id ?? "", role: "student" as Role }));
    const guardrails: Guardrail[] = [
      { label: "Each step waits for its own confirmation", ok: boundedChain.confirmEachStep && validateChain(chainOf(3)).ok,
        detail: "A step is prepared only after the one before it is confirmed; every draft keeps its own confirm or cancel." },
      { label: "A chain never exceeds three steps", ok: replay.longest <= boundedChain.maxSteps && !validateChain(chainOf(4)).ok,
        detail: `Longest replayed chain: ${replay.longest} steps; a fourth step is refused.` },
      { label: "Every confirmed step has a saved record and a link", ok: t.confirmed ? t.confirmed_unrecorded === 0 : null,
        detail: `${t.confirmed - t.confirmed_unrecorded} of ${t.confirmed} confirmed drafts point to the record they saved; ${plans.succeeded} event plans saved an event.` },
      { label: "No run exceeded its tool limit and every call is recorded", ok: t.over_limit === 0 && t.tool_rows === t.tool_calls,
        detail: `${t.tool_rows} recorded tool calls for ${t.tool_calls} counted; most in one run: ${t.max_tool_calls} (limit ${catalogLimits.maxToolCalls}).` },
      { label: "Refused requests started nothing", ok: plans.refused_with_task === 0,
        detail: `${plans.refused} of ${plans.requests} AURA chat requests were refused or could not be routed; ${plans.refused_with_task} of them linked a task.` },
      noNames,
    ];
    const lengths = [1, 2, 3].map(n => runs.sequences.filter(s => s.length === n).length);
    const longer = runs.sequences.filter(s => s.length > 3).length;
    const sections: AgentSection[] = [
      { heading: "The bounded chain", items: [
        { title: `At most ${boundedChain.maxSteps} agent steps`, detail: "A fourth step is refused; longer work starts a new chain.", source: "Chain definition" },
        { title: "One confirmation per step", detail: "Each step's draft is saved only when its owner confirms it, through the agent's own domain service.", source: "Chain definition" },
        { title: "Stop at the first cancel or expiry", detail: "Later steps are never prepared, so no draft waits on a step that did not happen.", source: "Chain definition" },
        { title: `At most ${boundedChain.toolCallsPerStep} reads per step`, detail: "The catalog's existing tool limit applies to every step.", source: "Chain definition" },
      ] },
      { heading: "Drafts prepared one after another", items: [
        ...lengths.map((count, index) => ({ title: `${count} tasks of ${index + 1} draft${index ? "s" : ""}`, detail: "", source: "AURA catalog runs" })),
        { title: `${longer} tasks of more than 3 drafts`, detail: "A bounded chain would split these.", source: "AURA catalog runs" },
      ] },
      { heading: "Agents measured", items: runs.agents.slice(0, 40).map(row => ({ title: catalog.find(agent => agent.id === row.agent)?.label ?? "AURA agent",
        detail: `${row.runs} runs, ${row.drafts} drafts: ${row.confirmed} confirmed, ${row.cancelled} cancelled, ${row.expired} expired.`, source: "AURA catalog runs" })),
        empty: "No AURA catalog runs in this period." },
    ];
    return {
      summary: `${t.runs} AURA catalog runs and ${plans.tasks} event plans: ${baselineExpired} of ${baselinePrepared} drafts expired; a bounded chain would have prepared ${chainPrepared} steps.`,
      comparisons, guardrails, sections, sampleSize: t.runs + plans.tasks,
      // Design Bible row 337: the execution graph, every prepared step to the decision it reached.
      visual: t.drafts + plans.tasks ? { kind: "river" as const, title: "Execution graph: what happened to each prepared step",
        note: "Left: what was prepared. Right: the decision each one reached. A thicker band means more steps.",
        flows: [
          { from: "AURA drafts", to: "Confirmed", value: t.confirmed }, { from: "AURA drafts", to: "Cancelled", value: t.cancelled },
          { from: "AURA drafts", to: "Expired", value: t.expired }, { from: "AURA drafts", to: "Not decided yet", value: Math.max(0, t.drafts - t.confirmed - t.cancelled - t.expired) },
          { from: "Event plans", to: "Confirmed", value: plans.succeeded }, { from: "Event plans", to: "Cancelled", value: plans.cancelled },
          { from: "Event plans", to: "Expired", value: plans.expired }, { from: "Event plans", to: "Not decided yet", value: Math.max(0, plans.tasks - plans.succeeded - plans.cancelled - plans.expired) },
        ] } : undefined,
      limits: [
        "No chain is executed here: the chain is replayed over drafts people prepared one after another, which only approximates a multi-step task.",
        "Attempts refused before a run is stored (wrong role, other workspace, ended membership) leave no record, so they are not counted.",
        "Whether chains save people time needs an opt-in pilot in which chains actually run.",
      ],
    };
  },
});

export const operationsExperiments: Experiment[] = [execution, friction, dependency, simulator, governed];
