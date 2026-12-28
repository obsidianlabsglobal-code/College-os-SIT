// covers: AD-023, SL-011
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { openOverview, openWorkflow } from "./workspace-navigation";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { createAssignment, publishAssignment } from "../lib/assignments";
import { runJobs } from "../lib/automation";
import { signOut } from "./sign-out";
import { heightOf } from "./support/size";

test.beforeEach(async ({ page }) => {
  const bytes = Buffer.from(randomUUID().replaceAll("-", ""), "hex");
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.${18 + bytes[0] % 2}.${bytes[1]}.${bytes[2]}` });
});

async function signIn(page: Page, persona: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(persona));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

test("a published assignment reaches the student inbox through the worker, and admins govern the rule", async ({ page }) => {
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const { rows: [faculty] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")]);
  await owner.query("DELETE FROM automation_setting WHERE institution_id=$1", [f.institution]);  // start from active rules
  await owner.end();
  const teacher = { account: faculty.id, role: "faculty" as const, institution: f.institution };
  const deadline = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
    .format(new Date(Date.now() + 30 * 86_400_000)).replace(" ", "T");
  const title = `Inbox check ${randomUUID().slice(0, 8)}`;
  const drain = async () => { for (let batch = 0; batch < 50 && Object.values(await runJobs({ worker: "e2e" })).some(Boolean); batch++); };
  await drain();  // earlier suites' work first, so their notifications cannot push this one out of the six-item panel
  const id = await createAssignment(teacher, { offering: f.offering, title, description: "Fictional.", deadline, marks: 10, file: null });
  await publishAssignment(teacher, id);
  await drain();

  await signIn(page, "student");
  await openOverview(page);
  const inbox = page.getByRole("region", { name: "For you" });
  const item = inbox.getByRole("listitem").filter({ hasText: title });
  await expect(item.getByRole("link", { name: new RegExp(`^New assignment: ${title}`) })).toHaveAttribute("href", new RegExp(`/assignments/${id}`));
  await item.getByRole("button", { name: "Mark read" }).click();
  // "Saving…" already takes the button's words away; the line says Read once it is stored, and only then is the page opened again.
  await expect(item.getByText(/· Read$/)).toBeVisible();
  await expect(item.getByRole("button", { name: "Mark read" })).toHaveCount(0);
  await page.reload();
  await expect(inbox.getByRole("listitem").filter({ hasText: title })).toContainText("Read");
  await expect(inbox.getByRole("listitem").filter({ hasText: title }).getByRole("button", { name: "Mark read" })).toHaveCount(0);
  await signOut(page);

  await signIn(page, "admin");
  await openWorkflow(page, "Automation");
  await expect(page.getByRole("heading", { name: "Automation Centre" })).toBeVisible();
  await expect(page.getByRole("status").filter({ hasText: /Automatic jobs are (running|not running)/ })).toBeVisible();
  const rule = page.getByRole("listitem").filter({ hasText: "Tell enrolled students about a newly published assignment" });
  await expect(rule.getByRole("img", { name: /runs: \d+ completed/ })).toBeVisible();
  // Wait for the committed re-render before reloading, then confirm the state persisted.
  await rule.getByRole("button", { name: "Pause rule" }).click();
  await expect(rule.getByText("Paused · work is held", { exact: true })).toBeVisible();
  await page.reload();
  await expect(rule.getByText("Paused · work is held", { exact: true })).toBeVisible();
  await rule.getByRole("button", { name: "Resume rule" }).click();
  await expect(rule.getByText("Active", { exact: true })).toBeVisible();
  await page.reload();
  await expect(rule.getByText("Active", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Effort evidence" }).getByRole("row", { name: /Timetable change coordination/ })).toContainText("Synthetic rehearsal");
});

for (const width of [390, 1366]) test(`the office sees when alerts go out and can hold them for the night, at ${width} px`, async ({ page }) => {
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const { rows: saved } = await owner.query("SELECT last_run_at FROM quick_alert_pass");
  try {
    // A server that has sent alerts right after a request before; what earlier suites left waiting is not this page's business.
    await owner.query("UPDATE quick_alert_pass SET enabled=true,last_run_at=now()");
    await owner.query("UPDATE channel_setting SET quick_alerts=true,quick_alerts_since=now() WHERE institution_id=$1", [f.institution]);
    await owner.query("UPDATE job SET run_after=now()-interval '2 days' WHERE status='queued' AND run_after<now()");
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    await signIn(page, "admin");
    await page.goto(`/automation?institution=${f.institution}&role=admin`);
    const alerts = page.getByRole("region", { name: "When alerts go out" });
    await expect(alerts).toContainText("Right after a change, usually within a minute.");
    await expect(alerts.getByText("Last alert sent")).toBeVisible();
    await expect(page.getByRole("heading", { name: "College notices" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    const off = alerts.getByRole("button", { name: "Send alerts only at night" });
    expect(await heightOf(off)).toBeGreaterThanOrEqual(44);
    await off.click();
    await page.getByRole("dialog").getByRole("button", { name: "Yes, only at night" }).click();
    await expect(alerts).toContainText("Once a night.");
    await page.reload();
    await expect(alerts).toContainText("Your office switched quick alerts off.");
    await alerts.getByRole("button", { name: "Send alerts right away" }).click();
    await expect(alerts).toContainText("Right after a change, usually within a minute.");
    await page.goto(`/notices?institution=${f.institution}&role=admin`);
    await expect(page.getByText("Their alert usually follows within a minute")).toBeVisible();
  } finally {
    await owner.query("UPDATE channel_setting SET quick_alerts=true WHERE institution_id=$1", [f.institution]);
    await owner.query("UPDATE quick_alert_pass SET last_run_at=$1", [saved[0].last_run_at]);
    await owner.end();
  }
});

test("students cannot open the Automation Centre", async ({ page }) => {
  await signIn(page, "student");
  const response = await page.goto(`/automation?institution=${f.institution}&role=student`);
  expect(response?.status()).toBe(404);
});
