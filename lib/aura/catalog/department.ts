import { z } from "zod";
import { allocationOptions, allocationProposals, proposeAllocation } from "../../allocation";
import { WorkflowError } from "../../assignments";
import { attendanceExceptions, exceptionKinds } from "../../attendance-exceptions";
import { isBelow } from "../../attendance-insights";
import { attendanceShare } from "../../attendance-math";
import { cases, type CaseRow } from "../../cases";
import { draftNotice, notices, noticeTargets } from "../../connected";
import { departmentCorrections } from "../../corrections";
import { departmentDelivery } from "../../course-delivery";
import { departmentFaculty, departmentSections, departmentSignupApprovals, sectionCompliance } from "../../department";
import { developmentRecords, researchProjects } from "../../faculty-records";
import { actionMeasures, improvementActions, type Action } from "../../improvement";
import { ATTAIN_PERCENT, courseOutcomes, offeringAttainment, outcomeChoices, programmeAttainment } from "../../outcomes";
import { departmentResourceDemand, departmentSummary } from "../../reporting";
import { departmentOpenings } from "../../research-openings";
import { departmentResearchTeams } from "../../research-teams";
import { departmentDrafts, draftAlternatives, draftWeekPlan, type PlanningDraft } from "../../timetable-planning";
import { clip, day, isoDay, plural, when } from "./format";
import { defineAgent, type AgentDraft, type AgentItem, type CatalogAgent } from "./types";

// AGHD-001..009 department agents (head of department workspace). Every read goes through a domain reader that re-checks
// the caller's current HOD post and limits records to the departments of that post. Nothing here publishes, decides,
// approves or messages anyone: the two drafts (an allocation proposal and an unpublished notice) are saved only after the
// HOD confirms, through the same services the department pages use.

const DAY = 86_400_000;
const daysSince = (value: Date | string) => Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / DAY));
const waited = (value: Date | string) => { const n = daysSince(value); return n === 0 ? "waiting since today" : `waiting ${plural(n, "day")}`; };
const percent = (part: number, whole: number) => whole ? Math.round(100 * part / whole) : 0;
const hoursText = (value: number) => `${Math.round(value * 10) / 10} h`;
const hodTool = (name: string, domainService: string, permission: string) => ({ name, domainService, permission });

// ---- AGHD-001 Department briefing ----

const briefing = defineAgent({
  id: "AGHD-001", key: "department-briefing", area: "department", version: 1, mode: "deterministic", roles: ["hod"],
  label: "Department briefing", purpose: "Sums up your department's records and lists what needs your attention first.",
  tools: [
    hodTool("department_activity", "departmentSummary", "Current head of the department"),
    hodTool("faculty_workload", "departmentFaculty", "Teachers on your department's current rosters"),
    hodTool("section_attendance", "departmentSections", "Sections of your department's courses"),
    hodTool("attendance_policy_check", "sectionCompliance", "Your department's sections against the approved attendance policy"),
    hodTool("attendance_exceptions", "attendanceExceptions", "Exception requests from students on your department's courses"),
    hodTool("support_cases", "cases", "Student support cases in your department"),
    hodTool("department_requests", "cases", "Student requests routed to your department"),
    hodTool("course_plans", "departmentDelivery", "Course plans of your department's offerings"),
  ],
  maxToolCalls: 8,
  fields: [{ name: "show", label: "Show", kind: "select", options: [
    { value: "all", label: "Totals and items needing attention" }, { value: "attention", label: "Only items needing attention" }] }],
  input: z.object({ show: z.enum(["all", "attention"]).default("all") }).strict(),
  async plan(context, input) {
    const { scope, timezone } = context;
    const summary = await context.call("department_activity", () => departmentSummary(scope));
    const faculty = await context.call("faculty_workload", () => departmentFaculty(scope));
    const sections = await context.call("section_attendance", () => departmentSections(scope));
    const compliance = await context.call("attendance_policy_check", () => sectionCompliance(scope));
    const exceptions = (await context.call("attendance_exceptions", () => attendanceExceptions(scope))).filter(row => row.state === "requested");
    const support = await context.call("support_cases", () => cases(scope, "support"));
    const routed = await context.call("department_requests", () => cases(scope, "department"));
    const plans = (await context.call("course_plans", () => departmentDelivery(scope))).filter(row => row.plan === "submitted");
    const label = new Map(sections.map(row => [row.offering, `${row.course} · ${row.section}`]));

    const results: AgentItem[] = [];
    for (const row of faculty) {
      if (row.pending) results.push({ title: `${row.name}: ${plural(row.pending, "submission")} awaiting evaluation`, detail: `Across ${plural(row.offerings.length, "offering")} in your department.`, href: `/overview#faculty-${row.account}`, source: "Submissions and grades" });
      if (row.awaiting) results.push({ title: `${row.name}: ${plural(row.awaiting, "result")} drafted but not published`, detail: "Students see results only after the teacher publishes them.", href: `/overview#faculty-${row.account}`, source: "Draft grades" });
    }
    const attendance: AgentItem[] = [];
    for (const row of faculty) if (row.unrecorded) attendance.push({ title: `${row.name}: ${plural(row.unrecorded, "class", "classes")} without attendance`, detail: "Published classes that ended in the last 7 days with no attendance record.", href: `/overview#faculty-${row.account}`, source: "Class attendance records" });
    for (const row of sections) if (row.target !== null && isBelow(row.present, row.marked, row.target))
      attendance.push({ title: `${row.course} · ${row.section}: attendance below target`, detail: `${attendanceShare(row.present, row.marked)}% present against a planning target of ${row.target}%.`, href: `/overview#section-${row.offering}`, source: "Latest attendance revisions and planning targets" });
    for (const row of compliance) if (row.below)
      attendance.push({ title: `${label.get(row.offering) ?? "A department section"}: ${plural(row.below, "student")} below the attendance minimum`, detail: `${row.below} of ${row.measured} measured students are under ${row.threshold}% (${row.policy}, version ${row.version}).`, href: `/overview#section-${row.offering}`, source: "Approved attendance policy" });
    const decisions: AgentItem[] = [
      ...exceptions.map(row => ({ title: `${exceptionKinds[row.kind]} request`, detail: `${day(row.starts_on, timezone)} to ${day(row.ends_on, timezone)} · ${waited(row.created_at)}`, href: `/attendance-exceptions#exception-${row.id}`, source: "Attendance exception requests" })),
      ...plans.map(row => ({ title: `${row.course} · ${row.section}: course plan awaiting your decision`, detail: row.submitted_by ? `Submitted by ${row.submitted_by}.` : "Submitted for approval.", href: `/overview#plan-${row.offering}`, source: "Course plans" })),
    ];
    const unowned = (rows: CaseRow[], kind: string, source: string) => rows.filter(row => row.state === "open" && !row.assigned_to)
      .map(row => ({ title: clip(row.title, 140), detail: `Not yet assigned · opened ${day(row.created_at, timezone)}`, href: `/cases?kind=${kind}#case-${row.id}`, source }));
    const openCases = [...unowned(support, "support", "Student support cases"), ...unowned(routed, "department", "Department requests")];
    const attention = results.length + attendance.length + decisions.length + openCases.length;
    const totals: AgentItem[] = summary.map(row => ({ title: row.name,
      detail: `${plural(row.assignments, "published assignment")} · ${plural(row.submissions, "submission")} · ${plural(row.results, "published result")}${row.hours === null ? "" : ` · average turnaround ${hoursText(row.hours)}`}`,
      href: "/overview#activity-title", source: "Department activity records" }));
    totals.push({ title: "Teaching", detail: `${plural(faculty.length, "teacher")} on ${plural(sections.length, "section")} · ${plural(support.filter(row => row.state === "open" || row.state === "in_progress").length, "open support case")}`, href: "/overview#faculty-title", source: "Rosters and cases" });
    return {
      summary: attention ? `${plural(attention, "item")} need${attention === 1 ? "s" : ""} your attention across ${plural(summary.length || 1, "department")}.` : "Department records are up to date. Nothing needs your attention right now.",
      sections: [
        ...(input.show === "all" ? [{ heading: "Department totals", items: totals, empty: "No departments are assigned to your post." }] : []),
        { heading: "Waiting for your decision", items: decisions.slice(0, 40), empty: "No exception requests or course plans are waiting for you." },
        { heading: "Results and evaluation", items: results.slice(0, 40), empty: "No submissions are waiting for evaluation or publication." },
        { heading: "Attendance", items: attendance.slice(0, 40), empty: "No attendance gaps or shortfalls in your sections." },
        { heading: "Cases without an owner", items: openCases.slice(0, 40), empty: "Every open case has an owner." },
      ],
    };
  },
});

// ---- AGHD-002 Workload planning ----

type Load = { id: string; name: string; offerings: number; upcoming: number; pending: number; mentees: number; hours: number; limit: number | null };
// A teacher at or over the office's recorded weekly limit is suggested last.
const atLimit = (row: Load) => row.limit !== null && row.hours >= row.limit;
const byLoad = (a: Load, b: Load) => Number(atLimit(a)) - Number(atLimit(b)) || a.offerings - b.offerings || a.upcoming - b.upcoming || a.name.localeCompare(b.name);
const limitText = (row: Load) => row.limit === null ? "no teaching-hour limit recorded"
  : `${hoursText(row.hours)} of a ${hoursText(row.limit)} weekly limit${row.hours > row.limit ? `, ${hoursText(row.hours - row.limit)} over` : row.hours === row.limit ? ", at the limit" : ""}`;

const workload = defineAgent({
  id: "AGHD-002", key: "workload-planning", area: "department", version: 1, mode: "deterministic", roles: ["hod"],
  label: "Workload planning", purpose: "Shows each teacher's current load and proposes who could take the offerings that have no teacher yet.",
  tools: [
    hodTool("faculty_workload", "departmentFaculty", "Teachers on your department's current rosters"),
    hodTool("allocation_options", "allocationOptions", "Offerings in your department and current teachers"),
    hodTool("allocation_proposals", "allocationProposals", "Allocation proposals for your department's offerings"),
    hodTool("section_rosters", "departmentSections", "Sections of your department's courses"),
  ],
  maxToolCalls: 4,
  fields: [
    { name: "offering", label: "Prepare a proposal for", kind: "select", optionsFrom: "offerings", help: "Leave as Any to only see the balanced plan." },
    { name: "faculty", label: "Teacher", kind: "select", optionsFrom: "faculty", help: "Leave as Any to use the least-loaded department teacher." },
  ],
  input: z.object({ offering: z.uuid().optional(), faculty: z.string().min(1).max(100).optional() }).strict(),
  async options(scope) {
    const options = await allocationOptions(scope);
    return { offerings: (options?.offerings ?? []).map(row => ({ value: row.id, label: row.label })),
      faculty: (options?.faculty ?? []).map(row => ({ value: row.id, label: row.name })) };
  },
  async plan(context, input) {
    const { scope } = context;
    const faculty = await context.call("faculty_workload", () => departmentFaculty(scope));
    const options = await context.call("allocation_options", () => allocationOptions(scope), value => value ? value.offerings.length : 0);
    const proposals = await context.call("allocation_proposals", () => allocationProposals(scope));
    const sections = await context.call("section_rosters", () => departmentSections(scope));
    if (!options) throw new WorkflowError("Workload planning is unavailable in this workspace.");
    const teachers = new Map(sections.map(row => [row.offering, row.faculty]));
    const pending = proposals.filter(row => row.state === "proposed");
    const proposed = new Set(pending.map(row => row.offering_id));
    const loads: Load[] = faculty.map(row => ({ id: row.account, name: row.name, offerings: row.offerings.length, upcoming: row.upcoming, pending: row.pending, mentees: row.mentees,
      hours: row.upcoming_hours, limit: row.hour_limit }));
    const mean = loads.length ? loads.reduce((sum, row) => sum + row.offerings, 0) / loads.length : 0;
    // Department teachers first; when the department has none yet, any current teacher, starting from zero.
    const pool: Load[] = (loads.length ? loads : options.faculty.map(row => ({ id: row.id, name: row.name, offerings: 0, upcoming: 0, pending: 0, mentees: 0, hours: 0, limit: null }))).map(row => ({ ...row }));
    const unallocated = options.offerings.filter(row => !(teachers.get(row.id)?.length));
    const plan: { offering: { id: string; label: string }; teacher: Load }[] = [];
    for (const offering of unallocated) {
      if (proposed.has(offering.id) || !pool.length) continue;
      const teacher = [...pool].sort(byLoad)[0];
      plan.push({ offering, teacher: { ...teacher } });
      teacher.offerings += 1;
    }
    const reasonFor = (teacher: Load) => clip(`Balances department teaching load: ${teacher.name} currently teaches ${plural(teacher.offerings, "department offering")} (department average ${Math.round(mean * 10) / 10}) with ${plural(teacher.upcoming, "class", "classes")} in the next 7 days (${limitText(teacher)}).`, 500);

    let draft: AgentDraft | undefined;
    if (input.offering) {
      const offering = options.offerings.find(row => row.id === input.offering);
      if (!offering) throw new WorkflowError("Choose an offering in your department.");
      const current = teachers.get(offering.id) ?? [];
      let teacher: Load | undefined;
      if (input.faculty) {
        const chosen = options.faculty.find(row => row.id === input.faculty);
        if (!chosen) throw new WorkflowError("Choose a current teacher.");
        teacher = loads.find(row => row.id === chosen.id) ?? { id: chosen.id, name: chosen.name, offerings: 0, upcoming: 0, pending: 0, mentees: 0, hours: 0, limit: null };
      } else {
        teacher = plan.find(row => row.offering.id === offering.id)?.teacher ?? [...loads].sort(byLoad).find(row => !current.includes(row.name));
      }
      if (teacher && !current.includes(teacher.name)) draft = {
        label: "Teaching allocation proposal",
        target: "Sent to the office as a proposal. The office approves or rejects it; the roster changes only after approval",
        fields: { offering: offering.label, teacher: teacher.name, reason: reasonFor(teacher) },
        fieldLabels: { offering: "Offering", teacher: "Teacher (exact name)", reason: "Reason the office will see" }, fixed: { offering: offering.label },
      };
    }
    return {
      summary: `${plural(loads.length, "teacher")} carry ${plural(loads.reduce((sum, row) => sum + row.offerings, 0), "department offering")}; ${plural(unallocated.length, "offering")} ${unallocated.length === 1 ? "has" : "have"} no teacher.${draft ? " A proposal is ready for you to check." : input.offering ? " No proposal was prepared: that teacher already teaches this offering, or no teacher is available." : ""}`,
      sections: [
        { heading: "Current teaching load", empty: "No teachers are on your department's rosters yet.",
          items: [...loads].sort((a, b) => b.offerings - a.offerings || a.name.localeCompare(b.name)).slice(0, 40).map(row => ({ title: row.name,
            detail: `${plural(row.offerings, "offering")} · ${plural(row.upcoming, "class", "classes")} in the next 7 days · ${limitText(row)} · ${plural(row.pending, "submission")} to evaluate · ${plural(row.mentees, "mentee")}${row.offerings > mean + 1 ? " · above the department average" : ""}`,
            href: "/overview#faculty-title", source: "Rosters, classes, submissions and the office's teaching-hour limits" })) },
        { heading: "At or over the teaching-hour limit", empty: loads.some(row => row.limit !== null) ? "No teacher is at or over their weekly limit." : "The office has not recorded a teaching-hour limit for any of your teachers.",
          items: loads.filter(atLimit).sort((a, b) => (b.hours - b.limit!) - (a.hours - a.limit!) || a.name.localeCompare(b.name)).slice(0, 40)
            .map(row => ({ title: row.name, detail: `${limitText(row)} in published classes over the next 7 days.`, href: "/overview#faculty-title", source: "Published timetable and the office's teaching-hour limits" })) },
        { heading: "Balanced proposal for offerings without a teacher", empty: unallocated.length ? "Every offering without a teacher already has a proposal waiting for the office." : "Every offering in your department has a teacher.",
          items: plan.slice(0, 40).map(row => ({ title: row.offering.label, detail: `Suggested: ${row.teacher.name}, who would go from ${plural(row.teacher.offerings, "offering")} to ${row.teacher.offerings + 1} (${limitText(row.teacher)}).`, source: "Least-loaded department teacher" })) },
        { heading: "Proposals waiting for the office", empty: "No allocation proposals are waiting.",
          items: pending.slice(0, 40).map(row => ({ title: row.offering, detail: `${row.faculty} · proposed by ${row.proposed_by} · ${waited(row.created_at)}`, href: "/overview#allocation-title", source: "Allocation proposals" })) },
        { heading: "How the load is measured", items: [{ title: "Offerings, scheduled hours and the weekly limit",
          detail: "Load is the number of department offerings, then published classes in the next 7 days, compared with the department average. Scheduled hours are compared with the weekly teaching-hour limit the office records for each teacher; a teacher at or over it is suggested last.", source: "Department rosters, published timetable and teaching-hour limits" }] },
      ],
      draft,
    };
  },
  async commit(scope, draft) {
    const fields = z.object({ offering: z.string().trim().min(1).max(400), teacher: z.string().trim().min(1).max(200), reason: z.string().trim().min(1, "Give a reason.").max(500) })
      .parse(draft.fields);
    const options = await allocationOptions(scope);
    const offering = options?.offerings.filter(row => row.label === fields.offering) ?? [];
    const teachers = options?.faculty.filter(row => row.name === fields.teacher) ?? [];
    if (offering.length !== 1) throw new WorkflowError("Choose an offering in your department by its exact name.");
    if (teachers.length !== 1) throw new WorkflowError(teachers.length ? "More than one teacher has this name. Use the allocation form on your department page." : "Enter the exact name of a current teacher.");
    const id = await proposeAllocation(scope, { offering: offering[0].id, faculty: teachers[0].id, reason: fields.reason });
    return { entity: id, href: "/overview#allocation-title", message: "Allocation proposal sent to the office for a decision." };
  },
});

// ---- AGHD-003 Timetable optimization ----

const clashNames = (row: PlanningDraft) => [row.section_clash && "the section's published class", row.teacher_clash && "the teacher's published class",
  row.room_clash && "a published class in the room", row.booking_clash && "a confirmed room booking"].filter(Boolean) as string[];
const draftHours = (row: PlanningDraft) => (new Date(row.ends_at).getTime() - new Date(row.starts_at).getTime()) / 3_600_000;

const timetable = defineAgent({
  id: "AGHD-003", key: "timetable-optimization", area: "department", version: 2, mode: "deterministic", roles: ["hod"],
  label: "Timetable optimization", purpose: "Compares the office's draft timetable week by week, shows which clashes block publication, suggests free alternative times for clashing classes and one clash-free plan that moves them all together.",
  tools: [hodTool("draft_timetable", "departmentDrafts", "Office draft classes for your department's courses"),
    hodTool("draft_alternatives", "draftAlternatives", "Free times for your department's clashing draft classes"),
    hodTool("draft_week_plan", "draftWeekPlan", "One free time per clashing draft class, chosen together")],
  maxToolCalls: 3,
  fields: [{ name: "days", label: "Look ahead", kind: "select", options: [{ value: "14", label: "Two weeks" }, { value: "28", label: "Four weeks" }, { value: "56", label: "Eight weeks" }] }],
  input: z.object({ days: z.enum(["14", "28", "56"]).default("28") }).strict(),
  async plan(context, input) {
    const { scope, timezone } = context;
    const horizon = Date.now() + Number(input.days) * DAY;
    const drafts = (await context.call("draft_timetable", () => departmentDrafts(scope))).filter(row => new Date(row.starts_at).getTime() <= horizon);
    // Monday of the week, in the institution's time zone.
    const weekOf = (value: Date) => {
      const local = new Date(`${isoDay(new Date(value), timezone)}T00:00:00Z`);
      local.setUTCDate(local.getUTCDate() - ((local.getUTCDay() + 6) % 7));
      return local.toISOString().slice(0, 10);
    };
    const weeks = new Map<string, PlanningDraft[]>();
    for (const row of drafts) weeks.set(weekOf(row.starts_at), [...(weeks.get(weekOf(row.starts_at)) ?? []), row]);
    const clashing = drafts.filter(row => clashNames(row).length);
    const alternatives = clashing.length ? await context.call("draft_alternatives", () => draftAlternatives(scope, clashing.slice(0, 40).map(row => row.id))) : [];
    const plan = clashing.length ? await context.call("draft_week_plan", () => draftWeekPlan(scope, clashing.slice(0, 40).map(row => row.id)), value => value.placed.length) : { placed: [], unplaced: [] };
    const named = new Map(clashing.map(row => [row.id, row]));
    const tally = (key: (row: PlanningDraft) => string) => {
      const map = new Map<string, { drafts: number; hours: number; clashes: number }>();
      for (const row of drafts) {
        const t = map.get(key(row)) ?? { drafts: 0, hours: 0, clashes: 0 };
        t.drafts += 1; t.hours += draftHours(row); t.clashes += clashNames(row).length ? 1 : 0;
        map.set(key(row), t);
      }
      return [...map].sort((a, b) => b[1].hours - a[1].hours || a[0].localeCompare(b[0]));
    };
    const weekRows = [...weeks].sort((a, b) => a[0].localeCompare(b[0])).map(([week, rows]) => ({ week, rows, clashes: rows.filter(row => clashNames(row).length).length }));
    const feasible = weekRows.filter(row => !row.clashes).length;
    const usage = (name: string, t: { drafts: number; hours: number; clashes: number }) => ({ title: name, href: "/timetable#planning", source: "Office draft timetable",
      detail: `${plural(t.drafts, "draft class", "draft classes")} · ${hoursText(t.hours)}${t.clashes ? ` · ${plural(t.clashes, "clash", "clashes")}` : ""}` });
    return {
      summary: drafts.length ? `${plural(drafts.length, "draft class", "draft classes")} over ${plural(weeks.size, "week")}: ${feasible} of ${weeks.size} ${weeks.size === 1 ? "week is" : "weeks are"} free of clashes and ${plural(clashing.length, "class", "classes")} clash. Nothing is changed here; the office publishes.`
        : `No draft classes for your department in the next ${input.days} days.`,
      sections: [
        { heading: "Draft timetable by week", empty: "The office has no draft classes for your department in this period.",
          items: weekRows.map(row => ({ title: `Week of ${day(`${row.week}T12:00:00Z`, timezone)}`, href: "/timetable#planning", source: "Office draft timetable",
            detail: `${plural(row.rows.length, "draft class", "draft classes")} · ${hoursText(row.rows.reduce((sum, item) => sum + draftHours(item), 0))} · ${row.clashes ? `${plural(row.clashes, "clash", "clashes")} to resolve, not ready to publish` : "no clashes, ready for the office to publish"}` })) },
        { heading: "Clashes to resolve before publication", empty: "No draft class clashes with the published timetable or a confirmed booking.",
          items: clashing.slice(0, 40).map(row => ({ title: `${row.course} · ${row.section}`, href: "/timetable#planning", source: "Office draft timetable",
            detail: `${when(row.starts_at, timezone)} · ${row.room} · ${row.teacher} · overlaps ${clashNames(row).join(", ")}` })) },
        { heading: "Alternative times for clashing classes", empty: clashing.length ? "No free time of the same length was found on weekdays in the following 7 days." : "No draft class clashes, so no alternatives are needed.",
          items: clashing.slice(0, 40).map(row => {
            const options = alternatives.filter(item => item.draft === row.id);
            return { title: `${row.course} · ${row.section}, now ${when(row.starts_at, timezone)}`, href: "/timetable#planning", source: "Published timetable, office drafts and room bookings",
              detail: options.length ? `Free: ${options.map(item => when(item.starts_at, timezone)).join("; ")}. Section, teacher and room are free and the room has no booking. The office moves and publishes the class.`
                : "No free time of the same length on weekdays between 9 AM and 5 PM in the following 7 days." };
          }) },
        { heading: "Clash-free plan for all clashing classes", empty: clashing.length ? "No free time was found for any clashing class." : "No draft class clashes, so no plan is needed.",
          items: [...plan.placed.map(item => { const row = named.get(item.draft)!;
            return { title: `${row.course} · ${row.section}: move to ${when(item.starts_at, timezone)}`, href: "/timetable#planning", source: "Published timetable, office drafts and room bookings",
              detail: `Now ${when(row.starts_at, timezone)} · ${row.room} · ${row.teacher}. Free of every other move in this plan as well. The office moves and publishes the class.` }; }),
          ...plan.unplaced.map(id => { const row = named.get(id)!;
            return { title: `${row.course} · ${row.section}: no time fits this plan`, href: "/timetable#planning", source: "Published timetable, office drafts and room bookings",
              detail: `Now ${when(row.starts_at, timezone)}. No free time of the same length fits alongside the other moves; the office needs to change the room, teacher or week.` }; })] },
        { heading: "How alternatives are found", items: [{ title: "Same length, weekdays, 9 AM to 5 PM", source: "Stated assumption",
          detail: "For each clashing draft, free starts every 30 minutes from its own day for 7 days. Each is checked against published, held and draft classes of the section, teacher and room, and confirmed or approved room bookings. The three alternatives per class are checked separately; the clash-free plan chooses one time per class so that no two moved classes share a section, teacher or room at the same time, and places as many classes as it can." }] },
        { heading: "Room use in the drafts", empty: "No rooms in the drafts.", items: tally(row => row.room).slice(0, 40).map(([name, t]) => usage(name, t)) },
        { heading: "Teacher hours in the drafts", empty: "No teachers in the drafts.", items: tally(row => row.teacher).slice(0, 40).map(([name, t]) => usage(name, t)) },
      ],
    };
  },
});

// ---- AGHD-004 Academic quality ----

const quality = defineAgent({
  id: "AGHD-004", key: "academic-quality", area: "department", version: 1, mode: "deterministic", roles: ["hod"],
  label: "Academic quality", purpose: "Organizes verified evidence for your department by quality area: approved outcomes, attainment from published marks, results and improvement actions.",
  tools: [
    hodTool("course_outcomes", "courseOutcomes", "Outcomes of courses in your department"),
    hodTool("outcome_offerings", "outcomeChoices", "Offerings of courses in your department"),
    hodTool("department_results", "departmentSummary", "Current head of the department"),
    hodTool("improvement_actions", "improvementActions", "Improvement actions you can read as head of department"),
    hodTool("offering_attainment", "offeringAttainment", "Attainment for offerings of courses you head"),
    hodTool("programme_attainment", "programmeAttainment", "Programme outcome levels for an offering of a course you head"),
  ],
  maxToolCalls: 12,
  fields: [{ name: "offering", label: "Offering", kind: "select", optionsFrom: "offerings", help: "Choose one to also see its programme outcome levels." }],
  input: z.object({ offering: z.uuid().optional() }).strict(),
  async options(scope) {
    return { offerings: (await outcomeChoices(scope)).offerings.map(row => ({ value: row.id, label: row.label })) };
  },
  async plan(context, input) {
    const { scope } = context;
    const outcomes = await context.call("course_outcomes", () => courseOutcomes(scope));
    const offerings = (await context.call("outcome_offerings", () => outcomeChoices(scope), value => value.offerings.length)).offerings;
    const results = await context.call("department_results", () => departmentSummary(scope));
    const actions = (await context.call("improvement_actions", () => improvementActions(scope))).filter(row => row.department !== null);
    if (input.offering && !offerings.some(row => row.id === input.offering)) throw new WorkflowError("Choose an offering of a course in your department.");
    const chosen = input.offering ? offerings.filter(row => row.id === input.offering) : offerings.slice(0, 7);
    const attainment: AgentItem[] = [], missing: AgentItem[] = [];
    for (const offering of chosen) {
      const rows = await context.call("offering_attainment", () => offeringAttainment(scope, offering.id), value => value?.length ?? 0) ?? [];
      if (!rows.length) missing.push({ title: offering.label, detail: "No published marks on assessments tagged with an approved outcome yet.", href: "/outcomes", source: "Tagged assessments" });
      for (const row of rows) attainment.push({ title: `${offering.label} · ${row.code}`, href: "/outcomes", source: "Published marks on tagged assessments",
        detail: `Level ${row.level} · ${row.attained} of ${row.assessed} assessed students (${row.percent}%) reached ${ATTAIN_PERCENT}% of the available marks.` });
    }
    const programme = input.offering ? await context.call("programme_attainment", () => programmeAttainment(scope, input.offering!), value => value?.length ?? 0) ?? [] : [];
    const approved = outcomes.filter(row => row.state === "approved");
    const unverified = outcomes.filter(row => row.state !== "approved");
    const measures = actionMeasures(actions);
    return {
      summary: `${plural(approved.length, "approved course outcome")}, ${plural(attainment.length, "attainment measure")} from published marks and ${plural(actions.length, "department improvement action")}. Only approved and published records count as evidence.`,
      sections: [
        { heading: "Curriculum: approved course outcomes and mapping", empty: "No course outcomes have been approved for your department's courses.",
          items: approved.slice(0, 40).map(row => ({ title: `${row.course} · ${row.code}`, href: "/outcomes", source: "Approved course outcomes",
            detail: `${clip(row.statement, 300)}${row.mapping.length ? ` · maps to ${row.mapping.map(m => `${m.code} (level ${m.level})`).join(", ")}` : " · not mapped to a programme outcome"}` })) },
        { heading: "Teaching and evaluation: outcome attainment", items: attainment.slice(0, 40), empty: "No attainment evidence yet for these offerings." },
        ...(input.offering ? [{ heading: "Programme outcome levels for this offering", empty: "No programme outcome levels yet for this offering.",
          items: programme.map(row => ({ title: row.code, detail: `Level ${row.level}, the mapping-weighted mean of its course outcome levels.`, href: "/outcomes", source: "Outcome mapping and attainment" })) }] : []),
        { heading: "Results: published evaluation", empty: "No departments are assigned to your post.",
          items: results.map(row => ({ title: row.name, href: "/overview#hod-focus", source: "Published results",
            detail: `${row.results} of ${plural(row.submissions, "submission")} have a published result (${percent(row.results, row.submissions)}%)${row.hours === null ? "" : ` · average turnaround ${hoursText(row.hours)}`}.` })) },
        { heading: "Quality improvement: department actions", empty: "No department improvement actions recorded.",
          items: actions.length ? [{ title: "Action measures", detail: `${measures.open} open · ${measures.overdue} overdue · ${measures.done} done, ${measures.onTime} of them by the due date.`, href: "/improvement", source: "Improvement actions" },
            ...actions.slice(0, 30).map(row => ({ title: row.title, detail: `${row.state === "open" ? `${row.progress}% · due ${row.due_on}${row.overdue ? " · overdue" : ""}` : row.state} · owner ${row.owner} · measure: ${clip(row.measure, 200)}`, href: "/improvement", source: "Improvement actions" }))] : [] },
        { heading: "Not yet verified", empty: "Nothing is waiting for verification.",
          items: [...unverified.slice(0, 20).map(row => ({ title: `${row.course} · ${row.code}`, detail: `${row.state === "proposed" ? "Proposed, waiting for your decision" : `Returned${row.reason ? `: ${clip(row.reason, 200)}` : ""}`}. Not counted as evidence.`, href: "/outcomes", source: "Course outcome proposals" })), ...missing].slice(0, 40) },
      ],
    };
  },
});

// ---- AGHD-005 Department workflow ----

type Waiting = AgentItem & { since: Date | null; workflow: string };
const sinceTime = (row: { since: Date | null }) => row.since ? row.since.getTime() : Infinity;
const ordered = (rows: Waiting[]) => [...rows].sort((a, b) => sinceTime(a) - sinceTime(b) || a.title.localeCompare(b.title));

const workflow = defineAgent({
  id: "AGHD-005", key: "department-workflow", area: "department", version: 1, mode: "deterministic", roles: ["hod"],
  label: "Department workflow", purpose: "Lists approvals waiting in your department, oldest first, and shows where work is stuck.",
  tools: [
    hodTool("attendance_exceptions", "attendanceExceptions", "Exception requests from students on your department's courses"),
    hodTool("course_outcome_proposals", "courseOutcomes", "Outcomes of courses in your department"),
    hodTool("research_proposals", "researchProjects", "Research projects in your department"),
    hodTool("development_records", "developmentRecords", "Development records of teachers in your department"),
    hodTool("course_plans", "departmentDelivery", "Course plans of your department's offerings"),
    hodTool("allocation_proposals", "allocationProposals", "Allocation proposals for your department's offerings"),
    hodTool("support_cases", "cases", "Student support cases in your department"),
    hodTool("department_requests", "cases", "Student requests routed to your department"),
    hodTool("attendance_corrections", "departmentCorrections", "Open correction counts for your department's classes"),
    hodTool("student_signups", "departmentSignupApprovals", "Counts of student sign-up requests for sections your department teaches"),
  ],
  maxToolCalls: 10,
  fields: [],
  input: z.object({}).strict(),
  async plan(context) {
    const { scope, timezone } = context;
    const exceptions = (await context.call("attendance_exceptions", () => attendanceExceptions(scope))).filter(row => row.state === "requested");
    const outcomes = (await context.call("course_outcome_proposals", () => courseOutcomes(scope))).filter(row => row.state === "proposed" && row.can_decide);
    const projects = (await context.call("research_proposals", () => researchProjects(scope))).filter(row => row.state === "proposed");
    const records = (await context.call("development_records", () => developmentRecords(scope))).filter(row => row.state === "submitted");
    const plans = (await context.call("course_plans", () => departmentDelivery(scope))).filter(row => row.plan === "submitted");
    const allocations = (await context.call("allocation_proposals", () => allocationProposals(scope))).filter(row => row.state === "proposed");
    const support = await context.call("support_cases", () => cases(scope, "support"));
    const routed = await context.call("department_requests", () => cases(scope, "department"));
    const corrections = await context.call("attendance_corrections", () => departmentCorrections(scope));
    const signups = await context.call("student_signups", () => departmentSignupApprovals(scope));
    const at = (value: Date | string) => new Date(value);
    const age = (since: Date | null) => since ? `${waited(since)} (since ${day(since, timezone)})` : "submission time not recorded";
    const openCases = [...support.map(row => ({ row, kind: "support", name: "Student support" })), ...routed.map(row => ({ row, kind: "department", name: "Department requests" }))]
      .filter(({ row }) => row.state === "open" || row.state === "in_progress");

    const mine: Waiting[] = [
      ...exceptions.map(row => ({ workflow: "Attendance exceptions", since: at(row.created_at), title: `${exceptionKinds[row.kind]} request`, detail: `${day(row.starts_on, timezone)} to ${day(row.ends_on, timezone)}`, href: "/attendance-exceptions", source: "Attendance exception requests" })),
      ...outcomes.map(row => ({ workflow: "Course outcomes", since: null, title: `${row.course} · ${row.code} proposed by ${row.proposer}`, detail: clip(row.statement, 200), href: "/outcomes", source: "Course outcome proposals" })),
      ...projects.map(row => ({ workflow: "Research projects", since: at(row.created_at), title: clip(row.title, 160), detail: `Proposed by ${row.lead}`, href: "/growth", source: "Research project proposals" })),
      ...records.map(row => ({ workflow: "Development records", since: at(row.created_at), title: clip(row.title, 160), detail: `${row.faculty} · ${row.hours} h completed ${day(row.completed_on, timezone)}`, href: "/growth", source: "Professional development records" })),
      ...plans.map(row => ({ workflow: "Course plans", since: null, title: `${row.course} · ${row.section} course plan`, detail: row.submitted_by ? `Submitted by ${row.submitted_by}` : "Submitted for approval", href: "/overview#delivery-title", source: "Course plans" })),
      ...openCases.filter(({ row }) => row.state === "open" && !row.assigned_to).map(({ row, kind, name }) => ({ workflow: `${name} to assign`, since: at(row.created_at), title: clip(row.title, 160), detail: "Needs an owner", href: `/cases?kind=${kind}`, source: name })),
    ];
    const others: Waiting[] = [
      ...allocations.map(row => ({ workflow: "Allocation proposals with the office", since: at(row.created_at), title: row.offering, detail: `${row.faculty} · the office decides`, href: "/overview#allocation-title", source: "Allocation proposals" })),
      ...signups.filter(row => row.pending).map(row => ({ workflow: "Student sign-ups with teachers", since: row.oldest, title: `${row.section}: ${plural(row.pending, "sign-up request")}`,
        detail: `Decided by the section's teachers or class mentor${row.decided ? ` · ${row.decided} decided in the last 30 days` : ""}`, href: "/overview#sections-title", source: "Student sign-up requests (counts only)" })),
      ...corrections.map(row => ({ workflow: "Attendance corrections with teachers", since: at(row.oldest), title: `${row.course} · ${row.section}: ${plural(row.open, "correction request")}`, detail: row.teachers.length ? `Decided by ${row.teachers.join(", ")}` : "No teacher is on this subject now, so nobody can decide these. Choose one in Class subjects", href: "/overview#sections-title", source: "Attendance correction requests" })),
      ...openCases.filter(({ row }) => row.assigned_to).map(({ row, kind, name }) => ({ workflow: `${name} in progress`, since: at(row.created_at), title: clip(row.title, 160), detail: `With ${row.assignee ?? "an assigned teacher"} · ${row.state === "open" ? "not started" : "in progress"}`, href: `/cases?kind=${kind}`, source: name })),
    ];
    const show = (rows: Waiting[]) => ordered(rows).slice(0, 40).map(({ title, detail, href, source, since, workflow: name }) => ({ title, detail: `${name} · ${detail} · ${age(since)}`, href, source }));
    const groups = new Map<string, Waiting[]>();
    for (const row of [...mine, ...others]) groups.set(row.workflow, [...(groups.get(row.workflow) ?? []), row]);
    const workflows = [...groups].map(([name, rows]) => ({ name, rows, since: ordered(rows)[0].since }))
      .sort((a, b) => sinceTime(a) - sinceTime(b) || b.rows.length - a.rows.length);
    const stuck = workflows.filter(group => (group.since && daysSince(group.since) >= 7) || group.rows.length >= 5);
    const oldest = ordered(mine)[0];
    const groupItem = (group: typeof workflows[number]) => ({ title: group.name, href: group.rows[0].href, source: "Department workflows",
      detail: `${plural(group.rows.length, "item")} waiting · oldest ${group.since ? waited(group.since) : "has no recorded submission time"}` });
    return {
      summary: mine.length ? `${plural(mine.length, "item")} wait${mine.length === 1 ? "s" : ""} for your decision${oldest?.since ? `; the oldest (${oldest.workflow.toLowerCase()}) has been ${waited(oldest.since)}` : ""}. ${plural(stuck.length, "workflow")} look${stuck.length === 1 ? "s" : ""} stuck.`
        : `Nothing waits for your decision. ${plural(others.length, "item")} wait${others.length === 1 ? "s" : ""} with the office or teachers.`,
      sections: [
        { heading: "Waiting for you, oldest first", items: show(mine), empty: "No approvals are waiting for you." },
        { heading: "Waiting with the office or teachers", items: show(others), empty: "Nothing is waiting with others." },
        { heading: "Bottlenecks", items: stuck.slice(0, 40).map(groupItem), empty: "No workflow has waited a week or built up five items." },
        { heading: "All workflows", items: workflows.slice(0, 40).map(groupItem), empty: "No open workflow items." },
      ],
    };
  },
});

// ---- AGHD-006 Research coordination ----

const research = defineAgent({
  id: "AGHD-006", key: "research-coordination", area: "department", version: 1, mode: "deterministic", roles: ["hod"],
  label: "Research coordination", purpose: "Summarizes your department's approved research projects: milestones, overdue work and student openings.",
  tools: [
    hodTool("research_projects", "researchProjects", "Research projects in your department"),
    hodTool("research_openings", "departmentOpenings", "Student openings on your department's projects"),
    hodTool("research_teams", "departmentResearchTeams", "Team names and roles on your department's projects"),
  ],
  maxToolCalls: 3,
  fields: [{ name: "show", label: "Projects", kind: "select", options: [{ value: "active", label: "Approved projects" }, { value: "all", label: "Approved and completed projects" }] }],
  input: z.object({ show: z.enum(["active", "all"]).default("active") }).strict(),
  async plan(context, input) {
    const { scope, timezone } = context;
    const all = await context.call("research_projects", () => researchProjects(scope));
    const projects = all.filter(row => row.state === "approved" || (input.show === "all" && row.state === "completed"));
    const openings = await context.call("research_openings", () => departmentOpenings(scope, projects.map(row => row.id)));
    const teams = await context.call("research_teams", () => departmentResearchTeams(scope, projects.map(row => row.id)));
    const project = new Map(projects.map(row => [row.id, row]));
    const today = isoDay(new Date(), timezone);
    const opening = new Map(openings.map(row => [row.project_id, row]));
    const overdue = projects.flatMap(row => row.milestones.filter(m => !m.done_at && m.due_on < today).map(m => ({ project: row, milestone: m })));
    const proposed = all.filter(row => row.state === "proposed");
    return {
      summary: `${plural(projects.length, "research project")} in your department${overdue.length ? `, with ${plural(overdue.length, "overdue milestone")}` : ""}. ${plural(proposed.length, "proposal")} ${proposed.length === 1 ? "waits" : "wait"} for your decision.`,
      sections: [
        { heading: input.show === "all" ? "Approved and completed projects" : "Approved projects", empty: "No approved research projects in your department.",
          items: projects.slice(0, 40).map(row => {
            const done = row.milestones.filter(m => m.done_at).length;
            const next = row.milestones.find(m => !m.done_at);
            const open = opening.get(row.id);
            return { title: clip(row.title, 160), href: "/growth", source: "Approved research projects",
              detail: `${row.department} · lead ${row.lead} · ${row.state} · ${done} of ${plural(row.milestones.length, "milestone")} done${next ? ` · next due ${day(next.due_on, timezone)}` : ""} · ${open ? open.withdrawn ? "student opening withdrawn" : `student opening closes ${day(open.deadline, timezone)}` : "no student opening"} · visible to ${row.disclosure === "institution" ? "the institution" : "the department"}` };
          }) },
        { heading: "Research teams", empty: "No research team has been formed on these projects.",
          items: teams.slice(0, 40).map(row => ({ title: clip(row.title, 160), href: "/growth", source: "Research teams (names and roles only)",
            detail: `${clip(project.get(row.project_id)?.title ?? "", 120)} · ${row.lead} (lead) · ${row.members.length ? `${row.members.join(", ")} (student ${row.members.length === 1 ? "member" : "members"})` : "no student members yet"} · ${row.members.length} of ${row.capacity} places taken` })) },
        { heading: "Overdue milestones", empty: "No milestone is past its due date.",
          items: overdue.slice(0, 40).map(({ project, milestone }) => ({ title: clip(milestone.title, 160), detail: `${clip(project.title, 120)} · ${project.lead} · due ${day(milestone.due_on, timezone)}`, href: "/growth", source: "Research milestones" })) },
        { heading: "Proposals waiting for your decision", empty: "No research proposals are waiting.",
          items: proposed.slice(0, 40).map(row => ({ title: clip(row.title, 160), detail: `Proposed by ${row.lead} · ${waited(row.created_at)}`, href: "/growth", source: "Research project proposals" })) },
      ],
    };
  },
});

// ---- AGHD-007 Resource planning ----

const resources = defineAgent({
  id: "AGHD-007", key: "resource-planning", area: "department", version: 1, mode: "deterministic", roles: ["hod"],
  label: "Resource planning", purpose: "Compares how much your department uses each room and lab with its capacity and other demand over a period you choose.",
  tools: [hodTool("room_demand", "departmentResourceDemand", "Rooms and labs used by your department's classes")],
  maxToolCalls: 1,
  fields: [{ name: "days", label: "Period", kind: "select", options: [{ value: "7", label: "Next 7 days" }, { value: "14", label: "Next 14 days" }, { value: "30", label: "Next 30 days" }] }],
  input: z.object({ days: z.enum(["7", "14", "30"]).default("7") }).strict(),
  async plan(context, input) {
    const days = Number(input.days);
    const rows = await context.call("room_demand", () => departmentResourceDemand(context.scope, days));
    const bookable = days * 8;
    const used = (row: typeof rows[number]) => row.department_hours + row.other_hours;
    const busy = rows.filter(row => used(row) >= bookable * 0.8);
    const small = rows.filter(row => row.capacity !== null && row.largest_section !== null && row.largest_section > row.capacity);
    return {
      summary: rows.length ? `${plural(rows.length, "room or lab", "rooms and labs")} used by your department in the next ${days} days; ${busy.length} at least 80% booked and ${small.length} smaller than a section scheduled there.`
        : `Your department has no classes scheduled or drafted in any room in the next ${days} days.`,
      sections: [
        { heading: "Demand by room and lab", empty: "No rooms in use by your department in this period.",
          items: rows.slice(0, 40).map(row => ({ title: `${row.name} · ${row.location}`, href: "/timetable", source: "Published timetable, exams, office drafts and bookings",
            detail: `${row.kind === "room" ? "Room" : "Equipment"}${row.capacity ? `, ${row.capacity} seats` : ", capacity not recorded"} · your department ${hoursText(row.department_hours)} scheduled${row.planned_hours ? ` and ${hoursText(row.planned_hours)} in drafts` : ""} · others ${hoursText(row.other_hours)}${row.requested_hours ? ` · ${hoursText(row.requested_hours)} in booking requests` : ""} · ${percent(used(row), bookable)}% of ${bookable} bookable hours` })) },
        { heading: "Sections larger than the room", empty: "Every scheduled section fits its room, where capacity is recorded.",
          items: small.slice(0, 40).map(row => ({ title: row.name, detail: `Largest section scheduled here has ${row.largest_section} students; the room seats ${row.capacity}.`, href: "/timetable", source: "Current rosters and room capacity" })) },
        { heading: "Busiest rooms and labs", empty: "No room is 80% booked or more.",
          items: busy.slice(0, 40).map(row => ({ title: row.name, detail: `${hoursText(used(row))} of ${bookable} bookable hours (${percent(used(row), bookable)}%).`, href: "/timetable", source: "Published timetable, exams and bookings" })) },
        { heading: "How demand is measured", items: [{ title: `${bookable} bookable hours`, source: "Stated assumption",
          detail: `Assumes 8 bookable hours a day for ${plural(days, "day")}. Drafts and booking requests are shown separately and not counted as used until published or confirmed.` }] },
      ],
    };
  },
});

// ---- AGHD-008 Department communication ----

const communication = defineAgent({
  id: "AGHD-008", key: "department-communication", area: "department", version: 1, mode: "deterministic", roles: ["hod"],
  label: "Department communication", purpose: "Drafts a notice for your department from your points and saves it unpublished for you to review and publish.",
  tools: [
    hodTool("notice_audiences", "noticeTargets", "Departments you head"),
    hodTool("department_notices", "notices", "Notices you can read as head of department"),
  ],
  maxToolCalls: 2,
  fields: [
    { name: "department", label: "Department", kind: "select", optionsFrom: "departments" },
    { name: "title", label: "Title", kind: "text", max: 160, required: true },
    { name: "points", label: "What should it say", kind: "textarea", max: 2000, required: true, help: "One point per line. Each becomes a line of the notice." },
    { name: "action", label: "What should readers do (optional)", kind: "text", max: 300 },
  ],
  input: z.object({ department: z.uuid().optional(), title: z.string().trim().min(1).max(160), points: z.string().trim().min(1).max(2000),
    action: z.string().trim().max(300).optional() }).strict(),
  async options(scope) {
    return { departments: (await noticeTargets(scope)).map(row => ({ value: row.id, label: row.name })) };
  },
  async plan(context, input) {
    const { scope, timezone } = context;
    const targets = await context.call("notice_audiences", () => noticeTargets(scope));
    const target = input.department ? targets.find(row => row.id === input.department) : targets[0];
    if (!target) throw new WorkflowError("Choose a department you head.");
    const recent = (await context.call("department_notices", () => notices(scope, "all", 60))).filter(row => row.audience === target.name);
    const lines = input.points.split(/\r?\n/).map(line => line.replace(/^\s*[-*•]\s*/, "").trim()).filter(Boolean);
    const body = [...lines.map(line => `• ${line}`), ...(input.action ? ["", `What to do: ${input.action}`] : []), "", `Head of Department, ${target.name}`].join("\n");
    const words = new Set(input.title.toLowerCase().split(/\W+/).filter(word => word.length > 3));
    const similar = recent.filter(row => row.title.toLowerCase().split(/\W+/).some(word => words.has(word)));
    const item = (row: typeof recent[number]) => ({ title: clip(row.title, 160), href: "/notices", source: "Department notices",
      detail: `${row.published_at ? `Published ${when(row.published_at, timezone)}` : "Unpublished draft"} · ${row.author} · ${clip(row.body.replace(/\s+/g, " "), 160)}` });
    return {
      summary: similar.length ? `A notice for ${target.name} is ready to check. ${plural(similar.length, "existing notice")} look${similar.length === 1 ? "s" : ""} similar.`
        : `A notice for ${target.name} is ready to check. It is saved unpublished; you publish it from Notices.`,
      sections: [
        { heading: "Similar notices", items: similar.slice(0, 10).map(item), empty: "No recent notice for this department has a similar title." },
        { heading: "Recent notices for this department", items: recent.filter(row => row.published_at).slice(0, 10).map(item), empty: "No published notices for this department." },
        { heading: "Your unpublished drafts", items: recent.filter(row => !row.published_at).slice(0, 10).map(item), empty: "You have no unpublished drafts for this department." },
      ],
      draft: { label: "Department notice", target: `Saved as an unpublished notice for ${target.name}. Nobody sees it until you publish it from Notices`,
        fields: { department: target.name, title: input.title, body }, fieldLabels: { department: "Department", title: "Title", body: "Notice" }, fixed: { department: target.name } },
    };
  },
  async commit(scope, draft) {
    const fields = z.object({ department: z.string().trim().min(1).max(200), title: z.string().trim().min(1, "Give the notice a title.").max(160),
      body: z.string().trim().min(1, "Write the notice.").max(8000) }).parse(draft.fields);
    const target = (await noticeTargets(scope)).filter(row => row.name === fields.department);
    if (target.length !== 1) throw new WorkflowError("Enter the exact name of a department you head.");
    const id = await draftNotice(scope, fields.title, fields.body, target[0].id);
    return { entity: id, href: "/notices", message: "Notice saved unpublished. Publish it from Notices when it is ready." };
  },
});

// ---- AGHD-009 Department improvement ----

const improvement = defineAgent({
  id: "AGHD-009", key: "department-improvement", area: "department", version: 1, mode: "deterministic", roles: ["hod"],
  label: "Department improvement", purpose: "Tracks your department's improvement actions: overdue, open and done, by owner and due date.",
  tools: [hodTool("improvement_actions", "improvementActions", "Improvement actions you can read as head of department")],
  maxToolCalls: 1,
  fields: [{ name: "include", label: "Actions", kind: "select", options: [{ value: "department", label: "Department actions and actions you own" }, { value: "all", label: "Everything you can read, including institution actions" }] }],
  input: z.object({ include: z.enum(["department", "all"]).default("department") }).strict(),
  async plan(context, input) {
    const { scope, timezone } = context;
    const rows = (await context.call("improvement_actions", () => improvementActions(scope)))
      .filter(row => input.include === "all" || row.department !== null || row.owner_id === scope.account);
    const measures = actionMeasures(rows);
    const item = (row: Action) => {
      const last = row.updates[0];
      return { title: clip(row.title, 160), href: "/improvement", source: row.department ? `Improvement actions · ${row.department}` : "Institution improvement actions",
        detail: `Owner ${row.owner} · due ${day(row.due_on, timezone)} · ${row.progress}%${last ? ` · last update ${day(last.created_at, timezone)}: ${clip(last.note, 120)}` : " · no progress posted yet"} · measure: ${clip(row.measure, 160)}` };
    };
    const open = rows.filter(row => row.state === "open");
    const owners = new Map<string, { open: number; overdue: number; done: number }>();
    for (const row of rows) {
      const t = owners.get(row.owner) ?? { open: 0, overdue: 0, done: 0 };
      if (row.state === "open") t.open += 1;
      if (row.overdue) t.overdue += 1;
      if (row.state === "done") t.done += 1;
      owners.set(row.owner, t);
    }
    const onTime = (row: Action) => !!row.closed_at && isoDay(new Date(row.closed_at), timezone) <= row.due_on;
    return {
      summary: `${measures.open} open, ${measures.overdue} overdue and ${measures.done} done (${measures.onTime} by the due date) out of ${plural(rows.length, "action")}.`,
      sections: [
        { heading: "Overdue", items: open.filter(row => row.overdue).slice(0, 40).map(item), empty: "No action is past its due date." },
        { heading: "Open, by due date", items: open.filter(row => !row.overdue).sort((a, b) => a.due_on.localeCompare(b.due_on)).slice(0, 40).map(item), empty: "No other open actions." },
        { heading: "Done", empty: "No action is done yet.",
          items: rows.filter(row => row.state === "done").slice(0, 40).map(row => ({ ...item(row), detail: `Owner ${row.owner} · due ${day(row.due_on, timezone)} · ${onTime(row) ? "closed by the due date" : "closed after the due date"}` })) },
        { heading: "By owner", empty: "No owners yet.",
          items: [...owners].sort((a, b) => b[1].overdue - a[1].overdue || b[1].open - a[1].open || a[0].localeCompare(b[0])).slice(0, 40)
            .map(([owner, t]) => ({ title: owner, detail: `${t.open} open · ${t.overdue} overdue · ${t.done} done`, href: "/improvement", source: "Improvement actions" })) },
      ],
    };
  },
});

export const departmentAgents: CatalogAgent[] = [briefing, workload, timetable, quality, workflow, research, resources, communication, improvement];
