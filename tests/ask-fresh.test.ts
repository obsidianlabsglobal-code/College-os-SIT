// covers: ID-004, ID-014
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { ask, type AskResult } from "../lib/ask";
import { busNow } from "../lib/ask/bus-now";
import { notHeld } from "../lib/ask/not-held";
import { understand } from "../lib/ask/understand";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import { firstYear } from "./ask-people-score";
import { classroom, type Classroom } from "./aura-attendance-support";

// Sixty questions as three first-year students (one writes Kannada in English letters, one Hindi, one short English) and a teacher type them, written
// before the word lists were opened and split at random. ask-fresh-open.json was looked at while building. ask-fresh-sealed.json was scored at the
// end, but a few of its questions had been thought of while building, so ask-fresh-control.json was written after that and run before anything was
// changed for it: 21 of 30 right the first time and 1 wrong, where the reader before this work had 10 and 1. That is the figure to expect of new
// questions. What failed was then mended, so all three only guard against getting worse now. `want` is what the first answer must hold: the value itself, not the page it is on.
type Fresh = { role: "student" | "faculty"; words: string; want: string };
const file = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8")) as Fresh[];
const i = f.institution, names = ["Mathematics I for Electrical Stream", "Applied Physics", "Introduction to Electronics", "Programming in C", "Applied Physics Lab"], [maths, physics, electronics, c, lab] = [0, 1, 2, 3, 4];
let room: Classroom, other: Classroom, now: Date; const offices: string[] = [], plans: string[] = [], bus = randomUUID(), stop = randomUUID(), fees = randomUUID(), request = randomUUID(), ids = { exams: [randomUUID(), randomUUID()], ia: randomUUID(), work: [0, 1, 2, 3].map(() => randomUUID()), sent: [0, 1, 2].map(() => randomUUID()), notes: randomUUID() };
const q = (sql: string, params: unknown[] = []) => room.owner.query(sql, params);
const put = (who: Scope, words: string) => ask(who, words, { now }), text = async (who: Scope, words: string) => (await put(who, words)).answer?.summary ?? null;
const line = (r: AskResult) => r.answer ? `${r.answer.title} | ${r.answer.summary} | ${r.answer.items.map(x => `${x.title}: ${x.detail}`).join(" | ")}` : r.sure && r.first ? `OPENS ${r.first.title}; ${r.first.detail}; ${r.first.known.join(", ")}` : `ASKS ${r.lead}`;
const slot = (days: number) => `tstzrange(((now() AT TIME ZONE 'Asia/Kolkata')::date+${days}+time '10:00') AT TIME ZONE 'Asia/Kolkata',((now() AT TIME ZONE 'Asia/Kolkata')::date+${days}+time '11:00') AT TIME ZONE 'Asia/Kolkata','[)')`;

before(async () => {
  room = await classroom([{ name: names[maths], present: 18, absent: 2, left: 5 }, { name: names[physics], present: 12, absent: 8, left: 5 }, { name: names[electronics], present: 9, absent: 1, left: 5 }, { name: names[c], present: 10, absent: 0, left: 5 }, { name: names[lab], present: 4, absent: 1, left: 2 }], { endsIn: 40 });
  other = await classroom([{ name: "Applied Physics", present: 3, absent: 7, left: 5 }]);
  const me = room.student.account, teacher = room.teacher.account, admin = (await q('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id, hod = (await q('SELECT id FROM "user" WHERE email=$1', [demoEmail("hod")])).rows[0].id;
  now = (await q("SELECT ((now() AT TIME ZONE 'Asia/Kolkata')::date+time '11:20') AT TIME ZONE 'Asia/Kolkata' AS t")).rows[0].t;
  await q(`UPDATE "user" SET name='Suma Fictional' WHERE id=$1`, [teacher]); await q(`UPDATE "user" SET name='Manjula Fictional' WHERE id=$1`, [other.student.account]);
  // Today at 11:20: maths is over, physics runs, C comes at 2. Tomorrow: electronics, the lab, physics. Yesterday: absent in physics, present in maths.
  await room.session(maths, 0, "conducted", { at: 540, length: 60, mark: "present" }); const running = await room.session(physics, 0, "published", { at: 660, length: 60 }); await room.session(c, 0, "published", { at: 840, length: 60 });
  await room.session(electronics, 1, "published", { at: 540, length: 60 }); await room.session(lab, 1, "published", { at: 600, length: 120 }); await room.session(physics, 1, "published", { at: 840, length: 60 });
  await room.session(physics, -1, "conducted", { at: 660, length: 60, mark: "absent" }); await room.session(maths, -1, "conducted", { at: 720, length: 60, mark: "present" });
  const hall = (await q("SELECT room_id FROM class_session WHERE id=$1", [running])).rows[0].room_id;
  for (const [n, o, days, row, seat] of [[0, physics, 6, 3, 4], [1, maths, 9, 5, 2]]) {
    const plan = randomUUID(); plans.push(plan);
    await q(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,room_id,invigilator_id,kind,title,slot,state,source,created_by,published_at) VALUES ($1,$2,$3,$4,$5,$6,'internal','IA-2',${slot(days)},'published','Fictional',$7,now())`, [i, ids.exams[n], room.offerings[o], room.section, hall, teacher, admin]);
    await q(`INSERT INTO exam_seating_plan (institution_id,id,slot,created_by,prepared_by) VALUES ($1,$2,${slot(days)},$3,$3)`, [i, plan, admin]);
    await q(`INSERT INTO exam_seating_sitting (institution_id,plan_id,sitting_id,sitting_revision,slot) VALUES ($1,$2,$3,1,${slot(days)})`, [i, plan, ids.exams[n]]);
    await q(`INSERT INTO exam_seating_room (institution_id,plan_id,room_id,rows_count,seats_per_row,capacity,slot) VALUES ($1,$2,$3,10,6,60,${slot(days)})`, [i, plan, hall]);
    await q(`INSERT INTO exam_seat (institution_id,plan_id,student_id,sitting_id,room_id,row_no,seat_no,slot) VALUES ($1,$2,$3,$4,$5,$6,$7,${slot(days)})`, [i, plan, me, ids.exams[n], hall, row, seat]);
    await q("UPDATE exam_seating_plan SET state='published',published_at=now(),published_by=$3 WHERE institution_id=$1 AND id=$2", [i, plan, hod]);
  }
  await q("INSERT INTO internal_assessment (institution_id,id,offering_id,name,max_marks,created_by,published_by,published_at) VALUES ($1,$2,$3,'IA-1',30,$4,$4,now())", [i, ids.ia, room.offerings[maths], teacher]);
  await q("INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,absent,recorded_by) VALUES ($1,$2,$3,1,22,false,$4)", [i, ids.ia, me, teacher]);
  // Loops: open. Optics: given yesterday, open. Lab 2 record: sent and marked 8 of 10. Matrices: sent, not marked.
  for (const [n, o, title, due, given] of [[0, c, "Loops worksheet", 2, 3], [1, physics, "Optics problems", 6, 1], [2, lab, "Lab 2 record", -2, 9], [3, maths, "Matrices homework", -1, 8]] as [number, number, string, number, number][])
    await q("INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,published_at,author_id) VALUES ($1,$2,$3,$4,'Fictional',now()+make_interval(days=>$5),10,now()-make_interval(days=>$6),$7)", [i, ids.work[n], room.offerings[o], title, due, given, teacher]);
  for (const [n, ago] of [[2, 3], [3, 2]]) await q("INSERT INTO submission (institution_id,id,assignment_id,student_id,body,submitted_at,request_id) VALUES ($1,$2,$3,$4,'Fictional',now()-make_interval(days=>$5),gen_random_uuid())", [i, ids.sent[n - 2], ids.work[n], me, ago]);
  await q("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback,published_at) VALUES ($1,$2,1,8,'Fictional',now()-interval '1 day')", [i, ids.sent[0]]);
  await q("INSERT INTO course_resource (institution_id,id,offering_id,title,created_by) VALUES ($1,$2,$3,'Lens notes',$4)", [i, ids.notes, room.offerings[physics], teacher]);
  await q("INSERT INTO course_resource_version (institution_id,resource_id,version,filename,mime,bytes,uploaded_by,uploaded_at) VALUES ($1,$2,1,'lens.pdf','application/pdf','\\x25504446',$3,now()-interval '1 day')", [i, ids.notes, teacher]);
  await q("INSERT INTO service_request (institution_id,id,student_id,description,category) VALUES ($1,$2,$3,'Hostel certificate copy','other')", [i, request, me]);
  await q("INSERT INTO fee_record (institution_id,id,student_id,code,label,amount_paise,due_on,state,recorded_by,decided_by,decided_at) VALUES ($1,$2,$3,$4,'Tuition fee',4500000,(now()+interval '15 days')::date,'approved',$5,$6,now())", [i, fees, me, `T${room.tag.toUpperCase()}`, admin, hod]);
  for (const [name, hours] of [[`Accounts section ${room.tag}`, "10 am to 1 pm"], [`Library ${room.tag}`, "9 am to 6 pm"]]) offices.push((await q("INSERT INTO office_directory_entry (institution_id,name,location,hours,requirements,channel,contact,created_by) VALUES ($1,$2,'Block C',$3,'Bring your ID card','counter','Front desk',$4) RETURNING id", [i, name, hours, admin])).rows[0].id);
  const missed = (await q("SELECT s.id FROM class_session s JOIN class_attendance_mark m ON m.session_id=s.id WHERE s.offering_id=$1 AND m.status='absent' AND m.student_id=$2 ORDER BY lower(s.slot) LIMIT 1", [room.offerings[physics], me])).rows[0].id;
  await q("INSERT INTO attendance_correction (institution_id,session_id,student_id,reason,status,challenged_revision) VALUES ($1,$2,$3,'I was there','submitted',1)", [i, missed, me]);
  await q("INSERT INTO transport_bus (institution_id,id,code,area) VALUES ($1,$2,$3,'Fictional town')", [i, bus, `R${room.tag}`]); await q("INSERT INTO transport_bus_stop (institution_id,id,bus_id,label,pickup_time,stop_order) VALUES ($1,$2,$3,'Amber Circle','08:10',1)", [i, stop, bus]);
  await q("INSERT INTO transport_bus_rider (institution_id,account_id,name,bus_id,stop_id,kind,source) VALUES ($1,$2,'Fictional Person',$3,$4,'student','self')", [i, me, bus, stop]);
});
after(async () => {
  try {
    const me = room.student.account, gone = (table: string, column: string, values: string[]) => q(`DELETE FROM ${table} WHERE institution_id=$1 AND ${column}=ANY($2)`, [i, values]);
    await gone("transport_bus_rider", "bus_id", [bus]); await gone("transport_bus_stop", "bus_id", [bus]); await gone("transport_bus", "id", [bus]);
    await gone("attendance_correction", "student_id", [me]); await gone("office_directory_entry", "id", offices); await gone("fee_record", "id", [fees]); await gone("service_request", "id", [request]);
    await gone("course_resource_version", "resource_id", [ids.notes]); await gone("course_resource", "id", [ids.notes]); await gone("grade", "submission_id", ids.sent); await gone("submission", "id", ids.sent); await gone("assignment", "id", ids.work);
    await gone("internal_mark", "assessment_id", [ids.ia]); await gone("internal_assessment", "id", [ids.ia]);
    for (const table of ["exam_seat", "exam_seating_room", "exam_seating_sitting"]) await gone(table, "plan_id", plans);
    await gone("exam_seating_plan", "id", plans); await gone("exam_sitting", "id", ids.exams);
    await other.done(); await room.done();
  } finally { await db.end(); }
});

async function score(name: string) {
  const list = file(name), open: string[] = [];
  for (const x of list) { const r = await put(x.role === "faculty" ? room.teacher : room.student, x.words), said = line(r); if (!new RegExp(x.want, "i").test(said)) open.push(`${x.words} -> ${said.slice(0, 220)}`); }
  console.log(`${name}: ${list.length - open.length} of ${list.length} right the first time`); return open;
}
test("90 fresh questions give the value the first time", async () => { for (const name of ["ask-fresh-open.json", "ask-fresh-sealed.json", "ask-fresh-control.json"]) assert.deepEqual(await score(name), []); });

test("the value stands, not a menu: seat, days, one mark, checked work, how far the day is, who took the class", async () => {
  const me = room.student, t = room.teacher;
  for (const [words, right] of [["which bench do i sit on for physics test", /Applied Physics, .*, row 3, seat 4\.$/], ["my seat for tomorrow exam", /^No exam is published for you tomorrow\. The next one: Applied Physics/], ["how many days for maths exam", /^9 days to go\. Mathematics/], ["exam kitne din baad hai", /^6 days to go\. Applied Physics/],
    ["lab 2 me kitna mila", /^Applied Physics Lab, Lab 2 record: 8 of 10\.$/], ["did sir check my assignment", /^1 of the 2 you sent is checked\. The last one: Lab 2 record, 8 of 10\. Not checked yet: Matrices homework\.$/], ["is my matrices homework corrected", /^(?:No\. )?Matrices homework, .*not checked yet\.$/], ["loops worksheet marks", /^Loops worksheet, Programming in C: not sent yet, due /],
    ["how many classes over today", /^1 of 3 classes today is over\. Applied Physics is on now, until 12:00.*1 left after it\. The next is Programming in C/], ["is my last class over", /^No\. Programming in C starts at 2:00/], ["who took the 9 oclock class today", /^Mathematics I for Electrical Stream, 9:00.*: Suma Fictional\.$/], ["who took the 4 oclock class today", /^No class at 4:00.* is on your timetable today\.$/],
    ["homework mam gave yesterday", /^Optics problems, Applied Physics, due /], ["any homework given today", /^No assignment was put up here today\. Homework that was only told in class is not kept here\.$/], ["what did i miss in class yesterday", /^You were absent in 1 class yesterday: Applied Physics\.$/], ["total classes in physics", /^Applied Physics: 12 of 21 classes/]] as [string, RegExp][]) assert.match((await text(me, words))!, right, words);
  const missed = (await put(me, "kal maine kya miss kiya")).answer!; assert.deepEqual(missed.items.map(x => x.title).slice(1), ["Lens notes", "Optics problems"], "the notes and the homework of that day");
  for (const [words, right] of [["who was absent in my last class", /^Nobody was absent in Mathematics/], ["who was absent yesterday", /^1 absence in 2 classes on /], ["how many students below 75", /^1 student below 75%\. The lowest is Fictional Person, 57\.1%/], ["any student asked for attendance correction", /^1 request waits for you\. The oldest: Fictional Person, Applied Physics/], ["how many assignments left to check", /^1 piece of work waits to be checked\.$/], ["which hall am i invigilating", /^Applied Physics, .*, AURA room/], ["is my leave approved", /^You have not asked for leave here yet\.$/]] as [string, RegExp][]) assert.match((await text(t, words))!, right, words);
});

test("a test is found by the number in its own name, and leave by what the department head decided", async () => {
  const me = room.student;
  await q("UPDATE internal_assessment SET name='First test' WHERE id=$1", [ids.ia]);
  try {
    assert.match((await text(me, "maths internal 1 marks"))!, /^Latest: Mathematics I for Electrical Stream, First test: 22 of 30\.$/); assert.match((await text(me, "maths first test marks"))!, /First test: /);
    assert.match((await text(me, "maths second test marks"))!, /No internal marks|No mark|not published/i);
  } finally { await q("UPDATE internal_assessment SET name='IA-1' WHERE id=$1", [ids.ia]); }
  assert.equal(await text(me, "was my leave approved"), "You have not sent the office a request for a leave letter yet.");
  const { rows: [x] } = await q("INSERT INTO attendance_exception (institution_id,student_id,starts_on,ends_on,kind,reason,state,decided_by,decided_at) VALUES ($1,$2,'2026-11-02','2026-11-03','medical','Made up','approved',$3,now()) RETURNING id", [i, me.account, room.teacher.account]);
  try { assert.match((await text(me, "was my leave approved"))!, /^Approved: .*2.*Nov.* to .*3.*Nov/); assert.equal(await text(other.student, "was my leave approved"), "You have not sent the office a request for a leave letter yet.", "nobody else's"); }
  finally { await q("DELETE FROM attendance_exception WHERE id=$1", [x.id]); }
});

test("the bus: late or not is said only from a running trip", async () => {
  for (const words of ["is my bus late", "bus kitni late hai", "where is my bus now"]) assert.match((await text(room.student, words))!, /^The bus is not being tracked now, so College OS can't say (?:whether it is late|where it is)\. Planned at Amber Circle: 8:10/, words);
  assert.match((await text(room.student, "what time does my bus come"))!, /^Your pickup at Amber Circle: 8:10/, "the planned time is still the reply to when it comes"); assert.match((await text(room.student, "evening bus time"))!, /^No time of the trip home is known here now\./);
});

test("a running trip: late, on time, early or gone, from its own expected time", () => {
  const at = (minutes: number) => new Date(Date.parse("2026-12-31T00:00:00Z") + (minutes - 330) * 60_000).toISOString(), own = (more: object) => ({ label: "Amber Circle", planned: 490, expected: null as string | null, passed: false, ...more }), say = (more: object, live = true) => busNow(own(more), live, "late", "Asia/Kolkata");
  assert.match(say({ expected: at(502) }).summary, /^It is about 12 minutes later than planned: expected at Amber Circle at 8:22.*Planned: 8:10/); assert.match(say({ expected: at(491) }).summary, /^It is on time: /); assert.match(say({ expected: at(480) }).summary, /^It is about 10 minutes earlier than planned: /);
  assert.deepEqual(say({ passed: true }), { known: true, summary: "The bus has passed your stop, Amber Circle." }); assert.match(say({ planned: null, expected: at(502) }).summary, /^It is expected at Amber Circle at 8:22[^P]*$/);
  for (const [more, live] of [[{}, true], [{ expected: at(502) }, false], [{ passed: true }, false]] as const) assert.equal(say(more, live).known, false, "nothing from a trip that does not run, or says nothing of this stop");
});

test("two questions in one line get two answers; one that is not clear is said to be open", async () => {
  const both = await put(room.student, "how much fees pending and when is maths exam"); assert.match(both.answer!.summary, /not paid yet/); assert.match(both.also!.summary, /^Mathematics I for Electrical Stream, /);
  const shared = await put(room.student, "maths marks and attendance"); assert.deepEqual([/22 of 30/.test(shared.answer!.summary), /^Mathematics I for Electrical Stream: 20 of 22/.test(shared.also!.summary)], [true, true], "the subject said once belongs to both");
  assert.equal((await put(room.student, "attendance in maths and physics")).also, null, "one question about two subjects stays one"); assert.equal((await put(room.student, "can i skip maths and physics tomorrow")).also, null);
});

test("what is not held is said in one plain sentence, with whom to ask; nothing is corrected into another record's word", async () => {
  const s = (words: string, role: "student" | "faculty" = "student") => understand(words, { role, today: "2026-12-31", subjects: firstYear }), topic = (words: string, role: "student" | "faculty" = "student") => { const u = s(words, role); return u.sure && u.choices[0].key === "answer:ask_office" ? u.choices[0].details.topic : `${u.sure ? "" : "? "}${u.choices[0]?.key}`; };
  for (const [words, id] of [["can fees be paid as instalments", "fees"], ["i lost my id card", "idcard"], ["who is the class topper", "rank"], ["can i see others marks", "othersmarks"], ["i uploaded the wrong file", "resubmit"], ["more time for the assignment", "moretime"], ["i want to change my section", "changeclass"], ["wifi password", "wifi"], ["lost my library card", "librarylost"], ["what portions for ia 1", "portion"], ["lost my wallet in class", "lost"]]) assert.equal(topic(words), id, words);
  assert.equal(topic("how many casual leaves do i have left", "faculty"), "leavebalance"); assert.equal(topic("lost my bag in the bus"), "do:lost");
  for (const held of notHeld) { assert.ok(!held.summary || /^[A-Z][^!–—]*\.$/.test(held.summary), held.id); assert.ok(held.summary.split(/(?<=\.) /).length <= 2, `${held.id}: one plain sentence, or two`); }
  const number = await put(room.student, "how do i change my phone number"); assert.deepEqual([number.first?.key, number.didYouMean], ["do:details", null]);
  for (const words of ["number amder please tell", "my phone amder change it"]) assert.equal((await put(room.student, words)).didYouMean, null, words);
  assert.deepEqual([s("got fever cant come till saturday").choices[0].key, s("got fever cant come till saturday").choices[0].details.from, s("got fever cant come till saturday").choices[0].details.to], ["do:leave", "2026-12-31", "2027-01-02"], "ill until a day starts today, not on the last such day");
});

test("words typed together are cut only into words that are known; a name never is", () => {
  const u = (words: string) => understand(words, { role: "student", today: "2026-12-31", subjects: firstYear });
  for (const [words, key] of [["nextexamwhen", "answer:next_exam"], ["myattendance", "answer:attendance"], ["busstoptime", "answer:bus"], ["todayclass", "answer:day_classes"]]) assert.deepEqual([u(words).sure, u(words).choices[0]?.key], [true, key], words);
  for (const name of ["chandrashekhar", "manjunatha", "kalavathi", "savithri", "mahadevaswamy", "programming"]) assert.equal(u(name).words.length, 1, name);
  for (const name of ["ramesh", "manjula", "kalavathi", "zorblax"]) for (const words of ["marks of", "attendance of", "seat number of", "did sir check assignment of"]) { const r = u(`${words} ${name}`); assert.ok(!(r.sure && r.choices[0].type === "answer" && !["answer:checked"].includes(r.choices[0].key)) && !r.likely, `${words} ${name}`); }
});

test("nothing is answered that the person could not open, and a question asked back says what was understood", async () => {
  // A classmate's work, marks and seat by their name; and the asker's own never stand under another name.
  for (const words of ["manjula marks", "did sir check manjula assignment", "manjula seat in physics exam", "attendance of manjula", "manjula and physics marks"]) { const r = await put(room.student, words); assert.doesNotMatch(JSON.stringify(r), /Manjula Fictional|3 of 10|8 of 10|row 3|22 of 30|80\.9/, words); }
  const back = await put(room.student, "zorblax marks in physics"); assert.deepEqual([back.sure, back.answer], [false, null]); assert.match(back.lead, /^I understood Applied Physics, but not “zorblax”\. I'm not sure what you want\. Did you mean one of these\?$/);
  for (const words of ["who took maths class today", "did sir check my assignment", "how many classes over today", "what did i miss in class yesterday", "my section"]) for (const who of [{ ...room.student, institution: f.otherInstitution }, { ...room.student, role: "faculty" as const }]) { const r = await put(who, words); assert.deepEqual([r.answer, r.also, r.records], [null, null, []], `${who.role}: ${words}`); }
  for (const words of ["how many students below 75", "any correction pending", "who was absent in my last class", "how many assignments left to check"]) assert.doesNotMatch(JSON.stringify(await put(other.teacher, words)), /57\.1|Matrices|I was there/, words);
});
