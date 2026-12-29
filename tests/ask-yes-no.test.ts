// covers: ID-004, ID-014
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { ask } from "../lib/ask";
import { dayWriter, plusDays } from "../lib/ask/dates";
import { yesNo } from "../lib/ask/yes-no";
import { createRequest, requestPage, takeBackRequest } from "../lib/connected";
import { cases, openCase, takeBackLetter } from "../lib/cases";
import { db } from "../lib/db";
import { requestFact } from "../lib/home-facts";
import { sentRequests } from "../lib/student-facts";
import { fixtures as f } from "../scripts/fixtures";
import { classroom, type Classroom } from "./aura-attendance-support";

// A yes or a no under the question it answers, and the questions whose value the app already keeps.
const i = f.institution, id = { exam: randomUUID(), test: randomUUID(), quiz: randomUUID(), sent: randomUUID(), open: randomUUID(), holiday: randomUUID(), note: randomUUID() };
let room: Classroom, today = "", on: (n: number) => string, late = "", signals = ""; const undo: string[] = [];
const q = (sql: string, params: unknown[] = []) => room.owner.query(sql, params), reply = async (words: string) => ask(room.student, words);
const heading = async (words: string) => { const { answer } = await reply(words); return [answer?.title, answer?.summary.match(/^\w+/)?.[0]]; };

before(async () => {
  room = await classroom([{ name: "Signals and Systems", present: 8, absent: 2 }, { name: "Control Systems", present: 9, absent: 1 }], { endsIn: 60 });
  today = (await q("SELECT to_char(now() AT TIME ZONE 'Asia/Kolkata','YYYY-MM-DD') AS d")).rows[0].d; const { day } = dayWriter(today, "Asia/Kolkata"); on = n => day(plusDays(today, n));
  // Tomorrow: signals at 9, control cancelled at 11. Yesterday: signals missed, control marked late.
  signals = await room.session(0, 1, "published", { at: 540, length: 60 }); await room.session(1, 1, "cancelled", { at: 660, length: 60 });
  await room.session(0, -1, "conducted", { at: 540, length: 60, mark: "absent" }); late = await room.session(1, -1, "conducted", { at: 660, length: 60, mark: "present" });
  await q("UPDATE class_attendance_mark SET observed_late=true WHERE session_id=$1", [late]);
  await q(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,room_id,invigilator_id,kind,title,slot,state,source,created_by,published_at) SELECT $1,$2,$3,$4,room_id,$5,'internal','IA-2',tstzrange(((now() AT TIME ZONE 'Asia/Kolkata')::date+9+time '10:00') AT TIME ZONE 'Asia/Kolkata',((now() AT TIME ZONE 'Asia/Kolkata')::date+9+time '11:00') AT TIME ZONE 'Asia/Kolkata','[)'),'published','Fictional',$6,now() FROM class_session WHERE id=$7`,
    [i, id.exam, room.offerings[1], room.section, room.teacher.account, room.admin, signals]);
  for (const [key, name, most, got] of [["test", "IA-1", 25, 18], ["quiz", "Lab 1", 10, 7]] as const) {
    await q("INSERT INTO internal_assessment (institution_id,id,offering_id,name,max_marks,created_by,published_by,published_at) VALUES ($1,$2,$3,$4,$5,$6,$6,now()-CASE WHEN $4='Lab 1' THEN interval '2 days' ELSE interval '0' END)", [i, id[key], room.offerings[1], name, most, room.teacher.account]);
    await q("INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,absent,recorded_by) VALUES ($1,$2,$3,1,$4,false,$5)", [i, id[key], room.student.account, got, room.teacher.account]);
  }
  await q("INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at) VALUES ($1,$2,$3,'Problem set 1','Fictional',now()+interval '1 day',10,now()),($1,$4,$3,'Lab record zeta','Fictional',now()+interval '4 days',10,now())", [i, id.sent, room.offerings[0], id.open]);
  await q("INSERT INTO submission (institution_id,id,assignment_id,student_id,body,submitted_at,request_id) VALUES ($1,gen_random_uuid(),$2,$3,'Fictional',now(),gen_random_uuid())", [i, id.sent, room.student.account]);
  await q("INSERT INTO calendar_entry (institution_id,id,title,kind,starts_on,ends_on,created_by) VALUES ($1,$2,'Fictional Day','holiday',$3,$3,$4)", [i, id.holiday, plusDays(today, 2), room.admin]);
});
after(async () => {
  try {
    await q("DELETE FROM notification WHERE entity_id=ANY($1::uuid[])", [undo]); await q("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1::uuid[]))", [undo]); await q("DELETE FROM audit_event WHERE entity_id=ANY($1::uuid[])", [undo]);
    await q("DELETE FROM service_request WHERE student_id=$1", [room.student.account]); await q("DELETE FROM case_record WHERE opened_by=$1", [room.student.account]);
    await q("DELETE FROM submission WHERE student_id=$1", [room.student.account]); await q("DELETE FROM assignment WHERE id=ANY($1::uuid[])", [[id.sent, id.open]]); await q("DELETE FROM calendar_entry WHERE id=$1", [id.holiday]); await q("DELETE FROM exam_sitting WHERE id=$1", [id.exam]);
    await q("DELETE FROM internal_mark WHERE student_id=$1", [room.student.account]); await q("DELETE FROM internal_assessment WHERE id=ANY($1::uuid[])", [[id.test, id.quiz]]); await room.done();
  } finally { await db.end(); }
});

test("every yes and no answers the question that stands above it, both ways round", async () => {
  // words, the question above the answer, its first word
  const walk: [string, string, "Yes" | "No"][] = [
    ["is it a holiday tomorrow", "Is it a holiday tomorrow?", "No"], ["is there college tomorrow", "Is there college tomorrow?", "Yes"], ["kal college ide na", "Is there college tomorrow?", "Yes"],
    ["is it a holiday day after tomorrow", `Is it a holiday on ${on(2)}?`, "Yes"], ["is college open day after tomorrow", `Is there college on ${on(2)}?`, "No"], ["was yesterday a holiday", "Was it a holiday yesterday?", "No"], ["was there college yesterday", "Was there college yesterday?", "Yes"],
    ["is signals class cancelled tomorrow", "Is your Signals and Systems class tomorrow cancelled?", "No"], ["is control class cancelled tomorrow", "Is your Control Systems class tomorrow cancelled?", "Yes"],
    ["is my class happening tomorrow", "Are your classes held tomorrow?", "Yes"],
    ["is my class cancelled tomorrow", "Are your classes tomorrow cancelled?", "Yes"], ["is signals class moved tomorrow", "Is your Signals and Systems class tomorrow moved?", "No"], ["any change in classes tomorrow", "Are your classes tomorrow changed or cancelled?", "Yes"],
    ["am i free at 9 tomorrow", "Are you free at 9:00 AM tomorrow?", "No"], ["am i busy at 9 tomorrow", "Are you busy at 9:00 AM tomorrow?", "Yes"], ["am i free at 3 tomorrow", "Are you free at 3:00 PM tomorrow?", "Yes"], ["am i busy at 3 tomorrow", "Are you busy at 3:00 PM tomorrow?", "No"],
    ["am i free after 2 tomorrow", "Are you free after 2:00 PM tomorrow?", "Yes"], ["am i busy after 2 tomorrow", "Are you busy after 2:00 PM tomorrow?", "No"], ["am i free tomorrow", "Are you free tomorrow?", "No"], ["am i busy tomorrow", "Are you busy tomorrow?", "Yes"],
    [`is there an exam on ${on(9).slice(5)}`, `Is there an exam on ${on(9)}?`, "Yes"], ["is my control exam cancelled", "Is an exam of Control Systems cancelled?", "No"], ["is my control exam postponed", "Is an exam of Control Systems changed?", "No"],
    ["is my signals attendance above 85", "Is your Signals and Systems attendance at or above 85%?", "No"], ["is my signals attendance below 85", "Is your Signals and Systems attendance below 85%?", "Yes"],
    ["have i submitted the problem set", "Have you sent Problem set 1?", "Yes"], ["did i submit the zeta record", "Have you sent Lab record zeta?", "No"],
  ];
  const wrong: unknown[] = [];
  for (const [words, question, first] of walk) { const got = await heading(words); if (got[0] !== question || got[1] !== first) wrong.push([words, ...got]); }
  assert.deepEqual(wrong, []);
  // A question that asks what, when or who gets the fact and no yes.
  for (const words of ["what changed tomorrow", "which class is cancelled tomorrow", "what exam is there this week", "when am i free tomorrow"]) assert.doesNotMatch((await reply(words)).answer?.summary ?? "", /^(?:Yes|No)[.,]/, words);
  assert.deepEqual([yesNo("is it", "Plain", "is it?", true, "Fact."), yesNo("what is it", "Plain", "is it?", true, "Fact.")], [{ title: "Is it?", summary: "Yes. Fact." }, { title: "Plain", summary: "Fact." }]);
  // No other place in the ask box writes a yes of its own, so none can stand under the wrong question.
  for (const file of readdirSync(new URL("../lib/ask", import.meta.url)).filter(name => name !== "yes-no.ts")) assert.doesNotMatch(readFileSync(new URL(`../lib/ask/${file}`, import.meta.url), "utf8"), /["`](?:Yes|No)[.,] /, file);
});

test("what the app keeps is answered with its value: seat, days to go, one named mark, a day that was missed, a late mark", async () => {
  const text = async (words: string) => (await reply(words)).answer?.summary ?? "(none)", door = async (words: string) => { const { first } = await reply(words); return first ? decodeURIComponent(first.href.replace(/\+/g, " ")) : "(none)"; };
  assert.match(await text("which bench is mine in control exam"), new RegExp(`^Control Systems, ${on(9)}.*AURA room`)); assert.match(await text("what is my exam seat"), /^Control Systems, /); assert.match(await text("my seat for signals exam"), /^No exam of Signals and Systems is published/);
  assert.match(await text("how many days left for control exam"), /^9 days to go\. Control Systems, /); assert.match(await text("how many days until holiday"), /^2 days to go\. Fictional Day, /); assert.match(await text("how many days left in this semester"), /^60 days to go\. /);
  assert.equal(await text("how much i scored in lab 1"), "Control Systems, Lab 1: 7 of 10."); assert.equal(await text("lab 1 marks in signals"), "No mark called “lab 1” is published for you in Signals and Systems yet."); assert.equal(await text("lab 2 marks"), "No mark called “lab 2” is published for you yet."); assert.match(await text("my marks"), /^Latest: Control Systems, IA-1: 18 of 25/);
  assert.equal(await text("what did i miss yesterday"), "You were absent in 1 class yesterday: Signals and Systems."); assert.match(await text("sir marked me late but i came on time"), /^Late counts as present, so it takes nothing off your attendance\. You are marked late in Control Systems, /);
  assert.match(await text("last date for signals lab"), /^Lab record zeta is first\. Due /); assert.equal(await text("last date for control lab"), "No lab work in Control Systems is open.");
  assert.match(await door("i am sick for 3 days what to do about attendance"), new RegExp(`^/letters\\?.*f_from=${today}&f_to=${plusDays(today, 2)}&f_kind=leave`)); assert.match(await door("sir marked me absent but i was present yesterday"), /^\/timetable\?.*fill=correction/);
  assert.match(await door("change phone number"), /^\/requests\?.*My phone number in the college records needs a correction/); assert.match(await door("how to change my email"), /My email in the college records/);
  // Where the app has no form it says so and whom to ask, and opens nothing near it instead.
  assert.match(await text("sc st fee concession form"), /^College OS has no form for this\. .*[Aa]sk /); assert.match(await text("lost my calculator in class"), /^College OS has a lost and found only for the college buses\. Ask /); assert.match(await text("i left my water bottle in the classroom"), /lost and found only for the college buses/); assert.match(await door("mam marked me absent yesterday but i was sitting in class"), /fill=correction/); assert.match(await door("lost my umbrella on the bus"), /^\/cases\?.*lost_and_found/);
});

test("a word that means something is never put right into another one", async () => {
  for (const words of ["change phone number zq", "number", "what did i miss", "sc st fee form"]) { const { didYouMean } = await reply(words); assert.ok(!didYouMean || words.split(" ").filter(w => w !== "zq").every(w => didYouMean.includes(w)), `${words} -> ${didYouMean}`); }
});

test("what the student took back says so everywhere, and is never called declined", async () => {
  const me = room.student, words = async () => (await sentRequests(me)).map(r => [r.title, r.state]);
  const one = await createRequest(me, "Bonafide for a bank account"); undo.push(one); await takeBackRequest(me, one);
  const two = await openCase(me, { kind: "letter", title: "Leave request", body: "Fictional words" }); undo.push(two); await takeBackLetter(me, { case: two });
  assert.deepEqual((await words()).sort(), [["Bonafide certificate", "Taken back"], ["Leave request", "Taken back"]]);
  const [last] = await sentRequests(me); assert.equal(requestFact([last], { now: new Date(), timezone: "Asia/Kolkata", query: "x=1" })!.value, "Taken back");
  assert.match((await reply("status of my request")).answer!.summary, /: taken back\.$/); assert.doesNotMatch(JSON.stringify((await reply("status of my letter")).answer), /[Dd]eclined/);
  assert.equal((await requestPage(me)).counts.declined, 0); assert.equal((await cases(me, "letter"))[0].withdrawn, true);
});
