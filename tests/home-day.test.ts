// covers: SA-001, FC-001
import "../scripts/environment";
import assert from "node:assert/strict";
import { test } from "node:test";
import { dayLine, type DayClass } from "../lib/home-day";
import { pulseFigures, pulseWords, type DayPulse } from "../lib/home-staff";

// The line of the day as a pure function. Monday 4 January 2027 in India.
const tz = "Asia/Kolkata", at = (day: number, clock: string) => new Date(Date.parse(`2027-01-04T${clock}:00+05:30`) + day * 86_400_000);
const c = (id: string, day: number, from: string, to: string): DayClass => ({ id, course: `Subject ${id}`, start: at(day, from), finish: at(day, to) });
const day = [c("b", 0, "11:00", "12:00"), c("a", 0, "09:00", "10:00"), c("t", 1, "10:00", "11:00")];
const say = (line: ReturnType<typeof dayLine>) => line!.parts.map(p => `${p.id ?? "free"} ${p.minutes} ${p.state}${p.now ? ` ${p.now.gone}` : ""}`);

test("today's classes in order with the free time between them, and the present moment in one place", () => {
  const line = dayLine(day, at(0, "09:15"), tz)!;
  assert.equal(line.label, "Today");
  assert.deepEqual(say(line), ["a 60 now 0.25", "free 60 next", "b 60 next", "free 240 next"]);
  assert.deepEqual([line.parts[0].at, line.parts[0].now!.left], ["9:00", 45 * 60]);
  assert.deepEqual(say(dayLine(day, at(0, "10:30"), tz)), ["a 60 over", "free 60 now 0.5", "b 60 next", "free 240 next"], "between two classes the moment stands in the free hour");
  assert.deepEqual(say(dayLine(day, at(0, "07:00"), tz))[0], "a 60 next 0", "before the day it waits at its start");
  for (const clock of ["07:00", "09:00", "10:00", "11:59"]) assert.equal(dayLine(day, at(0, clock), tz)!.parts.filter(p => p.now).length, 1, clock);
});

test("when today is over it is the next day that has classes, without a present moment; with none left it is today's", () => {
  const next = dayLine(day, at(0, "12:00"), tz)!;
  assert.deepEqual([next.label, say(next)], ["Tomorrow", ["free 60 next", "t 60 next", "free 300 next"]]);
  assert.equal(dayLine([c("w", 3, "09:00", "10:00")], at(0, "12:00"), tz)!.label, "Thursday, 7 Jan");
  const over = dayLine(day.slice(0, 2), at(0, "18:00"), tz)!;
  assert.deepEqual([over.label, over.parts.every(p => p.state === "over" && !p.now)], ["Today", true]);
  assert.equal(dayLine([], at(0, "09:00"), tz), null);
  assert.equal(dayLine([c("y", -1, "09:00", "10:00")], at(0, "09:00"), tz), null, "yesterday is no line");
});

test("two batches at the same time, and an evening class, still make one line that adds up", () => {
  const line = dayLine([{ ...c("x", 0, "09:00", "11:00"), section: "A · Batch 1" }, c("y", 0, "09:00", "10:00"), c("z", 0, "17:00", "18:30")], at(0, "08:00"), tz)!;
  assert.deepEqual(line.parts.map(p => p.id), ["y", "x", null, "z"]);
  assert.equal(line.parts.reduce((n, p) => n + p.minutes, 0), 9.5 * 60);
  assert.deepEqual([line.parts[1].course, line.parts[1].section], ["Subject x", "A · Batch 1"]);
});

test("a leader's figures add up to the day, and the sentence never counts more marked classes than are over", () => {
  // Three classes, two over with attendance, and one that runs now with its attendance taken already.
  const p: DayPulse = { classes: 5, held: 3, marked: 3, done: 2, unmarked: 1, scheduled: true, holiday: null };
  assert.equal(pulseWords(p), "5 classes today. 3 are over, 2 with attendance taken.");
  assert.deepEqual(pulseFigures(p).map(f => [f.label, f.value]), [["Attendance taken", 3], ["Not marked", 1], ["Still to come", 1]]);
  assert.equal(pulseFigures(p).reduce((n, f) => n + f.value, 0), p.classes);
  assert.deepEqual(pulseFigures({ ...p, unmarked: 0 }).map(f => f.value), [3, 0, 1, 1], "a class with nobody on its list is neither marked nor missed");
  for (const quiet of [null, { ...p, holiday: "Fictional day" }, { ...p, classes: 0, held: 0, marked: 0, done: 0, unmarked: 0 }]) assert.deepEqual(pulseFigures(quiet), []);
});
