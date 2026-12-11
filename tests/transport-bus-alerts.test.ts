// Bus alerts (11 Dec) without a database: which countdown threshold to send, who a bus message reaches (riders, then
// linked parents, each once), the wording, and the phone alert key fallback (settings win; otherwise one stored pair, made
// once). Every name is invented.
import { test } from "node:test";
import assert from "node:assert/strict";
import { busRecipients, countdownText, countdownThreshold, recipientUrl, type BusRider } from "../lib/transport/bus-alerts";
import { currentPushStatus, forgetStoredPushKeys, newPushKeyPair, pushStatus, pushSubject, resolvePushKeys, vapidAuthorization, verifyVapid } from "../lib/push";

test("countdown: the smallest threshold the minutes left fit under, once, never a larger one after a smaller", () => {
  assert.equal(countdownThreshold(22, []), null, "too far out");
  assert.equal(countdownThreshold(15.4, []), 15, "about 15");
  assert.equal(countdownThreshold(14, []), 15);
  assert.equal(countdownThreshold(14, [15]), null, "15 already sent");
  assert.equal(countdownThreshold(10.2, [15]), 10);
  assert.equal(countdownThreshold(7, []), 10, "first seen 7 minutes out: the 10-minute alert, not the 15");
  assert.equal(countdownThreshold(4.9, [15, 10]), 5);
  assert.equal(countdownThreshold(1.8, [15, 10, 5]), 2);
  assert.equal(countdownThreshold(0, [15, 10, 5]), 2, "due now still gets the last heads-up");
  assert.equal(countdownThreshold(1, [15, 10, 5, 2]), null, "all four sent");
  assert.equal(countdownThreshold(12, [5]), null, "the bus slowed down after the 5-minute alert: nothing earlier repeats");
  assert.equal(countdownThreshold(4, [2]), null);
  assert.equal(countdownThreshold(-1, []), null, "a stop already due is not announced");
  assert.equal(countdownThreshold(Number.NaN, []), null);
});

const rider = (account: string, kind: BusRider["kind"], extra: Partial<BusRider> = {}): BusRider => ({ account, kind, name: `${account} Tester`,
  stop: "Lotus Circle", routeStop: null, bus: "Bus 7", locale: "en", phone: true, reminders: true, ...extra });

test("recipients: every rider once (the trip's own row first), then each linked parent of a student rider", () => {
  const riders = [rider("ravi", "student", { routeStop: "stop-a" }), rider("ravi", "student", { stop: "Other Name" }), rider("mala", "student"),
    rider("prof", "faculty")];
  const parents = [
    { guardian: "parent-1", student: "ravi", link: "link-1" },
    { guardian: "parent-1", student: "mala", link: "link-2" },   // one parent of two riders
    { guardian: "parent-2", student: "mala", link: "link-3" },
    { guardian: "parent-3", student: "prof", link: "link-4" },   // a teacher has no parents on file: ignored
    { guardian: "parent-4", student: "nobody", link: "link-5" }, // not a rider of this bus
  ];
  const once = busRecipients(riders, parents);
  assert.deepEqual(once.map(r => [r.account, r.role, r.rider.account]),
    [["ravi", "student", "ravi"], ["mala", "student", "mala"], ["prof", "faculty", "prof"], ["parent-1", "guardian", "ravi"], ["parent-2", "guardian", "mala"]]);
  assert.equal(once[0].rider.routeStop, "stop-a", "the trip's own rider row wins over a bus-list row of the same person");

  const each = busRecipients(riders, parents, true);
  assert.deepEqual(each.filter(r => r.role === "guardian").map(r => [r.account, r.rider.account, r.link]),
    [["parent-1", "ravi", "link-1"], ["parent-1", "mala", "link-2"], ["parent-2", "mala", "link-3"]], "the countdown follows each child's stop");
  assert.equal(new Set(each.map(r => `${r.account} ${r.rider.account}`)).size, each.length, "no duplicates");

  assert.equal(recipientUrl("inst-1", once[0]), "/transport?institution=inst-1&role=student#bus-alerts");
  assert.equal(recipientUrl("inst-1", once[2]), "/transport?institution=inst-1&role=faculty#bus-alerts");
  assert.equal(recipientUrl("inst-1", once[3]), "/guardian/link-1");
  assert.deepEqual(busRecipients([], parents), []);
});

test("countdown wording: rider, parent, Kannada reader, arriving now, simulated", () => {
  const at = new Date("2026-12-11T02:12:00Z");
  const [student, teacher, parent] = busRecipients([rider("ravi", "student"), rider("prof", "faculty")], [{ guardian: "p", student: "ravi", link: "l" }]);
  assert.deepEqual(countdownText(student, 10, at, "Asia/Kolkata", false),
    { title: "Bus 7: about 10 min to Lotus Circle", body: "Expected at 7:42 AM, from the bus's live position. Times can change in traffic." });
  assert.equal(countdownText(teacher, 0, at, "Asia/Kolkata", false).title, "Bus 7 is arriving at Lotus Circle now");
  assert.equal(countdownText(parent, 5, at, "Asia/Kolkata", false).title, "ravi's bus: about 5 min to Lotus Circle");
  assert.match(countdownText(student, 2, at, "Asia/Kolkata", true).title, /^SIMULATED\. /);
  const [kn] = busRecipients([rider("ravi", "student", { locale: "kn" })], []);
  assert.match(countdownText(kn, 5, at, "Asia/Kolkata", false).body, /^Lotus Circle: ಸುಮಾರು 5 ನಿಮಿಷ/);
});

// A stand-in for the push_key table: one row at most, inserts that lose a race do nothing.
function keyTable() {
  let row: { public_key: string; private_key: string } | null = null;
  let inserts = 0;
  const pool = { query: async (sql: string, params: unknown[] = []) => {
    if (sql.startsWith("SELECT public_key")) return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    if (sql.startsWith("INSERT INTO push_key")) {
      inserts++;
      if (!row) row = { public_key: String(params[0]), private_key: String(params[1]) };
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`unexpected query: ${sql}`);
  } };
  return { pool: pool as never, get row() { return row; }, get inserts() { return inserts; } };
}

test("push keys: the settings win; otherwise one stored pair, made once, used to sign and to subscribe", async () => {
  forgetStoredPushKeys();
  const set = newPushKeyPair();
  const settings = { NEXUS_PUSH_PUBLIC_KEY: set.publicKey, NEXUS_PUSH_PRIVATE_KEY: set.privateKey, NEXUS_PUSH_SUBJECT: "mailto:office@college.example" };
  const table = keyTable();
  const fromSettings = await resolvePushKeys({ pool: table.pool, env: settings });
  assert.equal(fromSettings?.source, "settings");
  assert.equal(fromSettings?.publicKey, set.publicKey);
  assert.equal(table.inserts, 0, "nothing is stored while the settings hold keys");
  assert.equal(await resolvePushKeys({ pool: table.pool, env: { NEXUS_PUSH_PUBLIC_KEY: set.publicKey } }), null, "half a pair in the settings is not filled in from storage");

  // No settings, nothing stored, may not create (the worker): nothing.
  const env = { NEXUS_MAIL_FROM: "NEXUS <codes@college.example>" };
  assert.equal(await resolvePushKeys({ pool: table.pool, env, create: false }), null);
  // The web server makes the pair once; concurrent first calls agree on one pair.
  const [a, b] = await Promise.all([resolvePushKeys({ pool: table.pool, env }), resolvePushKeys({ pool: table.pool, env })]);
  assert.equal(a?.source, "stored");
  assert.equal(a?.publicKey, b?.publicKey);
  assert.equal(a?.publicKey, table.row?.public_key, "the key the browser subscribes with is the stored one");
  assert.equal(Buffer.from(a!.publicKey, "base64url").length, 65);
  assert.equal(Buffer.from(a!.privateKey, "base64url").length, 32);
  assert.equal(a?.subject, "mailto:codes@college.example", "subject: the app's own sending address");
  const header = vapidAuthorization("https://fcm.googleapis.com/fcm/send/fictional", { publicKey: a!.publicKey, privateKey: a!.privateKey, subject: a!.subject });
  assert.ok(verifyVapid(header, table.row!.public_key), "wake-ups are signed with the stored pair");

  // Read again from another process: the same pair, never a new one.
  forgetStoredPushKeys();
  const again = await resolvePushKeys({ pool: table.pool, env, create: false });
  assert.equal(again?.publicKey, a?.publicKey);
  const status = await currentPushStatus({ pool: table.pool, env });
  assert.equal(status.state, "live");
  assert.match(status.detail, /made and keeps itself/);
  assert.ok(!JSON.stringify(status).includes(a!.privateKey), "the status never shows a key");
  assert.equal(pushStatus(env).state, "not_configured", "the settings alone still say what they hold");
  forgetStoredPushKeys();
});

test("push subject: the setting, else mailto: the sending address, else the app's https address", () => {
  assert.equal(pushSubject({ NEXUS_PUSH_SUBJECT: "mailto:transport@college.example", NEXUS_MAIL_FROM: "codes@college.example" }), "mailto:transport@college.example");
  assert.equal(pushSubject({ NEXUS_MAIL_FROM: "codes@college.example" }), "mailto:codes@college.example");
  assert.equal(pushSubject({ NEXUS_MAIL_PROVIDER: "gmail", NEXUS_GMAIL_USER: "Nexus.Alerts@gmail.com", NEXUS_MAIL_FROM: "NEXUS College OS" }), "mailto:nexus.alerts@gmail.com");
  assert.equal(pushSubject({ BETTER_AUTH_URL: "https://nexus.college.example/sign-in" }), "https://nexus.college.example");
  assert.equal(pushSubject({ VERCEL_PROJECT_PRODUCTION_URL: "nexus-college.vercel.app" }), "https://nexus-college.vercel.app");
  assert.equal(pushSubject({ BETTER_AUTH_URL: "http://localhost:3000" }), undefined, "a plain http address is not a contact");
  assert.equal(pushSubject({}), undefined);
  const pair = newPushKeyPair();
  assert.equal(pushStatus({ NEXUS_PUSH_PUBLIC_KEY: pair.publicKey, NEXUS_PUSH_PRIVATE_KEY: pair.privateKey }).state, "not_configured", "keys with no contact at all");
  assert.equal(pushStatus({ NEXUS_PUSH_PUBLIC_KEY: pair.publicKey, NEXUS_PUSH_PRIVATE_KEY: pair.privateKey, NEXUS_MAIL_FROM: "codes@college.example" }).state, "live");
});
