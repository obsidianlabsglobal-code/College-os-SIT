// Batch P: proctor diary, section parent–teacher meetings, anti-ragging with an anonymous reporter, at phone and laptop sizes.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const q = (role: string) => `institution=${f.institution}&role=${role}`;
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) test.describe(`at ${viewport.width}px`, () => {
  test.use({ viewport });
  test("diary, PTM and anonymous anti-ragging report flow", async ({ page }) => {
    const tag = randomUUID().slice(0, 6);
    const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
    const [riya, asha, admin] = [await id("faculty"), await id("student"), await id("admin")];
    const pair = (await db.query(`INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by) SELECT $1,$2,$3,$4
      WHERE NOT EXISTS (SELECT 1 FROM mentor_assignment WHERE institution_id=$1 AND student_id=$3 AND ended_at IS NULL) RETURNING id`, [f.institution, riya, asha, admin])).rows[0]?.id;
    await db.query("INSERT INTO section_mentor (institution_id,section_id,account_id,assigned_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING", [f.institution, f.section, riya, admin]);
    await db.query(`INSERT INTO ragging_committee_member (institution_id,account_id,added_by) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [f.institution, riya, admin]);
    try {
      await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.19.203.${viewport.width === 390 ? 11 : 12}` });
      await signIn(page, "faculty");
      await page.goto(`/mentoring/diary?${q("faculty")}`);
      await page.getByText("Record a meeting").first().click();
      await page.getByLabel("What you discussed").first().fill(`Check-in ${tag}`);
      await page.getByLabel("Action you agreed").first().fill("Attend every lab next week.");
      await page.getByLabel("Parent contacted").first().selectOption("meeting");
      await page.getByRole("button", { name: "Save meeting" }).first().click();
      await expect(page.getByText(`Check-in ${tag}`)).toBeVisible();
      await noOverflow(page);
      await page.getByRole("link", { name: "Printable record" }).first().click();
      await expect(page.getByRole("button", { name: "Print this record" })).toBeVisible();

      await page.goto(`/mentoring/ptm?${q("faculty")}`);
      const tomorrow = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 86400000));
      // Existing meetings carry their own (collapsed) change forms with the same labels, so stay inside the schedule form.
      const schedule = page.getByRole("region", { name: "Schedule a meeting" });
      await schedule.getByLabel("Date").fill(tomorrow);
      await schedule.getByLabel("Time").fill("10:30");
      await schedule.getByLabel("Place").fill(`Seminar hall ${tag}`);
      await schedule.getByLabel("Agenda").fill("Mid-semester progress.");
      await schedule.getByRole("button", { name: "Schedule meeting" }).click();
      await expect(page.getByText("Meeting scheduled")).toBeVisible();
      await noOverflow(page);

      await signIn(page, "student");
      await page.goto(`/overview?${q("student")}&all=1`);
      await expect(page.getByRole("heading", { name: "Parent–teacher meeting" })).toBeVisible();
      await expect(page.getByText(`Seminar hall ${tag}`).first()).toBeVisible();
      await page.goto(`/cases/anti-ragging?${q("student")}`);
      await expect(page.getByRole("link", { name: "Safety services" })).toBeVisible();
      await page.getByLabel("What happened").fill(`Seniors kept me out late ${tag}.`);
      await page.getByLabel(/Stay anonymous/).check();
      await page.getByRole("button", { name: "Send report" }).click();
      await expect(page.getByText("Thank you for telling us")).toBeVisible();
      await noOverflow(page);

      await signIn(page, "faculty");
      await page.goto(`/cases/anti-ragging?${q("faculty")}`);
      const report = page.getByRole("listitem").filter({ hasText: `Seniors kept me out late ${tag}.` }).first();
      await expect(report).toContainText("Anonymous");
      await expect(report).not.toContainText("Asha Sen");

      await signIn(page, "principal");
      await page.goto(`/cases/anti-ragging?${q("principal")}`);
      const seen = page.getByRole("listitem").filter({ hasText: `Seniors kept me out late ${tag}.` }).first();
      await seen.getByText("Reveal the reporter").click();
      await seen.getByLabel("Reason").fill("Needed to arrange protection for the student.");
      await seen.getByRole("button", { name: "Reveal reporter" }).click();
      await page.getByRole("dialog").getByRole("button", { name: "Reveal" }).click();
      await expect(page.getByText("The reporter’s name is now shown")).toBeVisible();
      await expect(page.getByRole("listitem").filter({ hasText: `Seniors kept me out late ${tag}.` }).first()).toContainText("Asha Sen");
    } finally {
      if (pair) await db.query("DELETE FROM proctor_meeting WHERE assignment_id=$1", [pair]);
      if (pair) await db.query("DELETE FROM mentor_assignment WHERE id=$1", [pair]);
      await db.end();
    }
  });
});
