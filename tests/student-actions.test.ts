// covers: SA-001, SA-008, SA-011
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AttendancePlan } from "../lib/attendance-insights";
import { dayWords, studentActions, visibleActions, type ActionSources } from "../lib/student-actions";

// The pure "What needs you" list: what goes in, the documented order, one item per record, and what a cap may hide.
const now = new Date("2026-12-07T06:30:00Z"); // 12:00 in Asia/Kolkata
const at = (hours: number) => new Date(now.getTime() + hours * 3_600_000);
const work = (id: string, hours: number, more: Partial<ActionSources["assignments"][number]> = {}) =>
  ({ id, title: `Work ${id}`, course: "Signals", deadline: at(hours), accepting: hours >= 0, submitted: false, result_published_at: null, ...more });
const plan = (offering_id: string, present: number, counted: number, more: Partial<AttendancePlan> = {}): AttendancePlan => ({ offering_id, course: `Subject ${offering_id}`, present, counted,
  excused: 0, minimum: 75, minimum_source: "the exam rule", remaining: 20, advice: "", status: "not_eligible", frozen: false, can_ask_condonation: false, ...more });
const change = (id: string, hours: number, more: Partial<ActionSources["changes"][number]> = {}) => ({ id, course: "Signals", start: at(hours), finish: at(hours + 1), room: "Room 2",
  change: "cancelled" as const, change_reason: "Teacher away", from_room: null, ...more });
const exam = (id: string, hours: number, more: Partial<ActionSources["exams"][number]> = {}) => ({ id, title: "IA-2", course: "Signals", kind: "internal" as const, state: "published" as const,
  start: at(hours), finish: at(hours + 1), room: "Hall 1", change_reason: null, ...more });
const empty: ActionSources = { now, timezone: "Asia/Kolkata", query: "q=1", changes: [], assignments: [], exams: [], plans: [], next: [], followUps: [] };
const keys = (s: Partial<ActionSources>) => studentActions({ ...empty, ...s }).map(i => i.key);
const full: Partial<ActionSources> = {
  changes: [change("c1", 20), change("c2", 3, { change: "room", from_room: "Room 1" })],
  assignments: [work("late-old", -400), work("late-new", -5), work("due2", 48), work("due6", 140), work("due9", 24 * 9), work("handed", -50, { submitted: true }),
    work("marked", -90, { submitted: true, result_published_at: at(-24) }), work("marked-old", -900, { submitted: true, result_published_at: at(-24 * 15) }),
    work("marked-read", -90, { submitted: true, result_published_at: at(-30) }), work("marked-again", -90, { submitted: true, result_published_at: at(-2) })],
  exams: [exam("e1", 72), exam("e2", 24 * 20), exam("e3", -5), exam("e4", 100, { state: "draft" }), exam("e5", 90, { state: "cancelled", change_reason: "Holiday" })],
  plans: [plan("ok", 10, 10), plan("low", 5, 10), plan("lower", 2, 10), plan("edge", 8, 10), plan("none", 0, 0), plan("frozen", 1, 10, { frozen: true }),
    plan("condoned", 7, 10, { status: "eligible" }), plan("norule", 1, 10, { minimum: null })],
  next: [{ offering_id: "low", start: at(26) }],
  followUps: [{ source: "record", id: "r1", kind: "activity", title: "Tree planting", note: "Attach the certificate", at: at(-60) }, { source: "repair", id: "k1", kind: "facility", title: "Broken fan", note: null, at: at(-10) },
    { source: "read", id: "marked-read", kind: null, title: null, note: null, at: at(-29) }, { source: "read", id: "marked-again", kind: null, title: null, note: null, at: at(-60) }],
};
const order = ["class:c2", "class:c1", "work:due2", "exam:e1", "exam:e5", "work:due6", "work:late-new", "work:late-old", "attendance:lower", "attendance:low", "attendance:edge",
  "repair:k1", "record:r1", "work:marked-again", "work:marked"];

test("the documented order: soon by moment, overdue newest first, attendance lowest first, replies, then unread feedback", () => {
  assert.deepEqual(keys(full), order);
});

test("the order is total: any order of the same records, and repeated records, give the same list", () => {
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const shuffled = <T,>(items: readonly T[]) => items.map(v => ({ v, r: random() })).sort((a, b) => a.r - b.r).map(x => x.v);
  const expected = studentActions({ ...empty, ...full });
  for (let i = 0; i < 200; i++) assert.deepEqual(studentActions({ ...empty, changes: shuffled(full.changes!), assignments: shuffled(full.assignments!), exams: shuffled(full.exams!),
    plans: shuffled(full.plans!), next: full.next!, followUps: shuffled(full.followUps!) }), expected);
  assert.deepEqual(keys({ ...full, assignments: [...full.assignments!, ...full.assignments!], exams: [...full.exams!, ...full.exams!], plans: [...full.plans!, ...full.plans!] }), order);
  // Same moment, same percentage: the record id decides.
  assert.deepEqual(keys({ assignments: [work("b", 10), work("a", 10)], exams: [exam("z", 10)] }), ["exam:z", "work:a", "work:b"]);
  assert.deepEqual(keys({ plans: [plan("b", 1, 2), plan("a", 2, 4)] }), ["attendance:a", "attendance:b"]);
});

test("overdue work stays however old it is, says to ask the teacher, and a cap cannot hide it", () => {
  const [old] = studentActions({ ...empty, assignments: [work("x", -24 * 200)] });
  assert.equal(old.band, "overdue");
  assert.match(old.why, /Submissions are closed, so ask your teacher$/);
  assert.equal(old.when, "200 days late");
  const busy = studentActions({ ...empty, assignments: [work("late", -24), ...[1, 2, 3, 4, 5, 6].map(d => work(`d${d}`, d * 20))] });
  assert.deepEqual(visibleActions(busy, 4), { shown: [busy[0], busy[1], busy[2], busy[6]], more: 3 });
  assert.deepEqual(visibleActions(busy, 10), { shown: busy, more: 0 });
  assert.deepEqual(visibleActions([], 4), { shown: [], more: 0 });
});

test("each item says what, why and when in plain words and opens one page", () => {
  const items = new Map(studentActions({ ...empty, ...full }).map(i => [i.key, i]));
  const text = (key: string) => { const i = items.get(key)!; return [i.what, i.why, i.when, i.href]; };
  assert.deepEqual(text("class:c1"), ["Signals class cancelled", "Reason: Teacher away", "Tomorrow", "/timetable?q=1&day=2026-12-08&view=day&session=c1#class-details"]);
  assert.deepEqual(text("class:c2"), ["Signals class moved to Room 2", "It was in Room 1", "Today", "/timetable?q=1&day=2026-12-07&view=day&session=c2#class-details"]);
  assert.deepEqual(text("exam:e1"), ["Signals exam: IA-2", "Internal exam in Hall 1", "In 3 days", "/exams?q=1#exam-e1"]);
  assert.deepEqual(text("exam:e5"), ["Signals exam: IA-2 (cancelled)", "Do not come for it. Reason: Holiday", "In 4 days", "/exams?q=1#exam-e5"]);
  assert.deepEqual(text("work:due2"), ["Work due2", "Signals. Not handed in yet", "Due in 2 days", "/assignments/due2?q=1"]);
  assert.deepEqual(text("attendance:low"), ["Subject low attendance", "5 of 10 classes, below the 75% the exam needs", "Next class tomorrow", "/academics?q=1#subject-low"]);
  assert.deepEqual(text("attendance:edge").slice(1, 3), ["Missing the next class takes you below the 75% the exam needs, until you catch up", "No class is scheduled"]);
  assert.deepEqual(text("record:r1"), ["Tree planting", "Sent back to you. To fix: Attach the certificate", "2 days ago", "/activity-points?q=1#record-r1"]);
  assert.deepEqual(text("repair:k1").slice(1), ["Marked as fixed. Confirm it, or reopen it", "Today", "/cases?q=1&kind=facility&item=k1"]);
  for (const i of items.values()) assert.doesNotMatch(`${i.what} ${i.why} ${i.when}`, /\brisk|score|warning|poor|weak|undefined|null|NaN/i);
  // Condonation is one item with its subject, not a second one.
  const [ask] = studentActions({ ...empty, plans: [plan("c", 7, 10, { status: "condonable", can_ask_condonation: true })] });
  assert.deepEqual([ask.why, ask.href], ["7 of 10 classes, below the 75% the exam needs. You can ask for condonation", "/eligibility?q=1"]);
  const [tight] = studentActions({ ...empty, plans: [plan("t", 3, 4, { remaining: 1 })] });
  assert.equal(tight.why, "You can't miss any class now. The exam needs 75%");
});

test("classes cancelled together are one item for the day; different days and reasons stay apart", () => {
  const holiday = { change_reason: "Holiday: Fictional day" };
  const items = studentActions({ ...empty, changes: [change("a", 2, holiday), change("b", 4, holiday), change("c", 22, holiday), change("d", 5)] });
  assert.deepEqual(items.map(i => i.what), ["2 classes cancelled", "Signals class cancelled", "Signals class cancelled"]);
  assert.equal(items[0].href, "/timetable?q=1&day=2026-12-07&view=day#class-schedule");
  assert.deepEqual(studentActions({ ...empty, changes: [change("d", 5), change("c", 22, holiday), change("b", 4, holiday), change("a", 2, holiday), change("a", 2, holiday)] }), items, "any order, and repeats, give the same items");
});

test("days are college days, and nothing in gives nothing out", () => {
  const late = new Date("2026-12-07T18:00:00Z"); // 23:30 in Asia/Kolkata
  assert.equal(dayWords(new Date("2026-12-07T19:00:00Z"), late, "Asia/Kolkata"), "Tomorrow");
  assert.equal(dayWords(new Date("2026-12-07T19:00:00Z"), late, "UTC"), "Today");
  assert.equal(dayWords(at(-24), now, "Asia/Kolkata"), "Yesterday");
  assert.deepEqual(studentActions(empty), []);
});
