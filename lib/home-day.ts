import { daysAway } from "./home-prompts";
import { shortNames } from "./short-subject";
import { clockTime, dateFormat } from "./time-format";

// The line of the day on a student's and a teacher's home: today's classes in order, each with its name, its time and whether it is over, on now or
// still to come. When today's classes are over it is the next day that has any. A pure function over the timetable the home already read.

export type DayClass = { id: string; course: string; /** The code or short name the college entered for the subject. */ code?: string | null; /** Who is taught, on a teacher's line. */ section?: string; start: Date; finish: Date };
export type DayBlock = { id: string; /** The subject, which gives the colour. */ course: string; /** Its name where space is small. */ short: string; section?: string; /** "9:00 AM". */ at: string;
  minutes: number; state: "over" | "now" | "next" };
export type DayLine = { /** "Today", "Tomorrow", "Friday 2 Jan". */ label: string; blocks: DayBlock[] };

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
  const away = daysAway(first.start, now, timeZone), day = sorted.filter(c => daysAway(c.start, now, timeZone) === away), short = shortNames(day);
  return { label: dayWord(first.start, now, timeZone), blocks: day.map(({ id, course, section, start, finish }) => ({ id, course, short: short(course), ...section ? { section } : {}, at: clockTime(start, timeZone),
    minutes: Math.round((+finish - +start) / 60_000), state: finish <= now ? "over" : start <= now ? "now" : "next" })) };
}
