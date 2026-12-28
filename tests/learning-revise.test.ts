// covers: PL-004, PL-007
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { changeLearning, myLearning, studyPlanCalendar } from "../lib/learning";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

// PL-007 revising a personal deck and PL-004 the study plan as a calendar file. Fictional fixtures only.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const i = fixtures.institution;
const as = (alias: string, role: Scope["role"], institution = i): Scope => ({ institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });
const clean = async (student: string) => {
  for (const table of ["study_block", "learning_goal", "flashcard"])
    await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND student_id=$2`, [i, student]);
};

test("a student edits and removes their own cards and renames a deck; nobody else can", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student");
  await Promise.all([clean(asha.account), clean(neel.account)]);
  try {
    const card = await changeLearning(asha, { operation: "card-add", deck: "Signals", front: "Nyquist rate?", back: "Twice the frequency." });
    const other = await changeLearning(asha, { operation: "card-add", deck: "Signals", front: "Aliasing?", back: "Folding of high frequencies." });
    await changeLearning(asha, { operation: "card-review", card, knew: true });
    const before = (await myLearning(asha))!.cards.find(c => c.id === card)!;

    // Editing keeps the review box and due date.
    await changeLearning(asha, { operation: "card-edit", card, deck: "Signals", front: "Nyquist rate of a signal?", back: "Twice the highest frequency." });
    const edited = (await myLearning(asha))!.cards.find(c => c.id === card)!;
    assert.deepEqual([edited.front, edited.back, edited.box, edited.due], ["Nyquist rate of a signal?", "Twice the highest frequency.", before.box, before.due]);
    for (const who of [neel, as("faculty", "faculty"), as("tenant", "student", fixtures.otherInstitution)]) {
      await assert.rejects(changeLearning(who, { operation: "card-edit", card, deck: "Mine", front: "x", back: "y" }), /unavailable|out of date|can do this/);
      await assert.rejects(changeLearning(who, { operation: "card-remove", card }), /unavailable|out of date|can do this/);
      await assert.rejects(changeLearning(who, { operation: "deck-rename", deck: "Signals", name: "Taken" }), /unavailable|out of date|can do this/);
    }
    await assert.rejects(changeLearning(asha, { operation: "card-edit", card, deck: "Signals", front: " ", back: "y" }), "an empty front is refused");
    assert.equal((await myLearning(asha))!.cards.find(c => c.id === card)!.front, "Nyquist rate of a signal?", "a refused edit changes nothing");

    // Renaming moves every card of the deck; the same name or an unknown deck is refused.
    await assert.rejects(changeLearning(asha, { operation: "deck-rename", deck: "Signals", name: "Signals" }), /unavailable|out of date|can do this/);
    await assert.rejects(changeLearning(asha, { operation: "deck-rename", deck: "No such deck", name: "New" }), /unavailable|out of date|can do this/);
    await changeLearning(asha, { operation: "deck-rename", deck: "Signals", name: "Signals and systems" });
    assert.deepEqual((await myLearning(asha))!.cards.map(c => c.deck), ["Signals and systems", "Signals and systems"]);

    // Removing deletes only that card.
    await changeLearning(asha, { operation: "card-remove", card: other });
    await assert.rejects(changeLearning(asha, { operation: "card-remove", card: other }), /unavailable|out of date|can do this/);
    assert.deepEqual((await myLearning(asha))!.cards.map(c => c.id), [card]);
    const { rows } = await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND actor_id=$2 AND action IN ('learning.card-edit','learning.card-remove','learning.deck-rename')",
      [i, asha.account]);
    assert.deepEqual(new Set(rows.map(r => r.action)), new Set(["learning.card-edit", "learning.card-remove", "learning.deck-rename"]));
  } finally {
    await clean(asha.account);
  }
});

test("the study plan downloads as a calendar file with only the owner's current blocks", async () => {
  const asha = as("student", "student"), neel = as("outsider", "student");
  await Promise.all([clean(asha.account), clean(neel.account)]);
  const ist = (offset: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + offset * 86400000));
  try {
    const goal = await changeLearning(asha, { operation: "goal-add", title: "Revise circuits, part 2" });
    const kept = await changeLearning(asha, { operation: "plan-add", day: ist(1), start: "18:30", minutes: 60, topic: "Thevenin; Norton problems", goal });
    const done = await changeLearning(asha, { operation: "plan-add", day: ist(2), start: "07:15", minutes: 30, topic: "Flashcards" });
    const removed = await changeLearning(asha, { operation: "plan-add", day: ist(3), start: "20:00", minutes: 45, topic: "Removed block" });
    await changeLearning(asha, { operation: "plan-done", block: done });
    await changeLearning(asha, { operation: "plan-remove", block: removed });
    await changeLearning(neel, { operation: "plan-add", day: ist(1), start: "09:00", minutes: 45, topic: "Neel's own block" });

    const ics = (await studyPlanCalendar(asha, new Date("2026-11-30T07:00:00Z")))!;
    assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n") && ics.endsWith("END:VCALENDAR\r\n"));
    assert.ok(!/[^\r]\n/.test(ics), "every line ends with CRLF");
    assert.ok(ics.split("\r\n").every(line => Buffer.byteLength(line) <= 75), "long lines are folded");
    const events = ics.split("BEGIN:VEVENT").slice(1);
    assert.equal(events.length, 2, "removed blocks and other students' blocks are left out");
    const first = events[0].replace(/\r\n /g, "");
    assert.match(first, new RegExp(`UID:${kept}@study-plan.nexus`));
    assert.match(first, new RegExp(`DTSTART;TZID=Asia/Kolkata:${ist(1).replace(/-/g, "")}T183000`));
    assert.match(first, /DURATION:PT60M/);
    assert.match(first, /SUMMARY:Study: Thevenin\\; Norton problems/, "text is escaped");
    assert.match(first, /DESCRIPTION:Revision for your goal: Revise circuits\\, part 2/);
    assert.match(events[1], /SUMMARY:Done: Flashcards/);
    assert.match(ics, /DTSTAMP:20261130T070000Z/);
    assert.ok(!ics.includes("Neel's own block") && !ics.includes("Removed block"));

    for (const who of [as("faculty", "faculty"), as("tenant", "admin")]) assert.equal(await studyPlanCalendar(who), null);
    assert.equal((await studyPlanCalendar(as("tenant", "student", fixtures.otherInstitution)))!.split("BEGIN:VEVENT").length, 1, "another college sees none of it");
  } finally {
    await Promise.all([clean(asha.account), clean(neel.account)]);
  }
});
