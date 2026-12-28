import { daysAway } from "./home-prompts";
import { clockTime, dateFormat } from "./time-format";

// The line of the day on a student's and a teacher's home: today's classes as long as they last, the free time between them, and where the
// day stands now. When today's classes are over it is the next day that has any. A pure function over the timetable the home already read.

export type DayClass = { id: string; course: string; /** Who is taught, on a teacher's line. */ section?: string; start: Date; finish: Date };
export type DayPart = { /** Null: free time. */ id: string | null; /** The subject, which gives the colour. */ course: string; name: string; /** "9:00": on a line that goes from morning to afternoon the words AM and PM add nothing. */ at: string; minutes: number; state: "over" | "now" | "next";
  /** The present moment is inside this part: how much of it is gone (0 to 1), and the seconds left. */ now?: { gone: number; left: number } };
export type DayLine = { /** "Today", "Tomorrow", "Friday 2 Jan". */ label: string; parts: DayPart[] };

/** A day is drawn at least from nine to four, so one class stands where it is in the day. */
const FROM = 9 * 60, TO = 16 * 60, MINUTE = 60_000;

/** "Today", "Tomorrow", or "Friday 2 Jan". */
export function dayWord(at: Date, now: Date, timeZone: string) {
  const days = daysAway(at, now, timeZone);
  return days === 0 ? "Today" : days === 1 ? "Tomorrow" : dateFormat("en-IN", { weekday: "long", day: "numeric", month: "short", timeZone }).format(at);
}

export function dayLine(classes: readonly DayClass[], now: Date, timeZone: string): DayLine | null {
  const sorted = [...classes].sort((a, b) => +a.start - +b.start || +a.finish - +b.finish || (a.id < b.id ? -1 : 1));
  // The day of the first class that is not over; when all are, today's own.
  const first = sorted.find(c => c.finish > now) ?? sorted.find(c => daysAway(c.start, now, timeZone) === 0);
  if (!first) return null;
  const away = daysAway(first.start, now, timeZone), day = sorted.filter(c => daysAway(c.start, now, timeZone) === away);
  const clock = Object.fromEntries(dateFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).formatToParts(day[0].start).map(p => [p.type, Number(p.value)]));
  const midnight = +day[0].start - (clock.hour * 60 + clock.minute) * MINUTE;
  const from = Math.min(+day[0].start, midnight + FROM * MINUTE), to = Math.max(...day.map(c => +c.finish), midnight + TO * MINUTE);
  const parts: DayPart[] = [], time = +now;
  const add = (c: DayClass | null, start: number, finish: number) => {
    if (finish - start < MINUTE) return;
    const inside = away === 0 && start <= time && time < finish;
    parts.push({ id: c?.id ?? null, course: c?.course ?? "", name: c ? c.section ? `${c.course}, ${c.section}` : c.course : "", at: c ? clockTime(start, timeZone).slice(0, -3) : "", minutes: Math.round((finish - start) / MINUTE), state: finish <= time ? "over" : inside ? "now" : "next",
      ...inside ? { now: { gone: Math.round((time - start) / (finish - start) * 1000) / 1000, left: Math.round((finish - time) / 1000) } } : {} });
  };
  let end = from;
  for (const c of day) {
    add(null, end, +c.start);
    // Two classes at the same time (a teacher's two batches) follow each other; the second begins where the first ends.
    add(c, Math.max(+c.start, end), Math.max(+c.finish, end));
    end = Math.max(end, +c.finish);
  }
  add(null, end, to);
  // The marker stands in one place only, and before the day begins at its very start.
  if (away === 0 && time < from) parts[0].now = { gone: 0, left: 0 };
  return { label: dayWord(first.start, now, timeZone), parts };
}
