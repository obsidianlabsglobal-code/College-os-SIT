// covers: ID-014, AD-020 — other software of a college reads with a key: what it gets, and everything it is refused
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { GET, POST } from "../app/api/college/[college]/[what]/route";
import { db } from "../lib/db";
import { endOutsideKey, makeOutsideKey, outsideKeys, outsideLimits } from "../lib/outside-key";
import type { Scope } from "../lib/scope";
import { fixtures as f } from "../scripts/fixtures";
import { classroom, type Classroom } from "./aura-attendance-support";

const i = f.institution, tag = randomUUID().slice(0, 8), admin: Scope = { institution: i, role: "admin", account: `key-office-${tag}` }, mates = Array.from({ length: 5 }, (_, n) => `key-mate-${n}-${tag}`);
let room: Classroom, small: Classroom, section: string, notice: string, hidden: string;
const q = (sql: string, params: unknown[] = []) => room.owner.query(sql, params), count = async (sql: string, params: unknown[] = []) => (await q(sql, params)).rows[0].n as number;
const call = async (key: string | null, what: string, { college = i, post, send }: { college?: string; post?: unknown; send?: string } = {}) => {
  const request = new Request(`http://localhost/api/college/${college}/${what}`, { method: post === undefined ? "GET" : "POST", headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(send ? { "idempotency-key": send } : {}) }, ...(post === undefined ? {} : { body: typeof post === "string" ? post : JSON.stringify(post) }) });
  const answer = await (post === undefined ? GET : POST)(request, { params: Promise.resolve({ college, what: what.split("?")[0] }) }), body = await answer.json() as Record<string, unknown>;
  return { status: answer.status, body, text: JSON.stringify(body), headers: answer.headers };
};
const used = (who = admin.account) => q("DELETE FROM audit_event WHERE actor_id=$1", [who]);
before(async () => {
  room = await classroom([{ name: `Key Physics ${tag}`, present: 3, absent: 1, left: 0 }]); small = await classroom([{ name: `Key Small ${tag}`, present: 2, absent: 3 }]);
  section = (await q("SELECT name FROM section WHERE id=$1", [room.section])).rows[0].name;
  await q(`INSERT INTO "user" (id,name,email,"emailVerified") SELECT a,'Zubeda Keymate',a||'@nexus.example.invalid',true FROM unnest($1::text[]) a`, [[admin.account, ...mates]]);
  await q("INSERT INTO membership (institution_id,account_id,role) SELECT $1,a,CASE WHEN a=$3 THEN 'admin' ELSE 'student' END FROM unnest($2::text[]) a", [i, [admin.account, ...mates], admin.account]);
  await q("INSERT INTO roster (institution_id,offering_id,account_id,role) SELECT $1,$2,a,'student' FROM unnest($3::text[]) a", [i, room.offerings[0], mates]);
  await room.session(0, 1, "published", { at: 540, length: 60 }); await room.session(0, 1, "cancelled", { at: 660, length: 60 }); await room.session(0, 1, "draft", { at: 780, length: 60 });
  notice = randomUUID(); hidden = randomUUID();
  await q("INSERT INTO notice (institution_id,id,author_id,author_role,title,body,published_at) VALUES ($1,$2,$3,'admin',$4,'For all.',now())", [i, notice, admin.account, `Open day ${tag}`]);
  await q("INSERT INTO notice (institution_id,id,author_id,author_role,section_id,title,body,published_at) VALUES ($1,$2,$3,'admin',$4,$5,'One class only.',now())", [i, hidden, admin.account, room.section, `Class talk ${tag}`]);
});
after(async () => {
  try {
    await q("DELETE FROM send_once WHERE account_id=$1", [admin.account]).catch(() => null);
    await q("DELETE FROM notice WHERE author_id=$1", [admin.account]); await q("DELETE FROM outside_key WHERE created_by=$1", [admin.account]); await q("DELETE FROM roster WHERE account_id=ANY($1)", [mates]);
    await used(); await q("DELETE FROM membership WHERE account_id=ANY($1)", [[admin.account, ...mates]]); await q('DELETE FROM "user" WHERE id=ANY($1)', [[admin.account, ...mates]]);
    await small.done(); await room.done();
  } finally { await db.end(); }
});

test("off until the office makes a key: no key, a made-up one and a signed-in browser get nothing", async () => {
  for (const what of ["timetable", "notices", "attendance", "anything"]) for (const key of [null, "x", `cos_${"a".repeat(43)}`, "Bearer"]) { const r = await call(key, what); assert.equal(r.status, 401, `${what} ${key}`); assert.deepEqual(Object.keys(r.body), ["error"]); }
  assert.equal((await call(null, "notices", { post: { title: "x", text: "y" } })).status, 401);
  for (const role of ["student", "faculty", "hod", "principal", "transport"] as const) { await assert.rejects(async () => makeOutsideKey({ ...admin, role }, { name: "College website", draft: false }), /office/i, role); assert.deepEqual(await outsideKeys({ ...admin, role }), []); }
  await assert.rejects(() => makeOutsideKey({ ...admin, institution: f.otherInstitution }, { name: "College website", draft: false })); await assert.rejects(() => makeOutsideKey({ ...admin, account: room.student.account }, { name: "College website", draft: false }));
  assert.equal(await count("SELECT count(*)::int AS n FROM outside_key"), 0);
});

test("a key reads the timetable, notices for everyone and counts; the record has each step and the key is only a fingerprint", async () => {
  const key = await makeOutsideKey(admin, { name: "College website", draft: false }), rows = (await q("SELECT * FROM outside_key WHERE created_by=$1", [admin.account])).rows;
  assert.match(key, /^cos_[\w-]{43}$/); assert.equal(JSON.stringify(rows).includes(key.slice(4)), false); assert.equal(JSON.stringify(await outsideKeys(admin)).includes(key.slice(4)), false);
  const day = (await q("SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date+1,'YYYY-MM-DD') AS d")).rows[0].d, week = await call(key, `timetable?from=${day}&class=${encodeURIComponent(section)}`), classes = week.body.classes as Record<string, unknown>[];
  assert.deepEqual([week.status, week.headers.get("cache-control"), classes.map(c => [c.subject, c.cancelled])], [200, "no-store", [[`Key Physics ${tag}`, false], [`Key Physics ${tag}`, true]]], "never a draft class");
  assert.deepEqual(Object.keys(classes[0]).sort(), ["batch", "cancelled", "class", "ends", "room", "starts", "subject"]);
  for (const wrong of ["from=tomorrow", "days=8", "days=0", "from=2027-02-31"]) assert.equal((await call(key, `timetable?${wrong}`)).status, 400, wrong);
  const news = await call(key, "notices"); assert.ok(news.text.includes(`Open day ${tag}`)); assert.equal(news.text.includes(`Class talk ${tag}`), false, "a notice to one class is not for everyone"); assert.equal(news.text.includes("Zubeda"), false, "not who wrote it");
  assert.equal((await call(key, "marks")).status, 404); assert.equal((await call(key, "notices", { post: { title: "x", text: "y" } })).status, 403, "it may only read"); assert.equal(await count("SELECT count(*)::int AS n FROM notice WHERE author_id=$1 AND published_at IS NULL", [admin.account]), 0);
  assert.deepEqual((await q("SELECT action FROM audit_event WHERE actor_id=$1 ORDER BY id", [admin.account])).rows.map(r => r.action), ["outside_key.made", "outside_key.used_today"], "the first use of the day once, not every call");
});

test("nothing about a person: counts only, and none for a class so small that a count is a person", async () => {
  const key = await makeOutsideKey(admin, { name: "Notice board", draft: false }), all = await call(key, "attendance"), classes = all.body.classes as Record<string, unknown>[];
  assert.deepEqual(classes.find(c => c.subject === `Key Physics ${tag}`), { class: section, subject: `Key Physics ${tag}`, students: 6, classes_held: 4, present: 3, absent: 1 });
  const few = classes.find(c => c.subject === `Key Small ${tag}`)!; assert.deepEqual([few.too_few_students, "present" in few, "absent" in few, "students" in few], [true, false, false, false]);
  const everything = all.text + (await call(key, "timetable?days=7")).text + (await call(key, "notices")).text;
  for (const { id, name, email } of (await q('SELECT u.id,u.name,u.email FROM "user" u JOIN membership m ON m.account_id=u.id WHERE m.institution_id=$1', [i])).rows) for (const word of [id, name, email]) assert.equal(everything.includes(word), false, "no account, name or address of anyone");
  assert.doesNotMatch(everything, /usn|teacher|faculty|student_id|email|phone/i);
});

test("another college, a key taken back, one whose maker left, and too many calls are refused", async () => {
  const key = await makeOutsideKey(admin, { name: "Hall screen", draft: true }), id = (await outsideKeys(admin)).find(k => k.name === "Hall screen")!.id;
  for (const college of [f.otherInstitution, randomUUID(), "x"]) for (const what of ["timetable", "notices", "attendance"]) { const r = await call(key, what, { college }); assert.deepEqual([r.status, Object.keys(r.body)], [403, ["error"]], what); }
  assert.equal((await call(key, "notices", { college: f.otherInstitution, post: { title: "x", text: "y" } })).status, 403);
  await q("UPDATE outside_key SET hour_start=now(),hour_calls=$2 WHERE id=$1", [id, outsideLimits.callsPerHour - 1]);
  assert.equal((await call(key, "notices")).status, 200); const busy = await call(key, "notices"); assert.deepEqual([busy.status, busy.headers.get("retry-after"), Object.keys(busy.body)], [429, "3600", ["error"]]); assert.equal((await call(key, "notices", { post: { title: "x", text: "y" } })).status, 429);
  await q("UPDATE outside_key SET hour_start=now()-interval '61 minutes' WHERE id=$1", [id]); assert.equal((await call(key, "notices")).status, 200, "the next hour");
  await q("UPDATE membership SET ended_at=now() WHERE account_id=$1", [admin.account]); assert.equal((await call(key, "notices")).status, 401, "its maker left the office"); await q("UPDATE membership SET ended_at=NULL WHERE account_id=$1", [admin.account]);
  await assert.rejects(() => endOutsideKey({ ...admin, institution: f.otherInstitution }, id)); await assert.rejects(async () => endOutsideKey({ ...admin, role: "faculty" }, id), /office/i); assert.equal((await call(key, "notices")).status, 200);
  await endOutsideKey(admin, id); for (const what of ["timetable", "notices", "attendance"]) assert.equal((await call(key, what)).status, 401, "taken back"); await assert.rejects(() => endOutsideKey(admin, id), /already taken back/);
  for (let n = (await outsideKeys(admin)).filter(k => !k.ended_at).length; n < outsideLimits.keys; n++) await makeOutsideKey(admin, { name: `Extra ${n}`, draft: false }); await assert.rejects(() => makeOutsideKey(admin, { name: "One too many", draft: false }), /already 5 keys/);
});

test("a draft reaches nobody until its person posts it; the same one is stored once, and a wrong one not at all", async () => {
  await q("UPDATE outside_key SET ended_at=now(),ended_by=created_by WHERE created_by=$1 AND ended_at IS NULL", [admin.account]);
  const key = await makeOutsideKey(admin, { name: "Website editor", draft: true }), send = randomUUID(), post = { title: `Library closed ${tag}`, text: "It opens again on Monday." };
  const one = await call(key, "notices", { post, send }), again = await call(key, "notices", { post, send }); assert.deepEqual([one.status, one.body.state, again.status, again.body.id], [201, "draft", 201, one.body.id]);
  const [row] = (await q("SELECT author_id,author_role,published_at,section_id,for_guardians FROM notice WHERE id=$1", [one.body.id])).rows; assert.deepEqual(row, { author_id: admin.account, author_role: "admin", published_at: null, section_id: null, for_guardians: false });
  const same = randomUUID(), four = await Promise.all(Array.from({ length: 4 }, () => call(key, "notices", { post: { ...post, title: `Four ${tag}` }, send: same }))); assert.equal(new Set(four.map(r => r.body.id)).size, 1);
  assert.equal(await count("SELECT count(*)::int AS n FROM audit_event WHERE entity_id=$1 AND action='outside_key.notice_drafted'", [four[0].body.id]), 1, "one draft, one line in the log"); await q("DELETE FROM notice WHERE id=$1", [four[0].body.id]);
  assert.equal(await count("SELECT count(*)::int AS n FROM notice WHERE title=$1", [post.title]), 1); assert.equal(await count("SELECT count(*)::int AS n FROM notification WHERE entity_id=$1", [one.body.id]), 0); assert.equal((await call(key, "notices")).text.includes(post.title), false);
  for (const wrong of [{}, { title: "x" }, { ...post, publish: true }, { ...post, section: room.section }, { title: "x".repeat(161), text: "y" }, { title: "x", text: "y".repeat(8001) }, "not json", "x".repeat(50_000)]) assert.equal((await call(key, "notices", { post: wrong })).status, 400);
  assert.equal((await call(key, "timetable", { post })).status, 404); assert.equal(await count("SELECT count(*)::int AS n FROM notice WHERE author_id=$1 AND published_at IS NULL", [admin.account]), 1);
  assert.equal(await count("SELECT count(*)::int AS n FROM audit_event WHERE entity_id=$1 AND action='outside_key.notice_drafted'", [one.body.id]) >= 1, true); assert.equal((await q("SELECT count(*)::int AS n FROM audit_event WHERE actor_id=$1 AND action LIKE '%published'", [admin.account])).rows[0].n, 0);
});

test("the page for people says the limits that hold", () => {
  const page = readFileSync(new URL("../app/help/software/page.tsx", import.meta.url), "utf8"); for (const word of Object.keys(outsideLimits).filter(k => k !== "keys")) assert.ok(page.includes(`outsideLimits.${word}`), word);
  for (const status of [400, 401, 403, 404, 429]) assert.ok(page.includes(`<dt>${status}</dt>`));
});
