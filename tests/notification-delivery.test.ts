// covers: SL-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { openCase } from "../lib/cases";
import { inAppHistory, notifications, roleKinds } from "../lib/automation";
import { preferences, savePreferences, saveSubscriptions } from "../lib/preferences";
import { phoneHistory, savePushSubscription, sendPush, takeAllPushMessages } from "../lib/push";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const endpoint = (n: string) => `https://fcm.googleapis.com/fcm/send/nexus-delivery-${tag}/${n}`;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const state = async (title: string, account: string) =>
  (await owner.query<{ phone_state: string; kind: string; phone_attempted_at: Date | null }>("SELECT phone_state,kind,phone_attempted_at FROM push_message WHERE title=$1 AND account_id=$2", [title, account])).rows[0];
const allOn = (s: Scope) => ({ in_app: [...roleKinds[s.role]], phone: s.role === "student" ? ["bus"] : s.role === "faculty" ? ["transport"] : [] });

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = privateKey.export({ format: "jwk" });
  process.env.NEXUS_PUSH_PUBLIC_KEY = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url");
  process.env.NEXUS_PUSH_PRIVATE_KEY = jwk.d!;
  process.env.NEXUS_PUSH_SUBJECT = "mailto:pilot@nexus.example.invalid";
});
after(async () => {
  const caseIds = (await owner.query("SELECT id FROM case_record WHERE institution_id=$1 AND title LIKE $2", [i, `% ${tag}`])).rows.map(r => r.id);
  await owner.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [i, caseIds]);
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [i, caseIds]);
  await owner.query("DELETE FROM case_note WHERE institution_id=$1 AND case_id=ANY($2)", [i, caseIds]);
  await owner.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [i, caseIds]);
  await owner.query("DELETE FROM push_subscription WHERE endpoint LIKE $1", [`https://fcm.googleapis.com/fcm/send/nexus-delivery-${tag}/%`]);
  await owner.query("DELETE FROM push_message WHERE title LIKE $1", [`% ${tag}`]);
  await owner.query("DELETE FROM account_preference WHERE institution_id=ANY($1)", [[i, fixtures.otherInstitution]]);
  await Promise.all([db.end(), owner.end()]);
});

test("subscriptions are saved per kind and per channel for the member's own role, keeping other roles' choices", async () => {
  const student = as.get("student")!, faculty = as.get("faculty")!;
  await savePreferences(student, { large_text: false, reduced_motion: false, discoverable: true, muted_kinds: ["partnership"] });
  await saveSubscriptions(student, roleKinds.student, { in_app: roleKinds.student.filter(k => k !== "case"), phone: [] });
  const saved = await preferences(student);
  assert.deepEqual(saved.muted_kinds, ["case", "partnership"], "the case mute is added and a kind of another role is kept");
  assert.deepEqual(saved.muted_push_kinds, ["bus", "class", "fee", "library_hold", "loan_due", "notice", "reminder"]);
  await saveSubscriptions(student, roleKinds.student, { in_app: [...roleKinds.student], phone: [] });
  assert.deepEqual((await preferences(student)).muted_kinds, ["partnership"], "turning case back on removes only that mute");
  await rejects(() => saveSubscriptions(student, roleKinds.student, { in_app: ["escalation"], phone: [] }), /not sent to your role/);
  await rejects(() => saveSubscriptions(student, roleKinds.student, { in_app: [], phone: ["transport"] }), /not sent to your role/);
  await rejects(() => saveSubscriptions(student, roleKinds.student, { in_app: [], phone: ["sms"] }));
  await rejects(() => saveSubscriptions({ ...student, role: "faculty" }, roleKinds.faculty, allOn(faculty)), /unavailable|out of date|can do this/);  // a role the account does not hold
  assert.deepEqual((await preferences(faculty)).muted_push_kinds, [], "nobody else's choices change");
  assert.deepEqual((await preferences({ ...as.get("tenant")!, account: student.account })).muted_push_kinds, [], "another institution keeps its own");
});

test("phone delivery respects the phone subscription and records sent, failed, no phone and muted", async () => {
  const student = as.get("student")!, outsider = as.get("outsider")!, faculty = as.get("faculty")!, hod = as.get("hod")!;
  await saveSubscriptions(student, roleKinds.student, { in_app: [...roleKinds.student], phone: [] });  // bus off on phone
  await saveSubscriptions(outsider, roleKinds.student, allOn(outsider));
  await savePushSubscription(student, { endpoint: endpoint("asha") });
  await savePushSubscription(outsider, { endpoint: endpoint("neel") });
  await savePushSubscription(faculty, { endpoint: endpoint("riya-broken") });
  const calls: string[] = [];
  const fake = async (url: string) => { calls.push(url); return { status: url.endsWith("broken") ? 500 : 201 }; };
  const title = `Your college bus is approaching ${tag}`;
  const woken = await sendPush(i, [student.account, outsider.account, faculty.account, hod.account], { title, body: "", url: "/transport", kind: "bus" }, fake);
  assert.equal(woken, 1);
  assert.deepEqual(calls.sort(), [endpoint("neel"), endpoint("riya-broken")], "the member who muted phone bus alerts is never woken");
  assert.equal((await state(title, student.account)).phone_state, "muted");
  assert.equal((await state(title, student.account)).phone_attempted_at, null);
  assert.equal((await state(title, outsider.account)).phone_state, "sent");
  assert.equal((await state(title, faculty.account)).phone_state, "failed");
  assert.equal((await state(title, hod.account)).phone_state, "no_phone");
  assert.equal((await state(title, hod.account)).kind, "bus");
  assert.ok(!(await takeAllPushMessages(student.account)).some(m => m.title === title), "a muted message is not shown on the phone");
  assert.ok((await takeAllPushMessages(outsider.account)).some(m => m.title === title));

  // Every insert path is covered by the trigger, and a forged outcome is reset to waiting.
  const forged = `Driver report ${tag}`;
  await db.query("INSERT INTO push_message (institution_id,account_id,title,body,url,phone_state) VALUES ($1,$2,$3,'','/transport','sent')", [i, faculty.account, forged]);
  assert.deepEqual(await state(forged, faculty.account), { phone_state: "waiting", kind: "transport", phone_attempted_at: null });
  // Muting after a message was queued: the phone does not show it and it is recorded as muted.
  await saveSubscriptions(faculty, roleKinds.faculty, { in_app: [...roleKinds.faculty], phone: [] });
  assert.ok(!(await takeAllPushMessages(faculty.account)).some(m => m.title === forged));
  assert.equal((await state(forged, faculty.account)).phone_state, "muted");
  const later = `Bus SOS ${tag}`;
  await db.query("INSERT INTO push_message (institution_id,account_id,title,body,url) VALUES ($1,$2,$3,'','/transport')", [i, faculty.account, later]);
  assert.equal((await state(later, faculty.account)).phone_state, "muted", "queued while muted");
});

test("each member reads only their own delivery history, in this workspace and role", async () => {
  const student = as.get("student")!, outsider = as.get("outsider")!, faculty = as.get("faculty")!;
  const title = `Your college bus is approaching ${tag}`;
  const mine = (await phoneHistory(student)).find(m => m.title === title)!;
  assert.equal(mine.phone_state, "muted");
  assert.equal(mine.fetched_at, null);
  const theirs = (await phoneHistory(outsider)).find(m => m.title === title)!;
  assert.equal(theirs.phone_state, "sent");
  assert.ok(theirs.fetched_at, "shown on the phone");
  assert.equal((await phoneHistory(student)).filter(m => m.title === title).length, 1, "nobody else's copy");
  assert.deepEqual((await phoneHistory({ ...as.get("tenant")!, account: student.account })).filter(m => m.title.endsWith(tag)), [], "another institution reads nothing");
  assert.deepEqual((await phoneHistory({ ...student, role: "admin" })).filter(m => m.title.endsWith(tag)), [], "a role without membership reads nothing");
  const addressed = `Rider needs assistance ${tag}`;
  await db.query("INSERT INTO push_message (institution_id,account_id,title,body,url) VALUES ($1,$2,$3,'',$4)", [i, faculty.account, addressed, `/transport?institution=${i}&role=transport`]);
  assert.ok(!(await phoneHistory(faculty)).some(m => m.title === addressed), "a message addressed to another role stays with that role");

  const id = await openCase(student, { kind: "letter", title: `History check ${tag}`, body: "Fictional" });
  const { rows: [event] } = await owner.query("SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id LIMIT 1", [i, id]);
  await owner.query("INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) VALUES ($1,$2,$3,'case',$4,$5)",
    [i, student.account, event.id, id, `Letter received ${tag}`]);
  assert.equal((await inAppHistory(student)).find(n => n.entity_id === id)?.muted, false);
  await saveSubscriptions(student, roleKinds.student, { in_app: roleKinds.student.filter(k => k !== "case"), phone: ["bus", "class", "reminder", "fee", "library_hold", "loan_due", "notice"] });
  assert.equal((await inAppHistory(student)).find(n => n.entity_id === id)?.muted, true, "history still lists a muted kind, marked muted");
  assert.ok(!(await notifications(student)).some(n => n.entity_id === id), "the inbox hides it");
  assert.deepEqual((await preferences(student)).muted_push_kinds, [], "keeping phone alerts on while muting in-app");
  for (const other of [outsider, faculty, { ...as.get("tenant")!, account: student.account }, { ...student, role: "admin" as const }])
    assert.ok(!(await inAppHistory(other)).some(n => n.entity_id === id), "nobody else's history shows it");
});
