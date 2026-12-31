// covers: SA-001, SA-011, SA-015, SL-002
import "../scripts/environment";
import assert from "node:assert/strict";
import { test } from "node:test";
import { termAdvice, type AttendancePlan } from "../lib/attendance-insights";
import { classesNeeded, meetsMinimum } from "../lib/attendance-math";
import { busFact, feeFact, markFact, requestFact } from "../lib/home-facts";
import { heldClasses, missWords, standWords, STUDENT_LINES, studentHomeList, studentPrompts, type ComingClass, type HomeSources } from "../lib/home-prompts";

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
const from = (s: Partial<HomeSources>): HomeSources => ({ now, timezone, query, changes: [], assignments: [], exams: [], plans: [], followUps: [], classes: [], seats: [], ...s });
const said = (s: Partial<HomeSources>) => studentPrompts(from(s)).map(p => p.what);

test("exactly 85% is not below, but the next class can't be missed", () => {
  assert.ok(meetsMinimum(17, 20, 85), "17 of 20 is exactly 85%");
  const [p] = studentPrompts(from({ plans: [plan("a", 17, 20)], classes: [lesson("a", 1, "10:00")] }));
  assert.equal(p.what, "You can't miss Subject a tomorrow");
  assert.equal(p.why, "One miss takes you to 80.9%");
  assert.equal(p.href, "/academics?q=1#subject-a");
  assert.equal(p.when, "10:00 AM");
  assert.deepEqual(said({ plans: [plan("a", 18, 20)], classes: [lesson("a", 1, "10:00")] }), [], "18 of 20 has room for one more: nothing to say");
  assert.deepEqual(said({ plans: [plan("a", 20, 20)], classes: [lesson("a", 1, "10:00")] }), [], "full attendance is not a warning");
});

test("below the minimum: the number of classes that brings them back is the smallest that does", () => {
  for (const [present, counted] of [[16, 20], [8, 10], [0, 1], [50, 60]]) {
    const n = classesNeeded(present, counted, 85)!, [p] = studentPrompts(from({ plans: [plan("a", present, counted, { remaining: 200 })], classes: [lesson("a", 2, "10:00")] }));
    assert.ok(meetsMinimum(present + n, counted + n, 85) && !meetsMinimum(present + n - 1, counted + n - 1, 85));
    assert.equal(p.what, n === 1 ? "Attend the next Subject a class" : `Attend the next ${n} Subject a classes`);
    assert.match(p.why, /^[\d.]+% now, 85% needed$/);
    assert.equal(p.when, "Wednesday, 10:00 AM");
  }
  const lost = studentPrompts(from({ plans: [plan("a", 5, 20, { remaining: 3, can_ask_condonation: true })] }))[0];
  assert.equal(lost.what, "Subject a attendance needs help");
  assert.equal(lost.why, "Ask for condonation");
  assert.equal(studentPrompts(from({ plans: [plan("a", 5, 20, { remaining: 3 })] }))[0].why, "Talk to your teacher");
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

test("work due within the week, or the next one however far; never handed in, closed or returned work", () => {
  assert.deepEqual(said({ assignments: [work("1", at(0, "23:59")), work("2", at(0, "17:00")), work("3", at(1, "09:00"))] }), ["Lab 2 is due today", "Lab 1 is due tonight", "Lab 3 is due tomorrow"]);
  assert.deepEqual(said({ assignments: [work("1", at(0, "23:59"), { submitted: true }), work("2", at(0, "08:00")), work("4", at(0, "20:00"), { result_published_at: now })] }), []);
  const week = { assignments: [work("2", at(9, "09:00")), work("1", at(3, "09:00")), work("3", at(6, "09:00"))] };
  assert.deepEqual(studentPrompts(from(week)).map(p => [p.what, p.tone]), [["Lab 1 is due on Thursday", "neutral"], ["Lab 3 is due on Sunday", "neutral"]]);
  assert.deepEqual(said({ assignments: week.assignments.slice(0, 1) }), ["Lab 2 is due on 13 Jan"], "the next deadline, with nothing nearer");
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

test("can I miss it: the number My academics gives, a warning on the edge and below, nothing without attendance", () => {
  const say = (p: AttendancePlan | undefined, c = { live: false } as { live: boolean; marked?: boolean }) => missWords(p, c)?.text ?? null;
  // 20 of 20 with 40 to come: the rest of the term decides, and My academics says the same number.
  assert.equal(say(plan("a", 20, 20)), "You can miss 9 more this term if you attend the rest");
  assert.match(plan("a", 20, 20).advice, /You are safe even if you miss 9\.$/);
  // The timetable is not published to the end: how many in a row.
  assert.equal(say(plan("a", 20, 20, { remaining: null })), "You can miss 3 more");
  assert.ok(meetsMinimum(20, 23, 85) && !meetsMinimum(20, 24, 85));
  // Ten of the 40 fall inside an approved leave: absences there are not counted, so 7 of the other 30 are the most. 9 would end below.
  assert.equal(say(plan("a", 20, 20, { excused_ahead: 10 })), "You can miss 7 more this term if you attend the rest");
  assert.ok(meetsMinimum(20 + 23, 50, 85) && !meetsMinimum(20 + 21, 50, 85));
  // A class that is over but not marked is in no figure: said beside the number, because the student may have missed it.
  assert.equal(say(plan("a", 20, 20, { unmarked: 2 })), "You can miss 9 more this term if you attend the rest. 2 classes are not marked yet");
  assert.equal(say(plan("a", 20, 20, { remaining: null, unmarked: 1 })), "You can miss 3 more. 1 class is not marked yet");
  // Home has the card's room for the number and what it leaves out; My academics says the rest.
  assert.equal(missWords(plan("a", 20, 20, { unmarked: 2 }), { live: false, brief: true })!.text, "You can miss 9 more, 2 not marked yet");
  assert.equal(say(plan("a", 17, 20)), "Don't miss it: 85.0% now", "exactly at the minimum");
  assert.equal(say(plan("a", 14, 20, { minimum: 75 })), "Don't miss it: 70.0% now", "the class's own minimum, not a built-in one");
  assert.equal(say(plan("a", 3, 3, { remaining: null })), "Missing it takes you to 75.0%", "nothing missed yet, but no room either");
  for (const quiet of [undefined, plan("a", 14, 20, { frozen: true }), plan("a", 16, 20, { status: "eligible" }), plan("a", 20, 20, { remaining: 0 })]) assert.equal(say(quiet), null);
  assert.equal(say(plan("a", 9, 10, { minimum: null })), "90.0% attendance now", "no rule set: the figure alone, no promise");
  assert.equal(say(plan("a", 0, 0)), "No attendance marked yet");
  // The class that runs now is not among the classes left; once it is marked the words are about the next one.
  assert.equal(say(plan("a", 17, 20, { remaining: 0 }), { live: true }), "Don't miss it: 85.0% now");
  assert.equal(say(plan("a", 17, 20, { remaining: 5 }), { live: true, marked: true }), "Don't miss the next one: 85.0% now");
  assert.equal(say(plan("a", 17, 20, { remaining: 0 }), { live: true, marked: true }), null);
});

test("My academics says what to do in each subject, with the same figures", () => {
  const say = (p: AttendancePlan) => standWords(p).text;
  assert.equal(say(plan("a", 20, 20)), "You can miss 9 more");
  assert.equal(say(plan("a", 20, 20, { unmarked: 2 })), "You can miss 9 more, 2 not marked yet");
  assert.equal(say(plan("a", 17, 20)), "Don't miss the next one");
  assert.equal(say(plan("a", 16, 20)), `Attend the next ${classesNeeded(16, 20, 85)}`);
  assert.equal(say(plan("a", 5, 20, { remaining: 3 })), "Talk to your teacher");
  assert.deepEqual([say(plan("a", 9, 20, { frozen: true })), say(plan("a", 20, 20, { remaining: 0 })), say(plan("a", 16, 20, { status: "eligible" }))], ["The list is closed", "No more classes this term", "Shortage excused"]);
});

const change = (id: string, day: number, clock: string, more: Record<string, unknown> = {}) => ({ id, course: `Subject ${id}`, start: at(day, clock), finish: at(day, "23:00"), room: "Room 4", change_reason: "Teacher on leave", change: "cancelled" as const, from_room: null, ...more });
const lines = (s: Partial<HomeSources>) => studentHomeList(from(s)).items.map(i => i.what);

test("two lines: what can still be done comes before what is closed, and closed work takes no line while anything else waits", () => {
  const missed = [work("old", at(-3, "10:00")), work("older", at(-9, "10:00"))], tomorrow = work("3", at(1, "22:00")), tight = ["a", "b"].map(id => plan(id, 17, 20)), classes = ["a", "b"].map((id, n) => lesson(id, 0, `1${n}:00`));
  // Two missed assignments and two subjects on the edge used to push out the one thing still to hand in.
  assert.deepEqual(lines({ assignments: [...missed, tomorrow], plans: tight, classes }), ["You can't miss Subject a today", "Lab 3 is due tomorrow"]);
  assert.deepEqual(lines({ assignments: [...missed, tomorrow] }), ["Lab 3 is due tomorrow"]);
  assert.deepEqual(lines({ assignments: missed, plans: tight.slice(0, 1), classes }), ["You can't miss Subject a today"]);
  // On a day with nothing else it is said, in one line.
  const closed = studentHomeList(from({ assignments: missed })).items;
  assert.deepEqual(closed.map(i => [i.what, i.why, i.href]), [["2 assignments overdue", "Closed. Talk to your teacher", "/assignments?q=1#todo-overdue"]]);
  assert.deepEqual(studentHomeList(from({ assignments: missed.slice(0, 1) })).items.map(i => [i.what, i.href]), [["Lab old is overdue", "/assignments/old?q=1"]]);
});

test("a class changed today is always there, as one line however many, and the next deadline stands with it", () => {
  const busy = { plans: ["a", "b", "c"].map(id => plan(id, 17, 20)), classes: ["a", "b", "c"].map((id, n) => lesson(id, 0, `1${n}:00`)), exams: [exam("e", at(2, "10:00"))],
    assignments: [work("1", at(1, "22:00")), work("old", at(-3, "10:00")), work("5", at(3, "10:00"))] };
  assert.deepEqual(lines({ ...busy, changes: [change("z", 0, "16:00")] }), ["Subject z class cancelled", "Lab 1 is due tomorrow"]);
  assert.deepEqual(lines({ changes: [change("z", 0, "16:00", { change: "time" })] }), ["Subject z class is now at 4:00 PM"]);
  assert.deepEqual(lines({ changes: [change("z", 0, "16:00", { change: "room", from_room: "Room 1" })] }), ["Subject z class moved to Room 4"]);
  const [two] = studentHomeList(from({ ...busy, changes: [change("z", 0, "16:00"), change("y", 0, "15:00", { change: "time" })] })).items;
  assert.deepEqual([two.what, two.why, two.when, two.href], ["1 class cancelled, 1 changed", "Subject y, Subject z", "Today", "/timetable?q=1&day=2027-01-04&view=day#class-schedule"]);
  assert.equal(studentHomeList(from({ changes: ["x", "y", "z"].map((id, n) => change(id, 0, `1${n + 4}:00`)) })).items[0].why, "Subject x and 2 more");
  // Tomorrow's change takes its turn by the hour, so tonight's deadline comes first.
  assert.deepEqual(studentHomeList(from({ changes: [change("z", 1, "09:00")], assignments: [work("1", at(0, "22:00"))] })).items.map(i => [i.what, i.when]), [["Lab 1 is due tonight", "By 10:00 PM"], ["Subject z class cancelled", "Tomorrow"]]);
});

test("the last line says how many more there are and opens them all; nothing is said twice or in broken words", () => {
  const s = from({ plans: ["a", "b", "c", "d"].map(id => plan(id, 17, 20)), classes: ["a", "b", "c", "d"].map((id, n) => lesson(id, 0, `1${n}:00`)), assignments: [work("1", at(0, "22:00")), work("back", at(-5, "10:00"), { submitted: true, result_published_at: at(-1, "10:00") })],
    exams: [exam("e", at(1, "10:00"))], followUps: [{ source: "record", id: "r", kind: "activity", title: "Blood camp", note: "Add the date", at: at(-2, "10:00") }] });
  const { items, rest } = studentHomeList(s);
  assert.equal(items.length, STUDENT_LINES);
  assert.deepEqual(items.map(i => i.what), ["You can't miss Subject a today", "Lab 1 is due tonight"]);
  assert.deepEqual([items[0].href, items[1].why, items[1].href], ["/academics?q=1#subject-a", "and 5 more", "/academics?q=1#needs-you"]);
  assert.deepEqual(rest.map(i => i.what), ["You can't miss Subject b today", "You can't miss Subject c today", "You can't miss Subject d today", "Subject a exam tomorrow", "Blood camp"], "the marked assignment is the latest mark below the list");
  // What the main card says is not in the list as well.
  assert.ok(!studentHomeList({ ...s, said: "a", saidExam: "e" }).items.concat(studentHomeList({ ...s, said: "a", saidExam: "e" }).rest).some(i => i.key === "attendance:a" || i.key === "exam:e"));
  assert.deepEqual(studentHomeList(s), studentHomeList({ ...s, plans: [...s.plans].reverse(), classes: [...s.classes].reverse(), assignments: [...s.assignments].reverse() }), "the order of the records does not matter");
  for (const i of [...items, ...rest]) assert.doesNotMatch(`${i.what} ${i.why} ${i.when}`, /[–—!]|undefined|null|NaN/);
});

test("the strip of facts: only what has a value, said in few words", () => {
  const here = { now, timezone, query }, bus = (next: Date, home = false) => busFact({ stop: "Fern Square", bus: "F1", from: "list", next: { at: next, home }, pickup: next }, null, here);
  assert.deepEqual(bus(at(0, "16:10"), true), { key: "bus", value: "4:10 PM", what: "Bus home from college", href: "/transport?q=1" });
  assert.deepEqual([bus(at(1, "07:25"))!.what, bus(at(3, "07:25"))!.what, bus(at(1, "16:10"), true)!.what], ["Bus tomorrow from Fern Square", "Bus Thursday from Fern Square", "Bus home tomorrow"]);
  assert.deepEqual([busFact(null, null, here), busFact(null, null, { ...here, pick: true })!.value], [null, "Pick your bus stop"]);
  const fee = (due_on: string) => feeFact({ paise: 45_000_00, open: [{ due_on }] } as unknown as Parameters<typeof feeFact>[0], here);
  assert.deepEqual([fee("2027-01-04"), fee("2027-01-30"), fee("2027-01-01")].map(f => [f!.value, f!.what, f!.soon]), [["₹45,000", "Fees due today", true], ["₹45,000", "Fees due 30 Jan", false], ["₹45,000", "Fees were due 1 Jan", true]]);
  assert.equal(feeFact({ paise: 0, open: [] } as unknown as Parameters<typeof feeFact>[0], here), null, "nothing due is not said");
  const mark = (marks: string, day: number) => ({ course: "Maths", name: "IA 1", marks, internal: true, at: at(day, "09:00") });
  assert.deepEqual(markFact([mark("not entered for you", -1), mark("24 of 30", -2)], here), { key: "mark", value: "24 of 30", what: "Maths, IA 1", href: "/marks?q=1" });
  assert.deepEqual([markFact([], here), markFact([mark("9 of 30", -90)], here)], [null, null], "a mark of another season is on its own page");
  const sent = (state: string, day: number) => requestFact([{ title: "Bonafide letter", state, note: null, href: "/cases?kind=letter", at: at(day, "09:00") }], here);
  assert.deepEqual(sent("The office is working on it", -90), { key: "request", value: "In progress", what: "Bonafide letter", href: "/cases?kind=letter&q=1" }, "still open, however old");
  assert.deepEqual([sent("Sent. The office has not opened it yet", 0)!.value, sent("Done. Your certificate is issued", -3)!.value, sent("Declined", -40)], ["Sent", "Done", null]);
});
