import type { ClassChange } from "./academic-day";
import type { studentAssignmentSummaries } from "./assignments";
import { attendanceStand, termPlan } from "./attendance-math";
import type { AttendancePlan } from "./attendance-insights";
import type { Sitting } from "./exams";
import { inRoom } from "./exam-room";
import { dueIn } from "./todo";
import { dateFormat } from "./time-format";

// "What needs you": one ordered list for a student, on Today and at the top of My academics. A pure function over records the
// pages already load (lib/academic-snapshot.ts and app/student/home.tsx). No scores, no model and no label on the person: each item
// says what it is, why it matters, when, and opens one page.
//
// The order is total, so the same records always give the same list:
//   1. soon        changed classes today and tomorrow, exams in the next 14 days, work due in the next 7 days: earliest moment first
//   2. overdue     work not handed in after its deadline, newest deadline first (as on To-do); never dropped, however old
//   3. attendance  subjects below the exam minimum, then subjects one missed class away from it; lowest attendance first
//   4. reply       a record sent back, a repair to confirm: newest first
//   5. feedback    marked work returned in the last 14 days and not read yet: newest first
// Equal items fall back to their key (kind and record id), which is unique.
export const actionBands = ["soon", "overdue", "attendance", "reply", "feedback"] as const;
export type ActionBand = (typeof actionBands)[number];
export type StudentAction = { key: string; band: ActionBand; what: string; why: string;
  /** The words for when, and the exact moment they are about (null when the item has no set time). */ when: string; at: Date | null; href: string };

export type FollowUp = { source: "record" | "repair" | "read"; id: string; kind: string | null; title: string | null; note: string | null; at: Date };
export type ActionSources = {
  now: Date; timezone: string; /** Workspace query for links. */ query: string;
  changes: readonly ClassChange[];
  assignments: readonly (Pick<Awaited<ReturnType<typeof studentAssignmentSummaries>>[number], "id" | "title" | "course" | "deadline" | "accepting" | "submitted" | "result_published_at"> & { before_joining?: boolean })[];
  exams: readonly Pick<Sitting, "id" | "title" | "course" | "kind" | "state" | "start" | "finish" | "room" | "change_reason">[];
  plans: readonly AttendancePlan[];
  next: readonly { offering_id: string; start: Date }[];
  followUps: readonly FollowUp[];
};

const DAY = 86_400_000;
export const WORK_DAYS = 7, EXAM_DAYS = 14, FEEDBACK_DAYS = 14;

/** "Today", "Tomorrow", "In 3 days", "Yesterday", "3 days ago", by college dates. */
export function dayWords(at: Date, now: Date, timeZone: string) {
  const day = (d: Date) => Date.parse(dateFormat("sv-SE", { dateStyle: "short", timeZone }).format(d));
  const days = Math.round((day(at) - day(now)) / DAY);
  return days === 0 ? "Today" : days === 1 ? "Tomorrow" : days === -1 ? "Yesterday" : days > 0 ? `In ${days} days` : `${-days} days ago`;
}

export function studentActions({ now, timezone, query, changes, assignments, exams, plans, next, followUps }: ActionSources): StudentAction[] {
  const localDay = (d: Date) => dateFormat("sv-SE", { dateStyle: "short", timeZone: timezone }).format(d);
  const words = (at: Date) => dayWords(at, now, timezone);
  const rank = new Map<string, number>();
  const items: StudentAction[] = [];

  // Classes cancelled or changed together (a holiday, a new timetable) are one item for the day.
  const each = [...new Map(changes.map(c => [c.id, c])).values()].sort((a, b) => a.start.getTime() - b.start.getTime() || (a.id < b.id ? -1 : 1));
  const together = Map.groupBy(each, c => c.change === "cancelled" || c.change === "updated" ? `${c.change}|${localDay(c.start)}|${c.change_reason}` : c.id);
  for (const group of together.values()) {
    const [c] = group, day = `/timetable?${query}&day=${localDay(c.start)}&view=day`, reason = c.change_reason ? `Reason: ${c.change_reason}` : "No reason was given";
    items.push(group.length > 1
      ? { key: `class:${c.id}`, band: "soon", what: `${group.length} classes ${c.change === "cancelled" ? "cancelled" : "changed"}`, why: reason, when: words(c.start), at: c.start, href: `${day}#class-schedule` }
      : { key: `class:${c.id}`, band: "soon", what: c.change === "cancelled" ? `${c.course} class cancelled` : c.change === "time" ? `${c.course} class has a new time`
        : c.change === "room" ? `${c.course} class moved to ${c.room}` : `${c.course} class changed`,
      why: c.change === "room" && c.from_room ? `It was in ${c.from_room}` : reason, when: words(c.start), at: c.start, href: `${day}&session=${c.id}#class-details` });
  }

  for (const e of exams) {
    if (e.state === "draft" || e.finish <= now || e.start.getTime() - now.getTime() > EXAM_DAYS * DAY) continue;
    items.push({ key: `exam:${e.id}`, band: "soon", what: `${e.course} exam: ${e.title}${e.state === "cancelled" ? " (cancelled)" : ""}`,
      why: e.state === "cancelled" ? `Do not come for it. ${e.change_reason ? `Reason: ${e.change_reason}` : "Watch for a new date"}` : `${e.kind === "external" ? "University exam" : "Internal exam"}${inRoom(e.room)}`,
      when: words(e.start), at: e.start, href: `/exams?${query}#exam-${e.id}` });
  }

  const read = new Map(followUps.filter(f => f.source === "read").map(f => [f.id, f.at]));
  for (const a of assignments) {
    const href = `/assignments/${a.id}?${query}`, base = { key: `work:${a.id}`, what: a.title, href };
    if (a.result_published_at) {
      const at = a.result_published_at, seen = read.get(a.id);
      if (now.getTime() - at.getTime() <= FEEDBACK_DAYS * DAY && !(seen && seen >= at)) items.push({ ...base, band: "feedback", why: `${a.course}. Your teacher returned it with marks`, when: words(at), at });
    } else if (a.submitted) continue;
    else if (a.before_joining) continue;  // set, due and closed before they came
    else if (!a.accepting) items.push({ ...base, band: "overdue", why: `${a.course}. Submissions are closed, so ask your teacher`, when: dueIn(a.deadline, now, timezone), at: a.deadline });
    else if (a.deadline.getTime() - now.getTime() <= WORK_DAYS * DAY) items.push({ ...base, band: "soon", why: `${a.course}. Not handed in yet`, when: dueIn(a.deadline, now, timezone), at: a.deadline });
  }

  for (const p of plans) {
    const stand = attendanceStand(p.present, p.counted, p.remaining, p.minimum);
    // A frozen list or an approved condonation is settled: attending more classes no longer changes it.
    if (p.frozen || (stand !== "below" && stand !== "edge") || (stand === "below" && p.status === "eligible")) continue;
    const key = `attendance:${p.offering_id}`, upcoming = next.find(n => n.offering_id === p.offering_id)?.start ?? null;
    rank.set(key, (stand === "below" ? 0 : 2) + p.present / p.counted);
    items.push({ key, band: "attendance", what: `${p.course} attendance`, at: upcoming,
      why: stand === "edge" ? p.remaining !== null && !termPlan(p.present, p.counted, p.remaining, p.minimum!).miss ? `You can't miss any class now. The exam needs ${p.minimum}%`
        : `Missing the next class takes you below the ${p.minimum}% the exam needs, until you catch up`
        : `${p.present} of ${p.counted} classes, below the ${p.minimum}% the exam needs${p.can_ask_condonation ? ". You can ask for condonation" : ""}`,
      when: upcoming ? `Next class ${words(upcoming).toLowerCase()}` : "No class is scheduled",
      href: p.can_ask_condonation ? `/eligibility?${query}` : `/academics?${query}#subject-${p.offering_id}` });
  }

  for (const f of followUps) {
    if (f.source === "record") items.push({ key: `record:${f.id}`, band: "reply", what: f.title ?? "Your record", why: `Sent back to you. To fix: ${f.note ?? "ask who checked it"}`,
      when: words(f.at), at: f.at, href: `/${f.kind === "activity" ? "activity-points" : "internships"}?${query}#record-${f.id}` });
    if (f.source === "repair") items.push({ key: `repair:${f.id}`, band: "reply", what: f.title ?? "Your repair report", why: "Marked as fixed. Confirm it, or reopen it", when: words(f.at), at: f.at,
      href: `/cases?${query}&kind=facility&item=${f.id}` });
  }

  const latestFirst = new Set<ActionBand>(["overdue", "reply", "feedback"]);
  const order = (a: StudentAction, b: StudentAction) => actionBands.indexOf(a.band) - actionBands.indexOf(b.band)
    || (a.band === "attendance" ? rank.get(a.key)! - rank.get(b.key)! : (latestFirst.has(a.band) ? -1 : 1) * (a.at!.getTime() - b.at!.getTime()))
    || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  // One item per record, whatever the sources repeat.
  return [...new Map(items.map(i => [i.key, i])).values()].sort(order);
}

/** The first `limit` items in order. Overdue work is never cut off the visible part: if it all falls outside, the newest takes the last place. */
export function visibleActions(items: readonly StudentAction[], limit: number) {
  const shown = items.slice(0, limit), overdue = items.find(i => i.band === "overdue");
  if (overdue && limit > 0 && !shown.includes(overdue)) shown[shown.length - 1] = overdue;
  return { shown, more: items.length - shown.length };
}
