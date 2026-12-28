// covers: SA-001, FC-001
import "../scripts/environment";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { subjectHue } from "../lib/areas";
import { dayLine, type DayClass } from "../lib/home-day";
import { pulseFigures, pulseWords, type DayPulse } from "../lib/home-staff";

// The line of the day as a pure function. Monday 4 January 2027 in India.
const tz = "Asia/Kolkata", at = (day: number, clock: string) => new Date(Date.parse(`2027-01-04T${clock}:00+05:30`) + day * 86_400_000);
const c = (id: string, day: number, from: string, to: string): DayClass => ({ id, course: `Subject ${id}`, start: at(day, from), finish: at(day, to) });
const day = [c("b", 0, "11:00", "12:00"), c("a", 0, "09:00", "10:00"), c("t", 1, "10:00", "11:00")];
const say = (line: ReturnType<typeof dayLine>) => line!.blocks.map(p => `${p.id} ${p.minutes} ${p.state} ${p.from}+${p.wide}`);

test("each class stands at its hour in the college day, eight to five, and the present moment stands on the same scale", () => {
  const line = dayLine(day, at(0, "09:15"), tz)!;
  assert.equal(line.label, "Today");
  assert.deepEqual(say(line), ["a 60 now 11.11+11.11", "b 60 next 33.33+11.11"]);
  assert.deepEqual([line.blocks[0].at, line.now], ["9:00", { at: 13.89, left: 7.75 * 3600 }]);
  assert.deepEqual([line.hours[0], line.hours.at(-1), line.hours.length], [{ label: "8 AM", at: 0, main: true }, { label: "5 PM", at: 100, main: true }, 10]);
  assert.deepEqual(line.hours.filter(h => h.main).map(h => h.label), ["8 AM", "11 AM", "2 PM", "5 PM"], "a phone has room for four");
  assert.deepEqual(say(dayLine(day, at(0, "10:30"), tz)).map(x => x.split(" ")[2]), ["over", "next"]);
  assert.equal(dayLine(day, at(0, "07:00"), tz)!.now, null, "before the day begins nothing marks the moment");
});

test("when today is over it is the next day that has classes, without a present moment; with none left it is today's", () => {
  const next = dayLine(day, at(0, "12:00"), tz)!;
  assert.deepEqual([next.label, say(next), next.now], ["Tomorrow", ["t 60 next 22.22+11.11"], null]);
  assert.equal(dayLine([c("w", 3, "09:00", "10:00")], at(0, "12:00"), tz)!.label, "Thursday, 7 Jan");
  const over = dayLine(day.slice(0, 2), at(0, "18:00"), tz)!;
  assert.deepEqual([over.label, over.blocks.every(p => p.state === "over"), over.now], ["Today", true, null]);
  assert.equal(dayLine([], at(0, "09:00"), tz), null);
  assert.equal(dayLine([c("y", -1, "09:00", "10:00")], at(0, "09:00"), tz), null, "yesterday is no line");
});

test("an early or evening class stretches the day; classes all outside it get a short day of their own", () => {
  const hours = (from: string, to: string, more: DayClass[] = []) => { const h = dayLine([c("x", 0, from, to), ...more], at(0, "00:00"), tz)!.hours; return `${h[0].label} to ${h.at(-1)!.label}`; };
  assert.deepEqual([hours("10:00", "11:00"), hours("07:30", "08:30"), hours("17:00", "18:30", [c("m", 0, "09:00", "10:00")])], ["8 AM to 5 PM", "7 AM to 5 PM", "8 AM to 7 PM"]);
  assert.deepEqual([hours("01:37", "02:32"), hours("18:00", "20:00"), hours("22:00", "23:30")], ["12 AM to 4 AM", "5 PM to 9 PM", "9 PM to 1 AM"]);
});

test("one, five and seven classes and two batches at one time: nothing lies over anything else and nothing leaves the line", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => c(`k${i}`, 0, `${String(8 + i).padStart(2, "0")}:15`, `${String(9 + i).padStart(2, "0")}:10`));
  const batches = [{ ...c("x", 0, "09:00", "11:00"), section: "A · Batch 1" }, c("y", 0, "09:00", "10:00"), c("z", 0, "17:00", "18:30")];
  for (const classes of [many(1), many(5), many(7), batches]) {
    const { blocks } = dayLine(classes, at(0, "08:30"), tz)!;
    assert.equal(blocks.length, classes.length);
    blocks.forEach((b, i) => { assert.ok(b.from >= 0 && b.from + b.wide <= 100.01, b.id); assert.ok(!i || blocks[i - 1].from + blocks[i - 1].wide <= b.from + .01, b.id); });
  }
  const line = dayLine(batches, at(0, "08:00"), tz)!;
  assert.deepEqual([line.blocks.map(p => p.id), line.blocks[1].at, line.blocks[1].section], [["y", "x", "z"], "10:00", "A · Batch 1"], "the second batch follows the first");
});

test("the drawing: the mark is above the strip and holds no name, a phone gets the strip only from two classes on, a subject has the timetable's colour", async () => {
  // Style sheets are only class names here.
  registerHooks({ load: (url, context, next) => url.endsWith(".css") ? { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) })", shortCircuit: true } : next(url, context) });
  const { DayLine: Drawn } = await import("../app/home/day-line");
  const draw = (classes: DayClass[]) => renderToStaticMarkup(createElement(Drawn, { line: dayLine(classes, at(0, "09:15"), tz)! }));
  assert.match(draw(day.slice(1, 2)), /data-one="true"/);
  const html = draw(day);
  assert.doesNotMatch(html, /data-one/);
  assert.ok(html.indexOf('aria-hidden="true" style="--at') < html.indexOf("<ol"), "the mark is not inside a class");
  assert.match(html, new RegExp(`data-hue="${subjectHue("Subject a")}"[^>]*aria-current="time"`));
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
