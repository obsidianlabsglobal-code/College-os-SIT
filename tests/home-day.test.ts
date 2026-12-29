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
const say = (line: ReturnType<typeof dayLine>) => line!.blocks.map(p => `${p.id} ${p.at} ${p.minutes} ${p.state}`);

test("the classes of the day in order, each with its time and whether it is over, on now or still to come", () => {
  const line = dayLine(day, at(0, "09:15"), tz)!;
  assert.equal(line.label, "Today");
  assert.deepEqual(say(line), ["a 9:00 AM 60 now", "b 11:00 AM 60 next"]);
  assert.deepEqual(dayLine(day, at(0, "10:30"), tz)!.blocks.map(b => b.state), ["over", "next"]);
});

test("when today is over it is the next day that has classes; with none left it is today's", () => {
  const next = dayLine(day, at(0, "12:00"), tz)!;
  assert.deepEqual([next.label, say(next)], ["Tomorrow", ["t 10:00 AM 60 next"]]);
  assert.equal(dayLine([c("w", 3, "09:00", "10:00")], at(0, "12:00"), tz)!.label, "Thursday, 7 Jan");
  const over = dayLine(day.slice(0, 2), at(0, "18:00"), tz)!;
  assert.deepEqual([over.label, over.blocks.every(p => p.state === "over")], ["Today", true]);
  assert.equal(dayLine([], at(0, "09:00"), tz), null);
  assert.equal(dayLine([c("y", -1, "09:00", "10:00")], at(0, "09:00"), tz), null, "yesterday is no line");
});

test("two batches at one time both stand there with their own times", () => {
  const line = dayLine([{ ...c("x", 0, "09:00", "11:00"), section: "A · Batch 1" }, c("y", 0, "09:00", "10:00"), c("z", 0, "17:00", "18:30")], at(0, "08:00"), tz)!;
  assert.deepEqual([say(line), line.blocks[1].section], [["y 9:00 AM 60 next", "x 9:00 AM 120 next", "z 5:00 PM 90 next"], "A · Batch 1"]);
});

test("the drawing: every class says its name; a phone names the next two that the card does not, and only those", async () => {
  // Style sheets are only class names here.
  registerHooks({ load: (url, context, next) => url.endsWith(".css") ? { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) })", shortCircuit: true } : next(url, context) });
  const { DayLine: Drawn } = await import("../app/home/day-line");
  const draw = (classes: DayClass[], said?: string, now = "09:15") => renderToStaticMarkup(createElement(Drawn, { line: dayLine(classes, at(0, now), tz)!, said }));
  const full = ["Mathematics for Electrical Engineering Stream 1", "Constitution of India, Professional Ethics and Human Rights", "Physics for Electrical Engineering", "Elements of Mechanical Engineering", "Programming Fundamentals and Computational Thinking Laboratory", "Communicative English"]
    .map((course, n): DayClass => ({ ...c(String(n), 0, `${String(8 + n).padStart(2, "0")}:00`, `${String(8 + n).padStart(2, "0")}:55`), course, code: n === 3 ? "ME15" : null }));
  const html = draw(full, full[1].course), items = [...html.matchAll(/<li ([^>]*)>(.*?)<\/li>/g)], shown = (words: string) => words.replace(/<span (class="sr-only"|data-words="phone")>.*?<\/span>/g, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  assert.deepEqual(items.map(m => shown(m[2])), ["Mathematics 8:00 AM", "Constitution of India Now", "Physics 10:00", "ME15 11:00", "Programming Fundamentals Lab 12:00 PM", "Communicative English 1:00"], "no block without words, and the row says once where the afternoon begins");
  assert.ok(full.every(x => html.includes(x.course)), "and its whole name for those who listen");
  assert.match(html, /10:00<span data-words="phone"> AM<\/span>/, "a phone shows only two of them, so there each says it");
  assert.deepEqual(items.map(m => /data-phone/.test(m[1])), [false, false, true, true, false, false]);
  assert.match(html, new RegExp(`data-hue="${subjectHue(full[1].course)}"[^>]*aria-current="time"`), "a subject has the timetable's colour");
  assert.deepEqual([...draw(full, "An exam").matchAll(/<li ([^>]*)>/g)].map(m => /data-phone/.test(m[1])), [false, true, true, false, false, false], "a card about something else leaves the class of now to the list");
  assert.equal(draw(day.slice(1, 2), "Subject a"), "", "one class is said in the card itself");
  assert.match(draw(day, "Subject b", "10:30"), /data-said="true"/, "nothing left to list on a phone");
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
