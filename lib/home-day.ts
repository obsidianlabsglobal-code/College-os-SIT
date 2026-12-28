import { daysAway } from "./home-prompts";
import { clockTime, dateFormat } from "./time-format";

// The line of the day on a student's and a teacher's home: today's classes at their hours in the college day, and where the day stands now. When
// today's classes are over it is the next day that has any. A pure function over the timetable the home already read.

export type DayClass = { id: string; course: string; /** Who is taught, on a teacher's line. */ section?: string; start: Date; finish: Date };
/** A place on the line, from 0 (where it begins) to 100. */
type Place = number;
export type DayBlock = { id: string; /** The subject, which gives the colour. */ course: string; section?: string; /** "9:00": the hours under the line say morning or afternoon. */ at: string;
  minutes: number; state: "over" | "now" | "next"; from: Place; wide: Place };
export type DayHour = { label: string; at: Place };
export type DayLine = { /** "Today", "Tomorrow", "Friday 2 Jan". */ label: string; blocks: DayBlock[]; hours: DayHour[];
  /** The present moment, while it is inside the line, and the seconds until the line ends. */ now: { at: Place; left: number } | null };

/** The college day is drawn from eight to five, so one class stands where it is in the day; an earlier or later class stretches it. */
const FROM = 8, TO = 17, MINUTE = 60_000, HOUR = 60 * MINUTE;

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
  const midnight = +day[0].start - (clock.hour * 60 + clock.minute) * MINUTE, hour = (at: number) => (at - midnight) / HOUR;
  const early = Math.floor(hour(+day[0].start)), late = Math.ceil(hour(Math.max(...day.map(c => +c.finish))));
  // Classes that all lie outside the college day get a short day of their own, with an hour of air on both sides.
  const outside = late <= FROM || early >= TO;
  const start = outside ? Math.max(0, early - 1) : Math.min(early, FROM), end = outside ? late + 1 : Math.max(late, TO), span = end - start;
  const place = (at: number) => Math.round((hour(at) - start) / span * 100_00) / 100, time = +now;
  const blocks: DayBlock[] = [];
  let last = -Infinity;
  for (const c of day) {
    // Two classes at the same time (a teacher's two batches) follow each other; the second begins where the first ends.
    const from = Math.max(+c.start, last), to = +c.finish;
    if (to - from < MINUTE) continue;
    last = to;
    blocks.push({ id: c.id, course: c.course, ...c.section ? { section: c.section } : {}, at: clockTime(from, timeZone).slice(0, -3), minutes: Math.round((to - from) / MINUTE),
      state: to <= time ? "over" : away === 0 && from <= time ? "now" : "next", from: place(from), wide: Math.round((place(to) - place(from)) * 100) / 100 });
  }
  // Four hours at most, so a laptop stays quiet: each class says its own time there. The first and the last say morning or afternoon; between
  // them the number is enough, and a phone shows only those two.
  const step = Math.ceil(span / 3), hours: DayHour[] = [];
  for (let h = start; h <= end; h += step) hours.push({ label: `${h % 12 || 12}${h > start && h + step <= end ? "" : h % 24 < 12 ? " AM" : " PM"}`, at: Math.round((h - start) / span * 100_00) / 100 });
  const at = place(time);
  return { label: dayWord(first.start, now, timeZone), blocks, hours, now: away === 0 && at >= 0 && at < 100 ? { at, left: Math.round((midnight + end * HOUR - time) / 1000) } : null };
}
