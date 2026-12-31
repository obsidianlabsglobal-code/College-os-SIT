// Every SQL text in lib/ and app/ names the college for every college-owned table it reads or changes, or is listed here with the reason.
// The texts are read from the source (tests/support/sql-texts.ts), so a new query is checked without anyone thinking of it.
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Client } from "pg";
import { collegeMisses } from "./support/college-filter";
import { Sources, sqlTexts, UNKNOWN } from "./support/sql-texts";

const why = {
  own: "the person's own rows, by the account of their session, in every college they belong to",
  parent: "a parent is no member of a college: their own account and their link to one student choose the rows, and the college comes from that link",
  key: "the key itself is the proof (a private address, a public check code or a device's key); the college comes from the row it opens",
  worker: "the background worker takes the next due rows of all colleges, and each row brings its own college to what is done with it",
  whole: "about the whole server, not a person: health, backup, spending limits, or which college is the only one",
  elsewhere: "asks only whether the account is used at another college, so that one office cannot weaken it; shows nothing of that college",
  frame: "puts other texts together; each of them is checked where it is written",
};
/** The function and the tables it may reach without a college. A table that is not listed still fails. */
const allowed: [string, Record<string, string>][] = [
  [why.own, {
    "lib/account-password.ts#tellPasswordChange": "membership",
    "lib/club-affiliates.ts#myAffiliateCommunities": "club_affiliate_community club_affiliate_member club_community_affiliation institution",
    "lib/lifecycle.ts#mySuspensions": "account_suspension institution",
    "lib/push.ts#takeAllPushMessages": "push_message",
    "lib/scope.ts#workspaces": "institution membership",
    "lib/second-step.ts#secondStepState": "membership",
    "lib/student-admission.ts#myJoinRequests": "institution section signup_request",
  }],
  [why.parent, {
    "lib/guardian.ts#acceptGuardianInvitation": "guardian_link",
    "lib/guardian.ts#guardianHome": "guardian_link institution",
    "lib/guardian.ts#guardianOverview": "guardian_grant guardian_link institution",
    "lib/guardian.ts#holdAccess": "guardian_grant guardian_link institution",
    "lib/guardian.ts#leaveGuardianLink": "guardian_link",
    "lib/push.ts#removeGuardianPushSubscriptions": "guardian_link push_subscription",
    "lib/push.ts#saveGuardianPushSubscription": "guardian_link",
    "lib/transport/bus-alerts.ts#guardianBusAlerts": "guardian_link notification",
    "lib/transport/guardian-map.ts#holdTransportAccess": "guardian_grant guardian_link institution",
  }],
  [why.key, {
    "lib/calendar-feed.ts#readCalendarFeed": "calendar_feed",
    "lib/outside-key.ts#holder": "institution outside_key",
    "lib/certificates.ts#verifyCertificate": "certificate institution",
    "lib/credential-verification.ts#provenance": "certificate institution",
    "lib/passport.ts#verifyPassport": "institution skill_passport",
    "lib/transport/boarding.ts#boardDisplay": "transport_boarding_device transport_trip transport_vehicle",
    "lib/transport/driver-disruptions.ts#boardDriverContext": "transport_boarding_device transport_trip",
    "lib/transport/driver-phone.ts#enrollDriverPhone": "transport_driver_phone",
    "lib/transport/driver-phone.ts#resolveDriverPhone": "transport_driver_phone",
    "lib/transport/driver-phone.ts#unlockDriverPhone": "transport_driver_phone",
    "lib/transport/telemetry.ts#acceptOsmAnd": "transport_device transport_vehicle",
  }],
  [why.worker, {
    "lib/automation.ts#deliverDigests": "institution",
    "lib/automation.ts#runJobs": "audit_event job",
    "lib/channel-delivery.ts#deliverChannels": "channel_delivery",
    "lib/course-feedback.ts#feedbackRounds": "course_feedback_round institution",
    "lib/lifecycle.ts#runScheduledEnds": "account_expiry",
    "lib/lifecycle.ts#runSuspensionLifts": "account_suspension",
    "lib/push.ts#deliverPush": "push_message",
    "lib/quick-alerts.ts#run": "channel_delivery push_message",
    "lib/quick-alerts.ts#runQuickPass": "job push_message",
    "lib/quick-alerts.ts#runLook": "channel_setting",
    "lib/research-feeds.ts#fetchResearchFeeds": "research_feed",
    "lib/retention.ts#runRetention": "(any)",
  }],
  [why.whole, {
    "app/api/health/route.ts#GET": "service_request",
    "lib/aura/assistant.ts#reserveSpend": "aura_model_call aura_tutor_usage",
    "lib/backup.ts#contentHashes": "(any)",
    "lib/backup.ts#countRows": "(any)",
    "lib/backup.ts#crossTenantFindings": "(any)",
    "lib/providers/gemini-calls.ts#claim": "ai_provider_call",
    "lib/staff-join.ts#defaultInstitution": "institution",
    "lib/transport/seed-demo.ts#main": "institution",
  }],
  [why.elsewhere, {
    "lib/second-step.ts#staffSecondSteps": "membership",
    "lib/second-step.ts#switchOffFor": "membership",
  }],
  [why.frame, {
    "lib/read-batch.ts#joinReads": "(any)",
  }],
];
/** Small helpers that send the text they are given. Those texts are literals of the same file (or of the callers) and are read there. */
const passedOn = ["app/api/health/route.ts#GET", "lib/allocation.ts#offboard", "lib/automation.ts#notify", "lib/concept-maps.ts#changeConceptMap", "lib/data-copy.ts#dataCopy", "lib/db.ts#PagePool",
  "lib/db.ts#readQuery", "lib/knowledge-hub.ts#changeKnowledgeHub", "lib/learning.ts#changeLearning", "lib/push.ts#deliverPush", "lib/quick-alerts.ts#quickSteps", "lib/read-batch.ts#describeReads", "lib/your-data.ts#takeBack",
  // Put together from the list in lib/waiting.ts; tests/waiting.test.ts reads every one of them with the same check.
  "lib/waiting.ts#stillWaiting", "lib/waiting.ts#waitingFor"];

let owned: Set<string>;
const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
before(async () => {
  await db.connect();
  // The database says itself which tables and views carry a college.
  const { rows } = await db.query<{ relname: string }>(`SELECT c.relname FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='institution_id' AND NOT a.attisdropped
    WHERE c.relkind IN ('r','p','v','m') AND c.relnamespace='public'::regnamespace`);
  owned = new Set([...rows.map(r => r.relname), "institution"]);
});
after(() => db.end());

test("every query of the app names the college for every college-owned table, or is listed with a reason", () => {
  assert.ok(owned.size > 400, "the tables were read");
  const { texts, unread } = sqlTexts();
  assert.ok(texts.length > 3000, `only ${texts.length} texts were read`);
  const reasons = new Map(allowed.flatMap(([reason, list]) => Object.entries(list).map(([where, tables]) => [where, { reason, tables: new Set(tables.split(" ")) }] as const)));
  const wrong: string[] = [], met = new Map<string, Set<string>>();
  for (const { file, line, where, text } of texts) for (const { table, alias } of collegeMisses(text, owned)) {
    const key = `${file}#${where}`, shown = table === UNKNOWN ? "(any)" : table;
    if (reasons.get(key)?.tables.has(shown)) met.set(key, (met.get(key) ?? new Set()).add(shown));
    else wrong.push(`${file}:${line} (${where}): ${shown}${alias === table ? "" : ` ${alias}`}`);
  }
  assert.deepEqual([...new Set(wrong)], [], "Add institution_id=$1 (or tie the table to one that has it). Only for a real exception, add it to the list with its reason");
  const unused = [...reasons].flatMap(([key, { tables }]) => [...tables].filter(t => !met.get(key)?.has(t)).map(t => `${key}: ${t}`));
  assert.deepEqual(unused, [], "Exceptions that are no longer needed");
  assert.deepEqual([...new Set(unread.map(u => `${u.file}#${u.where}`))].sort(), [...passedOn].sort(), "A query whose text cannot be read here is not checked");
});

test("the reader finds a forgotten college filter in all the shapes this app writes", () => {
  const tables = new Set(["mark", "session", "submission", "institution"]);
  const missed = (sql: string) => collegeMisses(sql, tables).map(m => m.alias);
  for (const good of [
    "SELECT 1 FROM mark WHERE institution_id=$1", "SELECT 1 FROM mark m WHERE m.id=$2 AND $1=m.institution_id", "SELECT 1 FROM mark m WHERE m.institution_id=$1::uuid",
    "SELECT 1 FROM mark m JOIN session s ON (s.institution_id,s.id)=(m.institution_id,m.session_id) WHERE m.institution_id=$1",
    "SELECT 1 FROM mark m JOIN session s USING (institution_id,id) WHERE m.institution_id=$1", "SELECT 1 FROM mark m LEFT JOIN session s ON s.institution_id=m.institution_id AND s.id=m.session_id WHERE m.institution_id=$1",
    "SELECT 1 FROM mark m JOIN institution i ON i.id=m.institution_id WHERE i.id=$1", "SELECT (SELECT count(*) FROM mark x WHERE (x.institution_id,x.id)=(m.institution_id,m.id)) FROM mark m WHERE m.institution_id=$1 AND (m.a OR m.b)",
    "WITH mine AS (SELECT * FROM mark WHERE institution_id=$1) SELECT 1 FROM mine JOIN session s ON (s.institution_id,s.id)=(mine.institution_id,mine.id)",
    "UPDATE mark m SET a=1 FROM session s WHERE m.institution_id=$1 AND (s.institution_id,s.id)=(m.institution_id,m.session_id)", "DELETE FROM mark WHERE institution_id=$1 AND id=$2",
    "INSERT INTO mark (institution_id,id) SELECT institution_id,id FROM session WHERE institution_id=$1 ON CONFLICT (institution_id,id) DO UPDATE SET a=mark.a+1", "SELECT 1 FROM mark m WHERE (m.institution_id,m.id)=($1,$2) FOR UPDATE OF m",
    `SELECT m.a AS "from" FROM mark m WHERE m.institution_id=$1 AND CASE WHEN m.a THEN m.b OR m.c END`,
  ]) assert.deepEqual(missed(good), [], good);
  for (const [bad, alias] of [
    ["SELECT 1 FROM mark WHERE id=$1", "mark"], ["SELECT 1 FROM mark m WHERE m.institution_id=$1 OR m.id=$2", "m"], ["SELECT 1 FROM mark m WHERE NOT (m.institution_id=$1)", "m"], ["SELECT 1 FROM mark m WHERE m.institution_id<>$1", "m"],
    ["SELECT 1 FROM mark m JOIN session s ON s.id=m.session_id WHERE m.institution_id=$1", "s"], ["SELECT 1 FROM mark m, session s WHERE s.institution_id=$1 AND s.id=m.session_id", "m"],
    ["SELECT 1 FROM mark m LEFT JOIN session s ON s.institution_id=$1 AND m.institution_id=$1 WHERE m.id=$2", "m"], ["SELECT 1 FROM session WHERE institution_id=$1 AND EXISTS (SELECT 1 FROM mark m WHERE m.id=$2)", "m"],
    // The inner table has the outer one's short name, so the filter compares it with itself.
    ["SELECT (SELECT count(*) FROM submission x JOIN mark m ON (m.institution_id,m.id)=(x.institution_id,x.id) WHERE x.institution_id=m.institution_id) FROM mark m WHERE m.institution_id=$1", "x"],
    ["UPDATE mark SET a=1 WHERE id=$1", "mark"], ["DELETE FROM mark WHERE id=$1", "mark"], ["UPDATE mark SET institution_id=$1 WHERE id=$2", "mark"], ["INSERT INTO mark (id) VALUES ($1)", "new row"],
    ["SELECT 1 FROM mark WHERE institution_id=$1 UNION ALL SELECT 1 FROM session WHERE id=$2", "session"], ["SELECT m.institution_id=$1 AS same FROM mark m", "m"], ["SELECT 1 FROM institution WHERE name=$1", "institution"],
    ["WITH a AS (SELECT * FROM mark) SELECT 1 FROM a WHERE a.institution_id=$1", "mark"],
  ] as const) assert.ok(missed(bad).includes(alias), `${bad} lets ${alias} through: ${missed(bad)}`);
});

test("constants, helpers, choices and other files are put in place before a text is read", () => {
  const files = {
    "lib/a.ts": `import { held } from "./b"; const joins = \`FROM mark m JOIN session s ON \${held("s", "m")}\`;
      export const one = (id: string, all: boolean) => db.query(\`SELECT 1 \${joins} WHERE \${all ? "true" : "m.institution_id=$1"} AND m.id=$2\`, [id]);
      const plain = "SELECT 1 FROM mark WHERE id=$1"; export async function two() { await db.query(plain, []); }
      export async function three(sql: string) { await db.query(sql); }`,
    "lib/b.ts": "export const held = (a: string, b: string) => `${a}.institution_id=${b}.institution_id`;",
  };
  const sources = new Sources("", files), texts = sources.texts(["lib/a.ts"]);
  const seen = [...new Set(texts.map(t => `${t.where}: ${collegeMisses(t.text, new Set(["mark", "session"])).map(m => m.alias).join(" ") || "none"}`))].sort();
  // "one" is read with each side of its choice; the text in a constant is read where it is sent.
  assert.deepEqual(seen, ["one: m s", "one: none", "two: mark"]);
  assert.deepEqual(sources.unread.map(u => u.where), ["three"]);
});
