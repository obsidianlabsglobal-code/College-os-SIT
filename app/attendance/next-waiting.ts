import { localeDateFormat } from "../../lib/locale-format";
import { daysAway } from "../../lib/home-prompts";
import { rollSheetHref } from "../../lib/roll-entry";

export type WaitingClass = { id: string; course: string; section: string; start: Date; finish: Date };

/** The class to offer after saving one: the one going on now, or else the newest that waits. Only the first is a "Next class"; one that is over is
 * named as what it is, with its date when it was not today. */
export function nextWaiting(current: { institution: string }, waiting: readonly WaitingClass[], done: string, now: Date, timezone: string) {
  const left = waiting.filter(c => c.id !== done);
  const next = left.find(c => c.finish > now) ?? left[0];
  if (!next) return null;
  const away = daysAway(next.start, now, timezone);
  const when = localeDateFormat({ ...away ? { weekday: "short", day: "numeric", month: "short" } as const : {}, hour: "numeric", minute: "2-digit", timeZone: timezone }).format(next.start);
  return { href: rollSheetHref(current, next.id), lead: next.finish > now ? "Next class: " : "Still to take: ", label: `${next.course} · ${next.section}, ${away ? "" : "today "}${when}`, more: left.length - 1 };
}
