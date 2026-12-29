import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db, routeDatabase } from "../lib/db";
import { draftNotice, markNoticesRead, notices, publishNotice, unreadNotices } from "../lib/connected";
import { notifications, roleKinds, runJobs } from "../lib/automation";
import { phoneKinds, preferences, saveSubscriptions } from "../lib/preferences";
import { transportRoutesPublished } from "../lib/transport/catalog";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

// Live pilot notices: the principal posts, class audiences, one in-app alert per member written by the worker role, phone
// wake-ups only when this server has push keys, and the author's reach (counts only).
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
const as = new Map<string, Scope>();
const pushKeys = ["NEXUS_PUSH_PUBLIC_KEY", "NEXUS_PUSH_PRIVATE_KEY", "NEXUS_PUSH_SUBJECT"] as const;
const tag = randomUUID().slice(0, 8);
const endpoint = `https://fcm.googleapis.com/fcm/send/nexus-notice-${tag}`;

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL, process.env.WORKER_DATABASE_URL])
    assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  for (const key of pushKeys) delete process.env[key];
  await owner.query("INSERT INTO push_subscription (institution_id,account_id,endpoint) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
    [fixtures.institution, as.get("student")!.account, endpoint]);
});
after(async () => {
  await owner.query("DELETE FROM push_subscription WHERE endpoint=$1", [endpoint]);
  await Promise.all([db.end(), owner.end(), worker.end()]);
});

const idOf = async (title: string) => (await owner.query("SELECT id FROM notice WHERE title=$1", [title])).rows[0].id as string;
/** Runs the automation worker, as the least-privilege worker role, until this notice's alert job has finished. */
async function settle(notice: string) {
  for (let pass = 0; pass < 40; pass++) {
    const { rows: [job] } = await owner.query<{ status: string }>(`SELECT j.status FROM job j JOIN audit_event e ON e.id=j.event_id
      WHERE e.entity_id=$1 AND e.action='notice.published' AND j.rule_key='notice-published-notify'`, [notice]);
    if (job && job.status !== "queued" && job.status !== "running") return job.status;
    await routeDatabase(worker, () => runJobs({ worker: `notice-test-${tag}`, limit: 100 }));
  }
  return "timeout";
}
const told = async (notice: string) => (await owner.query<{ recipient_id: string }>(
  "SELECT recipient_id FROM notification WHERE kind='notice' AND entity_id=$1", [notice])).rows.map(r => r.recipient_id);
async function publish(alias: string, title: string, target?: string, extra: Parameters<typeof draftNotice>[4] = {}) {
  await draftNotice(as.get(alias)!, title, "Fictional notice body.", target, extra);
  const id = await idOf(title);
  await publishNotice(as.get(alias)!, id);
  assert.equal(await settle(id), "succeeded");
  return id;
}

test("the principal publishes to the whole college; every member is told once, idempotently, and the author sees reach", async () => {
  const principal = as.get("principal")!, title = `College notice ${tag}`;
  const id = await publish("principal", title);
  const { rows: [{ expected }] } = await owner.query<{ expected: number }>(`SELECT count(DISTINCT m.account_id)::int AS expected FROM membership m
    WHERE m.institution_id=$1 AND m.ended_at IS NULL AND m.account_id<>$2
      AND NOT EXISTS (SELECT 1 FROM account_suspension s WHERE s.institution_id=m.institution_id AND s.account_id=m.account_id AND s.lifted_at IS NULL)`,
  [fixtures.institution, principal.account]);
  const recipients = await told(id);
  assert.equal(recipients.length, expected);
  assert.equal(new Set(recipients).size, recipients.length, "one alert per member");
  assert.ok(!recipients.includes(principal.account), "the author is not told about their own notice");
  assert.ok(!recipients.includes(as.get("tenant")!.account), "another college is never told");
  // A retried job tells nobody twice.
  await owner.query(`UPDATE job SET status='queued',finished_at=NULL,run_after=now() WHERE rule_key='notice-published-notify'
    AND event_id=(SELECT id FROM audit_event WHERE entity_id=$1 AND action='notice.published')`, [id]);
  assert.equal(await settle(id), "succeeded");
  assert.equal((await told(id)).length, expected);

  const student = as.get("student")!;
  // A person who switched phone alerts for notices off gets none on the phone; in the app the notice is there as before.
  const phone = async () => (await owner.query<{ state: string }>(`INSERT INTO push_message (institution_id,account_id,title,body,url,kind) VALUES ($1,$2,'Fictional','Fictional','/notices','notice') RETURNING phone_state AS state`,
    [student.institution, student.account])).rows[0].state;
  const saved = await preferences(student), in_app = roleKinds.student.filter(k => !saved.muted_kinds.includes(k)), on = phoneKinds.filter(k => k !== "transport" && !saved.muted_push_kinds.includes(k));
  try {
    await saveSubscriptions(student, roleKinds.student, { in_app, phone: on.filter(k => k !== "notice") });
    assert.equal(await phone(), "muted");
  } finally { await saveSubscriptions(student, roleKinds.student, { in_app, phone: on }); }
  assert.equal(await phone(), "waiting");
  await owner.query("DELETE FROM push_message WHERE account_id=$1 AND title='Fictional'", [student.account]);
  assert.ok((await notifications(student)).some(n => n.kind === "notice" && n.entity_id === id && !n.read_at), "the student's inbox lists it");
  assert.ok(await unreadNotices(student) >= 1);
  assert.equal((await notices(student, "published")).find(n => n.id === id)?.unread, true);
  await markNoticesRead(student);
  assert.equal(await unreadNotices(student), 0);
  const mine = (await notices(principal, "published")).find(n => n.id === id)!;
  assert.deepEqual([mine.mine, mine.reached, mine.opened], [true, expected, 1]);
  const seen = (await notices(student, "published")).find(n => n.id === id)!;
  assert.deepEqual([seen.mine, seen.reached, seen.opened], [false, 0, 0], "only the author sees reach");
  const audit = await owner.query("SELECT action FROM audit_event WHERE entity_id=$1 AND action LIKE 'notice.%' ORDER BY action", [id]);
  assert.deepEqual(audit.rows.map(r => r.action), ["notice.drafted", "notice.published"]);
});

test("a class notice reaches that class only; the principal can also address one department", async () => {
  const id = await publish("principal", `Class notice ${tag}`, undefined, { section: fixtures.otherSection });
  const recipients = await told(id);
  assert.ok(recipients.includes(as.get("outsider")!.account), "a student of the class is told");
  assert.ok(recipients.includes(as.get("hod")!.account), "the head of the department that teaches the class is told");
  for (const alias of ["student", "faculty", "admin", "tenant"]) assert.ok(!recipients.includes(as.get(alias)!.account), alias);
  assert.ok((await notices(as.get("outsider")!, "published")).some(n => n.id === id));
  assert.ok(!(await notices(as.get("student")!, "published")).some(n => n.id === id), "another class does not see it");
  assert.ok((await notices(as.get("admin")!, "published")).some(n => n.id === id), "the office still reads every notice");
  assert.equal((await notices(as.get("principal")!, "published")).find(n => n.id === id)?.audience, "Section B");

  const department = await publish("principal", `Department notice ${tag}`, fixtures.department);
  assert.ok((await told(department)).includes(as.get("student")!.account));
  await assert.rejects(draftNotice({ ...as.get("principal")!, institution: fixtures.otherInstitution }, `Other college ${tag}`, "x"), /unavailable|out of date|can do this/);
});

test("audiences stay within each author's responsibility", async () => {
  const faculty = as.get("faculty")!, hod = as.get("hod")!, admin = as.get("admin")!, principal = as.get("principal")!;
  await assert.rejects(draftNotice(faculty, "x", "x", fixtures.otherOffering), /unavailable|out of date|can do this/, "a teacher cannot target another class's course");
  await assert.rejects(draftNotice(faculty, "x", "x", undefined, { section: fixtures.section }), /unavailable|out of date|can do this/, "a teacher cannot address a whole class");
  await assert.rejects(draftNotice(as.get("student")!, "x", "x", undefined, { section: fixtures.section }), /unavailable|out of date|can do this/);
  await assert.rejects(draftNotice(admin, "x", "x", fixtures.department), /unavailable|out of date|can do this/, "the office posts to the college, a class or a building");
  await assert.rejects(draftNotice(admin, "x", "x", undefined, { section: fixtures.section, forGuardians: true }), /guardians/);
  await assert.rejects(draftNotice(hod, "x", "x", fixtures.department, { section: fixtures.section }), /unavailable|out of date|can do this/, "one audience at a time");
  // A class taught only by another department is not the head's to address.
  const section = randomUUID(), offering = randomUUID();
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [fixtures.institution, section, `Mech ${tag}`]);
  await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)",
    [fixtures.institution, offering, fixtures.otherDepartment, section, fixtures.term]);
  try {
    await assert.rejects(draftNotice(hod, "x", "x", undefined, { section }), /unavailable|out of date|can do this/);
    await draftNotice(hod, `HOD class ${tag}`, "x", undefined, { section: fixtures.otherSection });
    await draftNotice(admin, `Office class ${tag}`, "x", undefined, { section });
  } finally {
    // Leave the shared fixture college as it was: other suites count its sections and offerings.
    await owner.query("DELETE FROM audit_event WHERE entity_id IN (SELECT id FROM notice WHERE section_id=$1)", [section]);
    await owner.query("DELETE FROM notice WHERE institution_id=$1 AND section_id=$2", [fixtures.institution, section]);
    await owner.query("DELETE FROM offering WHERE institution_id=$1 AND id=$2", [fixtures.institution, offering]);
    await owner.query("DELETE FROM section WHERE institution_id=$1 AND id=$2", [fixtures.institution, section]);
  }
  await assert.rejects(draftNotice(principal, "x", "x", undefined, { section: randomUUID() }), /unavailable|out of date|can do this/, "an unknown class");
  // An ended membership cannot post or publish.
  const draft = await draftNotice(principal, `Ended ${tag}`, "x");
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='principal'", [fixtures.institution, principal.account]);
  try {
    await assert.rejects(draftNotice(principal, "x", "x"), /unavailable|out of date|can do this/);
    await assert.rejects(publishNotice(principal, draft), /unavailable|out of date|can do this/);
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='principal'", [fixtures.institution, principal.account]);
  }
});

test("phone wake-ups are queued only when push keys are set, only for members with a phone, and never twice", async () => {
  const student = as.get("student")!;
  const queued = async (notice: string) => (await owner.query<{ account_id: string; url: string }>(
    "SELECT account_id,url FROM push_message WHERE kind='notice' AND url LIKE $1", [`%#notice-${notice}`])).rows;
  const silent = await publish("admin", `No keys ${tag}`);
  assert.ok((await told(silent)).includes(student.account), "the in-app alert is still written");
  assert.deepEqual(await queued(silent), [], "no keys: no phone message at all");

  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  process.env.NEXUS_PUSH_PUBLIC_KEY = pair.publicKey.export({ type: "spki", format: "der" }).subarray(-65).toString("base64url");
  process.env.NEXUS_PUSH_PRIVATE_KEY = pair.privateKey.export({ format: "jwk" }).d!;
  process.env.NEXUS_PUSH_SUBJECT = "mailto:pilot@nexus.example.invalid";
  try {
    const loud = await publish("admin", `With keys ${tag}`);
    const phones = await queued(loud);
    assert.deepEqual(phones.map(p => p.account_id), [student.account], "only the member with a phone subscription");
    assert.equal(phones[0].url, `/notices?institution=${fixtures.institution}&role=student#notice-${loud}`);
    await owner.query(`UPDATE job SET status='queued',finished_at=NULL,run_after=now() WHERE rule_key='notice-published-notify'
      AND event_id=(SELECT id FROM audit_event WHERE entity_id=$1 AND action='notice.published')`, [loud]);
    assert.equal(await settle(loud), "succeeded");
    assert.equal((await queued(loud)).length, 1);
  } finally {
    for (const key of pushKeys) delete process.env[key];
  }
});

test("Transport counts as available only once the college has a published, active route", async () => {
  const place = fixtures.otherInstitution, route = randomUUID();
  assert.equal(await transportRoutesPublished(place), false);
  await owner.query("INSERT INTO transport_route (institution_id,id,code,label,direction) VALUES ($1,$2,$3,'Fictional route','inbound')", [place, route, `T${tag}`]);
  try {
    assert.equal(await transportRoutesPublished(place), false, "a route that is not published yet does not count");
    await owner.query("INSERT INTO transport_route_revision (institution_id,route_id,revision,published_at) VALUES ($1,$2,1,now())", [place, route]);
    await owner.query("UPDATE transport_route SET published_revision=1 WHERE institution_id=$1 AND id=$2", [place, route]);
    assert.equal(await transportRoutesPublished(place), true);
    await owner.query("UPDATE transport_route SET active=false WHERE institution_id=$1 AND id=$2", [place, route]);
    assert.equal(await transportRoutesPublished(place), false);
  } finally {
    await owner.query("UPDATE transport_route SET published_revision=NULL WHERE institution_id=$1 AND id=$2", [place, route]);
    await owner.query("DELETE FROM transport_route_revision WHERE institution_id=$1 AND route_id=$2", [place, route]);
    await owner.query("DELETE FROM transport_route WHERE institution_id=$1 AND id=$2", [place, route]);
  }
});
