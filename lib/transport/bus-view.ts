import { twelveHour, twelveHourAt, type RailStop } from "./bus-list-sheet";

const dayLabel = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" });
/** Minutes late of an expected time against the planned minute of day (Asia/Kolkata). */
export function minutesLate(planned: number | null, expected: string | null) {
  if (planned === null || !expected) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date(expected));
  const at = Number(parts.find(p => p.type === "hour")?.value) * 60 + Number(parts.find(p => p.type === "minute")?.value);
  return at - planned;
}
/** On time (under 3 minutes late), late (3 to 9) or very late (10 or more). */
export const lateness = (late: number | null) => late === null || late < 3 ? "ontime" : late < 10 ? "late" : "verylate";
/** The line at the top for a rider: the pickup at their own stop, live or planned, and which one it is. */
export function pickupLine(stops: readonly RailStop[], mine: string | null, live: boolean, owner = "Your", evening = false) {
  const own = stops.find(s => s.id === mine);
  if (!own) return null;
  const what = evening ? "drop" : "pickup";
  if (live && own.passed) return `The bus has passed the ${what} stop, ${own.label}.`;
  if (live && own.expected) return `${owner} ${what} at ${own.label}: expected ${twelveHourAt(own.expected)}${own.planned !== null ? ` (planned ${twelveHour(own.planned)})` : ""} · live`;
  return own.planned === null ? `${owner} ${what} at ${own.label}: no time listed yet`
    : evening ? `${owner} drop at ${own.label}: about ${twelveHour(own.planned)} · estimated from the morning times`
    : `${owner} pickup at ${own.label}: ${twelveHour(own.planned)} · planned time from the bus list`;
}
/** Today's date for the column bar, e.g. "Fri, 11 Dec". */
export const todayLabel = (now = new Date()) => dayLabel.format(now);
/** How fresh the bus position is, in plain words. */
export function updatedLine(live: boolean, updatedAt: string | null, now = Date.now()) {
  if (!live) return "Planned times";
  if (!updatedAt) return "Waiting for the bus position";
  const ago = Math.max(0, Math.round((now - Date.parse(updatedAt)) / 1000));
  return ago < 60 ? `Updated ${ago} seconds ago` : `Updated ${Math.round(ago / 60)} min ago`;
}
