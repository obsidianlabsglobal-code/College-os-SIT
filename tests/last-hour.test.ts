import assert from "node:assert/strict";
import { test } from "node:test";
import { lastHour } from "../lib/last-hour";

const at = (india: string) => lastHour(new Date(`${india}+05:30`), "Asia/Kolkata");
test("a class that was just held: the hour until now, never one that ends before it begins", () => {
  assert.deepEqual(at("2026-12-28T11:07:30"), { date: "2026-12-28", start: "10:05", end: "11:05" });
  assert.deepEqual(at("2026-12-28T01:00:00"), { date: "2026-12-28", start: "00:00", end: "01:00" });
  assert.deepEqual(at("2026-12-29T00:20:00"), { date: "2026-12-28", start: "22:55", end: "23:55" }, "twenty past midnight");
  assert.deepEqual(at("2027-01-01T00:02:00"), { date: "2026-12-31", start: "22:55", end: "23:55" }, "the first minutes of the year");
  // Every five minutes of two days, over a month's end.
  for (let t = Date.parse("2027-02-28T00:00:00+05:30"); t < Date.parse("2027-03-02T00:00:00+05:30"); t += 300_000) {
    const h = lastHour(new Date(t), "Asia/Kolkata");
    assert.ok(h.start < h.end && Date.parse(`${h.date}T${h.end}:00+05:30`) <= t, JSON.stringify(h));
  }
});
