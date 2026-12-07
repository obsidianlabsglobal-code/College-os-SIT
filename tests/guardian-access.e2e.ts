// covers: GU-001, GU-002, GU-003, GU-004, GU-005, GU-007, GU-008, GU-009, GU-011
// Exercises guardian access in a browser (not run on the build computer: Chromium cannot be downloaded there).
// Fictional people only. Built against the PROPOSED policy in docs/GUARDIAN_POLICY_PROPOSAL.md.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { browserIdentity } from "./browser-identity";

const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
async function signOut(page: Page) {
  if (await page.getByRole("button", { name: "Sign out", exact: true }).isVisible()) {
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
  }
}
async function signIn(page: Page, person: string) {
  await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
async function fits(page: Page, shot: string, info: { outputPath: (name: string) => string }) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${shot}-${width}.png`), fullPage: true });
  }
}

test("the office switches guardian access on, a student invites and grants, the guardian reads only that, and a revoke ends it", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6);
  const guardianEmail = `guardian-e2e-${tag}@nexus.example.invalid`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const sent = async () => (await db.query("SELECT count(*)::int AS n FROM dev_mailbox WHERE to_email=$1", [guardianEmail])).rows[0].n as number;
  const guardianSignIn = async (path: string) => {
    await signOut(page);
    await page.goto(path);
    await expect(page).toHaveURL(/\/login\/code\?next=/);
    await page.getByLabel("Email").fill(guardianEmail);
    // The server holds a second code back for a minute; this test signs the same person in again sooner.
    await db.query("UPDATE sign_in_code_request SET requested_at=requested_at-interval '1 minute' WHERE email=lower($1)", [guardianEmail]);
    const before = await sent();
    await page.getByRole("button", { name: "Email me a code" }).click();
    await expect.poll(sent).toBeGreaterThan(before);
    const code = (await db.query("SELECT body FROM dev_mailbox WHERE to_email=$1 ORDER BY id DESC LIMIT 1", [guardianEmail])).rows[0].body.match(/\b(\d{6})\b/)[1];
    await page.getByLabel("6-digit code").fill(code);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
  };
  try {
    await page.setExtraHTTPHeaders(browserIdentity());
    await page.setViewportSize({ width: 390, height: 844 });

    // Off by default: the student can see that nothing can be shared.
    await signIn(page, "student");
    await page.goto(at("student", "/guardians"));
    await expect(page.getByRole("heading", { name: "Guardian access is off" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Invite guardian" })).toHaveCount(0);

    // The office records the college's approval (who, when, version, where the text is kept).
    await signIn(page, "admin");
    await page.goto(at("admin", "/guardians"));
    const decision = page.getByRole("region", { name: "College decision" });
    await decision.getByLabel("Approved by (name and post)").fill("Fictional Principal");
    await decision.getByLabel("Date approved").fill(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()));
    await decision.getByLabel("Policy version").fill("NEXUS-GU-PROPOSAL-1");
    await decision.getByLabel("Where the approved text is kept").fill(`Fictional governing body minute ${tag}`);
    await decision.getByRole("button", { name: "Record approval" }).click();
    await page.getByRole("dialog", { name: "Switch guardian access on" }).getByRole("button", { name: "Confirm change" }).click();
    await expect(decision.getByText("Approval recorded. Guardian access is on.")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Guardian access is on" })).toBeVisible();
    await fits(page, "guardian-office", info);

    // The student invites a guardian by email.
    await signIn(page, "student");
    await page.goto(at("student", "/guardians"));
    const invite = page.getByRole("region", { name: "Invite a guardian" });
    await invite.getByLabel("Guardian's email").fill(guardianEmail);
    await invite.getByLabel("Relationship").selectOption("parent");
    await invite.getByRole("button", { name: "Invite guardian" }).click();
    await expect(invite.getByText("Invitation saved. Ask your guardian to sign in with that email.")).toBeVisible();

    // The guardian signs in with their own email code and accepts.
    await guardianSignIn("/guardian");
    await expect(page.getByRole("heading", { name: "Guardian", exact: true })).toBeVisible();
    const invitation = page.getByRole("region", { name: "Invitation from Asha Sen" });
    await invitation.getByLabel("Your full name").fill(`Kiran Sen ${tag}`);
    await invitation.getByRole("button", { name: "Accept" }).click();
    // Once saved, the invitation turns into the guardian's link, waiting for the office.
    await expect(page.getByRole("region", { name: "Student Asha Sen" })).toBeVisible();
    await page.reload();
    await expect(page.getByText("Waiting for the college office to check your identity")).toBeVisible();

    // The office checks identity offline and records only the outcome.
    await signIn(page, "admin");
    await page.goto(at("admin", "/guardians"));
    const check = page.getByRole("article", { name: `Check Kiran Sen ${tag} for Asha Sen` });
    await check.getByLabel("Document checked").selectOption("government_photo_id");
    await check.getByLabel("Outcome").selectOption("verified");
    await check.getByRole("button", { name: "Record check" }).click();
    await expect(page.getByRole("region", { name: "Guardian links" })).toContainText(`Kiran Sen ${tag} · Parent · Active · checked against government photo id`);

    // The student grants the progress summary and notices for a purpose and a number of days.
    await signIn(page, "student");
    await page.goto(at("student", "/guardians"));
    const card = page.getByRole("region", { name: `Guardian Kiran Sen ${tag}` });
    await expect(card).toContainText("Active");
    await card.getByText("Share something").click();
    await card.getByLabel("Progress summary (published results)").check();
    await card.getByLabel("Notices for guardians").check();
    await card.getByLabel("Why you are sharing").fill("Planning next semester");
    await card.getByLabel(/For how many days/).fill("30");
    await card.getByRole("button", { name: "Grant access" }).click();
    await expect(card.getByRole("listitem", { name: "Grant Planning next semester" })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("region", { name: `Guardian Kiran Sen ${tag}` }).getByText("Planning next semester")).toBeVisible();
    await fits(page, "guardian-student", info);

    // The guardian opens only what was granted.
    await guardianSignIn("/guardian");
    await page.getByRole("region", { name: "Student Asha Sen" }).getByRole("link", { name: "Open" }).click();
    await expect(page.getByRole("heading", { name: "Asha Sen" })).toBeVisible();
    const shared = page.getByRole("navigation", { name: "Shared records" });
    await expect(shared.getByRole("link")).toHaveCount(2);
    await expect(shared.getByRole("link", { name: "Attendance records" })).toHaveCount(0);
    await shared.getByRole("link", { name: "Progress summary (published results)" }).click();
    await expect(page.getByRole("region", { name: "Progress summary (published results)" })).toBeVisible();
    const studentPage = page.url();
    await fits(page, "guardian-view", info);
    const usedBefore = (await db.query("SELECT count(*)::int AS n FROM audit_event WHERE action LIKE 'guardian.used.%' AND actor_id=(SELECT id FROM \"user\" WHERE email=$1)", [guardianEmail])).rows[0].n;
    expect(usedBefore).toBeGreaterThan(0);

    // The student revokes; the guardian's next read shows nothing.
    await signIn(page, "student");
    await page.goto(at("student", "/guardians"));
    const grants = page.getByRole("region", { name: `Guardian Kiran Sen ${tag}` });
    await grants.getByRole("button", { name: "Revoke" }).click();
    await page.getByRole("dialog", { name: "Revoke access" }).getByRole("button", { name: "Confirm change" }).click();
    await expect(grants.getByRole("listitem", { name: "Grant Planning next semester" })).toContainText("· revoked ");

    await guardianSignIn(new URL(studentPage).pathname);
    await expect(page.getByRole("heading", { name: "Nothing to show" })).toBeVisible();
    await fits(page, "guardian-revoked", info);
  } finally {
    const links = "SELECT id FROM guardian_link WHERE guardian_email=$1";
    await db.query(`DELETE FROM guardian_grant WHERE link_id IN (${links})`, [guardianEmail]);
    await db.query("DELETE FROM guardian_link WHERE guardian_email=$1", [guardianEmail]);
    await db.query("DELETE FROM guardian_policy_decision WHERE policy_reference=$1", [`Fictional governing body minute ${tag}`]);
    await db.end();
  }
});

test("a guardian writes to a current teacher, asks for a meeting and raises a delegated request; the teacher replies and accepts", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6);
  const guardianEmail = `guardian-e2e-${tag}@nexus.example.invalid`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const sent = async () => (await db.query("SELECT count(*)::int AS n FROM dev_mailbox WHERE to_email=$1", [guardianEmail])).rows[0].n as number;
  const guardianSignIn = async (path: string) => {
    await signOut(page);
    await page.goto(path);
    await page.getByLabel("Email").fill(guardianEmail);
    // The server holds a second code back for a minute; this test signs the same person in again sooner.
    await db.query("UPDATE sign_in_code_request SET requested_at=requested_at-interval '1 minute' WHERE email=lower($1)", [guardianEmail]);
    const before = await sent();
    await page.getByRole("button", { name: "Email me a code" }).click();
    await expect.poll(sent).toBeGreaterThan(before);
    const code = (await db.query("SELECT body FROM dev_mailbox WHERE to_email=$1 ORDER BY id DESC LIMIT 1", [guardianEmail])).rows[0].body.match(/\b(\d{6})\b/)[1];
    await page.getByLabel("6-digit code").fill(code);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).not.toHaveURL(/\/login/);
  };
  try {
    await page.setExtraHTTPHeaders(browserIdentity());
    await page.setViewportSize({ width: 390, height: 844 });
    await guardianSignIn("/guardian");
    await expect(page.getByText("Nothing here yet.", { exact: false })).toBeVisible();
    // Fixture: the switch on, and a verified link with a live grant, as the first journey makes them through the pages.
    const ids = Object.fromEntries((await db.query(`SELECT email,id FROM "user" WHERE email IN ($1,$2,$3)`, [guardianEmail, demoEmail("student"), demoEmail("admin")])).rows.map(r => [r.email, r.id]));
    await db.query(`INSERT INTO guardian_policy_decision (institution_id,state,approved_by,approved_on,policy_version,policy_reference,recorded_by)
      VALUES ($1,'approved','Fictional Principal',current_date,'NEXUS-GU-PROPOSAL-1',$2,$3)`, [f.institution, `Fictional minute ${tag}`, ids[demoEmail("admin")]]);
    const { rows: [link] } = await db.query(`INSERT INTO guardian_link (institution_id,student_id,guardian_email,relationship,initiated_by,created_by,student_confirmed_at,
        guardian_id,guardian_name,guardian_accepted_at,evidence_type,identity_outcome,identity_checked_by,identity_checked_at)
      VALUES ($1,$2,$3,'parent','student',$2,now(),$4,$5,now(),'government_photo_id','verified',$6,now()) RETURNING id`,
    [f.institution, ids[demoEmail("student")], guardianEmail, ids[guardianEmail], `Kiran Sen ${tag}`, ids[demoEmail("admin")]]);
    await db.query(`INSERT INTO guardian_grant (institution_id,link_id,record_types,request_categories,purpose,granted_by,expires_at)
      VALUES ($1,$2,'{messages,meetings,service_requests}','{enrollment_letter}','Stay in touch',$3,now()+interval '30 days')`, [f.institution, link.id, ids[demoEmail("student")]]);

    await page.goto(`/guardian/${link.id}?view=messages`);
    const thread = page.getByRole("article", { name: "Conversation with Riya Rao" });
    await thread.getByLabel("Message to Riya Rao").fill(`How is Asha doing? ${tag}`);
    await thread.getByRole("button", { name: "Send message" }).click();
    await expect(thread.getByText(`How is Asha doing? ${tag}`)).toBeVisible();
    await fits(page, "guardian-messages", info);

    await page.goto(`/guardian/${link.id}?view=meetings`);
    const later = new Date(Date.now() + 3 * 86400000);
    await page.getByLabel("Topic").fill(`Progress chat ${tag}`);
    await page.getByLabel("Preferred time (college time)").fill(`${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(later)}T10:30`);
    await page.getByRole("button", { name: "Request meeting" }).click();
    await expect(page.getByText(`Progress chat ${tag}`)).toBeVisible();

    await page.goto(`/guardian/${link.id}?view=service_requests`);
    await page.getByLabel("What do you need?").fill(`Bonafide letter for a scholarship ${tag}`);
    await page.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByText(`Bonafide letter for a scholarship ${tag}`)).toBeVisible();

    await signIn(page, "faculty");
    await page.goto(at("faculty", "/guardians"));
    const inbox = page.getByRole("article", { name: `Conversation with Kiran Sen ${tag}` });
    await expect(inbox).toContainText(`How is Asha doing? ${tag}`);
    await inbox.getByLabel("Reply").fill("Doing well in labs.");
    await inbox.getByRole("button", { name: "Send reply" }).click();
    await expect(inbox.getByText("Doing well in labs.")).toBeVisible();
    const meeting = page.getByRole("article", { name: `Meeting with Kiran Sen ${tag}` });
    await meeting.getByLabel("Place").fill("Staff room 2");
    await meeting.getByRole("button", { name: "Accept" }).click();
    await expect(meeting).toContainText("Accepted · Staff room 2");
    await fits(page, "guardian-teacher", info);

    await signIn(page, "student");
    await page.goto(at("student", "/requests"));
    await expect(page.getByText("Raised by a guardian on the student's behalf").first()).toBeVisible();
  } finally {
    const links = "SELECT id FROM guardian_link WHERE guardian_email=$1";
    await db.query(`DELETE FROM service_request WHERE guardian_link_id IN (${links})`, [guardianEmail]);
    for (const table of ["guardian_meeting", "guardian_message", "guardian_grant"]) await db.query(`DELETE FROM ${table} WHERE link_id IN (${links})`, [guardianEmail]);
    await db.query("DELETE FROM guardian_link WHERE guardian_email=$1", [guardianEmail]);
    await db.query("DELETE FROM guardian_policy_decision WHERE policy_reference=$1", [`Fictional minute ${tag}`]);
    await db.end();
  }
});
