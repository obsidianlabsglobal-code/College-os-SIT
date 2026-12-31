import type { AttendancePlan } from "./attendance-insights";
import { attendancePercentage, attendanceStand, classesNeeded, classesSpare, termPlan } from "./attendance-math";
import type { MySeat } from "./exam-seating";
import { inRoom } from "./exam-room";
import { shortWords } from "./short-subject";
import { studentActions, WORK_DAYS, type ActionSources, type StudentAction } from "./student-actions";
import { clockTime, dateFormat } from "./time-format";

// The student's home list: what to do before they ask. A pure function over records the page already read; no AI service, no score.
// Every figure comes from the function that owns it (lib/attendance-math.ts for attendance, lib/exam-seating.ts for the seat), so nothing
// here can disagree with the page an item opens (tests/home-prompts.test.ts). Whether the next class can be missed is said on its card
// (missWords); the bus, money, the latest mark and the last request are facts below the list (lib/home-facts.ts). None of them is repeated here.
//
// Two lines, by "can the student act on it, and how soon":
//   1. today's changed classes, always and as one line
//   2. the next thing to hand in or exam to write
//   3. what is left, by the moment it is about: more work and exams, tomorrow's changes, classes they can't miss, then what has no date
// Work that is closed has nothing left to act on, so it is said only on a day with nothing else (My academics always lists it).
// The homes of the people who work here have more lines (LIST).
export const STUDENT_LINES = 2, LIST = 5, EXAM_SOON_DAYS = 3;

export type HomeTone = "danger" | "attention" | "info" | "neutral";
/** One line of a home: what it is, why it matters, when (in words), and the one page it opens. */
export type HomeItem = { key: string; what: string; /** `what` and `why` with the whole name of their subject, where they have a short one. */ full?: string; why: string; fullWhy?: string; when: string; tone: HomeTone; at: Date | null; href: string };

/** A class of the student's own timetable: today's (over or not), tomorrow's, and the next one of each subject. */
export type ComingClass = { id: string; offering_id: string; course: string; /** The code or short name the college entered for it. */ code?: string | null; section: string; room: string; teacher: string; substitute: string | null;
  start: Date; finish: Date; /** The published holiday its day falls on: the class is not held. */ holiday: string | null;
  /** Attendance of this class is saved, so it is in the figures already. */ marked?: boolean };

export type HomeSources = Omit<ActionSources, "next"> & { classes: readonly ComingClass[]; seats: readonly MySeat[];
  /** The subject on the main card, which already says whether its class can be missed. */ said?: string | null;
  /** The exam on the main card, with its seat. */ saidExam?: string | null };

const DAY = 86_400_000;
const localDay = (at: Date, timeZone: string) => dateFormat("sv-SE", { dateStyle: "short", timeZone }).format(at);
/** Whole college days from `now` to `at`: 0 today, 1 tomorrow. */
export const daysAway = (at: Date, now: Date, timeZone: string) => Math.round((Date.parse(localDay(at, timeZone)) - Date.parse(localDay(now, timeZone))) / DAY);
const capital = (words: string) => words[0].toUpperCase() + words.slice(1);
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
 * The number says what it takes for granted: that the student attends the rest, and how many classes are over but not marked yet (`brief`, on
 * home, leaves the first to My academics: missing no more than that is attending the rest). A class inside an approved exception never raises it, because an
 * absence there is not counted.
 */
export function missWords(p: AttendancePlan | undefined, c: { live: boolean; marked?: boolean; brief?: boolean }): { text: string; tone: "ok" | "warn" | "plain" } | null {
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
  const unmarked = !p.unmarked ? "" : c.brief ? `, ${p.unmarked} not marked yet` : `. ${p.unmarked === 1 ? "1 class is" : `${p.unmarked} classes are`} not marked yet`;
  return { text: `You can miss ${spare} more${left === null ? "" : c.brief ? "" : " this term if you attend the rest"}${unmarked}`, tone: "ok" };
}

/** The same for a list of subjects, where the figure stands beside it and the page says once what it is counted from: what to do from now on. */
export function standWords(p: AttendancePlan): { text: string; tone: "ok" | "warn" | "plain" } {
  const said = missWords(p, { live: false, brief: true });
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
      when: at ? `${capital(dayPhrase(at, now, timezone).replace(/^on /, ""))}, ${clockTime(at, timezone)}` : "No class is scheduled" };
    if (stand === "edge") return once ? [] : [{ ...item, when: at ? clockTime(at, timezone) : item.when, what: at ? `You can't miss ${p.course} ${dayPhrase(at, now, timezone)}` : `You can't miss the next ${p.course} class`,
      why: `One miss takes you to ${attendancePercentage(p.present, p.counted + 1)}%` }];
    if (stand !== "below" || p.status === "eligible") return [];
    const needed = classesNeeded(p.present, p.counted, p.minimum);
    if (needed !== null && (p.remaining === null || needed <= p.remaining)) return [{ ...item,
      what: needed === 1 ? `Attend the next ${p.course} class` : `Attend the next ${needed} ${p.course} classes`,
      why: `${percent}% now, ${p.minimum}% needed` }];
    return [{ ...item, tone: "danger", what: `${p.course} attendance needs help`, why: p.can_ask_condonation ? "Ask for condonation" : "Talk to your teacher", when: `${percent}% now`,
      href: p.can_ask_condonation ? `/eligibility?${query}` : item.href }];
  });
}

/** Work to hand in within the week; with none, the next one however far, because "what is due next" is asked every day. */
function workPrompts({ now, timezone, query, assignments }: HomeSources): HomeItem[] {
  const open = assignments.filter(a => !a.submitted && !a.result_published_at && a.accepting && a.deadline > now).sort((a, b) => +a.deadline - +b.deadline || (a.id < b.id ? -1 : 1));
  return open.filter((a, n) => !n || a.deadline.getTime() - now.getTime() <= WORK_DAYS * DAY).map((a): HomeItem => {
    const days = daysAway(a.deadline, now, timezone);
    const time = clockTime(a.deadline, timezone), hour = Number(dateFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone: timezone }).format(a.deadline));
    return { key: `work:${a.id}`, what: `${a.title} is due ${days || hour < 18 ? dayPhrase(a.deadline, now, timezone) : "tonight"}`, why: a.course,
      when: `By ${time}`, tone: days < 2 ? "attention" : "neutral", at: a.deadline, href: `/assignments/${a.id}?${query}` };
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
const earliest = (a: Pick<HomeItem, "key" | "at">, b: Pick<HomeItem, "key" | "at">) => (a.at?.getTime() ?? Infinity) - (b.at?.getTime() ?? Infinity) || order.indexOf(kind(a)) - order.indexOf(kind(b)) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
// (Infinity - Infinity is NaN, which is falsy, so two undated items fall through to their kind and key.)

/** The date of something sent back is when it came, not when it is due: it stands after what has a time. */
const asItem = ({ band, ...a }: StudentAction): HomeItem => ({ ...a, at: band === "reply" ? null : a.at, tone: band === "reply" ? "info" : "attention" });

/** What the student can still do about classes, work and exams, soonest first. */
export const studentPrompts = (sources: HomeSources): HomeItem[] => [...attendancePrompts(sources), ...workPrompts(sources), ...examPrompts(sources)].sort(earliest);

/** The changed classes of one day as one line: what changed and which, however many. */
function changeLine({ now, timezone, query, changes }: HomeSources, away: number): HomeItem[] {
  const day = changes.filter(c => daysAway(c.start, now, timezone) === away).sort((a, b) => a.start.getTime() - b.start.getTime() || (a.id < b.id ? -1 : 1)), [c] = day;
  if (!c) return [];
  const off = day.filter(x => x.change === "cancelled").length, names = [...new Set(day.map(x => x.course))], page = `/timetable?${query}&day=${localDay(c.start, timezone)}&view=day`;
  const what = day.length > 1 ? [off && `${off} classes cancelled`.replace(/^1 classes/, "1 class"), off < day.length && `${day.length - off} ${off ? "" : "classes "}changed`].filter(Boolean).join(", ")
    : `${c.course} class ${off ? "cancelled" : c.change === "time" ? `is now at ${clockTime(c.start, timezone)}` : c.change === "room" ? `moved to ${c.room}` : "changed"}`;
  return [{ key: `class:${c.id}`, what, why: day.length > 1 ? names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(", ") : "", when: away ? "Tomorrow" : "Today", tone: "attention", at: c.start,
    href: `${page}${day.length > 1 ? "#class-schedule" : `&session=${c.id}#class-details`}` }];
}

/** The same line with the short names of long subjects, and the whole ones for those who listen. */
export function shortItem(item: HomeItem, courses: readonly string[]): HomeItem {
  const what = shortWords(item.what, courses), why = shortWords(item.why, courses);
  return { ...item, what, why, ...what === item.what ? {} : { full: item.what }, ...why === item.why ? {} : { fullWhy: item.why } };
}

/** The list on the student's home, two lines in all. `rest` is what is left out: the last line then says how many more there are and opens them all. */
export function studentHomeList(sources: HomeSources) {
  const { now, query } = sources, prompts = studentPrompts(sources), covered = new Set(prompts.map(p => p.key));
  // Changed classes have their own line, a marked assignment is the latest mark below the list, and what the main card says is not said twice.
  const actions = studentActions({ ...sources, next: heldClasses(sources.classes, now).filter(c => c.start > now) })
    .filter(a => !covered.has(a.key) && !a.key.startsWith("class:") && a.band !== "feedback" && a.key !== `attendance:${sources.said}` && a.key !== `exam:${sources.saidExam}`);
  const today = changeLine(sources, 0), open = [...changeLine(sources, 1), ...prompts, ...actions.filter(a => a.band !== "overdue").map(asItem)].sort(earliest);
  const due = open.find(item => item.at && ["work", "exam"].includes(kind(item)));
  let all = [...today, ...due ? [due] : [], ...open.filter(item => item !== due)];
  const closed = actions.filter(a => a.band === "overdue");
  if (!all.length && closed.length) all = [{ key: "overdue:all", at: null, href: closed.length > 1 ? `/assignments?${query}#todo-overdue` : closed[0].href, tone: "danger", why: "Closed. Talk to your teacher",
    what: closed.length > 1 ? `${closed.length} assignments overdue` : `${closed[0].what} is overdue`, when: closed.length > 1 ? "" : closed[0].when }];
  const shown = all.slice(0, STUDENT_LINES), rest = all.slice(STUDENT_LINES), items = today.length ? shown : shown.sort(earliest);
  if (rest.length) items.push({ ...items.pop()!, why: `and ${rest.length} more`, href: `/academics?${query}#needs-you` });
  return { items, rest };
}
