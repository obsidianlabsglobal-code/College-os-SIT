// The college's period plan and how a class maps onto it. Pure: safe for client components.
export type Period = { label: string; start: string; end: string; kind: "class" | "break" };
export const weekdays = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export const defaultPeriods: Period[] = [
  { label: "P1", start: "09:00", end: "09:55", kind: "class" },
  { label: "P2", start: "09:55", end: "10:50", kind: "class" },
  { label: "Short break", start: "10:50", end: "11:05", kind: "break" },
  { label: "P3", start: "11:05", end: "12:00", kind: "class" },
  { label: "P4", start: "12:00", end: "12:55", kind: "class" },
  { label: "Lunch", start: "12:55", end: "13:45", kind: "break" },
  { label: "P5", start: "13:45", end: "14:40", kind: "class" },
  { label: "P6", start: "14:40", end: "15:35", kind: "class" },
  { label: "P7", start: "15:35", end: "16:30", kind: "class" },
];

/** Where a class sits on the period grid: the period it starts in and how many periods it covers, or null when off-grid. */
export function placeSlot(periods: readonly Period[], start: string, end: string) {
  const first = periods.findIndex(p => p.kind === "class" && p.start === start);
  const last = periods.findIndex(p => p.end === end);
  if (first < 0 || last < first || periods.slice(first, last + 1).some(p => p.kind !== "class")) return null;
  return { period: first, span: last - first + 1 };
}
