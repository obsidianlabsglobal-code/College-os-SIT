import { z } from "zod";
import { timetable } from "../../academic-day";
import { pendingStudentAssignments } from "../../assignments";
import { createRequest, requests } from "../../connected";
import { standingWords } from "../../labels";
import { clip, isoDay, plural, when } from "./format";
import { defineAgent, type CatalogAgent } from "./types";

// AGST-001..015 student and personal agents. Each reads only through the student's own access-checked readers.

const dailyPlanner = defineAgent({
  id: "AGST-001", key: "daily-planner", area: "student", version: 1, mode: "deterministic", roles: ["student"],
  label: "Daily planner", purpose: "Puts today's classes and your open work in order, earliest deadline first.",
  tools: [
    { name: "list_day_classes", domainService: "timetable", permission: "Current enrollment" },
    { name: "list_pending_work", domainService: "pendingStudentAssignments", permission: "Own unsubmitted work on current roster" },
  ],
  maxToolCalls: 2,
  fields: [{ name: "day", label: "Plan for", kind: "select", options: [{ value: "today", label: "Today" }, { value: "tomorrow", label: "Tomorrow" }] }],
  input: z.object({ day: z.enum(["today", "tomorrow"]).default("today") }).strict(),
  async plan(context, input) {
    const { scope, timezone } = context;
    const base = new Date(Date.now() + (input.day === "tomorrow" ? 86_400_000 : 0));
    const date = isoDay(base, timezone);
    const classes = (await context.call("list_day_classes", () => timetable(scope, date, 1))).filter(item => item.state !== "cancelled");
    const work = await context.call("list_pending_work", () => pendingStudentAssignments(scope, 20));
    const horizon = base.getTime() + 2 * 86_400_000;
    const urgent = work.filter(item => item.deadline.getTime() <= horizon);
    return {
      summary: `${plural(classes.length, "class", "classes")} ${input.day} and ${plural(urgent.length, "assignment")} due within two days.`,
      sections: [
        { heading: input.day === "today" ? "Classes today" : "Classes tomorrow", empty: "No published classes.",
          items: classes.map(item => ({ title: item.course, detail: `${when(item.start, timezone)} · ${item.room}`, href: `/timetable?session=${item.id}`, source: "Your published timetable" })) },
        { heading: "Due within two days", empty: "Nothing unsubmitted is due within two days.",
          items: urgent.map(item => ({ title: item.title, detail: `${item.course} · Due ${when(item.deadline, timezone)}`, href: `/assignments/${item.id}`, source: "Your open assignments" })) },
        { heading: "Later", empty: "No other open work.",
          items: work.filter(item => item.deadline.getTime() > horizon).slice(0, 10).map(item => ({ title: item.title, detail: `${item.course} · Due ${when(item.deadline, timezone)}`, href: `/assignments/${item.id}`, source: "Your open assignments" })) },
      ],
    };
  },
});

const requestKinds = { letter: "Letter or certificate", fees: "Fees", transport: "Transport", records: "Academic records", other: "Something else" } as const;
/** OP-012: the kind chosen decides which desk gets the request, as on the requests page. */
const requestCategory = { letter: "enrollment_letter", fees: "fees", transport: "transport", records: "examinations", other: "other" } as const;

const studentServices = defineAgent({
  id: "AGST-012", key: "student-services", area: "student", version: 1, mode: "deterministic", roles: ["student"],
  label: "Student services", purpose: "Shows where your requests stand and prepares a new one for you to check and send.",
  tools: [{ name: "list_own_requests", domainService: "requests", permission: "Current student and request owner" }],
  maxToolCalls: 1,
  fields: [
    { name: "kind", label: "What is it about", kind: "select", options: Object.entries(requestKinds).map(([value, label]) => ({ value, label })) },
    { name: "details", label: "Describe what you need", kind: "textarea", max: 1000, help: "Leave empty to only check your existing requests." },
  ],
  input: z.object({ kind: z.enum(Object.keys(requestKinds) as [keyof typeof requestKinds]).default("other"), details: z.string().trim().max(1000).optional() }).strict(),
  async plan(context, input) {
    const rows = await context.call("list_own_requests", () => requests(context.scope));
    const open = rows.filter(row => row.status === "submitted" || row.status === "in_progress");
    const description = input.details ? `${requestKinds[input.kind]}: ${input.details}` : null;
    const words = (input.details ?? "").toLowerCase().split(/\W+/).filter(word => word.length > 3);
    const similar = open.filter(row => words.some(word => row.description.toLowerCase().includes(word)));
    return {
      summary: description
        ? similar.length ? `You already have ${plural(similar.length, "open request")} that may cover this. Check before sending.` : "A new request is ready for you to check."
        : `${plural(open.length, "open request")} out of ${rows.length}.`,
      sections: [
        { heading: "Your open requests", empty: "You have no open requests.",
          items: open.map(row => ({ title: clip(row.description, 120), detail: standingWords(row.status, false), href: "/requests", source: "Your service requests" })) },
        { heading: "Closed requests", empty: "No closed requests yet.",
          items: rows.filter(row => !open.includes(row)).slice(0, 10).map(row => ({ title: clip(row.description, 120),
            detail: `${standingWords(row.status, row.withdrawn)}${row.outcome && !row.withdrawn ? ` · ${clip(row.outcome, 120)}` : ""}`, href: "/requests", source: "Your service requests" })) },
      ],
      draft: description ? { label: "Service request", target: "Sent to the office as a new open request in your service requests",
        fields: { description }, fieldLabels: { description: "Request" }, hidden: { kind: input.kind } } : undefined,
    };
  },
  async commit(scope, draft) {
    const description = z.string().trim().min(5, "Describe the request in a few words.").max(1100).parse(draft.fields.description);
    const kind = z.enum(Object.keys(requestCategory) as [keyof typeof requestCategory]).catch("other").parse(draft.hidden?.kind);
    const id = await createRequest(scope, description, requestCategory[kind]);
    return { entity: id, href: "/requests", message: "Request sent to the office." };
  },
});

export const studentAgents: CatalogAgent[] = [dailyPlanner, studentServices];
