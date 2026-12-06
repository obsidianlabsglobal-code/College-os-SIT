// covers: ID-012, AD-002 (staff join links: one QR code per role, office approval)
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { auth } from "../lib/auth";
import { WorkflowError } from "../lib/assignments";
import { decideStaffRequests, defaultInstitution, heldRoles, myStaffRequests, pendingStaffCount, requestStaffJoin, staffJoinRole, staffRequests } from "../lib/staff-join";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 6);
const mail = (n: string) => `${n}-${tag}@nexus.example.invalid`;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
const ip = `198.19.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;
const post = async (path: string, body: unknown) => auth.handler(new Request(new URL(`/api/auth${path}`, process.env.BETTER_AUTH_URL), {
  method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body) }));
const mailCount = async (email: string) => (await owner.query("SELECT count(*)::int AS n FROM dev_mailbox WHERE to_email=$1", [email])).rows[0].n as number;
const signInByCode = async (email: string) => {
  const before = await mailCount(email);
  assert.equal((await post("/email-otp/send-verification-otp", { email, type: "sign-in" })).status, 200);
  for (let n = 0; n < 50 && await mailCount(email) <= before; n++) await new Promise(r => setTimeout(r, 50));
  const { rows: [m] } = await owner.query("SELECT body FROM dev_mailbox WHERE to_email=$1 ORDER BY id DESC LIMIT 1", [email]);
  assert.equal((await post("/sign-in/email-otp", { email, otp: m.body.match(/\b(\d{6})\b/)[1] })).status, 200);
  const { rows: [u] } = await owner.query('SELECT id,email,"emailVerified" AS "emailVerified",name FROM "user" WHERE email=$1', [email]);
  return u as { id: string; email: string; emailVerified: boolean; name: string };
};

before(async () => {
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
});
after(async () => { await owner.end(); await db.end(); });

test("staff join links: faculty, HOD, principal and office ask for a role and get nothing until the office approves", async () => {
  assert.equal(staffJoinRole("faculty"), "faculty");
  for (const bad of ["student", "driver", "Admin", null]) assert.equal(staffJoinRole(bad), null);
  assert.equal(await defaultInstitution(), null, "with two colleges a link must name one");

  const teacher = await signInByCode(mail("teacher"));
  const head = await signInByCode(mail("head"));
  const office = await signInByCode(mail("office"));
  const base = { institution: i, name: `Fictional Teacher ${tag}` };
  await rejects(() => requestStaffJoin({ ...teacher, emailVerified: false }, { ...base, role: "faculty" }), /Confirm your email/);
  await rejects(() => requestStaffJoin(teacher, { ...base, role: "student" }));
  await rejects(() => requestStaffJoin(head, { ...base, role: "hod" }), /department/);
  await rejects(() => requestStaffJoin(teacher, { ...base, role: "faculty", sections: [randomUUID()] }), /classes from the list/);
  await rejects(() => requestStaffJoin({ id: as.get("hod")!.account, email: demoEmail("hod"), emailVerified: true },
    { ...base, role: "hod", department: fixtures.department }), /already have/);
  const asked = await requestStaffJoin(teacher, { ...base, role: "faculty", designation: "Assistant Professor", department: fixtures.department,
    sections: [fixtures.otherSection], mentor: fixtures.otherSection, phone: "+91 98450 22222" });
  await rejects(() => requestStaffJoin(teacher, { ...base, role: "faculty" }), /already asked/);
  const hodAsk = await requestStaffJoin(head, { ...base, name: "Fictional Head", role: "hod", department: fixtures.department });
  const officeAsk = await requestStaffJoin(office, { ...base, name: "Fictional Office", role: "admin" });
  assert.equal((await myStaffRequests(teacher, i))[0].state, "pending");
  assert.equal((await owner.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2", [i, teacher.id])).rowCount, 0, "nothing granted while pending");

  // Only the office decides.
  for (const who of ["faculty", "hod", "principal", "student"]) {
    assert.deepEqual(await staffRequests(as.get(who)!), []);
    await rejects(() => decideStaffRequests(as.get(who)!, { requests: [asked], decision: "approved" }));
  }
  const admin = as.get("admin")!;
  assert.ok(await pendingStaffCount(admin) >= 3);
  const listed = await staffRequests(admin);
  assert.ok(listed.some(r => r.id === asked && r.sections.length === 1 && r.mentor && r.role === "faculty"));
  await rejects(() => decideStaffRequests(admin, { requests: [officeAsk], decision: "rejected" }), /reason/);
  await decideStaffRequests(admin, { requests: [officeAsk], decision: "rejected", reason: "Not on the office staff list." });
  await decideStaffRequests(admin, { requests: [asked, hodAsk], decision: "approved" });
  await rejects(() => decideStaffRequests(admin, { requests: [asked], decision: "approved" }), /already decided/);

  const { rows: [t] } = await owner.query(`SELECT
      EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL) AS member,
      EXISTS (SELECT 1 FROM roster WHERE institution_id=$1 AND account_id=$2 AND offering_id=$3 AND role='faculty' AND ended_at IS NULL) AS teaches,
      EXISTS (SELECT 1 FROM section_mentor WHERE institution_id=$1 AND account_id=$2 AND section_id=$4 AND ended_at IS NULL) AS mentor,
      (SELECT phone FROM person_detail WHERE institution_id=$1 AND account_id=$2) AS phone,
      (SELECT name FROM "user" WHERE id=$2) AS name`, [i, teacher.id, fixtures.otherOffering, fixtures.otherSection]);
  assert.deepEqual([t.member, t.teaches, t.mentor, t.phone, t.name], [true, true, true, "+91 98450 22222", `Fictional Teacher ${tag}`]);
  assert.deepEqual(await heldRoles(head, i), ["hod"]);
  assert.equal((await owner.query("SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod'", [i, head.id])).rows[0].department_id, fixtures.department);
  assert.deepEqual(await heldRoles(office, i), [], "a rejected request grants nothing");
  assert.equal((await myStaffRequests(office, i))[0].reason, "Not on the office staff list.");
  await rejects(() => requestStaffJoin(teacher, { ...base, role: "faculty" }), /already have the Faculty role/);
  const { rows: [audited] } = await owner.query("SELECT count(*)::int AS n FROM audit_event WHERE institution_id=$1 AND entity_id IN ($2,$3,$4) AND action LIKE 'staff_join.%'",
    [i, asked, hodAsk, officeAsk]);
  assert.equal(audited.n, 6, "three requests and three decisions are audited");
});
