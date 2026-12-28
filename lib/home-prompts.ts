import { attendancePercentage, attendanceStand, classesNeeded, termPlan } from "./attendance-math";
import type { MySeat } from "./exam-seating";
import { inRoom } from "./exam-room";
import { studentActions, type ActionSources, type StudentAction } from "./student-actions";
import { clockTime, minutesClock } from "./time-format";

// The student's home list: what to do before they ask. A pure function over records the page already read; no AI service, no score.
// Every figure comes from the function that owns it (lib/attendance-math.ts for attendance, lib/exam-seating.ts for the seat, the bus
// list for the bus), so nothing here can disagree with the page an item opens (tests/home-prompts.test.ts).
//
// Order. First at most three prompts, by the moment they are about, earliest first: a changed class, a class the student can't miss, work
// due today or tomorrow, an exam within three days, the bus today. At most two of them are about attendance, so a student who is
// below in every subject still sees tonight's deadline. Then everything else in the order of "What needs you" (lib/student-actions.ts),
// with several of one kind put into one line. Five lines in all, and overdue work is never cut off.
export const PROMPTS = 3, LIST = 5, EXAM_SOON_DAYS = 3, BUS_AHEAD_MINUTES = 180;

export type HomeTone = "danger" | "attention" | "info" | "neutral";
/** One line of a home: what it is, why it matters, when (in words), and the one page it opens. */
export type HomeItem = { key: string; what: string; why: string; when: string; tone: HomeTone; at: Date | null; href: string };

/** A class of the student's own timetable: today's (over or not), tomorrow's, and the next one of each subject. */
export type ComingClass = { id: string; offering_id: string; course: string; section: string; room: string; teacher: string; substitute: string | null;
  start: Date; finish: Date; /** The published holiday its day falls on: the class is not held. */ holiday: string | null };
/** The student's own stop on the college bus list, for the trip shown now (lib/transport/bus-list.ts myBus). */
export type BusToday = { code: string; stop: string; /** Minutes after midnight. */ planned: number | null; expected: string | null; passed: boolean;
  /** The trip back from college: when it leaves the college. */ evening: { departure: number } | null };

export type HomeSources = Omit<ActionSources, "next"> & { classes: readonly ComingClass[]; seats: readonly MySeat[]; bus: BusToday | null };

const DAY = 86_400_000;
const localDay = (at: Date, timeZone: string) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone }).format(at);
/** Whole college days from `now` to `at`: 0 today, 1 tomorrow. */
export const daysAway = (at: Date, now: Date, timeZone: string) => Math.round((Date.parse(localDay(at, timeZone)) - Date.parse(localDay(now, timeZone))) / DAY);
/** "today", "tomorrow", "on Friday", or "on 14 Jan" beyond a week. */
export function dayPhrase(at: Date, now: Date, timeZone: string) {
  const days = daysAway(at, now, timeZone);
  return days === 0 ? "today" : days === 1 ? "tomorrow"
    : `on ${new Intl.DateTimeFormat("en-IN", days > 1 && days < 7 ? { weekday: "long", timeZone } : { day: "numeric", month: "short", timeZone }).format(at)}`;
}

/** Classes that are still held: not over, and not on a holiday. Cancelled classes never reach this list. */
export const heldClasses = (classes: readonly ComingClass[], now: Date) =>
  classes.filter(c => c.finish > now && !c.holiday).sort((a, b) => a.start.getTime() - b.start.getTime() || (a.id < b.id ? -1 : 1));

function attendancePrompts({ now, timezone, query, plans, classes }: HomeSources): HomeItem[] {
  const next = heldClasses(classes, now).filter(c => c.start > now);
  return plans.flatMap((p): HomeItem[] => {
    // No rule, no class counted yet, a frozen list or an approved condonation: nothing the student does in class changes it.
    if (p.minimum === null || !p.counted || p.frozen) return [];
    const stand = attendanceStand(p.present, p.counted, p.remaining, p.minimum), coming = next.find(c => c.offering_id === p.offering_id);
    const at = coming?.start ?? null, percent = attendancePercentage(p.present, p.counted);
    const item = { key: `attendance:${p.offering_id}`, tone: "attention" as const, at, href: `/academics?${query}#subject-${p.offering_id}`,
      when: at ? `Next class ${dayPhrase(at, now, timezone)}, ${clockTime(at, timezone)}` : "No class is scheduled" };
    if (stand === "edge") return [{ ...item, when: at ? clockTime(at, timezone) : item.when, what: at ? `You can't miss ${p.course} ${dayPhrase(at, now, timezone)}` : `You can't miss the next ${p.course} class`,
      why: `Missing it takes you from ${percent}% to ${attendancePercentage(p.present, p.counted + 1)}%, below the ${p.minimum}% the exam needs${
        p.remaining !== null && !termPlan(p.present, p.counted, p.remaining, p.minimum).miss ? ". You have none to spare this term" : ""}` }];
    if (stand !== "below" || p.status === "eligible") return [];
    const needed = classesNeeded(p.present, p.counted, p.minimum);
    if (needed !== null && (p.remaining === null || needed <= p.remaining)) return [{ ...item,
      what: needed === 1 ? `Attend the next ${p.course} class` : `Attend the next ${needed} ${p.course} classes`,
      why: `That brings you back to ${p.minimum}%. You are at ${percent}% now, ${p.present} of ${p.counted === 1 ? "1 class" : `${p.counted} classes`}` }];
    return [{ ...item, tone: "danger", what: `${p.course} attendance needs help`, why: p.advice, when: `${percent}% now`,
      href: p.can_ask_condonation ? `/eligibility?${query}` : item.href }];
  });
}

function workPrompts({ now, timezone, query, assignments }: HomeSources): HomeItem[] {
  return assignments.flatMap((a): HomeItem[] => {
    const days = daysAway(a.deadline, now, timezone);
    if (a.submitted || a.result_published_at || !a.accepting || a.deadline <= now || days > 1) return [];
    const time = clockTime(a.deadline, timezone), hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: timezone }).format(a.deadline));
    return [{ key: `work:${a.id}`, what: `${a.title} is due ${days ? "tomorrow" : hour >= 18 ? "tonight" : "today"}`, why: `${a.course}. You have not handed it in yet`,
      when: `By ${time}`, tone: "attention", at: a.deadline, href: `/assignments/${a.id}?${query}` }];
  });
}

function examPrompts({ now, timezone, query, exams, seats }: HomeSources): HomeItem[] {
  return exams.flatMap((e): HomeItem[] => {
    const days = daysAway(e.start, now, timezone);
    if (e.state !== "published" || e.finish <= now || days > EXAM_SOON_DAYS) return [];
    const seat = seats.find(s => s.sitting_id === e.id), on = e.start <= now;
    return [{ key: `exam:${e.id}`, what: on ? `${e.course} exam is on now` : `${e.course} exam ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}`,
      why: seat?.ready ? `Your seat is ready: ${seat.room}, row ${seat.row}, seat ${seat.seat}`
        : seat ? seat.lost ? "You have no seat yet. Ask the exam office before the exam" : "Your seat is being changed. Look at Examinations before you go"
        : `${e.title}${inRoom(e.room)}`,
      when: on ? `Until ${clockTime(e.finish, timezone)}` : clockTime(e.start, timezone), tone: seat?.lost ? "danger" : "attention", at: e.start, href: `/exams?${query}#exam-${e.id}` }];
  });
}

/** Today's bus, while it can still be caught, on a day the student has a class: up to three hours before it leaves. */
function busPrompt({ now, timezone, query, bus, classes }: HomeSources): HomeItem[] {
  const today = classes.filter(c => !c.holiday && daysAway(c.start, now, timezone) === 0);
  if (!bus || bus.passed || !today.length) return [];
  const midnight = Date.parse(`${localDay(now, "Asia/Kolkata")}T00:00:00+05:30`);  // the bus list keeps India time
  const leaves = bus.evening ? bus.evening.departure : bus.planned;
  // The morning trip is for a class still to come today; the trip home needs only that there was one.
  if (leaves === null || (!bus.evening && !today.some(c => c.start > now))) return [];
  const at = !bus.evening && bus.expected ? new Date(bus.expected) : new Date(midnight + leaves * 60_000), minutes = (at.getTime() - now.getTime()) / 60_000;
  if (minutes < 0 || minutes > BUS_AHEAD_MINUTES) return [];
  return [{ key: "bus", tone: "info", at, href: `/transport?${query}`, when: `In ${Math.floor(minutes) >= 60 ? `${Math.floor(minutes / 60)} h ${Math.floor(minutes % 60)} min` : `${Math.floor(minutes)} min`}`,
    what: bus.evening ? `Your bus home leaves college at ${minutesClock(bus.evening.departure)}` : `Your bus leaves ${bus.stop} at ${clockTime(at, "Asia/Kolkata")}`,
    why: `Bus ${bus.code}. ${!bus.evening && bus.expected ? "Expected time, from where the bus is now" : "Planned time from the bus list"}` }];
}

const order = ["class", "exam", "attendance", "bus", "work"];
const kind = (item: { key: string }) => item.key.split(":")[0];
const earliest = (a: HomeItem, b: HomeItem) => (a.at?.getTime() ?? Infinity) - (b.at?.getTime() ?? Infinity) || order.indexOf(kind(a)) - order.indexOf(kind(b)) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
// (Infinity - Infinity is NaN, which is falsy, so two undated items fall through to their kind and key.)

const asItem = ({ band, ...a }: StudentAction): HomeItem => ({ ...a, tone: band === "overdue" ? "danger" : band === "reply" || band === "feedback" ? "info" : "attention" });

/** At most three prompts, most urgent first. */
export function studentPrompts(sources: HomeSources, changed: readonly HomeItem[] = []): HomeItem[] {
  let attendance = 0;
  return [...changed, ...attendancePrompts(sources), ...workPrompts(sources), ...examPrompts(sources), ...busPrompt(sources)].sort(earliest)
    .filter(item => kind(item) !== "attendance" || ++attendance <= PROMPTS - 1).slice(0, PROMPTS);
}

/** Several of one kind as one line, in the first one's place, so five lines are enough. */
function together(items: readonly StudentAction[], query: string): HomeItem[] {
  const lines: Partial<Record<StudentAction["band"], (n: number) => Pick<HomeItem, "what" | "why" | "href">>> = {
    overdue: n => ({ what: `${n} assignments are past their deadline`, why: "Submissions are closed, so talk to your teachers", href: `/assignments?${query}#todo-overdue` }),
    attendance: n => ({ what: `${n} more subjects need your attendance`, why: "Below the minimum, or one missed class away from it", href: `/academics?${query}#subjects` }),
    feedback: n => ({ what: `${n} marked assignments are back`, why: "Your teachers returned them with marks", href: `/history?${query}` }),
  };
  const done = new Set<string>();
  return items.flatMap(item => {
    const same = items.filter(i => i.band === item.band), line = lines[item.band];
    if (!line || same.length < 2) return [asItem(item)];
    if (done.has(item.band)) return [];
    done.add(item.band);
    return [{ ...asItem(item), key: `${item.band}:all`, when: item.band === "overdue" ? `Latest ${item.when.toLowerCase()}` : "", at: null, ...line(same.length) }];
  });
}

/** The list on the student's home: prompts first, then the rest of what needs them, five lines in all. `more` counts what is left out. */
export function studentHomeList(sources: HomeSources, extra: readonly HomeItem[] = []) {
  const next = heldClasses(sources.classes, sources.now).filter(c => c.start > sources.now);
  const actions = studentActions({ ...sources, next }), changed = actions.filter(a => a.key.startsWith("class:"));
  const prompts = studentPrompts(sources, changed.map(asItem)), covered = new Set(prompts.map(p => p.key));
  const rest = [...together(actions.filter(a => !covered.has(a.key)), sources.query), ...extra];
  const room = LIST - prompts.length, shown = rest.slice(0, room), overdue = rest.find(item => item.tone === "danger");
  if (overdue && !shown.includes(overdue)) shown[room - 1] = overdue;
  return { prompts, items: [...prompts, ...shown], more: rest.length - shown.length };
}
