import { test } from "node:test";
import assert from "node:assert/strict";
import { axisClock, clockTime, hourLabel, minutesClock, twelveHourFormat, twelveHourText, wallTime } from "../lib/time-format";
import { formats } from "../lib/locale-format";

test("times of day show as 12-hour with upper-case AM/PM and no leading zero, in India time", () => {
  assert.equal(clockTime("2026-12-11T09:00:00Z"), "2:30 PM");
  assert.equal(clockTime(new Date("2026-12-11T02:30:00Z")), "8:00 AM");
  assert.equal(clockTime("2026-12-11T18:35:00Z"), "12:05 AM");
  assert.equal(clockTime(null), "");
  assert.equal(clockTime("not a date"), "");
  assert.equal(minutesClock(13 * 60 + 45), "1:45 PM");
  assert.equal(minutesClock(12 * 60), "12:00 PM");
  assert.equal(wallTime("14:30"), "2:30 PM");
  assert.equal(wallTime("08:00:00"), "8:00 AM");
  assert.equal(wallTime("Not set"), "Not set", "text that is not a time passes through");
  assert.equal(wallTime("25:00"), "25:00");
  assert.equal(hourLabel(9), "9 AM");
  assert.equal(hourLabel(0), "12 AM");
  assert.equal(hourLabel(15), "3 PM");
  assert.equal(axisClock("2026-12-11T03:30:00Z"), "9 AM");
  assert.equal(twelveHourText("2026-12-11 14:30–15:30"), "2026-12-11 2:30 PM–3:30 PM");
  assert.equal(twelveHourText("at 7:15 PM"), "at 7:15 PM", "a time already in 12-hour form is left alone");
});

test("every format locale shows the 12-hour clock, dates stay in the locale's own form", () => {
  const at = new Date("2026-12-11T09:00:00Z");
  for (const locale of ["en-IN", "en-GB", "en-US", "kn-IN"]) {
    const f = formats(locale, "Asia/Kolkata");
    assert.match(f.time(at), /^2:30 PM$/, locale);
    assert.match(f.dateTime(at), /2:30 PM$/, locale);
  }
  assert.equal(formats("en-GB", "Asia/Kolkata").dateTime(at), "11 Dec 2026, 2:30 PM");
  assert.equal(twelveHourFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "Asia/Kolkata" }).format(at), "2:30 PM");
});
