// How fast each role's home is, and how many times it reads the database, on a local fictional database.
//   1. npm run db:seed && npm run db:seed-demo (NEXUS_DEMO_SEED=1, a local database that is only for this)
//   2. start the app on a local port, then: npx tsx scripts/measure-home.ts http://127.0.0.1:3101 [path, "/" by default] [role alias …]
// "Reads" are database round trips: committed transactions counted by PostgreSQL itself (every query outside a transaction is one),
// divided by the number of page views. They include the session check and the menu. A page's reads that go out joined (lib/read-batch.ts) are one. Nothing is written and no other host is called.
//
//   npx tsx scripts/measure-home.ts http://127.0.0.1:3101 busy
// makes a class of twelve made-up students on their busiest day (six classes, a cancelled one, work due and overdue, an exam, notices, a bus, a
// semester move) in the same local database, each with a different record, and counts what the main part of each one's home holds: words and
// things to press, as a phone shows them and as a laptop shows them. What the page loads later (the line about
// installing, from the third visit on) is said apart, because it is not in the page the server sends.
import "./environment";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { databaseConnection } from "../lib/database-target";
import { demoEmail, demoPassword, fixtures as f, personas } from "./fixtures";

const [base = "http://127.0.0.1:3101", path = "/", ...only] = process.argv.slice(2);
const VIEWS = 12;
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));

const subjects = ["Electromagnetic Field Theory", "Signals and Systems", "Introduction to Programming", "Power Electronics Laboratory", "Engineering Mathematics III", "Control Systems"];
type Student = { note: string; /** Classes held and attended in each subject. */ held: number; there: number; bus?: "list" | "route"; joined?: boolean; done?: boolean };
const twelve: Student[] = [{ note: "safe, bus list", held: 20, there: 20, bus: "list" }, { note: "safe, route stop", held: 20, there: 19, bus: "route" }, { note: "at the minimum", held: 20, there: 17, bus: "list" }, { note: "just below", held: 20, there: 16, bus: "list" },
  { note: "far below", held: 20, there: 14, bus: "route" }, { note: "cannot reach it", held: 40, there: 8, bus: "list" }, { note: "no class counted", held: 0, there: 0, bus: "list" }, { note: "joined today", held: 0, there: 0, joined: true }, { note: "one class held", held: 1, there: 1, bus: "route" },
  { note: "no bus", held: 20, there: 18 }, { note: "all work handed in", held: 20, there: 18, bus: "list", done: true }, { note: "below, no bus", held: 20, there: 15 }];

/** The busy class. Returns each student's email. */
async function busyDay(db: Client) {
  const q = (sql: string, values: unknown[] = []) => db.query(sql, values), i = f.institution, tag = randomUUID().slice(0, 6), [section, term, next, scheme, room, bus, stop, route, pick] = Array.from({ length: 9 }, () => randomUUID());
  const id = async (alias: string) => (await q('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string, teacher = await id("faculty"), office = await id("admin");
  await q("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,$3)", [i, scheme, `Busy scheme ${tag}`]);
  await q("INSERT INTO see_eligibility_rule (institution_id,scheme_id,revision,cie_max_marks,cie_min_percent,attendance_min_percent,condonation_floor_percent,confirmed,source,set_by) VALUES ($1,$2,1,50,40,85,75,true,'Made up',$3)", [i, scheme, office]);
  await q("INSERT INTO academic_term (institution_id,id,scheme_id,name,ends_on) VALUES ($1,$2,$4,$5,current_date+6),($1,$3,$4,$6,NULL)", [i, term, next, scheme, `Busy term ${tag}`, `Semester 4·${tag}`]);
  await q("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, section, `Busy ${tag}`]);
  await q("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Made up')", [i, room, `Room 204·${tag}`]);
  const offerings: string[] = [];
  for (const name of subjects) {
    const o = randomUUID(); offerings.push(o);
    await q("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, o, f.department, `${name}·${tag}`]);
    await q("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$2,$3,$4)", [i, o, section, term]);
    await q("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, o, teacher]);
  }
  const students: { id: string; email: string; s: Student }[] = [];
  for (const [n, s] of twelve.entries()) {
    const account = randomUUID(), email = `busy-${n}-${tag}@nexus.example.invalid`;
    await q('INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,true)', [account, `Ananya Busy${n}`, email]);
    await q('INSERT INTO account SELECT (jsonb_populate_record(a,jsonb_build_object(\'id\',$1::text,\'userId\',$1::text,\'accountId\',$1::text))).* FROM account a JOIN "user" u ON u.id=a."userId" WHERE u.email=$2 AND a.password IS NOT NULL', [account, demoEmail("student")]);
    await q("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [i, account]);
    await q("INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,o,$3,'student' FROM unnest($2::uuid[]) o", [i, offerings, account]);
    await q("INSERT INTO guide_walkthrough (institution_id,account_id,role,outcome) VALUES ($1,$2,'student','finished')", [i, account]);  // not their first sign-in
    students.push({ id: account, email, s });
  }
  const lesson = async (o: string, from: string, minutes: number, state: string) => { const s = randomUUID();
    await q(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,change_reason,teacher_pending)
      SELECT $1,$2,$2,$3,$4,$5,$6,tstzrange(t,t+make_interval(mins=>$7),'[)'),$8,$5,now(),CASE WHEN $8='cancelled' THEN 'Teacher on leave' END,'Dr Meera Krishnamurthy' FROM (SELECT (${from}) AS t) x`, [i, s, o, section, teacher, room, minutes, state]); return s; };
  // Today's six classes stand around this moment, whatever the hour is.
  const midnight = "((now() AT TIME ZONE 'Asia/Kolkata')::date::timestamp AT TIME ZONE 'Asia/Kolkata')", first = `least(greatest(${midnight},now()-interval '130 minutes'),${midnight}+interval '18 hours')`;
  for (const [n, o] of offerings.entries()) { await lesson(o, `${first}+interval '${n} hours'`, 55, "published"); for (const d of [1, 2, 3, 5]) await lesson(o, `${midnight}+interval '${d} days ${9 + n} hours'`, 55, "published"); }
  await lesson(offerings[5], `${midnight}+interval '1 day 16 hours'`, 55, "cancelled");
  for (const o of offerings) for (let n = 0; n < Math.max(...twelve.map(s => s.held)); n++) {
    const s = await lesson(o, `${midnight}-interval '${n + 2} days'+interval '${9 + offerings.indexOf(o)} hours'`, 55, "conducted");
    await q("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, s, teacher]);
    const here = students.filter(x => n < x.s.held);
    await q("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) SELECT $1,$2,1,x.s,x.m FROM unnest($3::text[],$4::text[]) x(s,m)", [i, s, here.map(x => x.id), here.map(x => n < x.s.there ? "present" : "absent")]);
  }
  for (const [n, [title, hours]] of ([["Boundary conditions worksheet", 5], ["Fourier series problem set", 26], ["Loops and functions assignment", 60], ["Converter design report", -30], ["Laplace transform tutorial", -80]] as const).entries()) {
    const a = randomUUID();
    await q("INSERT INTO assignment (institution_id,id,offering_id,title,description,deadline,max_marks,author_id,published_at) VALUES ($1,$2,$3,$4,'Made up',now()+make_interval(hours=>$5),10,$6,now()-interval '9 days')", [i, a, offerings[n], title, hours, teacher]);
    for (const x of students.filter(x => x.s.done)) await q("INSERT INTO submission (institution_id,assignment_id,student_id,body,submitted_at,request_id) VALUES ($1,$2,$3,'Made up',now()-interval '4 days',gen_random_uuid())", [i, a, x.id]);
  }
  await q(`INSERT INTO exam_sitting (institution_id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,created_by,published_at,source) SELECT $1,$2,$6,'internal','IA 2',tstzrange(t,t+interval '90 minutes','[)'),$3,$4,'published',$5,now(),'Made up'
    FROM (SELECT ${midnight}+interval '2 days 10 hours' AS t) x`, [i, offerings[4], room, teacher, office, section]);
  for (const n of [1, 2, 3]) await q("INSERT INTO notice (institution_id,title,body,author_id,author_role,published_at) VALUES ($1,$2,'Made up',$3,'admin',now())", [i, `Made up notice ${n} ${tag}`, office]);
  await q("INSERT INTO semester_move (institution_id,section_id,from_term_id,to_term_id,last_day,first_day,moved_by) VALUES ($1,$2,$3,$4,current_date+6,current_date+12,$5)", [i, section, term, next, office]);
  const moved = randomUUID();
  await q("INSERT INTO course (institution_id,id,department_id,name) VALUES ($1,$2,$3,$4)", [i, moved, f.department, `Digital Signal Processing ${tag}`]);
  await q("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$2,$3,$4)", [i, moved, section, next]);
  await q("INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,$2,s,'student' FROM unnest($3::text[]) s", [i, moved, students.map(x => x.id)]);
  await q("INSERT INTO transport_bus (institution_id,id,code,area) VALUES ($1,$2,$3,'Made up')", [i, bus, `B${tag}`]);
  await q("INSERT INTO transport_bus_stop (institution_id,id,bus_id,stop_order,label,pickup_time) VALUES ($1,$2,$3,1,'Kuvempu Nagar Main Gate','07:25')", [i, stop, bus]);
  await q("INSERT INTO transport_route (institution_id,id,code,label,direction) VALUES ($1,$2,$3,'Made up line','inbound')", [i, route, `R${tag}`]);
  await q("INSERT INTO transport_route_revision (institution_id,route_id,revision,published_at) VALUES ($1,$2,1,now())", [i, route]);
  await q("INSERT INTO transport_stop (institution_id,route_id,id) VALUES ($1,$2,$3)", [i, route, pick]);
  await q("INSERT INTO transport_route_stop (institution_id,route_id,revision,stop_id,stop_order,label,lat,lon,arrival_offset_min) VALUES ($1,$2,1,$3,1,'Fern Square',12.3,76.6,5)", [i, route, pick]);
  await q("UPDATE transport_route SET published_revision=1 WHERE id=$1", [route]);
  for (const x of students) {
    if (x.s.bus === "list") await q("INSERT INTO transport_bus_rider (institution_id,bus_id,stop_id,name,kind,account_id,source) VALUES ($1,$2,$3,'Made up','student',$4,'self')", [i, bus, stop, x.id]);
    if (x.s.bus === "route") await q("INSERT INTO transport_choice (institution_id,student_id,route_id,stop_id) VALUES ($1,$2,$3,$4)", [i, x.id, route, pick]);
    if (x.s.joined) await q("INSERT INTO signup_request (institution_id,account_id,name,usn,semester,section_id,term_id,state,decided_by,decided_at) VALUES ($1,$2,'Ananya Busy',$3,3,$4,$5,'approved',$6,now())", [i, x.id, `BUSY${tag.toUpperCase()}`, section, term, office]);
  }
  return students;
}

/** The main part of the page the server sends: its text without what stands in a closed panel, and what can be pressed. */
function mainPart(html: string) {
  let main = html.slice(html.indexOf("<main"), html.lastIndexOf("</main>")).replace(/<(script|style|template|svg)\b[\s\S]*?<\/\1>/g, "").replace(/<!--[\s\S]*?-->/g, "");
  main = main.replace(/<details(?![^>]*\bopen\b)[^>]*>([\s\S]*?)<\/details>/g, (_all, inside: string) => inside.match(/<summary[\s\S]*?<\/summary>/)?.[0] ?? "");
  const words = (part: string) => part.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).length;
  const press = (part: string) => (part.match(/<(a|button|summary|select|textarea|input(?![^>]*type="hidden"))\b/g) ?? []).length;
  // Words that only one of the two shows carry data-words: a phone draws the line of the day bare, a laptop needs no "Then ..." beside it.
  const without = (who: "phone" | "laptop") => main.replace(new RegExp(`<(span|p)[^>]*data-words="${who}"[^>]*>[\\s\\S]*?</\\1>`, "g"), ""), phone = without("laptop");
  return { laptop: words(without("phone")), phone: words(phone), press: press(main), text: phone.replace(/<\/(p|h1|h2|a|li|span|strong)>/g, " | ").replace(/<[^>]+>/g, "").replace(/(\s*\|\s*)+/g, " | ").replace(/&#x27;/g, "'") };
}

async function busy(base: string) {
  const client = new Client({ connectionString: databaseConnection("migration") });
  await client.connect();
  try {
    const students = await busyDay(client);
    let worst = { laptop: 0, phone: 0, press: 0 };
    for (const x of students) {
      const signIn = await fetch(`${base}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ email: x.email, password: demoPassword }) });
      if (!signIn.ok) throw new Error(`Sign-in failed: ${signIn.status}`);
      const cookie = signIn.headers.getSetCookie().map(c => c.split(";")[0]).join("; "), page = await fetch(`${base}/?institution=${f.institution}&role=student`, { headers: { cookie } }), m = mainPart(await page.text());
      worst = { laptop: Math.max(worst.laptop, m.laptop), phone: Math.max(worst.phone, m.phone), press: Math.max(worst.press, m.press) };
      console.log(`${x.s.note.padEnd(20)} ${page.status}  phone ${String(m.phone).padStart(3)} words  laptop ${String(m.laptop).padStart(3)}  to press ${m.press}\n    ${m.text}`);
    }
    console.log(`worst of ${students.length}: phone ${worst.phone} words, laptop ${worst.laptop}, ${worst.press} to press. From the third visit in a browser tab: 9 words and 2 to press more, last on the page.`);
  } finally { await client.end(); }
}

async function main() {
  const local = (url: string) => ["127.0.0.1", "localhost"].includes(new URL(url).hostname);
  if (!local(base) || !local(process.env.MIGRATION_DATABASE_URL ?? "http://unset")) throw new Error("This measures a local app on a local database only.");
  if (path === "busy") return busy(base);
  const client = new Client({ connectionString: databaseConnection("migration") });
  await client.connect();
  // A connection hands in its last counts when it has been quiet for ten seconds, so shorter waits miss some of them.
  const commits = async () => { await pause(10_800); return Number((await client.query("SELECT xact_commit FROM pg_stat_database WHERE datname=current_database()")).rows[0].xact_commit); };
  try {
    for (const [, alias, role] of Object.values(personas).filter(([, a]) => only.length ? only.includes(a) : !["outsider", "replacement", "tenant"].includes(a))) {
      const signIn = await fetch(`${base}/api/auth/sign-in/email`, { method: "POST", headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({ email: demoEmail(alias), password: demoPassword }) });
      if (!signIn.ok) throw new Error(`Sign-in as ${alias} failed: ${signIn.status}`);
      const cookie = signIn.headers.getSetCookie().map(c => c.split(";")[0]).join("; ");
      const url = `${base}${path}${path.includes("?") ? "&" : "?"}institution=${f.institution}&role=${role}`;
      const view = async () => { const at = performance.now(), page = await fetch(url, { headers: { cookie } }), html = await page.text(); return { ms: performance.now() - at, status: page.status, size: html.length }; };
      for (let i = 0; i < 3; i++) await view();  // compile and warm up
      const idleAt = await commits(), times: number[] = [];
      let last = { status: 0, size: 0 };
      for (let i = 0; i < VIEWS; i++) { const v = await view(); times.push(v.ms); last = v; }
      const reads = (await commits() - idleAt - 1) / VIEWS;
      times.sort((a, b) => a - b);
      console.log(`${alias.padEnd(10)} ${String(last.status)}  reads per view ${reads.toFixed(1).padStart(5)}  median ${times[VIEWS / 2].toFixed(0).padStart(4)} ms  html ${(last.size / 1024).toFixed(0)} KB`);
    }
  } finally { await client.end(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
