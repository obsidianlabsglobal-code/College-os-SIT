import { localeDateFormat } from "../../lib/locale-format";
import { rollSheetHref } from "../../lib/roll-entry";

export type WaitingClass = { id: string; course: string; section: string; start: Date; finish: Date };

/** The class to offer after saving one: the one going on now, or else the newest that waits. */
export function nextWaiting(current: { institution: string }, waiting: readonly WaitingClass[], done: string, now: Date, timezone: string) {
  const left = waiting.filter(c => c.id !== done);
  const next = left.find(c => c.finish > now) ?? left[0];
  if (!next) return null;
  const when = localeDateFormat({ weekday: "short", hour: "numeric", minute: "2-digit", timeZone: timezone }).format(next.start);
  return { href: rollSheetHref(current, next.id), label: `${next.course} · ${next.section}, ${when}`, more: left.length - 1 };
}
