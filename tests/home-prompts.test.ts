// covers: SA-001, SA-011, SA-015, SL-002
import "../scripts/environment";
import assert from "node:assert/strict";
import { test } from "node:test";
import { termAdvice, type AttendancePlan } from "../lib/attendance-insights";
import { classesNeeded, meetsMinimum } from "../lib/attendance-math";
import { heldClasses, LIST, PROMPTS, studentHomeList, studentPrompts, type ComingClass, type HomeSources } from "../lib/home-prompts";

// The student's home list as a pure function: the wording, the order, and the edge cases (85% exactly, nothing counted, a cancelled class, a
// holiday, a class that is over). Monday 4 January 2027, 9:00 in the morning in India.
const now = new Date("2027-01-04T03:30:00Z"), timezone = "Asia/Kolkata", query = "q=1";
const at = (day: number, clock: string) => new Date(Date.parse(`2027-01-04T${clock}:00+05:30`) + day * 86_400_000);
const plan = (id: string, present: number, counted: number, more: Partial<AttendancePlan> = {}): AttendancePlan => {
  const remaining = more.remaining === undefined ? 40 : more.remaining, minimum = more.minimum === undefined ? 85 : more.minimum;
  return { offering_id: id, course: `Subject ${id}`, present, counted, excused: 0, minimum, minimum_source: "the exam rule", remaining, status: null, frozen: false, can_ask_condonation: false,
    advice: termAdvice(present, counted, remaining, minimum, 75), ...more };
};
const lesson = (id: string, day: number, clock: string, more: Partial<ComingClass> = {}): ComingClass => ({ id: `${id}-${day}-${clock}`, offering_id: id, course: `Subject ${id}`, section: "A", room: "Room 1", teacher: "T",
  substitute: null, start: at(day, clock), finish: new Date(at(day, clock).getTime() + 3_600_000), holiday: null, ...more });
const work = (id: string, deadline: Date, more: Record<string, unknown> = {}) => ({ id, title: `Lab ${id}`, course: "Subject a", deadline, accepting: deadline > now, submitted: false, result_published_at: null as Date | null, ...more });
const exam = (id: string, start: Date, more: Record<string, unknown> = {}) => ({ id, title: "IA 2", course: "Subject a", kind: "internal" as const, state: "published" as const, start, finish: new Date(start.getTime() + 5_400_000), room: "Room 9",
  change_reason: null, ...more });
const from = (s: Partial<HomeSources>): HomeSources => ({ now, timezone, query, changes: [], assignments: [], exams: [], plans: [], followUps: [], classes: [], seats: [], bus: null, ...s });
const said = (s: Partial<HomeSources>) => studentPrompts(from(s)).map(p => p.what);

test("exactly 85% is not below, but the next class can't be missed", () => {
  assert.ok(meetsMinimum(17, 20, 85), "17 of 20 is exactly 85%");
  const [p] = studentPrompts(from({ plans: [plan("a", 17, 20)], classes: [lesson("a", 1, "10:00")] }));
  assert.equal(p.what, "You can't miss Subject a tomorrow");
  assert.equal(p.why, "Missing it takes you from 85.0% to 80.9%, below the 85% the exam needs");
  assert.equal(p.href, "/academics?q=1#subject-a");
  assert.equal(p.when, "10:00 AM");
  assert.deepEqual(said({ plans: [plan("a", 18, 20)], classes: [lesson("a", 1, "10:00")] }), [], "18 of 20 has room for one more: nothing to say");
  assert.deepEqual(said({ plans: [plan("a", 20, 20)], classes: [lesson("a", 1, "10:00")] }), [], "full attendance is not a warning");
  assert.match(studentPrompts(from({ plans: [plan("a", 17, 20, { remaining: 1 })], classes: [lesson("a", 0, "10:00")] }))[0].why, /none to spare this term$/);
});

test("below the minimum: the number of classes that brings them back is the smallest that does", () => {
  for (const [present, counted] of [[16, 20], [8, 10], [0, 1], [50, 60]]) {
    const n = classesNeeded(present, counted, 85)!, [p] = studentPrompts(from({ plans: [plan("a", present, counted, { remaining: 200 })], classes: [lesson("a", 2, "10:00")] }));
    assert.ok(meetsMinimum(present + n, counted + n, 85) && !meetsMinimum(present + n - 1, counted + n - 1, 85));
    assert.equal(p.what, n === 1 ? "Attend the next Subject a class" : `Attend the next ${n} Subject a classes`);
    assert.match(p.why, new RegExp(`^That brings you back to 85%\\. You are at [\\d.]+% now, ${present} of ${counted} class${counted === 1 ? "" : "es"}$`));
    assert.equal(p.when, "Next class on Wednesday, 10:00 AM");
  }
  const lost = studentPrompts(from({ plans: [plan("a", 5, 20, { remaining: 3, can_ask_condonation: true })] }))[0];
  assert.equal(lost.what, "Subject a attendance needs help");
  assert.equal(lost.why, termAdvice(5, 20, 3, 85, 75), "the words are the ones My academics shows");
  assert.equal(lost.href, "/eligibility?q=1");
  assert.equal(studentPrompts(from({ plans: [plan("a", 5, 20, { remaining: null })] }))[0].what, `Attend the next ${classesNeeded(5, 20, 85)} Subject a classes`);
});

test("nothing is said about attendance with no class counted, no rule, a frozen list or an approved condonation", () => {
  const classes = [lesson("a", 1, "10:00")];
  for (const quiet of [plan("a", 0, 0), plan("a", 1, 20, { minimum: null }), plan("a", 1, 20, { frozen: true }), plan("a", 16, 20, { status: "eligible" })])
    assert.deepEqual(said({ plans: [quiet], classes }), []);
  assert.deepEqual(said({}), [], "a student who left has no records at all, so nothing is said");
});

test("a class on a holiday, a class that is over and a class that has begun are never the class to attend", () => {
  const plans = [plan("a", 17, 20)];
  assert.deepEqual(said({ plans, classes: [lesson("a", 1, "10:00", { holiday: "Founders' day" }), lesson("a", 3, "10:00")] }), ["You can't miss Subject a on Thursday"]);
  assert.deepEqual(said({ plans, classes: [lesson("a", 0, "07:00"), lesson("a", 0, "08:30"), lesson("a", 0, "14:00")] }), ["You can't miss Subject a today"], "7:00 is over, 8:30 has begun");
  assert.deepEqual(heldClasses([lesson("a", 0, "07:00"), lesson("a", 0, "08:30"), lesson("a", 1, "10:00", { holiday: "H" })], now).map(c => c.id), ["a-0-08:30"]);
  assert.deepEqual(said({ plans, classes: [] }), ["You can't miss the next Subject a class"], "no class in the timetable: no day is invented");
});

test("work due: tonight, today and tomorrow; never handed in, closed, returned or later work", () => {
  assert.deepEqual(said({ assignments: [work("1", at(0, "23:59")), work("2", at(0, "17:00")), work("3", at(1, "09:00"))] }), ["Lab 2 is due today", "Lab 1 is due tonight", "Lab 3 is due tomorrow"]);
  assert.deepEqual(said({ assignments: [work("1", at(0, "23:59"), { submitted: true }), work("2", at(0, "08:00")), work("3", at(2, "09:00")), work("4", at(0, "20:00"), { result_published_at: now })] }), []);
});

test("an exam within three days, with the student's own seat only when it is ready", () => {
  const seat = { sitting_id: "e", ready: true, room: "Hall B", location: "Block B", row: 2, seat: 12 }, soon = exam("e", at(2, "10:00"));
  const prompt = (seats: HomeSources["seats"], e = soon) => studentPrompts(from({ exams: [e], seats }))[0];
  assert.deepEqual([prompt([seat]).what, prompt([seat]).why, prompt([seat]).when, prompt([seat]).href],
    ["Subject a exam in 2 days", "Your seat is ready: Hall B, row 2, seat 12", "10:00 AM", "/exams?q=1#exam-e"]);
  assert.equal(prompt([]).why, "IA 2 in Room 9");
  assert.equal(prompt([{ ...seat, ready: false, room: null, row: null, seat: null }]).why, "Your seat is being changed. Look at Examinations before you go");
  assert.equal(prompt([{ ...seat, ready: false, lost: true }]).why, "You have no seat yet. Ask the exam office before the exam");
  assert.equal(prompt([seat], exam("e", at(0, "08:30"))).what, "Subject a exam is on now");
  assert.deepEqual(said({ exams: [exam("x", at(4, "10:00")), exam("y", at(0, "06:00")), exam("z", at(1, "10:00"), { state: "cancelled" })] }), [], "too far, over, or cancelled");
});

test("the bus: only on a day with a class still to come, and only while it can be caught", () => {
  const bus = { code: "7", stop: "Main Gate", planned: 11 * 60, expected: null, passed: false, evening: null }, classes = [lesson("a", 0, "12:00")];
  const [p] = studentPrompts(from({ bus, classes }));
  assert.deepEqual([p.what, p.why, p.when, p.href], ["Your bus leaves Main Gate at 11:00 AM", "Bus 7. Planned time from the bus list", "In 2 h 0 min", "/transport?q=1"]);
  assert.deepEqual(said({ bus: { ...bus, expected: at(0, "09:12").toISOString() }, classes }), ["Your bus leaves Main Gate at 9:12 AM"]);
  for (const quiet of [{ bus, classes: [] }, { bus, classes: [lesson("a", 1, "12:00")] }, { bus, classes: [lesson("a", 0, "12:00", { holiday: "H" })] }, { bus, classes: [lesson("a", 0, "07:00")] },
    { bus: { ...bus, planned: 8 * 60 }, classes }, { bus: { ...bus, planned: 13 * 60 }, classes }, { bus: { ...bus, planned: null }, classes }, { bus: { ...bus, passed: true }, classes }]) assert.deepEqual(said(quiet), []);
  assert.deepEqual(said({ bus: { ...bus, evening: { departure: 10 * 60 } }, classes: [lesson("a", 0, "07:00")] }), ["Your bus home leaves college at 10:00 AM"]);
});

test("at most three prompts, earliest first, and attendance never takes all three", () => {
  const s = from({ plans: ["a", "b", "c", "d"].map(id => plan(id, 17, 20)), classes: ["a", "b", "c", "d"].map((id, n) => lesson(id, 0, `1${n}:00`)), assignments: [work("1", at(0, "22:00"))], exams: [exam("e", at(1, "10:00"))] });
  assert.deepEqual(studentPrompts(s).map(p => p.key), ["attendance:a", "attendance:b", "work:1"]);
  const { items, prompts, more } = studentHomeList(s);
  assert.equal(prompts.length, PROMPTS);
  assert.deepEqual(items.map(i => i.what), ["You can't miss Subject a today", "You can't miss Subject b today", "Lab 1 is due tonight", "Subject a exam: IA 2", "2 more subjects need your attendance"]);
  assert.equal(items.length, LIST);
  assert.equal(more, 0);
  assert.deepEqual(studentHomeList(s), studentHomeList({ ...s, plans: [...s.plans].reverse(), classes: [...s.classes].reverse() }), "the order of the records does not matter");
});

test("a cancelled class today leads, each record is one line, and overdue work is never cut off", () => {
  const change = { id: "c1", course: "Subject b", start: at(0, "11:00"), finish: at(0, "12:00"), room: "Room 1", change_reason: "Teacher on leave", change: "cancelled" as const, from_room: null };
  const s = from({ changes: [change], plans: [plan("a", 17, 20)], classes: [lesson("a", 1, "10:00")], assignments: [work("1", at(1, "22:00")), work("old", at(-3, "10:00")), work("older", at(-9, "10:00")),
    work("5", at(3, "10:00")), work("6", at(4, "10:00")), work("7", at(5, "10:00"))] });
  const { items, more } = studentHomeList(s, [{ key: "notices", what: "2 new notices", why: "", when: "", tone: "info", at: null, href: "/notices" }]);
  assert.deepEqual(items.map(i => i.what), ["Subject b class cancelled", "You can't miss Subject a tomorrow", "Lab 1 is due tomorrow", "Lab 5", "2 assignments are past their deadline"]);
  assert.equal(new Set(items.map(i => i.key)).size, items.length);
  assert.equal(more, 3, "labs 6 and 7 and the notices");
  for (const i of items) assert.doesNotMatch(`${i.what} ${i.why} ${i.when}`, /[–—!]|undefined|null|NaN/);
});
