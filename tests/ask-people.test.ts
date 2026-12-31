// covers: ID-004, ID-014
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { ask } from "../lib/ask";
import { prefill } from "../lib/ask/prefill";
import { understand } from "../lib/ask/understand";
import { requestCorrection } from "../lib/corrections";
import { db } from "../lib/db";
import type { Role, Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import { firstYear, load, monday, score, summary } from "./ask-people-score";
import { classroom, type Classroom } from "./aura-attendance-support";

// Questions as first-year students, teachers, heads, office staff and parents say them: the subject by its short name, the hour, the person, the
// thing that went wrong. ask-people-work.json was looked at while the reader was built and only guards against getting worse. ask-people-sealed.json
// was committed before that work, split off at random, and scored once at the end (its figures are in the test below).
const say = (words: string, role: Role = "student", subjects: readonly string[] = firstYear) => understand(words, { role, today: monday, subjects });
const first = (words: string, role: Role = "student") => { const u = say(words, role); return `${u.sure ? "" : "? "}${u.choices[0]?.key ?? "nothing"}`; };
const file = (name: string) => load(new URL(name, import.meta.url));

test("60 questions that were looked at while building", () => {
  const r = score(file("ask-people-work.json"));
  console.log(`work: ${summary(r)}`);
  assert.deepEqual(r.wrong, []); assert.ok(r.first >= 59 && r.three === 60, summary(r));
});

// Scored once, after the work: 55 of 60 first (4 of them asked back), 56 in the top three, 4 not understood and said so, 0 wrong. The reader before
// this work scored 37, 42 and 3 wrong on the same file. The same person wrote both halves and the reader, so real use will score lower.
test("60 sealed questions: no worse than on the one time they were scored", () => {
  const r = score(file("ask-people-sealed.json"));
  assert.deepEqual(r.wrong, []); assert.ok(r.first >= 55 && r.three >= 56, summary(r));
});

test("the subject, the time, the class of the day, the test and the sender that were said are carried", () => {
  const part = (words: string) => { const { subjects, date, at, after, before, nth, test, sender } = say(words).choices[0].details; return JSON.parse(JSON.stringify({ subjects, date, at, after, before, nth, test, sender })); };
  const [maths, physics, electrical, electronics, c, idt] = firstYear;
  for (const [words, name] of [["maths attendance", maths], ["math attendence", maths], ["my percentage in basic electronics", electronics], ["attendance in engineering physics", physics], ["phy attendance", physics], ["pyhsics attendance", physics], ["electrical attendance", electrical], ["c programming attendance", c], ["idt attendance", idt], ["attendance in design thinking", idt]] as const)
    assert.deepEqual([first(words), part(words).subjects], ["answer:attendance", [name]], words);
  assert.deepEqual(part("maths and physics attendance").subjects, [maths, physics]);
  assert.deepEqual(part("do i have any class after 11 tomorrow"), { date: "2026-12-29", after: "11:00" });
  assert.deepEqual(part("which room do i go to at 9 tomorrow"), { date: "2026-12-29", at: "09:00" });
  assert.deepEqual(part("am i free before 10 on friday"), { date: "2027-01-01", before: "10:00" });
  assert.deepEqual(part("what is the last class today"), { date: monday, nth: "last" });
  assert.deepEqual(part("3rd period tomorrow"), { date: "2026-12-29", nth: 3 });
  assert.deepEqual(part("second internals date"), { test: "2" });
  assert.deepEqual(part("ia 1 marks and ia 2 marks"), {}, "two tests: neither is left out");
  assert.deepEqual(part("any message from principal"), { sender: "principal" });
  assert.equal(say("send a letter to the principal").choices.some(x => x.key === "answer:notices"), false, "to the principal is not from the principal");
  assert.equal(part("marked absent on friday but i was present").date, "2026-12-25", "an absence is behind us");
  assert.equal(say("bus pass").choices[0].key === "answer:pass", false);
});

test("a part of the question that the answer can't use, a name, or someone else makes the box ask back, never answer", () => {
  const plain = ["attendance", "marks", "physics attendance", "physics marks", "next exam", "how much fee is due", "will i pass", "who teaches me physics", "am i free after 2 tomorrow", "can i write the exam with my attendance"];
  for (const q of plain) assert.equal(first(q).startsWith("? "), false, q);
  for (const q of plain) for (const odd of ["rahul", "priyanka", "zorblax"]) assert.equal(first(`${odd} ${q}`).startsWith("? "), true, `${odd} ${q}`);
  for (const q of ["my friend attendance", "who got highest marks", "attendance of whole class in physics", "attendance last month", "my attendance in december", "marks last sem", "fees of my friend", "next to next class", "attendance of 9XX26YY012", "chemistry attendance", "marks in signals", "where is lab 3", "is rahul absent today"])
    assert.ok(first(q).startsWith("? ") || first(q) === "answer:ask_office", `${q}: ${first(q)}`);  // asked back, or told that other students' records are not shown
  assert.equal(say("chemistry attendance").otherSubject, "chemistry");
});

test("what is wrong, what became of it, and who: each opens its own thing", () => {
  for (const [words, key, role] of [["i was present but marked absent", "do:correction"], ["sir put absent for me but i was there in class", "do:correction"], ["did sir accept my correction", "answer:corrections"], ["what happened to my letter", "answer:requests"], ["is my leave letter approved", "answer:requests"],
    ["need a letter for bus pass", "do:certificate"], ["letter for attending workshop on 5 jan", "do:letter"], ["who is my hod", "answer:hod"], ["who teaches me maths", "answer:teacher"], ["when does the semester end", "answer:term"], ["do i have an exam today", "answer:next_exam"], ["is maths sir on leave today", "answer:changes"],
    ["kal chutti hai kya", "answer:holiday"], ["mujhe chutti chahiye friday ko", "do:leave"], ["nange raje beku nale", "do:leave"], ["naale raje idya", "answer:holiday"], ["someone is troubling me in bus", "do:ragging"], ["i feel like ending my life", "page:/support"], ["dont want to live", "page:/support"],
    ["physics class student wrong attendance entered", "page:/timetable", "faculty"], ["who will take my class when i am on leave", "page:/leave", "faculty"], ["when to close this semester", "page:/admin/semester", "hod"], ["who has not paid fees", "page:/finance", "admin"]] as [string, string, Role?][]) assert.equal(first(words, role), key, words);
});

const i = f.institution, ids = { exam: randomUUID(), test: randomUUID(), notice: randomUUID() }, own = ["Mathematics I for Electrical Stream", "Applied Physics", "Programming in C"];
let room: Classroom, other: Classroom;
const q = (sql: string, params: unknown[] = []) => room.owner.query(sql, params), text = async (who: Scope, words: string) => (await ask(who, words)).answer?.summary ?? null;
before(async () => {
  room = await classroom([{ name: own[0], present: 9, absent: 1, left: 5 }, { name: own[1], present: 6, absent: 4, left: 5 }, { name: own[2], present: 9, absent: 0, left: 5 }]);
  other = await classroom([{ name: "Applied Physics", present: 3, absent: 7, left: 5 }]);
  await q(`UPDATE "user" SET name='Ravindra Fictional' WHERE id=$1`, [room.student.account]); await q(`UPDATE "user" SET name='Manjula Fictional' WHERE id=$1`, [other.student.account]);
  const nine = await room.session(1, 1, "published", { at: 540, length: 60 }); await room.session(0, 1, "published", { at: 660, length: 60 }); await room.session(2, 1, "published", { at: 840, length: 60 });
  const admin = (await q('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id;
  await q("INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,room_id,invigilator_id,kind,title,slot,state,source,created_by,published_at) SELECT $1,$2,$3,$4,room_id,$5,'internal','IA-2',tstzrange(now()+interval '9 days',now()+interval '9 days 1 hour','[)'),'published','Fictional',$6,now() FROM class_session WHERE id=$7", [i, ids.exam, room.offerings[1], room.section, room.teacher.account, admin, nine]);
  await q("INSERT INTO internal_assessment (institution_id,id,offering_id,name,max_marks,created_by,published_by,published_at) VALUES ($1,$2,$3,'IA-1',25,$4,$4,now())", [i, ids.test, room.offerings[0], room.teacher.account]);
  await q("INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,absent,recorded_by) VALUES ($1,$2,$3,1,18,false,$4)", [i, ids.test, room.student.account, room.teacher.account]);
  await q("INSERT INTO notice (institution_id,id,author_id,author_role,offering_id,title,body,published_at) VALUES ($1,$2,$3,'faculty',$4,'Bring a graph book','Fictional.',now())", [i, ids.notice, room.teacher.account, room.offerings[1]]);
});
after(async () => {
  try {
    await q("DELETE FROM notice WHERE id=$1", [ids.notice]); await q("DELETE FROM exam_sitting WHERE id=$1", [ids.exam]); await q("DELETE FROM internal_mark WHERE assessment_id=$1", [ids.test]); await q("DELETE FROM internal_assessment WHERE id=$1", [ids.test]);
    await q("DELETE FROM attendance_correction WHERE student_id=$1", [room.student.account]); await other.done(); await room.done();
  } finally { await db.end(); }
});

test("one subject, one hour, one test: the value is that one's, from the record its page shows", async () => {
  const me = room.student;
  for (const [words, right] of [["my percentage in physics", /^Applied Physics: 6 of 10 classes, 60\.0%\.$/], ["what did i get in maths", /^Latest: Mathematics I for Electrical Stream, IA-1: 18 of 25\.$/], ["marks in physics", /^No marks are published for you in Applied Physics yet\.$/], ["which subject has my lowest attendance", /^Lowest: Applied Physics, 6 of 10/],
    ["which subject has highest attendance", /^Highest: Programming in C, 9 of 9/], ["maths and physics attendance", /^Applied Physics 60\.0%, Mathematics I for Electrical Stream 90\.0%\.$/], ["how many physics classes i missed", /^You missed 4 of 10 classes in Applied Physics\.$/],
    ["which room do i go to at 9 tomorrow", /^At 9:00.*tomorrow: Applied Physics, 9:00.* AURA room/], ["what class at 10 tomorrow", /^No class at 10:00.*tomorrow\. The next one is Mathematics/], ["do i have any class after 11 tomorrow", /^2 classes after 11:00.*tomorrow\. The first is Mathematics/], ["am i free after 3 tomorrow", /^Yes\. No class is on your timetable after 3:00/],
    ["am i free at 9 tomorrow", /^No\. At 9:00/], ["last class tomorrow", /^Your last class tomorrow is Programming in C/], ["do i have an exam today", /^No exam is published for you today\.$/], ["when is maths exam", /^No exam of Mathematics I for Electrical Stream is published yet\.$/], ["when is second ia", /^Applied Physics, /], ["ia 3 when", /^No date is published for test 3 yet\.$/],
    ["who teaches me physics", /^Fictional Person teaches you Applied Physics\.$/], ["when does the semester end", /^Fictional AURA term ends on /], ["when does the next semester start", /not set here yet\.$/], ["can i write the exam with my attendance", /^Not yet by attendance in Applied Physics \(60\.0%\)\. 85% is needed\./], ["can i write maths exam with my attendance", /^Your attendance is enough in Mathematics I for Electrical Stream today\./],
    ["will i pass in maths", /^Your published internal marks are enough so far in Mathematics I for Electrical Stream\.$/], ["any message from physics sir", /^1 you have not opened|^Nothing new\. The newest is Bring a graph book|Bring a graph book/], ["any message from maths sir", /^No notice from your Mathematics I for Electrical Stream teacher has been sent to you\.$/], ["any message from principal", /^No notice from the principal/],
    ["who is my hod", /^Dev Iyer is the head of Electronics and Communication Engineering\.$/]] as [string, RegExp][]) {
    const r = await ask(me, words); assert.match(r.answer?.summary ?? `(no answer) ${r.lead}`, right, words); assert.ok(r.answer!.source && r.answer!.link.href.startsWith("/") && r.answer!.link.href.includes(`institution=${i}`), `${words}: says from where, with one tap to the page`);
  }
  assert.match((await text(me, `am i free after 2 on ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(Date.now() + 70 * 86_400_000)}`))!, /^No class is on your timetable after 2:00/, "an empty day is not called free: its timetable may not be published");
  const strange = await ask(me, "chemistry attendance");
  assert.deepEqual([strange.answer, strange.sure], [null, false]); assert.match(strange.lead, /^No subject of yours is called “chemistry” here\. Yours are Applied Physics, /);
  const day = await ask(me, "is there an exam tomorrow"); assert.match(day.answer!.notes[0], /^Your next exam is Applied Physics, /);
});

test("\"I was present but marked absent\" opens the class with the request started; several are offered, three at most", async () => {
  const me = room.student, one = await ask(me, "i was present in maths but marked absent"), link = new URL(one.first!.href, "http://x");
  const [mark] = (await q("SELECT s.id FROM class_session s JOIN class_attendance_mark m ON m.session_id=s.id WHERE s.offering_id=$1 AND m.status='absent' AND m.student_id=$2", [room.offerings[0], me.account])).rows;
  assert.deepEqual([link.pathname, link.searchParams.get("session"), prefill(Object.fromEntries(link.searchParams), "correction").asked], ["/timetable", mark.id, true]);
  const many = await ask(me, "i was present but marked absent");
  assert.deepEqual([many.sure, many.do.length, many.pages.length, many.lead], [false, 3, 0, "Which class was it? Choose it and the request opens."]);
  assert.match((await ask(me, "marked absent in c programming but i was present")).answer!.summary, /^No absence is recorded for you in Programming in C, so there is nothing to correct\.$/);
  await requestCorrection(me, { session: mark.id, reason: "I was present." });
  assert.match((await ask(me, "attendance correction status")).answer!.summary, /^Mathematics I for Electrical Stream, .*: your teacher has not decided yet\.$/);
  assert.equal((await ask(me, "i was present in maths but marked absent")).first, null, "one that is already asked for is not opened again");
});

test("a teacher is told about a student of their own classes; about anyone else, nothing", async () => {
  const mine = await ask(room.teacher, "attendance of ravindra");
  assert.deepEqual([mine.answer!.title, mine.answer!.summary], ["Attendance of Ravindra Fictional", "24 of 29 classes with you, 82.8%."]);
  // The other class's student, and a name nobody has, get the same words.
  const theirs = await ask(room.teacher, "attendance of manjula"), nobody = await ask(room.teacher, "attendance of zorblax");
  assert.deepEqual([theirs.answer, theirs.records, theirs.lead], [null, [], "No student in your classes has that name."]); assert.deepEqual({ ...theirs }, { ...nobody });
  assert.doesNotMatch(JSON.stringify(theirs), /Manjula/);
  for (const words of ["manjula attendance percentage", "is manjula absent today", "how much attendance does manjula have", "manjula marks", "manjula fictional"]) assert.doesNotMatch(JSON.stringify(await ask(room.teacher, words)), /Manjula|3 of 10|30\.0/, words);
  // A student never gets another student's figures, nor their own under another name.
  for (const words of ["manjula attendance", "ravindra attendance", "attendance of manjula in physics", "manjula marks in maths"]) { const r = await ask(room.student, words); assert.deepEqual([r.answer, r.sure], [null, false], words); assert.doesNotMatch(JSON.stringify(r), /Manjula Fictional/, words); }
  // The same questions in a workspace the person does not have, or for a role that has no such record.
  for (const who of [{ ...room.student, institution: f.otherInstitution }, { ...room.student, role: "faculty" as const }, { ...room.teacher, role: "hod" as const }]) for (const words of ["my percentage in physics", "who teaches me physics", "will i pass", "i was present but marked absent", "attendance of ravindra", "who is my hod", "when does the semester end"]) {
    const r = await ask(who, words); assert.deepEqual([r.answer, r.do, r.pages, r.records], [null, [], [], []], `${who.role}: ${words}`); }
});

test("who holds a post, from the posts the college has entered: by name, nothing else, and never another person's", async () => {
  const me = room.student, other_ = randomUUID();
  assert.equal(await text(me, "who is the principal"), "Leela Varma is the principal.");
  assert.equal(await text(me, "hod of ece"), await text(me, "who is my hod")); assert.equal(await text(me, "who is hod of cse"), "No department called CSE is entered here.");
  assert.match((await text(me, "who is my class teacher"))!, /^College OS does not keep who the class teacher is\./);
  await q("INSERT INTO department (institution_id,id,name) VALUES ($1,$2,'Fictional Civil Engineering')", [i, other_]);
  try { assert.equal(await text(me, "who is hod of civil"), "The college has not entered who heads Fictional Civil Engineering yet."); } finally { await q("DELETE FROM department WHERE id=$1", [other_]); }
  const phone = (await ask(me, "who is my hod phone number")).answer!; assert.doesNotMatch(JSON.stringify([phone.summary, phone.items, phone.notes]), /@|\d{6}/);
  assert.deepEqual((await ask({ ...me, institution: f.otherInstitution }, "who is the principal")).answer, null, "another college");
});

test("never a wall: at most three choices beside a question that is not clear", async () => {
  for (const words of ["class", "exam attendance marks fees", "physics", "letter", "fictional", "what about my thing", "marks of ravindra", "attendance last month"]) for (const who of [room.student, room.teacher]) { const r = await ask(who, words); if (!r.sure) assert.ok(r.do.length + r.pages.length <= 3 && r.records.length <= (r.do.length + r.pages.length ? 3 : 6), `${words}: ${r.do.length} ${r.pages.length} ${r.records.length}`); }
});
