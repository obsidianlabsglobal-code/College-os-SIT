import assert from "node:assert/strict";
import { test } from "node:test";
import { dayGaps, mondayOf } from "../lib/day-gaps";

const at = (clock: string) => new Date(`2026-12-29T${clock}:00+05:30`), span = (a: string, b: string) => ({ start: at(a), finish: at(b) });

test("free time stands in front of the class that ends it", () => {
  const day = [span("09:00", "10:00"), span("10:05", "11:00"), span("11:20", "13:20"), span("11:20", "12:00"), span("14:30", "15:30")];
  assert.deepEqual(dayGaps(day, at("08:00")).map(g => g?.text ?? null), [null, null, "20 min free", null, "1 h 10 min free"]);
  assert.deepEqual(dayGaps(day, at("13:45"))[4], { text: "Free now. The next class is in 45 min", now: true });
  assert.deepEqual(dayGaps([], at("08:00")), []);
});
test("a week begins on Monday", () => {
  for (const [day, monday] of [["2026-12-28", "2026-12-28"], ["2026-12-29", "2026-12-28"], ["2027-01-03", "2026-12-28"], ["2027-01-04", "2027-01-04"]]) assert.equal(mondayOf(day), monday);
});
