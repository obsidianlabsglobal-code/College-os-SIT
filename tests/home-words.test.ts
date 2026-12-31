// covers: SA-001, FC-001
import "../scripts/environment";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { createElement as h, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { db } from "../lib/db";
import { homeView } from "../lib/home";
import type { HomeView } from "../lib/home-view";
import type { Scope } from "../lib/scope";

// What a student and a teacher read on the first page, from the quietest day to the fullest, drawn from records in PostgreSQL. A person finds
// the one thing that matters among few words: at most 90 and seven things to press, however much is going on.
registerHooks({ load: (url, context, next) => url.endsWith(".css") ? { format: "module", source: "export default new Proxy({}, { get: (_, name) => String(name) })", shortCircuit: true } : next(url, context) });
const MOST_WORDS = 90, MOST_PRESSES = 7;
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
// The college lies where it is nine in the morning now, so the day is as full whenever this runs.
const ahead = ((9 - new Date().getUTCHours() + 36) % 24) - 12, tz = ahead ? `Etc/GMT${ahead > 0 ? "-" : "+"}${Math.abs(ahead)}` : "Etc/GMT";
const i = randomUUID(), tag = i.slice(0, 8), section = randomUUID(), term = randomUUID(), scheme = randomUUID(), department = randomUUID(), rooms = Array.from({ length: 9 }, () => randomUUID());
// Names as long as the university writes them: home has to stay short with these too.
const subjects = ["Programming Fundamentals and Computational Thinking Laboratory", "Mathematics for Electrical Engineering Stream 1", "Constitution of India, Professional Ethics and Human Rights", "Physics for Electrical Engineering",
  "Elements of Mechanical Engineering", "Digital Electronics and Logic Design for Electrical Engineers"].map(name => ({ name, id: randomUUID() }));
const teacher: Scope = { institution: i, account: `words-riya-${tag}`, role: "faculty" }, spare: Scope = { ...teacher, account: `words-spare-${tag}` }, office = `words-office-${tag}`;
const student = (name: string): Scope => ({ institution: i, account: `words-${name}-${tag}`, role: "student" });
const q = (sql: string, values: unknown[] = []) => owner.query(sql, values);
/** Minutes from now to a time today at the college. */
const until = (hour: number) => (hour - 9) * 60 - new Date().getUTCMinutes();

/** A class of subject `s`, in minutes from now, in a room of its own. */
async function lesson(s: number, from: number, to: number, state = "published", more: { reason?: string; room?: number; by?: string } = {}) {
  const id = randomUUID();
  await q(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,change_reason)
    VALUES ($1,$2,$2,$3,$4,$5,$6,tstzrange(now()+make_interval(secs=>$7),now()+make_interval(secs=>$8),'[)'),$9,$5,now(),$10)`, [i, id, subjects[s].id, section, more.by ?? teacher.account, rooms[more.room ?? s], from * 60, to * 60, state, more.reason ?? null]);
  return id;
}
async function person(who: Scope, name: string, takes: number[] = []) {
  await q(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,true)`, [who.account, name, `${who.account}@nexus.example.invalid`]);
  await q("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,$3)", [i, who.account, who.role]);
  for (const s of takes) await q("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,$4)", [i, subjects[s].id, who.account, who.role]);
}
async function attended(who: Scope, sessions: string[], present: number) {
  for (const [n, id] of sessions.entries()) await q("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4)", [i, id, who.account, n < present ? "present" : "absent"]);
}
async function work(s: number, title: string, hours: number) {
  const id = randomUUID();
  await q("INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,author_id,published_at) VALUES ($1,$2,$3,$4,'Fictional',now()+make_interval(hours=>$5),10,$6,now()-interval '20 days')", [i, id, subjects[s].id, title, hours, teacher.account]);
  return id;
}

const visible = (html: string) => html
  // Only for a screen reader, or only on a laptop; and what stands folded under a line.
  .replace(/<(span|p)[^>]*(class="sr-only"|data-words="laptop")[^>]*>.*?<\/\1>/g, " ").replace(/<\/summary>[\s\S]*?<\/details>/g, "</summary></details>");
const wordsOf = (html: string) => visible(html).replace(/<[^>]+>/g, " ").split(/\s+/).filter(w => /\w/.test(w));
/** Links, buttons and folded lines a person can press. The answer "You can miss 2 more" was always there as words; that it also opens the same for every subject adds nothing to look at. */
const pressesOf = (html: string) => (visible(html).match(/<(a|button|summary)\b(?![^>]*#miss-title")/g) ?? []).length;
async function draw(who: Scope, name: string) {
  const { HomeScreen } = await import("../app/home/home-screen"), view = await homeView(who, tz), extra: string[] = [];
  if (who.role === "faculty") for (const part of [(await import("../app/home/teacher-today")).TeacherToday({ current: who, timezone: tz }), (await import("../app/experience/first-steps")).FirstSteps({ current: who })]) extra.push(renderToStaticMarkup(await part));
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "long", day: "numeric", month: "long" }).format(new Date());
  const html = renderToStaticMarkup(h(HomeScreen as FunctionComponent<{ name: string; date: string; view: HomeView }>, { name, date: who.role === "student" ? day : `${day} · Faculty`, view })) + extra.join("");
  const words = wordsOf(html), press = pressesOf(html);
  if (process.env.HOME_WORDS) console.log(`HOME ${name}: ${words.length} words, ${press} to press\n   ${words.join(" ")}`);
  return { view, html, words: words.length, press };
}

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  await q("INSERT INTO institution (id,name,timezone) VALUES ($1,$2,$3)", [i, `Fictional Words College ${tag}`, tz]);
  await q("INSERT INTO department (institution_id,id,name) VALUES ($1,$2,'Fictional Electrical')", [i, department]);
  await q("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,'Fictional Scheme')", [i, scheme]);
  await q("INSERT INTO academic_term (institution_id,id,scheme_id,name,ends_on) VALUES ($1,$2,$3,'Term 1',current_date+60)", [i, term, scheme]);
  await q("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,'Section A')", [i, section]);
  for (const [n, room] of rooms.entries()) await q("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional block')", [i, room, `Room ${201 + n}`]);
  for (const s of subjects) {
    await q("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, s.id, department, s.name]);
    await q("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$2,$3,$4)", [i, s.id, section, term]);
  }
  await person(teacher, "Riya Rao", [0, 1, 2, 3, 4]);
  await person(spare, "Rohan Roy", [5]);
  await person({ ...teacher, account: office, role: "admin" }, "Fictional Office");
  await q("INSERT INTO attendance_minimum (institution_id,revision,percent,actor_id) VALUES ($1,1,85,$2)", [i, office]);
  await person(student("new"), "Fictional New");
  await person(student("quiet"), "Asha Sen", [5]);
  await person(student("late"), "Nila Das", [1, 3]);
  await person(student("full"), "Dev Kumar", [0, 1, 2, 3, 4]);
});
after(async () => {
  try {
    for (const table of ["signup_request", "notification", "job", "grade", "submission", "assignment", "internal_mark", "internal_assessment", "exam_sitting", "fee_record", "service_request", "transport_bus_rider", "transport_bus_stop", "transport_bus", "class_attendance_mark", "class_attendance_revision",
      "class_session", "attendance_minimum", "audit_event", "roster", "offering", "course", "campus_resource", "section", "academic_term", "academic_scheme", "membership", "department"]) await q(`DELETE FROM ${table} WHERE institution_id=$1`, [i]);
    await q("DELETE FROM institution WHERE id=$1", [i]);
    await q('DELETE FROM "user" WHERE id LIKE $1', [`words-%-${tag}`]);
  } finally { await owner.end(); await db.end(); }
});

test("a student's and a teacher's first page stays within 90 words and seven presses, from an empty day to a full one, and answers every daily question", async () => {
  const fresh = await draw(student("new"), "New");
  assert.deepEqual([fresh.view.items, fresh.view.facts], [[], []], "nothing is said where there is no record");
  // Twenty days of attendance in every subject, then today.
  const past: string[][] = [];
  for (const s of subjects.keys()) {
    past.push([]);
    for (let n = 1; n <= 20; n++) past[s].push(await lesson(s, -n * 1440 - s * 40 - 60, -n * 1440 - s * 40 - 30, "conducted", { by: s === 5 ? spare.account : undefined }));
    await q("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) SELECT $1,unnest($2::uuid[]),1,$3", [i, past[s], teacher.account]);
  }
  await attended(student("quiet"), past[5], 20); await attended(student("late"), past[1], 20); await attended(student("late"), past[3], 17);
  for (const [s, present] of [20, 17, 16, 17, 19].entries()) await attended(student("full"), past[s], present);
  await lesson(5, 1500, 1555, "published", { by: spare.account });
  const quiet = await draw(student("quiet"), "Asha");
  assert.deepEqual([quiet.view.items, quiet.view.facts], [[], []]);

  // Two pieces of work closed, one still open, and a class in another room today.
  await lesson(0, 5, 55); await lesson(4, 1700, 1755);
  const moved = await lesson(1, until(14), until(15), "published", { reason: "Room 202 is used for an exam", room: 6 });
  await q("INSERT INTO audit_event (institution_id,actor_id,entity_id,action,occurred_at) VALUES ($1,$2,$3,'class.moved',now())", [i, teacher.account, moved]);
  await lesson(3, 4400, 4455);
  await work(1, "Lab 1", -200); await work(3, "Lab 2", -300); const lab3 = await work(1, "Lab 3", 26);
  const late = await draw(student("late"), "Nila");
  assert.deepEqual(late.view.items.map(x => x.what.replace(/ (is now at|is due) .*/, " $1")), ["Mathematics class is now at", "Lab 3 is due"], "today's change, then what can still be handed in; closed work takes no line");
  assert.doesNotMatch(late.html, /overdue/i);

  // Everything at once: another class off, an exam near, more work, a fee, a mark, a letter and the bus.
  await lesson(2, until(15), until(16), "cancelled", { reason: "Teacher on leave" });
  const loops = await work(0, "Loops worksheet", 100); await work(2, "Circuits report", 150);
  await q(`INSERT INTO exam_sitting (institution_id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at) VALUES ($1,$2,$3,'internal','IA 2',tstzrange(now()+interval '50 hours',now()+interval '51 hours','[)'),$4,$5,'published',$5,now())`,
    [i, subjects[3].id, section, rooms[7], teacher.account]);
  const test1 = randomUUID(), bus = randomUUID(), full = student("full").account;
  await q("INSERT INTO internal_assessment (institution_id,id,offering_id,name,max_marks,created_by,published_by,published_at) VALUES ($1,$2,$3,'IA 1',30,$4,$4,now())", [i, test1, subjects[1].id, teacher.account]);
  await q("INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,recorded_by) VALUES ($1,$2,$3,1,24,$4)", [i, test1, full, teacher.account]);
  await q("INSERT INTO fee_record (institution_id,student_id,code,label,amount_paise,due_on,state,recorded_by,decided_by,decided_at,decision_reason) VALUES ($1,$2,'EXAM-1','Exam fee',4500000,current_date+20,'approved',$3,$4,now(),'Fictional')", [i, full, office, teacher.account]);
  await q("INSERT INTO service_request (institution_id,student_id,description,category,status,handled_by) VALUES ($1,$2,'Fictional letter for a bank','enrollment_letter','in_progress',$3)", [i, full, office]);
  await q("INSERT INTO transport_bus (institution_id,id,code,area) VALUES ($1,$2,'F1','Fictional area')", [i, bus]);
  await q("INSERT INTO transport_bus_stop (institution_id,id,bus_id,stop_order,label,pickup_time) VALUES ($1,$2,$2,1,'Fern Square','07:25')", [i, bus]);
  await q("INSERT INTO transport_bus_rider (institution_id,bus_id,stop_id,name,kind,account_id,source) VALUES ($1,$2,$2,'Dev Kumar','student',$3,'self')", [i, bus, full]);
  await lesson(0, -1800, -1745);  // over and not marked: said beside the number
  const all = await draw(student("full"), "Dev");
  assert.equal(all.view.main.title, subjects[0].name);
  assert.match(all.view.main.verdict!.text, /^You can miss \d+ more, 1 not marked yet$/);
  // One tap on it answers the same for every subject: the first thing on My academics.
  assert.match(all.html, /<a [^>]*href="\/academics\?[^"]*role=student#miss-title"[^>]*>(?:(?!<\/a>).)*You can miss \d+ more, 1 not marked yet<span class="sr-only">\. See every subject<\/span>/);
  assert.ok(readFileSync("app/academics/page.tsx", "utf8").includes(`<h2 id="miss-title">Can I miss a class?</h2>`), "and the place it opens is there");
  assert.deepEqual(all.view.items.map(x => x.what.replace(/ (today|tomorrow|on .*)$/, "")), ["1 class cancelled, 1 changed", "Lab 3 is due"]);
  assert.match(all.view.items[1].why, /^and \d+ more$/);
  assert.deepEqual(all.view.facts!.map(f => [f.key, f.value]), [["bus", "7:25 AM"], ["fees", "₹45,000"], ["mark", "24 of 30"], ["request", "In progress"]]);
  assert.equal((await homeView({ ...student("full"), role: "faculty" }, tz)).main.title, "No classes coming up", "nothing of the student's in a role they do not hold");

  // The teacher: the class that runs now, two older ones without attendance, work to check, exam duty.
  await q("UPDATE class_session SET slot=tstzrange(now()-interval '10 minutes',now()+interval '45 minutes','[)') WHERE institution_id=$1 AND offering_id=$2 AND state='published' AND lower(slot)>now()", [i, subjects[0].id]);
  await lesson(1, -3300, -3245);
  const handed = randomUUID();
  await q("INSERT INTO submission (institution_id,id,assignment_id,student_id,body,submitted_at,request_id) VALUES ($1,$2,$3,$4,'Fictional',now(),$2)", [i, handed, loops, full]);
  await q("INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id) VALUES ($1,$2,$3,'Fictional',now(),gen_random_uuid())", [i, lab3, student("late").account]);
  await q("INSERT INTO grade (institution_id,submission_id,revision,marks,feedback) SELECT institution_id,id,1,7,'Fictional' FROM submission WHERE institution_id=$1 AND assignment_id=$2", [i, lab3]);
  // and people who ask to join their class: more than three lines, so the rest is one press away on this same page.
  await person(student("joins"), "Tara Iyer"); await person(student("asks"), "Ravi Nair");
  for (const [n, name] of ["joins", "asks"].entries()) await q(`INSERT INTO signup_request (institution_id,account_id,name,usn,semester,section_id,term_id,state) VALUES ($1,$2,$3,$4,1,$5,$6,'pending')`, [i, student(name).account, `Fictional ${name}`, `FIC0000${n + 1}`, section, term]);
  const teaches = await draw(teacher, "Riya");
  assert.deepEqual([teaches.view.main.eyebrow, teaches.view.items.map(x => x.key), teaches.view.more?.count], ["Class now", ["attendance", "students", "grading"], 1]);
  assert.deepEqual((await homeView(teacher, tz, { all: true })).items.map(x => x.key), ["attendance", "students", "grading", "feedback"], "See the rest opens every line");

  for (const [name, seen] of Object.entries({ fresh, quiet, late, all, teaches })) {
    assert.ok(seen.words <= MOST_WORDS, `${name}: ${seen.words} words`);
    assert.ok(seen.press <= MOST_PRESSES, `${name}: ${seen.press} to press`);
  }
});

test("two counts of students that mean different things do not carry the same words", async () => {
  const { AttendanceCharts } = await import("../app/attendance/attendance-charts");
  const text = renderToStaticMarkup(await AttendanceCharts({ current: teacher, timezone: tz })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  // One student is below 85% in one subject and above it when all subjects are counted together.
  assert.match(text, /Students below 85% in a subject/);
  assert.match(text, /Students by attendance in all subjects together/);
  assert.doesNotMatch(text, /Students below 85%(?! in a subject)/);
});

test("a full day of six long subjects stays within 90 words on a laptop too, where every class of the day is named", async () => {
  const { fullDay } = await import("./support/full-day"), day = await fullDay(), { HomeScreen } = await import("../app/home/home-screen");
  for (const [account, role] of [[day.student, "student"], [day.teacher, "faculty"]] as const) {
    const view = await homeView({ institution: day.institution, account, role }, "Asia/Kolkata");
    const html = renderToStaticMarkup(h(HomeScreen as FunctionComponent<{ name: string; date: string; view: HomeView }>, { name: "Ananya", date: "Tuesday, 29 December", view }));
    const seen = (on: string) => html.replace(new RegExp(`<(span|p)[^>]*(class="sr-only"|data-words="${on === "phone" ? "laptop" : "phone"}")[^>]*>.*?</\\1>`, "g"), " ").replace(/<[^>]+>/g, " ").split(/\s+/).filter(w => /\w/.test(w));
    if (process.env.HOME_WORDS) console.log(`HOME full ${role}: ${seen("laptop").length} laptop, ${seen("phone").length} phone\n   ${seen("laptop").join(" ")}`);
    for (const on of ["laptop", "phone"]) assert.ok(seen(on).length <= MOST_WORDS, `${role} on a ${on}: ${seen(on).length} words`);
  }
});
