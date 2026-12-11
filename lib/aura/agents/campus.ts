import { wallTime } from "../../time-format";
import { z } from "zod";
import { WorkflowError } from "../../assignments";
import { caseSummary, cases, type CaseRow } from "../../cases";
import { researchProjects, type Project } from "../../faculty-records";
import { bookableRooms, bookings, busyTimes, equipmentStatus, requestBooking, type BookableRoom, type Booking, type BusyTime } from "../../operations";
import { opportunities } from "../../opportunities";
import { allocationConflicts, campusOperations, operationsReport, resourcePlanning, type RoomUseKind } from "../../reporting";
import { departmentOpenings } from "../../research-openings";
import { researchTeams } from "../../research-teams";
import type { Scope } from "../../scope";
import {
  count, defineAgent, formatDate, formatDateTime, localDate, optionalText, plural, text,
  type AgentPreview, type AgentTool, type CatalogAgent, type DraftText, type PreviewItem, type PreviewSection,
} from "./types";
import { localeDateFormat } from "../../locale-format";

// AURA catalog · campus operations (AGCP). Room and lab requests, allocation conflicts, the repair backlog and research
// coordination, each built only from records the caller's own domain readers already return.

const zone = "Asia/Kolkata";
const timeOf = (value: Date | number) => localeDateFormat({ timeStyle: "short", timeZone: zone }).format(new Date(value));
const span = (from: Date | number, to: Date | number) => `${timeOf(from)}–${timeOf(to)}`;
const quarter = 15 * 60000;
const ceilQuarter = (ms: number) => Math.ceil(ms / quarter) * quarter;
/** College-local "YYYY-MM-DDTHH:MM" for a moment, the form the booking service takes. */
const collegeLocal = (ms: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: zone }).format(new Date(ms)).replace(" ", "T");
const onDay = (date: string) => formatDate(`${date}T12:00:00+05:30`, zone);
/** Keeps record-derived text inside the preview bounds (long titles are shortened, never dropped). */
const clip = (value: string, max: number) => value.length > max ? `${value.slice(0, max - 1)}…` : value;
const bounded = (preview: AgentPreview): AgentPreview => ({ ...preview, summary: clip(preview.summary, 400),
  sections: preview.sections.slice(0, 7).map(s => ({ ...s, heading: clip(s.heading, 120),
    items: s.items.slice(0, 40).map(item => ({ ...item, title: clip(item.title, 200), detail: clip(item.detail, 590) })) })) });
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00.");

// ---------------------------------------------------------------------------------------------------------------------
// AGCP-007: laboratory resource — free slots in the rooms and labs the caller may request, and a request to the office.

const rooms: AgentTool<BookableRoom[]> = {
  name: "read_bookable_rooms", domainService: "bookableRooms", permission: "Current member",
  run: ({ scope }, args) => bookableRooms(scope, args),
};
const taken: AgentTool<BusyTime[]> = {
  name: "read_taken_times", domainService: "busyTimes", permission: "Current member (times only)",
  run: ({ scope }, args) => busyTimes(scope, args),
};
const myBookings: AgentTool<Booking[]> = {
  name: "read_my_bookings", domainService: "bookings", permission: "Requester or supervisor",
  run: ({ scope }) => bookings(scope),
};
const equipment: AgentTool<Awaited<ReturnType<typeof equipmentStatus>>> = {
  name: "read_equipment_status", domainService: "equipmentStatus", permission: "Department head or office",
  run: ({ scope }) => equipmentStatus(scope),
};

const labInput = z.object({
  date: localDate, minutes: count(15, 600), purpose: text(300),
  capacity: count(1, 100000).optional(), room: z.uuid().optional(),
  from: clock.optional(), until: clock.optional(), equipment: optionalText(80),
}).strict();
type LabInput = z.infer<typeof labInput>;
const roomLimit = 8;

type LabReads = { rooms: (args: unknown) => Promise<BookableRoom[]>; taken: (args: unknown) => Promise<BusyTime[]>; mine: () => Promise<Booking[]> };
type Slot = { room: BookableRoom; start: number; end: number };

/** The same deterministic search for the preview and for the confirmation recheck. */
async function labOptions(reads: LabReads, input: LabInput, now: Date) {
  const from = input.from ?? "08:00", until = input.until ?? "18:00";
  const windowStart = Date.parse(`${input.date}T${from}:00+05:30`), windowEnd = Date.parse(`${input.date}T${until}:00+05:30`);
  if (!(windowEnd > windowStart)) throw new WorkflowError("The latest finish must be after the earliest start.");
  const length = input.minutes * 60000;
  if (windowEnd - windowStart < length) throw new WorkflowError("The time window is shorter than the length you asked for.");
  const found = await reads.rooms({ capacity: input.capacity, room: input.room });
  const candidates = found.slice(0, roomLimit);
  const waiting = (await reads.mine()).filter(b => b.mine && b.state === "requested");
  const earliest = Math.max(windowStart, ceilQuarter(now.getTime() + 5 * 60000));
  const options: { room: BookableRoom; free: [number, number][] }[] = [];
  for (const room of candidates) {
    const busy = [...(await reads.taken({ room: room.id, date: input.date })).map(b => [new Date(b.starts_at).getTime(), new Date(b.ends_at).getTime()] as [number, number]),
      ...waiting.filter(b => b.room === room.name).map(b => [new Date(b.starts_at).getTime(), new Date(b.ends_at).getTime()] as [number, number])]
      .sort((a, b) => a[0] - b[0]);
    const free: [number, number][] = [];
    let cursor = earliest;
    for (const [start, end] of busy) {
      if (cursor >= windowEnd) break;
      if (start > cursor) free.push([ceilQuarter(cursor), Math.min(start, windowEnd)]);
      cursor = Math.max(cursor, end);
    }
    if (cursor < windowEnd) free.push([ceilQuarter(cursor), windowEnd]);
    options.push({ room, free: free.filter(([start, end]) => end - start >= length) });
  }
  let pick: Slot | null = null;
  for (const option of options) {
    const first = option.free[0];
    if (first && (!pick || first[0] < pick.start)) pick = { room: option.room, start: first[0], end: first[0] + length };
  }
  const sameDay = waiting.filter(b => collegeLocal(new Date(b.starts_at).getTime()).slice(0, 10) === input.date);
  return { options, pick, truncated: found.length > candidates.length, sameDay, from, until };
}

function labDraft(pick: Slot, input: LabInput): DraftText {
  return {
    title: `Room request: ${pick.room.name}`,
    body: [`Room or lab: ${pick.room.name} (${pick.room.location})`,
      `When: ${formatDate(new Date(pick.start), zone)}, ${span(pick.start, pick.end)} (${input.minutes} minutes)`,
      `Purpose: ${input.purpose}`,
      "This is a request to the office. Nothing is booked until the office approves it."].join("\n"),
  };
}

const dueDay = (date: string | null) => date ? formatDate(`${date}T12:00:00+05:30`, zone) : "an unrecorded date";
const equipmentState = (row: Awaited<ReturnType<typeof equipmentStatus>>[number]) =>
  row.state === "available" ? "Available now" : row.state === "overdue" ? `Overdue, was due ${dueDay(row.due_on)}` : `On loan until ${dueDay(row.due_on)}`;

export const laboratoryResource = defineAgent<LabInput>({
  id: "aura.campus.laboratory-resource", registryId: "AGCP-007", area: "campus", version: 1,
  label: "Find a room or lab slot",
  description: "Find rooms and labs you may request with a free slot of the length and seats you need, check equipment, and prepare a request to the office.",
  roles: ["faculty", "hod"], generation: "deterministic",
  input: labInput,
  fields: [
    { name: "date", label: "Date", type: "date", required: true },
    { name: "minutes", label: "Length in minutes", type: "number", required: true, min: 15, max: 600, placeholder: "60", example: "60" },
    { name: "purpose", label: "Purpose", type: "text", required: true, max: 300, hint: "Shown to the office with the request." },
    { name: "capacity", label: "Seats needed", type: "number", min: 1, max: 100000 },
    { name: "room", label: "Only this room or lab", type: "select",
      options: async (scope: Scope) => (await bookableRooms(scope)).map(room => ({ value: room.id, label: `${room.name} · ${room.location}` })) },
    { name: "from", label: "Earliest start", type: "text", max: 5, placeholder: "08:00", hint: "College time, like 09:00." },
    { name: "until", label: "Latest finish", type: "text", max: 5, placeholder: "18:00", hint: "College time, like 17:30." },
    { name: "equipment", label: "Equipment to check", type: "text", max: 80, hint: "A word from the equipment name, such as oscilloscope." },
  ],
  tools: [rooms, taken, myBookings, equipment], maxToolCalls: roomLimit + 3,
  async prepare({ call, query, scope, now }, input) {
    const found = await labOptions({ rooms: args => call(rooms, args), taken: args => call(taken, args), mine: () => call(myBookings) }, input, now);
    if (!found.options.length) throw new WorkflowError("No room or lab matches. Lower the seats needed or choose another room.");
    if (!found.pick) throw new WorkflowError(`No matching room or lab has a free ${input.minutes}-minute slot in that window. Try another date, a shorter length or a wider window.`);
    const pick = found.pick;
    const sections: PreviewSection[] = [{
      heading: `Free times on ${onDay(input.date)}`,
      items: found.options.map(({ room, free }): PreviewItem => ({
        title: `${room.name} · ${room.location} · ${room.capacity ? plural(room.capacity, "seat") : "seats not recorded"}`,
        detail: free.length ? `Free ${free.slice(0, 4).map(([start, end]) => span(start, end)).join(", ")}${free.length > 4 ? " and later" : ""}`
          : `No free ${input.minutes}-minute slot between ${wallTime(found.from)} and ${wallTime(found.until)}`,
        href: `/facilities?${query}&room=${room.id}&date=${input.date}`, tone: free.length ? "ok" : "attention",
      })),
    }];
    if (found.sameDay.length) sections.push({ heading: "Your requests already waiting that day",
      items: found.sameDay.map(b => ({ title: b.room, detail: `${span(b.starts_at, b.ends_at)} · ${b.purpose}`, href: `/facilities?${query}`, tone: "info" as const })) });
    if (input.equipment) {
      const keyword = input.equipment.toLowerCase();
      const rows = (await call(equipment)).filter(row => row.name.toLowerCase().includes(keyword));
      sections.push({ heading: `Equipment matching "${input.equipment}"`,
        empty: scope.role === "hod" ? "No equipment matches. The office desk can say what else is available."
          : "Equipment status is shown to department heads and the office. Ask the office desk, which issues equipment.",
        items: rows.slice(0, 20).map(row => ({ title: `${row.name} · ${row.location}`,
          detail: `${equipmentState(row)}${row.last_condition ? ` · last returned ${row.last_condition}` : ""} · issued by the office desk`,
          href: `/facilities?${query}`, tone: row.state === "available" ? "ok" as const : "attention" as const })) });
    }
    const assumptions = ["Times are college time (India Standard Time).",
      `Searched from ${wallTime(found.from)} to ${wallTime(found.until)}; classes and approved bookings count as taken, and so do your own requests still waiting.`,
      "The office decides every request and may still decline it."];
    if (found.truncated) assumptions.push(`Only the ${roomLimit} smallest rooms with enough seats were checked. Choose a room to check another.`);
    return bounded({
      summary: `Earliest free slot: ${pick.room.name}, ${formatDate(new Date(pick.start), zone)}, ${span(pick.start, pick.end)}. Confirming sends this as a request to the office; nothing is booked until the office approves.`,
      sections, draft: labDraft(pick, input),
      sources: ["Rooms and labs", "Taken times (classes and approved bookings)", "Your room requests", ...(input.equipment ? ["Equipment status"] : [])],
      assumptions,
    });
  },
  write: {
    action: "room_request", label: "Send as room request", resultHref: () => "/facilities",
    effect: "Saves one room or lab request for the slot shown; the office still approves or declines it, and nothing is booked before that.",
    domainService: "requestBooking",
    async run(scope, input, preview) {
      const found = await labOptions({ rooms: args => bookableRooms(scope, args), taken: args => busyTimes(scope, args), mine: () => bookings(scope) }, input, new Date());
      const draft = found.pick ? labDraft(found.pick, input) : null;
      if (!found.pick || !draft || draft.title !== preview.draft?.title || draft.body !== preview.draft?.body)
        throw new WorkflowError("The free times changed since this preview. Prepare it again.");
      const ref = await requestBooking(scope, { room: found.pick.room.id, purpose: input.purpose, start: collegeLocal(found.pick.start), minutes: input.minutes });
      return { kind: "room_request", ref };
    },
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGCP-008: campus resource — allocation conflicts over the coming days.

const conflicts: AgentTool<Awaited<ReturnType<typeof allocationConflicts>>> = {
  name: "read_allocation_conflicts", domainService: "allocationConflicts", permission: "Office or principal membership",
  run: ({ scope }, args) => allocationConflicts(scope, args),
  count: row => row ? row.overlaps.length + row.over_capacity.length + row.pending_clashes.length : 0,
};
const planning: AgentTool<Awaited<ReturnType<typeof resourcePlanning>>> = {
  name: "read_room_planning", domainService: "resourcePlanning", permission: "Office or principal membership",
  run: ({ scope }) => resourcePlanning(scope), count: row => row?.rooms.length ?? 0,
};
const useName: Record<RoomUseKind, string> = { class: "a class", exam: "an exam sitting", booking: "an approved room booking", event: "a club event booking" };
const useLink: Record<RoomUseKind, string> = { class: "/timetable", exam: "/exams", booking: "/facilities", event: "/clubverse/booking" };
const conflictInput = z.object({ days: count(1, 60).optional() }).strict();

export const campusResource = defineAgent<z.infer<typeof conflictInput>>({
  id: "aura.campus.allocation-conflicts", registryId: "AGCP-008", area: "campus", version: 1,
  label: "Room allocation conflicts",
  description: "Find rooms held twice at once, classes and exams with more students than seats, and room requests that clash with the timetable.",
  roles: ["admin", "principal"], generation: "deterministic",
  input: conflictInput,
  fields: [{ name: "days", label: "Days ahead to check", type: "number", min: 1, max: 60, placeholder: "14" }],
  tools: [conflicts, planning], maxToolCalls: 2,
  async prepare({ call, query }, input) {
    const days = input.days ?? 14;
    const [found, plan] = await Promise.all([call(conflicts, { days }), call(planning)]);
    if (!found || !plan) throw new WorkflowError("These records are unavailable in this workspace.");
    const when = (start: Date, end: Date) => `${formatDate(start, zone)}, ${span(start, end)}`;
    const unseated = plan.rooms.filter(room => room.capacity === null && room.hours > 0);
    return bounded({
      summary: `Over the next ${plural(days, "day")}: ${plural(found.overlaps.length, "double booking")}, ${plural(found.over_capacity.length, "class or sitting", "classes or sittings")} over room capacity and ${plural(found.pending_clashes.length, "waiting request")} that clash with something already scheduled.`,
      sections: [
        { heading: "Rooms held twice at once", empty: "No room is held by two records at the same time.",
          items: found.overlaps.map(o => ({ title: `${o.room}: ${o.first_label} and ${o.second_label}`,
            detail: `${when(o.starts_at, o.ends_at)} · ${useName[o.first_kind]} overlaps ${useName[o.second_kind]}`,
            href: `${useLink[o.first_kind]}?${query}`, tone: "attention" as const })) },
        { heading: "More students than seats", empty: "Every class and exam sitting fits its room, where the room's seats are recorded.",
          items: found.over_capacity.map(o => ({ title: `${o.room} (${plural(o.capacity, "seat")}): ${o.label}`,
            detail: `${plural(o.students, "student")} enrolled, ${o.students - o.capacity} over · ${o.kind === "class" ? `${plural(o.sittings, "class", "classes")}, next ${formatDateTime(o.next_at, zone)}` : `exam sitting ${formatDateTime(o.next_at, zone)}`}`,
            href: `${useLink[o.kind]}?${query}`, tone: "attention" as const })) },
        { heading: "Waiting room requests that clash", empty: "No waiting room request overlaps a class, exam or approved booking.",
          items: found.pending_clashes.map(p => ({ title: `${p.room}: request for ${when(p.starts_at, p.ends_at)}`,
            detail: `Overlaps ${p.clashes_with.map(kind => useName[kind]).join(" and ")}. The office decides the request.`,
            href: `/facilities?${query}`, tone: "attention" as const })) },
        { heading: "Sections larger than any room", empty: "Every section fits in at least one room.",
          items: plan.oversized.slice(0, 40).map(o => ({ title: `${o.course} · ${o.section}`, detail: `${plural(o.students, "student")}, more than the largest room seats`,
            href: `/timetable?${query}`, tone: "attention" as const })) },
        { heading: "Rooms in use with no seat count", empty: "Every room in use has its seats recorded.",
          items: unseated.slice(0, 40).map(room => ({ title: room.name, detail: `${room.hours} hours scheduled in the next 7 days; overcrowding cannot be checked until seats are recorded`,
            href: `/facilities?${query}`, tone: "info" as const })) },
      ],
      sources: ["Published classes", "Published exam sittings", "Approved room bookings", "Confirmed club event bookings", "Room requests", "Rooms and seats", "Course rosters"],
      assumptions: [`Checked the next ${plural(days, "day")} from now; sections and unrecorded seats use the next 7 days.`,
        "Students counted are those currently on each course roster.", "At most 40 items are listed in each group."],
    });
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGCP-009: facilities reporting — the estate repair, safety report and service request backlog.

const repairSummary: AgentTool<Awaited<ReturnType<typeof campusOperations>>> = {
  name: "read_repair_summary", domainService: "campusOperations", permission: "Office or principal membership",
  run: ({ scope }) => campusOperations(scope), count: row => row?.open ?? 0,
};
const repairCases: AgentTool<CaseRow[]> = {
  name: "read_repair_cases", domainService: "cases (facility)", permission: "Office (all repairs)",
  run: ({ scope }) => cases(scope, "facility"),
};
const safetyCases: AgentTool<CaseRow[]> = {
  name: "read_safety_reports", domainService: "cases (safety)", permission: "Office or principal",
  run: ({ scope }) => cases(scope, "safety"),
};
const safetySummary: AgentTool<Awaited<ReturnType<typeof caseSummary>>> = {
  name: "read_safety_summary", domainService: "caseSummary (safety)", permission: "Office or principal",
  run: ({ scope }) => caseSummary(scope, "safety"), count: () => 1,
};
const serviceQueue: AgentTool<Awaited<ReturnType<typeof operationsReport>>> = {
  name: "read_service_queue", domainService: "operationsReport", permission: "Office or principal membership",
  run: ({ scope }) => operationsReport(scope), count: row => (row ? 1 : 0),
};
const backlogInput = z.object({ older: count(1, 90).optional() }).strict();
const isOpen = (row: CaseRow) => row.state === "open" || row.state === "in_progress";
const ageDays = (row: CaseRow, now: Date) => Math.floor((now.getTime() - new Date(row.created_at).getTime()) / 86400000);
const stateName = (row: CaseRow) => row.state === "in_progress" ? "in progress" : row.state;
const hours = (value: number | null) => value === null ? "no closures yet" : value < 48 ? `${value} hours` : `${Math.round(value / 24)} days`;
const times = (n: number) => n === 1 ? "once" : `${n} times`;

export const facilitiesReporting = defineAgent<z.infer<typeof backlogInput>>({
  id: "aura.campus.service-backlog", registryId: "AGCP-009", area: "campus", version: 1,
  label: "Service backlog",
  description: "Summarise open estate repairs, safety reports and service requests by age and owner, with reopened items and typical closing times.",
  roles: ["admin", "principal"], generation: "deterministic",
  input: backlogInput,
  fields: [{ name: "older", label: "Flag items open longer than (days)", type: "number", min: 1, max: 90, placeholder: "7" }],
  tools: [repairSummary, repairCases, safetyCases, safetySummary, serviceQueue], maxToolCalls: 5,
  async prepare({ call, query, scope, now }, input) {
    const older = input.older ?? 7;
    const office = scope.role === "admin";
    const [summary, repairs, safety, safetyTotals, queue] = await Promise.all([call(repairSummary), office ? call(repairCases) : Promise.resolve(null),
      call(safetyCases), call(safetySummary), call(serviceQueue)]);
    if (!summary || !queue) throw new WorkflowError("These records are unavailable in this workspace.");
    const repairLink = `/cases?${query}&kind=facility`, safetyLink = `/cases?${query}&kind=safety`;
    const openSafety = safety.filter(isOpen).sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at));
    const glance: PreviewItem[] = [
      { title: "Estate repairs", detail: `${summary.open} open${summary.reopened_open ? `, ${summary.reopened_open} reopened` : ""}${summary.oldest_open_days !== null ? `, oldest ${plural(Math.floor(summary.oldest_open_days), "day")}` : ""} · median close ${hours(summary.median_close_hours)} (30 days) · ${summary.verified_30d} of ${summary.resolved_30d} recent fixes held for 14 days`,
        href: repairLink, tone: summary.open ? "attention" : "ok" },
      { title: "Safety reports", detail: `${safetyTotals.open} open, ${safetyTotals.unassigned} with nobody assigned · median close ${hours(safetyTotals.median_hours)} (90 days)`,
        href: safetyLink, tone: safetyTotals.unassigned ? "attention" : "ok" },
      { title: "Service requests", detail: `${queue.open} open, ${queue.unassigned} with nobody assigned${queue.oldest_open_hours !== null ? `, oldest ${hours(queue.oldest_open_hours)}` : ""} · median close ${hours(queue.median_resolution_hours)} (30 days)`,
        href: `/requests?${query}`, tone: queue.unassigned ? "attention" : "ok" },
    ];
    const sections: PreviewSection[] = [{ heading: "Backlog at a glance", items: glance }];
    const assumptions = [`Items open longer than ${plural(older, "day")} are flagged.`, "Ages count whole days since each item was reported."];
    if (repairs) {
      const open = repairs.filter(isOpen);
      if (repairs.length >= 100) assumptions.push("Only the 100 most recent repairs were read for the age and owner breakdown.");
      const buckets: [string, (d: number) => boolean][] = [["Under 3 days", d => d < 3], ["3 to 7 days", d => d >= 3 && d <= 7], ["8 to 30 days", d => d > 7 && d <= 30], ["Over 30 days", d => d > 30]];
      sections.push({ heading: "Open repairs by age", empty: "No repair is open.", items: open.length ? buckets.map(([label, within]) => {
        const n = open.filter(row => within(ageDays(row, now))).length;
        return { title: label, detail: plural(n, "repair"), href: repairLink, tone: n && label !== "Under 3 days" ? "attention" as const : "info" as const };
      }) : [] });
      const owners = new Map<string, CaseRow[]>();
      for (const row of open) owners.set(row.assignee ?? "Nobody assigned", [...(owners.get(row.assignee ?? "Nobody assigned") ?? []), row]);
      sections.push({ heading: "Open repairs by owner", empty: "No repair is open.",
        items: [...owners].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0])).slice(0, 20).map(([owner, rows]) => ({
          title: owner, detail: `${plural(rows.length, "repair")}, oldest ${plural(Math.max(...rows.map(row => ageDays(row, now))), "day")}`,
          href: repairLink, tone: owner === "Nobody assigned" || rows.some(row => ageDays(row, now) > older) ? "attention" as const : "info" as const })) });
      sections.push({ heading: "Reopened repairs", empty: "No open repair has been reopened.",
        items: open.filter(row => row.reopened > 0).sort((a, b) => b.reopened - a.reopened).slice(0, 20).map(row => ({ title: row.title,
          detail: `Reopened ${times(row.reopened)} · ${stateName(row)} · ${row.assignee ?? "Nobody assigned"}`, href: repairLink, tone: "attention" as const })) });
      sections.push({ heading: `Repairs open longer than ${plural(older, "day")}`, empty: "None.",
        items: open.filter(row => ageDays(row, now) > older).sort((a, b) => +new Date(a.created_at) - +new Date(b.created_at)).slice(0, 15).map(row => ({
          title: row.title, detail: `${plural(ageDays(row, now), "day")} open · ${stateName(row)} · ${row.assignee ?? "Nobody assigned"}`, href: repairLink, tone: "attention" as const })) });
    } else {
      sections.push({ heading: "Repairs needing attention", empty: "No repair is reopened, unassigned or older than a week.",
        items: summary.critical.map(item => ({ title: item.title, detail: `${plural(Math.floor(item.age_days), "day")} open · ${item.owner ?? "Nobody assigned"}${item.reopened ? ` · reopened ${times(item.reopened)}` : ""}`,
          href: repairLink, tone: "attention" as const })) });
      assumptions.push("The office sees every repair; this view lists those reopened, unassigned or older than a week.");
    }
    sections.push({ heading: "Open safety reports, oldest first", empty: "No safety report is open.",
      items: openSafety.slice(0, 15).map(row => ({ title: row.title,
        detail: `${plural(ageDays(row, now), "day")} open · ${stateName(row)} · ${row.assignee ?? "Nobody assigned"}${row.escalated ? " · escalated" : ""}`,
        href: safetyLink, tone: row.escalated || !row.assignee || ageDays(row, now) > older ? "attention" as const : "info" as const })) });
    return bounded({
      summary: `${plural(summary.open + safetyTotals.open + queue.open, "open item")}: ${summary.open} estate repairs, ${safetyTotals.open} safety reports and ${queue.open} service requests.`,
      sections, sources: ["Estate repair cases", "Safety reports", "Service requests"], assumptions,
    });
  },
});

// ---------------------------------------------------------------------------------------------------------------------
// AGCP-010: industry collaboration — a scoped coordination plan from research projects, openings, teams and listings.

const projects: AgentTool<Project[]> = {
  name: "read_research_projects", domainService: "researchProjects", permission: "Lead, department teachers, department head or principal",
  run: ({ scope }) => researchProjects(scope),
};
const openings: AgentTool<Awaited<ReturnType<typeof departmentOpenings>>> = {
  name: "read_research_openings", domainService: "departmentOpenings", permission: "Department head",
  run: ({ scope }, args) => departmentOpenings(scope, z.array(z.uuid()).max(100).parse(args)),
};
const teams: AgentTool<Awaited<ReturnType<typeof researchTeams>>> = {
  name: "read_research_teams", domainService: "researchTeams", permission: "Project lead",
  run: ({ scope }, args) => researchTeams(scope, 1, z.array(z.uuid()).max(100).parse(args)),
};
const listingKinds = ["research", "internship", "fellowship"] as const;
const listings: AgentTool<Awaited<ReturnType<typeof opportunities>>> = {
  name: "read_external_listings", domainService: "opportunities", permission: "Office",
  run: ({ scope }, args) => opportunities(scope, z.object({ kind: z.enum(listingKinds), query: z.string().max(120), page: z.literal(1) }).parse(args)),
  count: row => row.rows.length,
};
const collaborationInput = z.object({ topic: text(80), partner: optionalText(120), department: optionalText(80) }).strict();
const stopWords = new Set(["and", "the", "for", "with", "from", "into", "research", "project", "projects", "study", "industry"]);
const projectState: Record<Project["state"], string> = { proposed: "awaiting department approval", approved: "approved", returned: "returned for changes", completed: "completed" };
const closes = (date: string) => formatDate(`${date}T12:00:00+05:30`, zone);

export const industryCollaboration = defineAgent<z.infer<typeof collaborationInput>>({
  id: "aura.campus.research-partnerships", registryId: "AGCP-010", area: "campus", version: 1,
  label: "Research and partner coordination",
  description: "Match a topic to the research projects, student openings, teams and external listings you can see, and lay out who to involve and what is still open.",
  roles: ["faculty", "hod", "principal", "admin"], generation: "deterministic",
  input: collaborationInput,
  fields: [
    { name: "topic", label: "Topic", type: "text", required: true, max: 80, hint: "A few key words, such as battery sensors." },
    { name: "partner", label: "Partner organisation", type: "text", max: 120, hint: "Optional. Used only to word the plan." },
    { name: "department", label: "Department", type: "text", max: 80, hint: "Optional. Part of a department name to narrow the projects." },
  ],
  tools: [projects, openings, teams, listings], maxToolCalls: 6,
  async prepare({ call, query, scope, now }, input) {
    const words = [...new Set(input.topic.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(word => word.length >= 3 && !stopWords.has(word)))].slice(0, 8);
    if (!words.length) throw new WorkflowError("Enter a topic with at least one key word of three or more letters.");
    const score = (value: string) => words.filter(word => value.toLowerCase().includes(word)).length;
    const visible = scope.role === "admin" ? [] : await call(projects);
    const matched = visible
      .filter(p => !input.department || p.department.toLowerCase().includes(input.department.toLowerCase()))
      .map(p => ({ project: p, score: score(`${p.title} ${p.summary}`) })).filter(m => m.score > 0)
      .sort((a, b) => b.score - a.score || a.project.title.localeCompare(b.project.title)).slice(0, 15).map(m => m.project);
    const led = matched.filter(p => p.lead_id === scope.account).map(p => p.id);
    const [opened, teamRows] = await Promise.all([
      scope.role === "hod" && matched.length ? call(openings, matched.map(p => p.id)) : Promise.resolve([]),
      scope.role === "faculty" && led.length ? call(teams, led) : Promise.resolve([]),
    ]);
    const keyword = [...words].sort((a, b) => b.length - a.length)[0];
    const today = collegeLocal(now.getTime()).slice(0, 10), soon = collegeLocal(now.getTime() + 14 * 86400000).slice(0, 10);
    const external = scope.role === "admin"
      ? (await Promise.all(listingKinds.map(kind => call(listings, { kind, query: keyword, page: 1 })))).flatMap(result => result.rows)
        .filter(row => row.status === "Open").sort((a, b) => a.deadline.localeCompare(b.deadline) || a.title.localeCompare(b.title)).slice(0, 15)
      : [];
    const partner = input.partner ?? "the partner organisation";
    const openingOf = new Map(opened.map(o => [o.project_id, o]));
    const teamOf = new Map(teamRows.map(t => [t.project_id, t]));

    const projectItems: PreviewItem[] = matched.map(p => {
      const next = p.milestones.find(m => !m.done_at);
      return { title: p.title, detail: `${p.department} · led by ${p.lead} · ${projectState[p.state]}${next ? ` · next milestone "${next.title}" due ${closes(next.due_on)}` : ""}`,
        href: `/growth?${query}`, tone: p.state === "approved" ? "ok" : "info" };
    });
    const leads = new Map<string, string[]>();
    for (const p of matched) leads.set(p.lead, [...(leads.get(p.lead) ?? []), p.title]);
    const who: PreviewItem[] = [...leads].slice(0, 15).map(([lead, titles]) => ({ title: lead, detail: `Project lead: ${titles.slice(0, 3).join("; ")}${titles.length > 3 ? " and more" : ""}`, href: `/growth?${query}` }));
    for (const department of [...new Set(matched.map(p => p.department))].slice(0, 10)) who.push({ title: `Head of ${department}`, detail: "Approves projects, decides what is shared outside the department and publishes student openings." });
    if (input.partner) who.push({ title: input.partner, detail: "The organisation named in this request. No contact details are held here." });
    who.push({ title: "Principal and office", detail: "Decide any agreement, funding, equipment loan or data sharing with an outside organisation, and publish verified external listings." });

    const students: PreviewItem[] = [];
    for (const p of matched) {
      const opening = openingOf.get(p.id), team = teamOf.get(p.id);
      if (opening) students.push({ title: opening.title, detail: `Student opening for ${p.title} · ${opening.withdrawn ? "withdrawn" : `closes ${closes(opening.deadline)}`}`, href: `/growth?${query}`,
        tone: opening.withdrawn ? "info" : "ok" });
      if (team) students.push({ title: team.title, detail: `Team for ${p.title} · ${team.size} of ${team.capacity} places taken${team.closed ? " · closed" : ""}`, href: `/growth?${query}`,
        tone: !team.closed && team.size < team.capacity ? "ok" : "info" });
    }
    const externalItems: PreviewItem[] = external.map(row => ({ title: row.title, detail: `${row.kind} · ${row.sponsor} · closes ${closes(row.deadline)}${row.department ? ` · ${row.department}` : ""}`,
      href: `/opportunities?${query}&kind=${row.kind}`, tone: "info" }));

    const questions: PreviewItem[] = [];
    for (const p of matched) {
      if (p.disclosure === "department") questions.push({ title: `${p.title}: may it be shared outside the department?`, detail: `It is shared within ${p.department} only. Ask the department head before describing it to ${partner}.`, tone: "attention" });
      if (p.state === "proposed" || p.state === "returned") questions.push({ title: `${p.title}: not yet approved`, detail: "The department head must approve it before any partner work is planned around it.", tone: "attention" });
      if (scope.role === "hod" && p.state === "approved" && !openingOf.has(p.id)) questions.push({ title: `${p.title}: no student opening`, detail: "Decide whether to publish one so students can apply." });
      const team = teamOf.get(p.id);
      if (team && !team.closed && team.size >= team.capacity) questions.push({ title: `${p.title}: team is full`, detail: "Decide whether partner work needs more students before promising any." });
      if (p.state === "approved" && !p.milestones.some(m => !m.done_at)) questions.push({ title: `${p.title}: no open milestone`, detail: "Agree what the next deliverable is and when it is due." });
    }
    for (const row of external) if (row.deadline >= today && row.deadline <= soon)
      questions.push({ title: `${row.title}: closes soon`, detail: `Applications close ${closes(row.deadline)}.`, tone: "attention" });
    questions.push({ title: `What would ${partner} contribute?`, detail: "Funding, equipment, mentoring, data or internships, and on what terms. Agreements are signed by people, not prepared here." });
    questions.push({ title: "Who owns the results and any data?", detail: "Settle ownership, publication and student credit before work starts." });

    const extra = scope.role === "hod" ? `, ${plural(opened.filter(o => !o.withdrawn).length, "student opening")}`
      : scope.role === "faculty" ? `, ${plural(teamRows.length, "team")} you lead` : scope.role === "admin" ? `, ${plural(external.length, "open external listing")}` : "";
    const sections: PreviewSection[] = [
      { heading: "Matching research projects", items: projectItems,
        empty: scope.role === "admin" ? "Research projects are shown to teachers, department heads and the principal; the office sees external listings."
          : "No research project you can see matches these words. A teacher can propose one on the growth page." },
      { heading: "Who to involve", items: who },
    ];
    if (scope.role === "hod" || scope.role === "faculty") sections.push({ heading: "Student openings and teams", items: students,
      empty: scope.role === "hod" ? "No matching project has a student opening." : "You lead no team on a matching project." });
    if (scope.role === "admin") sections.push({ heading: "Open external listings", items: externalItems, empty: `No open research, internship or fellowship listing mentions "${keyword}".` });
    sections.push({ heading: "Open questions", items: questions.slice(0, 30) });
    const preview: AgentPreview = {
      summary: `For "${input.topic}": ${plural(matched.length, "matching research project")}${extra} and ${plural(questions.length, "open question")} to settle with ${partner}.`,
      sections,
      sources: [...(scope.role === "admin" ? ["Verified opportunity listings"] : ["Research projects and milestones"]),
        ...(scope.role === "hod" ? ["Student research openings"] : []), ...(scope.role === "faculty" ? ["Research teams you lead"] : [])],
      assumptions: [`Matched on the words: ${words.join(", ")}.`, ...(input.partner ? [`"${input.partner}" is as typed; it is not checked against any record.`] : []),
        ...(scope.role === "admin" ? [`External listings were searched for "${keyword}" and only open ones are shown.`] : []),
        "This is a plan to discuss. It contacts nobody and commits nothing."],
    };
    return bounded(preview);
  },
});

export const campusAgents: CatalogAgent[] = [laboratoryResource, campusResource, facilitiesReporting, industryCollaboration];
