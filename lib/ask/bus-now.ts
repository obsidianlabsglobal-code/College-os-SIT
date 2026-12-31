import { localeDateFormat } from "../locale-format";
import { twelveHour, type RailStop } from "../transport/bus-list-sheet";
import { minutesLate } from "../transport/bus-view";

/** Whether a bus is late, or where it is, said only from a running trip that has something about this stop. Otherwise it is said not to be known, with the
 * planned time beside it: a planned time alone reads as "it is on time". `known` is false then. */
export function busNow(own: Pick<RailStop, "label" | "planned" | "expected" | "passed">, live: boolean, asks: "late" | "where", timeZone: string): { known: boolean; summary: string } {
  const planned = own.planned === null ? null : `${own.label}: ${twelveHour(own.planned)}`;
  if (live && own.passed) return { known: true, summary: `The bus has passed your stop, ${own.label}.` };
  if (live && own.expected) {
    const by = minutesLate(own.planned, own.expected), n = Math.abs(by ?? 0), how = by === null ? "" : n < 2 ? "on time: " : `about ${n} minutes ${by > 0 ? "later" : "earlier"} than planned: `;
    return { known: true, summary: `It is ${how}expected at ${own.label} at ${localeDateFormat({ timeZone, hour: "numeric", minute: "2-digit" }).format(new Date(own.expected))}.${planned ? ` Planned: ${twelveHour(own.planned!)}.` : ""}` };
  }
  return { known: false, summary: `The bus is not being tracked now, so College OS can't say ${asks === "late" ? "whether it is late" : "where it is"}. ${planned ? `Planned at ${planned}.` : `No time is listed for ${own.label}.`}` };
}
