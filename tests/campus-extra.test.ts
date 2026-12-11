// covers: SA-010 (rows 189, 246), row 341 topic map, rows 210/224/227 reads
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { calendar } from "../lib/calendar";
import { collegeName, courseOutcomeMap, riderAlternateRoutes, verifiedEmergency } from "../lib/campus-extra";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 8);
const ids = { club: randomUUID(), event: randomUUID(), draft: randomUUID(), listing: randomUUID(), course: randomUUID(), outcome: randomUUID() };
const istDay = (ms: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(ms));
const eventStart = Date.now() + 2 * 3600_000, deadline = istDay(Date.now() + 3 * 86400_000);

before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  const student = as.get("student")!.account, admin = as.get("admin")!.account, hod = as.get("hod")!.account;
  await owner.query(`INSERT INTO club_proposal (institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
    VALUES ($1,$2,$3,'technical',$4,'Talks.','Monthly.','open','campus','approved')`, [i, ids.club, student, `Calendar club ${tag}`]);
  await owner.query("INSERT INTO club (institution_id,id) VALUES ($1,$2)", [i, ids.club]);
  await owner.query("INSERT INTO club_member (institution_id,club_id,account_id,state) VALUES ($1,$2,$3,'active')", [i, ids.club, student]);
  await owner.query(`INSERT INTO club_event (institution_id,id,club_id,author_id,title,location,requirements,audience,starts_at,ends_at,capacity,state,published_at)
    VALUES ($1,$2,$4,$5,$6,'Hall','None','club',$7,$7::timestamptz+interval '1 hour',40,'published',now()),
           ($1,$3,$4,$5,$8,'Hall','None','club',$7,$7::timestamptz+interval '1 hour',40,'draft',NULL)`,
  [i, ids.event, ids.draft, ids.club, student, `Member meet ${tag}`, new Date(eventStart).toISOString(), `Draft meet ${tag}`]);
  await owner.query(`INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by)
    VALUES ($1,$2,'internship',$3,'Fictional sponsor','Any student.','https://example.org/listing',$4,$5)`, [i, ids.listing, `Apply listing ${tag}`, deadline, admin]);
  await owner.query(`INSERT INTO course_outcome (institution_id,id,course_id,code,statement,state,proposed_by,decided_by,reason)
    SELECT $1,$2,o.course_id,'CO9',$3,'approved',$4,$5,'Fine.' FROM offering o WHERE o.institution_id=$1 AND o.id=$6`,
  [i, ids.outcome, `Explain sampling ${tag}`, as.get("faculty")!.account, hod, fixtures.offering]);
});
after(async () => {
  await owner.query("DELETE FROM course_outcome WHERE institution_id=$1 AND id=$2", [i, ids.outcome]);
  await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=$2", [i, ids.listing]);
  await owner.query("DELETE FROM club_event WHERE institution_id=$1 AND club_id=$2", [i, ids.club]);
  await owner.query("DELETE FROM club_member WHERE institution_id=$1 AND club_id=$2", [i, ids.club]);
  await owner.query("DELETE FROM club WHERE institution_id=$1 AND id=$2", [i, ids.club]);
  await owner.query("DELETE FROM club_proposal WHERE institution_id=$1 AND id=$2", [i, ids.club]);
  await Promise.all([db.end(), owner.end()]);
});

test("the calendar shows published events of clubs the caller belongs to, never drafts, and not to non-members", async () => {
  const month = istDay(eventStart).slice(0, 7);
  const mine = await calendar(as.get("student")!, { month, kind: "event" });
  const hit = mine.find(e => e.id === ids.event);
  assert.ok(hit, "a member sees the club's published event");
  assert.equal(hit.ref, ids.club, "the event links to its club");
  assert.ok(!mine.some(e => e.id === ids.draft), "a draft stays hidden");
  for (const alias of ["faculty", "outsider", "tenant"])
    assert.ok(!(await calendar(as.get(alias)!, { month })).some(e => e.id === ids.event), `${alias} is not a member`);
});

test("students see the apply-by day of open listings they can see; teachers and other colleges do not", async () => {
  const month = deadline.slice(0, 7);
  const items = await calendar(as.get("student")!, { month, kind: "opportunity" });
  const hit = items.find(e => e.id === ids.listing);
  assert.ok(hit, "the open listing's last day is on the student's calendar");
  assert.equal(istDay(hit.at.getTime()), deadline, "on the last application day in college time");
  assert.ok(items.every(e => e.kind === "opportunity"));
  for (const alias of ["faculty", "tenant"]) assert.ok(!(await calendar(as.get(alias)!, { month })).some(e => e.id === ids.listing));
  await owner.query("UPDATE opportunity_listing SET withdrawn_at=now(),withdrawn_by=verified_by,withdrawal_reason='Closed.' WHERE institution_id=$1 AND id=$2", [i, ids.listing]);
  assert.ok(!(await calendar(as.get("student")!, { month })).some(e => e.id === ids.listing), "a withdrawn listing leaves the calendar");
});

test("the topic map reads approved outcomes only for people who can read the course", async () => {
  const seen = await courseOutcomeMap(as.get("student")!, fixtures.offering);
  assert.ok(seen.some(o => o.id === ids.outcome && o.code === "CO9" && Array.isArray(o.concepts) && o.assessments === 0));
  assert.ok((await courseOutcomeMap(as.get("hod")!, fixtures.offering)).some(o => o.id === ids.outcome), "the department head reads it");
  for (const alias of ["outsider", "tenant", "admin"]) assert.deepEqual(await courseOutcomeMap(as.get(alias)!, fixtures.offering), []);
});

test("supporting reads stay inside their own scope", async () => {
  assert.equal(typeof await collegeName(as.get("student")!), "string");
  assert.equal(await collegeName({ ...as.get("student")!, institution: fixtures.otherInstitution }), null, "no name for a college you do not belong to");
  assert.deepEqual(await riderAlternateRoutes(as.get("faculty")!), [], "alternate routes are for riders only");
  assert.equal(await verifiedEmergency(as.get("faculty")!), null, "emergency guidance is for riders, drivers, transport and the principal");
  // The rider and principal reads run their real queries (results depend on other fixtures, so only their shape is checked).
  assert.ok(Array.isArray(await riderAlternateRoutes(as.get("student")!)));
  const guidance = await verifiedEmergency(as.get("principal")!);
  assert.ok(guidance === null || (typeof guidance.approved_by === "string" && guidance.approved_at instanceof Date));
});
