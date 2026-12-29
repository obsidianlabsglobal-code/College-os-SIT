import type { RiderStop } from "./home-bus";
import { daysAway } from "./home-prompts";
import type { HomeFact } from "./home-view";
import { feeRupees } from "./fee-office";
import { TAKEN_BACK } from "./labels";
import type { feesOwed, Mark, Sent } from "./student-facts";
import { clockTime, dateFormat } from "./time-format";
import type { MyBus } from "./transport/bus-list";
import { mergeLive } from "./transport/bus-list-sheet";

// The quiet strip on a student's home: the next bus, money due, the latest mark and the last request, each one press from its page. The records
// come from the functions behind those pages (lib/student-facts.ts, lib/home-bus.ts). A fact without a value is null and takes no place.
type At = { now: Date; timezone: string; query: string };

/** The next bus from the student's own record, with the live time while the bus is on its way to them (the same merge as My bus). `pick`: a new
 * student at a college with buses who has not chosen a stop yet. */
export function busFact(rider: RiderStop | null, bus: MyBus | null, { now, timezone, query, pick }: At & { pick?: boolean }): HomeFact | null {
  const fact = { key: "bus" as const, href: `/transport?${query}` };
  if (bus?.removed) return { ...fact, value: "Choose your bus stop again", what: "The old one left the bus list", soon: true };
  if (!rider) return pick && !bus ? { ...fact, value: "Pick your bus stop", what: "Your bus then shows here" } : null;
  const own = bus?.live?.stops.length && !bus.evening && bus.stop ? mergeLive(bus.bus.stops.map(s => ({ id: s.id, label: s.label, planned: s.time, expected: null, passed: false,
    routeStop: s.routeStop })), bus.live.stops).find(s => s.id === bus.stop) : undefined;
  if (own?.expected && !own.passed && new Date(own.expected) > now) return { ...fact, value: clockTime(own.expected), what: `Bus on its way to ${rider.stop}` };
  const { next } = rider;
  if (!next) return { ...fact, value: "No time set yet", what: `Bus from ${rider.stop}` };
  const days = daysAway(next.at, now, timezone), day = days ? ` ${days === 1 ? "tomorrow" : dateFormat("en-IN", { weekday: "long", timeZone: timezone }).format(next.at)}` : "";
  return { ...fact, value: clockTime(next.at), what: next.home ? `Bus home${day || " from college"}` : `Bus${day} from ${rider.stop}` };
}

export function feeFact(fees: Pick<Awaited<ReturnType<typeof feesOwed>>, "open" | "paise"> | null, { now, timezone, query }: At): HomeFact | null {
  const [first] = fees?.open ?? [];
  if (!fees || !first) return null;
  // The due day is a date of the college without a clock; noon of that day in India is on it.
  const days = daysAway(new Date(`${first.due_on}T12:00:00+05:30`), now, timezone), date = dateFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${first.due_on}T12:00:00Z`));
  return { key: "fees", value: feeRupees(fees.paise), what: `Fees ${days < 0 ? "were " : ""}due ${days === 0 ? "today" : days === 1 ? "tomorrow" : date}`, href: `/finance?${query}`, soon: days <= 7 };
}

/** How long a mark, and a request the office has answered, stay on the first page. Their own pages keep them all. */
export const MARK_DAYS = 60, ANSWERED_DAYS = 30;
const within = (at: Date, now: Date, days: number) => now.getTime() - at.getTime() <= days * 86_400_000;

export function markFact(marks: readonly Mark[], { now, query }: At): HomeFact | null {
  const mark = marks.find(m => m.marks !== "not entered for you");
  return mark && within(mark.at, now, MARK_DAYS) ? { key: "mark", value: mark.marks === "absent" ? "Absent" : mark.marks, what: `${mark.course}, ${mark.name}`, href: `/${mark.internal ? "marks" : "history"}?${query}` } : null;
}

export function requestFact([last]: readonly Sent[], { now, query }: At): HomeFact | null {
  if (!last) return null;
  const state = last.state.replace(/\. .*$/, ""), answered = state === "Done" || state === "Declined" || state === TAKEN_BACK;
  if (answered && !within(last.at, now, ANSWERED_DAYS)) return null;
  return { key: "request", value: state === "The office is working on it" ? "In progress" : state, what: last.title, href: `${last.href}${last.href.includes("?") ? "&" : "?"}${query}` };
}
