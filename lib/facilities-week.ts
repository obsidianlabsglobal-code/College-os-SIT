import { busyTimes } from "./operations";
import type { Scope } from "./scope";

// OP-001/OP-008: one room's week as day rows, built only from busyTimes (classes and approved bookings, the same times the
// "Show taken times" check returns to any current member). Requests still waiting do not hold a room, so they are not shown.
export type Span = { starts_at: Date; ends_at: Date };
export type WeekDay = { date: string; label: string; opens: Date; closes: Date; taken: (Span & { kind: string })[]; free: Span[] };
const OPEN_HOUR = 8, CLOSE_HOUR = 18, IST = "+05:30";
const istHour = (d: Date) => Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(d));
const at = (date: string, hour: number) => new Date(`${date}T${String(hour).padStart(2, "0")}:00:00${IST}`);

/** Free gaps of at least `minimumMinutes` between `opens` and `closes`, around the taken spans. */
export function freeGaps(opens: Date, closes: Date, taken: readonly Span[], minimumMinutes = 15): Span[] {
  const gaps: Span[] = [];
  let cursor = +opens;
  for (const t of [...taken].sort((a, b) => +a.starts_at - +b.starts_at)) {
    const s = Math.max(+t.starts_at, +opens), e = Math.min(+t.ends_at, +closes);
    if (e <= +opens || s >= +closes) continue;
    if (s - cursor >= minimumMinutes * 60_000) gaps.push({ starts_at: new Date(cursor), ends_at: new Date(s) });
    cursor = Math.max(cursor, e);
  }
  if (+closes - cursor >= minimumMinutes * 60_000) gaps.push({ starts_at: new Date(cursor), ends_at: closes });
  return gaps;
}

/** Seven days from `date` for one room: taken times, and free times from 08:00 to 18:00 (widened to cover any taken time). */
export async function roomWeek(scope: Scope, room: string, date: string): Promise<WeekDay[]> {
  const base = Date.parse(`${date}T00:00:00Z`);
  const dates = Array.from({ length: 7 }, (_, i) => new Date(base + i * 86_400_000).toISOString().slice(0, 10));
  const busy = await Promise.all(dates.map(d => busyTimes(scope, { room, date: d })));
  let open = OPEN_HOUR, close = CLOSE_HOUR;
  dates.forEach((d, i) => busy[i].forEach(b => {
    const s = Math.max(+b.starts_at, +at(d, 0)), e = Math.min(+b.ends_at, +at(d, 0) + 86_400_000);
    open = Math.min(open, istHour(new Date(s)));
    close = Math.max(close, e >= +at(d, 0) + 86_400_000 ? 24 : istHour(new Date(e - 1)) + 1);
  }));
  const label = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  return dates.map((d, i) => {
    const opens = at(d, open), closes = close === 24 ? new Date(+at(d, 0) + 86_400_000) : at(d, close);
    const taken = busy[i].map(b => ({ kind: b.kind, starts_at: new Date(b.starts_at), ends_at: new Date(b.ends_at) }));
    return { date: d, label: label.format(new Date(`${d}T00:00:00Z`)), opens, closes, taken, free: freeGaps(opens, closes, taken) };
  });
}

/** The earliest start a new request can take: the next quarter hour at least five minutes from now. */
export function nextRequestStart(now = Date.now()) {
  return Math.ceil((now + 5 * 60000) / (15 * 60000)) * 15 * 60000;
}
