// Exercises CR-021, CR-026 and CR-027 on the Careers page. Not run on this computer (Chromium cannot be downloaded here),
// so it carries no coverage marker; the PostgreSQL tests in tests/industry-challenges.test.ts, tests/alumni.test.ts and
// tests/industry-collaboration.test.ts are the evidence until this file is run.
import "../scripts/environment";
import { expect, test, type Page, type Locator } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// A form that changes a record's state can leave the page with its confirmation. Wait for the request to finish, then accept
// the confirmation or, if its form has gone, the absence of any error; later steps check the saved state itself.
async function settled(message: Locator) {
  const page = message.page();
  await page.waitForLoadState("networkidle");
  await expect(async () => {
    if (await message.isVisible()) return;
    const errors = (await page.locator("p.error, [role=alert]").allTextContents()).map(text => text.trim()).filter(text => text && !/^NEXUS/.test(text));
    expect(errors, "no error is shown").toEqual([]);
  }).toPass({ timeout: 8000 });
}

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Sign out", exact: true }).isVisible()) await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const careers = (role: string) => `/careers?institution=${f.institution}&role=${role}`;
const soon = (days: number) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
async function fits(page: Page, name: string, info: { outputPath: (name: string) => string }) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("industry briefs, alumni pairings and a consented collaboration from phone to laptop", async ({ page }, info) => {
  test.setTimeout(180000);
  const tag = randomUUID().slice(0, 6);
  const partner = `Fictional Grid Works ${tag}`, brief = `Meter tamper brief ${tag}`, alum = `Fictional Kavya ${tag}`, offer = `Chip careers ${tag}`;
  const collab = `Energy pilot ${tag}`, email = `kavya-${tag}@alumni.example.org`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.19.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
  try {
    // CR-021: the office records a partner and a brief, and publishes it.
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "admin");
    await page.goto(careers("admin"));
    const office = page.getByRole("region", { name: "Industry partners and challenges" });
    await office.getByText("Record a partner").click();
    await office.getByLabel("Partner name").fill(partner);
    await office.getByRole("button", { name: "Record partner" }).click();
    await settled(office.getByText("Partner recorded."));
    await page.reload();
    await office.getByText("Add a problem brief").click();
    await office.getByRole("combobox", { name: new RegExp(`^Partner`) }).selectOption({ label: partner });
    await office.getByLabel("Title").fill(brief);
    await office.getByLabel("Problem brief").fill("Detect tampering in a fictional meter box.");
    await office.getByLabel("Closes on").fill(soon(7));
    await office.getByRole("button", { name: "Save brief as draft" }).click();
    await settled(office.getByText("Brief saved as a draft."));
    await page.reload();
    const draft = office.getByRole("article", { name: `Brief ${brief}` });
    await expect(draft.locator(".tag")).toHaveText("Draft, not visible to students");
    await draft.getByRole("button", { name: "Publish brief" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Publish" }).click();
    await expect(draft.locator(".tag")).toHaveText("Published");

    // CR-026: the office records a consenting alum and approves a mentoring offer.
    const alumni = page.getByRole("region", { name: "Alumni", exact: true });
    await alumni.getByText("Record an alum").click();
    await alumni.getByLabel("Name").fill(alum);
    await alumni.getByLabel("Graduation year").fill("2016");
    await alumni.getByLabel("Areas they can help with").fill("Chip design careers");
    await alumni.getByLabel("Email (office only unless they agree to share it)").fill(email);
    await alumni.getByLabel("They agreed to be contacted by students through the office").check();
    await alumni.getByLabel("They agreed to share their email with students they are paired with").check();
    await alumni.getByLabel("Date consent was given").fill(soon(0));
    await alumni.getByRole("button", { name: "Record alum" }).click();
    await settled(alumni.getByText("Alum recorded."));
    await page.reload();
    await alumni.getByText("Add a mentoring or project offer").click();
    await alumni.getByRole("combobox", { name: new RegExp(`^Alum`) }).selectOption({ label: `${alum} (2016)` });
    await alumni.getByLabel("Title").fill(offer);
    await alumni.getByLabel("What it involves").fill("Monthly calls about first jobs.");
    await alumni.getByRole("button", { name: "Save offer as draft" }).click();
    await settled(alumni.getByText("Offer saved as a draft."));
    await page.reload();
    await alumni.getByRole("button", { name: `Approve the offer ${offer}` }).click();
    await expect(alumni.getByRole("article", { name: `Alum ${alum}` })).toContainText("Approved");

    // CR-027: the office proposes a collaboration; protected kinds are not offered.
    const collabs = page.getByRole("region", { name: "Industry collaborations" });
    await collabs.getByText("Propose a collaboration", { exact: true }).click();
    await collabs.getByRole("combobox", { name: new RegExp(`^Partner`) }).selectOption({ label: partner });
    await collabs.getByLabel("Title").fill(collab);
    await collabs.getByLabel("Scope").fill("Students test fictional meter alarms on campus.");
    await collabs.getByLabel("Participant name and department").check();
    await expect(collabs.getByLabel("Marks")).toHaveCount(0);
    await collabs.getByLabel("Ends on").fill(soon(30));
    await collabs.getByRole("button", { name: "Send to the principal" }).click();
    await settled(collabs.getByText("Collaboration sent to the principal."));
    await fits(page, "industry-office", info);

    await signIn(page, "principal");
    await page.goto(careers("principal"));
    const pending = page.getByRole("article", { name: `Collaboration ${collab}` });
    await expect(pending.locator(".tag").first()).toHaveText("Waiting for the principal");
    await pending.getByLabel("Note").fill("Limited to the pilot.");
    await pending.getByRole("button", { name: "Record decision" }).click();
    await expect(pending.locator(".tag").first()).toHaveText("Approved");

    await signIn(page, "admin");
    await page.goto(careers("admin"));
    const approved = page.getByRole("article", { name: `Collaboration ${collab}` });
    await approved.getByText("Invite a student").click();
    await approved.getByLabel("Student’s college email").fill(demoEmail("student"));
    await approved.getByRole("button", { name: "Record invitation" }).click();
    await settled(approved.getByText("Invitation recorded."));

    // The student proposes, asks for a pairing and consents.
    await signIn(page, "student");
    await page.goto(careers("student"));
    const open = page.getByRole("article", { name: brief });
    await open.getByText("Start a proposal").click();
    await open.getByLabel("Working title").fill(`Tamper alarm ${tag}`);
    await open.getByRole("button", { name: "Start proposal" }).click();
    await settled(open.getByText("Proposal started."));
    await page.reload();
    const mine = page.getByRole("article", { name: `Proposal Tamper alarm ${tag}` });
    await expect(mine).toContainText("Join code for teammates:");
    await mine.getByText("Submit to the office").click();
    await mine.getByLabel("Final proposed solution").fill("A light sensor inside the meter box raises an alarm.");
    await mine.getByRole("button", { name: "Submit proposal" }).click();
    await expect(mine.locator(".tag")).toHaveText("Submitted");

    const pairing = page.getByRole("article", { name: offer });
    await pairing.getByText("Ask to be paired").click();
    await pairing.getByLabel("Why you are interested").fill("I want to work on verification.");
    await pairing.getByRole("button", { name: "Send request to the office" }).click();
    await expect(pairing.locator(".tag")).toHaveText("Waiting for the office");
    await expect(pairing).not.toContainText(email);

    const invite = page.getByRole("article", { name: collab });
    await invite.getByRole("button", { name: "Agree to take part" }).click();
    await expect(invite.locator(".tag").first()).toHaveText("Taking part");
    await fits(page, "industry-student", info);

    // The office shortlists, approves the pairing and records a checked disclosure.
    await signIn(page, "admin");
    await page.goto(careers("admin"));
    const submitted = page.getByRole("article", { name: `Proposal Tamper alarm ${tag}` });
    await submitted.getByLabel("Note to the team").fill("Demo on Friday");
    await submitted.getByRole("button", { name: "Record decision" }).click();
    await expect(submitted.locator(".tag")).toHaveText("Shortlisted");
    const request = page.getByRole("article", { name: `Asha Sen · ${offer}` });
    await request.getByLabel("Note to the student").fill("First call next week");
    await request.getByRole("button", { name: "Record pairing decision" }).click();
    await expect(request.locator(".tag")).toHaveText("Pairing approved");
    const sharing = page.getByRole("article", { name: `Collaboration ${collab}` });
    await sharing.getByText("Record a disclosure").click();
    await sharing.getByLabel("About which participant").selectOption({ label: "Asha Sen" });
    await sharing.getByLabel("Describe exactly what you shared").fill("Name and department for the pilot roster.");
    await sharing.getByRole("button", { name: "Check and record" }).click();
    await settled(sharing.getByText("Disclosure recorded in the log."));

    await signIn(page, "student");
    await page.goto(careers("student"));
    await expect(page.getByRole("article", { name: offer })).toContainText(`Contact: ${email}`);
    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(page.getByRole("table", { name: `Shared about you in ${collab}` })).toContainText("Name and department for the pilot roster.");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole("list", { name: `Shared about you in ${collab}` })).toContainText("Participant name and department");
    await fits(page, "industry-student-after", info);
  } finally {
    const { rows } = await db.query<{ id: string }>("SELECT id FROM industry_partner WHERE institution_id=$1 AND name=$2", [f.institution, partner]);
    for (const { id } of rows) {
      const collabsOf = "SELECT id FROM industry_collaboration WHERE institution_id=$1 AND partner_id=$2";
      const challengesOf = "SELECT id FROM industry_challenge WHERE institution_id=$1 AND partner_id=$2";
      await db.query(`DELETE FROM collaboration_share WHERE institution_id=$1 AND collaboration_id IN (${collabsOf})`, [f.institution, id]);
      await db.query(`DELETE FROM collaboration_participant WHERE institution_id=$1 AND collaboration_id IN (${collabsOf})`, [f.institution, id]);
      await db.query("DELETE FROM industry_collaboration WHERE institution_id=$1 AND partner_id=$2", [f.institution, id]);
      await db.query(`DELETE FROM challenge_proposal_member WHERE institution_id=$1 AND challenge_id IN (${challengesOf})`, [f.institution, id]);
      await db.query(`DELETE FROM challenge_proposal WHERE institution_id=$1 AND challenge_id IN (${challengesOf})`, [f.institution, id]);
      await db.query("DELETE FROM industry_challenge WHERE institution_id=$1 AND partner_id=$2", [f.institution, id]);
      await db.query("DELETE FROM industry_partner WHERE institution_id=$1 AND id=$2", [f.institution, id]);
    }
    await db.query(`DELETE FROM alumni_request WHERE institution_id=$1 AND offer_id IN (SELECT o.id FROM alumni_offer o JOIN alumni_record a
      ON (a.institution_id,a.id)=(o.institution_id,o.alumni_id) WHERE a.institution_id=$1 AND a.name=$2)`, [f.institution, alum]);
    await db.query("DELETE FROM alumni_offer WHERE institution_id=$1 AND alumni_id IN (SELECT id FROM alumni_record WHERE institution_id=$1 AND name=$2)", [f.institution, alum]);
    await db.query("DELETE FROM alumni_record WHERE institution_id=$1 AND name=$2", [f.institution, alum]);
    await db.end();
  }
});
