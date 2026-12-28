import type { AttendancePlan } from "./attendance-insights";
import { attendancePercentage, attendanceStand, classesNeeded, classesSpare, termPlan } from "./attendance-math";
import type { MySeat } from "./exam-seating";
import { inRoom } from "./exam-room";
import { studentActions, type ActionSources, type StudentAction } from "./student-actions";
import { clockTime, dateFormat } from "./time-format";

// The student's home list: what to do before they ask. A pure function over records the page already read; no AI service, no score.
// Every figure comes from the function that owns it (lib/attendance-math.ts for attendance, lib/exam-seating.ts for the seat), so nothing
// here can disagree with the page an item opens (tests/home-prompts.test.ts). The bus has its own line (lib/home-bus.ts), and whether the
// next class can be missed is said on its card (missWords), so neither is repeated here.
//
// Order. First at most three prompts, by the moment they are about, earliest first: a changed class, a class the student can't miss, work
// due today or tomorrow, an exam within three days. At most two of them are about attendance, so a student who is
// below in every subject still sees tonight's deadline. Then everything else in the order of "What needs you" (lib/student-actions.ts),
// with several of one kind put into one line. A student sees two lines and "See the rest"; overdue work and other bad news is never left
// to the rest. The homes of the people who work here have five (LIST).
export const PROMPTS = 3, STUDENT_LINES = 2, LIST = 5, EXAM_SOON_DAYS = 3;

export type HomeTone = "danger" | "attention" | "info" | "neutral";
/** One line of a home: what it is, why it matters, when (in words), and the one page it opens. */
export type HomeItem = { key: string; what: string; why: string; when: string; tone: HomeTone; at: Date | null; href: string };

/** A class of the student's own timetable: today's (over or not), tomorrow's, and the next one of each subject. */
export type ComingClass = { id: string; offering_id: string; course: string; section: string; room: string; teacher: string; substitute: string | null;
  start: Date; finish: Date; /** The published holiday its day falls on: the class is not held. */ holiday: string | null;
  /** Attendance of this class is saved, so it is in the figures already. */ marked?: boolean };

export type HomeSources = Omit<ActionSources, "next"> & { classes: readonly ComingClass[]; seats: readonly MySeat[];
  /** The subject on the main card, which already says whether its class can be missed. */ said?: string | null;
  /** The exam on the main card, with its seat. */ saidExam?: string | null };

const DAY = 86_400_000;
const localDay = (at: Date, timeZone: string) => dateFormat("sv-SE", { dateStyle: "short", timeZone }).format(at);
/** Whole college days from `now` to `at`: 0 today, 1 tomorrow. */
export const daysAway = (at: Date, now: Date, timeZone: string) => Math.round((Date.parse(localDay(at, timeZone)) - Date.parse(localDay(now, timeZone))) / DAY);
/** "today", "tomorrow", "on Friday", or "on 14 Jan" beyond a week. */
export function dayPhrase(at: Date, now: Date, timeZone: string) {
  const days = daysAway(at, now, timeZone);
  return days === 0 ? "today" : days === 1 ? "tomorrow"
    : `on ${dateFormat("en-IN", days > 1 && days < 7 ? { weekday: "long", timeZone } : { day: "numeric", month: "short", timeZone }).format(at)}`;
}

/** Classes that are still held: not over, and not on a holiday. Cancelled classes never reach this list. */
export const heldClasses = (classes: readonly ComingClass[], now: Date) =>
  classes.filter(c => c.finish > now && !c.holiday).sort((a, b) => a.start.getTime() - b.start.getTime() || (a.id < b.id ? -1 : 1));

/**
 * "Can I miss it?" for one class, in the fewest words that are true, from the student's own plan (the exam rule of the subject, else the minimum
 * the college saved). The number is the one My academics and the ask box give: how many of the classes left this term can be missed, or how
 * many in a row while the term's timetable is not published to its end. No class counted yet: just that, no figure. Null when there is
 * nothing to say: a settled list, or no class left. A class whose attendance is saved is in the figures, so the words are then about the next one.
 * The number says what it takes for granted: that the student attends the rest, and how many classes are over but not marked yet. A class
 * inside an approved exception never raises it, because an absence there is not counted.
 */
export function missWords(p: AttendancePlan | undefined, c: { live: boolean; marked?: boolean }): { text: string; tone: "ok" | "warn" | "plain" } | null {
  if (!p || p.frozen) return null;
  if (!p.counted) return { text: "No attendance marked yet", tone: "plain" };
  const { present, counted, minimum } = p, percent = attendancePercentage(present, counted);
  if (minimum === null) return { text: `${percent}% attendance now`, tone: "plain" };
  // `remaining` counts classes that have not begun: the one that runs now still has to be marked.
  const left = p.remaining === null ? null : p.remaining + (c.live && !c.marked ? 1 : 0), it = c.marked ? "the next one" : "it";
  if (left === 0) return null;
  const stand = attendanceStand(present, counted, left, minimum);
  if (stand === "below" && p.status === "eligible") return null;  // condoned
  if (stand === "below" || stand === "edge") return { text: `Don't miss ${it}: ${percent}% now`, tone: "warn" };
  const spare = left === null ? classesSpare(present, counted, minimum) : termPlan(present, counted, Math.max(0, left - (p.excused_ahead ?? 0)), minimum).miss;
  // Nothing missed yet, but too few classes held for a miss to be free.
  if (!spare) return { text: `Missing ${it} takes you to ${attendancePercentage(present, counted + 1)}%`, tone: "warn" };
  const unmarked = p.unmarked ? `. ${p.unmarked === 1 ? "1 class is" : `${p.unmarked} classes are`} not marked yet` : "";
  return { text: `You can miss ${spare} more${left === null ? "" : " this term if you attend the rest"}${unmarked}`, tone: "ok" };
}

/** The same for a list of subjects, where the figure stands beside it: what to do from now on. */
export function standWords(p: AttendancePlan): { text: string; tone: "ok" | "warn" | "plain" } {
  const said = missWords(p, { live: false });
  if (!said) return { text: p.frozen ? "The list is closed" : p.remaining === 0 ? "No more classes this term" : "Shortage excused", tone: "plain" };
  if (said.tone !== "warn" || !p.counted || p.minimum === null) return said;
  const needed = classesNeeded(p.present, p.counted, p.minimum);
  return { tone: "warn", text: needed === null || p.remaining !== null && needed > p.remaining ? "Talk to your teacher" : needed ? `Attend the next ${needed === 1 ? "one" : needed}` : "Don't miss the next one" };
}

function attendancePrompts({ now, timezone, query, plans, classes, said }: HomeSources): HomeItem[] {
  const next = heldClasses(classes, now).filter(c => c.start > now);
  return plans.flatMap((p): HomeItem[] => {
    // No rule, no class counted yet, a frozen list or an approved condonation: nothing the student does in class changes it.
    if (p.minimum === null || !p.counted || p.frozen) return [];
    const stand = attendanceStand(p.present, p.counted, p.remaining, p.minimum), coming = next.find(c => c.offering_id === p.offering_id);
    // What the main card says is not said twice; a subject that needs help is more than that card can hold.
    const once = p.offering_id === said;
    const at = coming?.start ?? null, percent = attendancePercentage(p.present, p.counted);
    const item = { key: `attendance:${p.offering_id}`, tone: "attention" as const, at, href: `/academics?${query}#subject-${p.offering_id}`,
      when: at ? `Next class ${dayPhrase(at, now, timezone)}, ${clockTime(at, timezone)}` : "No class is scheduled" };
    if (stand === "edge") return once ? [] : [{ ...item, when: at ? clockTime(at, timezone) : item.when, what: at ? `You can't miss ${p.course} ${dayPhrase(at, now, timezone)}` : `You can't miss the next ${p.course} class`,
      why: `One miss takes you to ${attendancePercentage(p.present, p.counted + 1)}%. The exam needs ${p.minimum}%` }];
    if (stand !== "below" || p.status === "eligible") return [];
    const needed = classesNeeded(p.present, p.counted, p.minimum);
    if (needed !== null && (p.remaining === null || needed <= p.remaining)) return [{ ...item,
      what: needed === 1 ? `Attend the next ${p.course} class` : `Attend the next ${needed} ${p.course} classes`,
      why: `${percent}% now. The exam needs ${p.minimum}%` }];
    return [{ ...item, tone: "danger", what: `${p.course} attendance needs help`, why: p.can_ask_condonation ? "Ask for condonation" : "Talk to your teacher", when: `${percent}% now`,
      href: p.can_ask_condonation ? `/eligibility?${query}` : item.href }];
  });
}

function workPrompts({ now, timezone, query, assignments }: HomeSources): HomeItem[] {
  return assignments.flatMap((a): HomeItem[] => {
    const days = daysAway(a.deadline, now, timezone);
    if (a.submitted || a.result_published_at || !a.accepting || a.deadline <= now || days > 1) return [];
    const time = clockTime(a.deadline, timezone), hour = Number(dateFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: timezone }).format(a.deadline));
    return [{ key: `work:${a.id}`, what: `${a.title} is due ${days ? "tomorrow" : hour >= 18 ? "tonight" : "today"}`, why: a.course,
      when: `By ${time}`, tone: "attention", at: a.deadline, href: `/assignments/${a.id}?${query}` }];
  });
}

function examPrompts({ now, timezone, query, exams, seats, saidExam }: HomeSources): HomeItem[] {
  return exams.flatMap((e): HomeItem[] => {
    const days = daysAway(e.start, now, timezone);
    if (e.state !== "published" || e.finish <= now || days > EXAM_SOON_DAYS) return [];
    const seat = seats.find(s => s.sitting_id === e.id), on = e.start <= now;
    if (e.id === saidExam && (!seat || seat.ready)) return [];
    return [{ key: `exam:${e.id}`, what: on ? `${e.course} exam is on now` : `${e.course} exam ${days === 0 ? "today" : days === 1 ? "tomorrow" : `in ${days} days`}`,
      why: seat?.ready ? `Your seat is ready: ${seat.room}, row ${seat.row}, seat ${seat.seat}`
        : seat ? seat.lost ? "You have no seat yet. Ask the exam office before the exam" : "Your seat is being changed. Look at Examinations before you go"
        : `${e.title}${inRoom(e.room)}`,
      when: on ? `Until ${clockTime(e.finish, timezone)}` : clockTime(e.start, timezone), tone: seat?.lost ? "danger" : "attention", at: e.start, href: `/exams?${query}#exam-${e.id}` }];
  });
}

const order = ["class", "exam", "attendance", "work"];
const kind = (item: { key: string }) => item.key.split(":")[0];
const earliest = (a: HomeItem, b: HomeItem) => (a.at?.getTime() ?? Infinity) - (b.at?.getTime() ?? Infinity) || order.indexOf(kind(a)) - order.indexOf(kind(b)) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
// (Infinity - Infinity is NaN, which is falsy, so two undated items fall through to their kind and key.)

const asItem = ({ band, ...a }: StudentAction): HomeItem => ({ ...a, tone: band === "overdue" ? "danger" : band === "reply" || band === "feedback" ? "info" : "attention" });

/** At most three prompts, most urgent first. */
export function studentPrompts(sources: HomeSources, changed: readonly HomeItem[] = []): HomeItem[] {
  let attendance = 0;
  return [...changed, ...attendancePrompts(sources), ...workPrompts(sources), ...examPrompts(sources)].sort(earliest)
    .filter(item => kind(item) !== "attendance" || ++attendance <= PROMPTS - 1).slice(0, PROMPTS);
}

/** Several of one kind as one line, in the first one's place, so five lines are enough. */
function together(items: readonly StudentAction[], query: string): HomeItem[] {
  const lines: Partial<Record<StudentAction["band"], (n: number) => Pick<HomeItem, "what" | "why" | "href">>> = {
    overdue: n => ({ what: `${n} assignments overdue`, why: "Closed. Talk to your teachers", href: `/assignments?${query}#todo-overdue` }),
    attendance: n => ({ what: `${n} more subjects need your attendance`, why: "Below the minimum, or one missed class away from it", href: `/academics?${query}#subjects` }),
    feedback: n => ({ what: `${n} marked assignments are back`, why: "Your teachers returned them with marks", href: `/history?${query}` }),
  };
  const done = new Set<string>();
  return items.flatMap(item => {
    const same = items.filter(i => i.band === item.band), line = lines[item.band];
    if (!line || same.length < 2) return [asItem(item)];
    if (done.has(item.band)) return [];
    done.add(item.band);
    return [{ ...asItem(item), key: `${item.band}:all`, when: "", at: null, ...line(same.length) }];
  });
}

/** The list on the student's home: prompts first, then the rest of what needs them, two lines in all. `rest` is what is left out. */
export function studentHomeList(sources: HomeSources, extra: readonly HomeItem[] = []) {
  const next = heldClasses(sources.classes, sources.now).filter(c => c.start > sources.now);
  const actions = studentActions({ ...sources, next }).filter(a => a.key !== `attendance:${sources.said}` && a.key !== `exam:${sources.saidExam}`), changed = actions.filter(a => a.key.startsWith("class:"));
  const prompts = studentPrompts(sources, changed.map(asItem)), covered = new Set(prompts.map(p => p.key));
  const all = [...prompts, ...together(actions.filter(a => !covered.has(a.key)), sources.query), ...extra];
  const items = all.slice(0, STUDENT_LINES), bad = all.find(item => item.tone === "danger");
  if (bad && !items.includes(bad)) items[STUDENT_LINES - 1] = bad;
  return { prompts, items, rest: all.filter(item => !items.includes(item)) };
}
