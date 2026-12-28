import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

// DH-018 journey: the office records a department lab, the HOD checks free times and requests it weekly for a section,
// the office approves every waiting date, and the HOD sees the approval. Phone and laptop widths without sideways scroll.
async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));

test("an HOD requests a department lab for a section and sees the office's approval", async ({ page }, testInfo) => {
  const tag = randomUUID().slice(0, 6), lab = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional ECE block',30)", [f.institution, lab, `Signals lab ${tag}`]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.230.18" });
    await signIn(page, "admin");
    await page.goto(at("admin", "/facilities/labs"));
    const record = page.getByRole("region", { name: "Department labs" });
    await record.getByLabel("Room or equipment").selectOption({ label: `Room · Signals lab ${tag}` });
    await record.getByLabel("Department").selectOption({ label: "Electronics and Communication Engineering" });
    await record.getByRole("button", { name: "Save laboratory record" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Laboratory record saved." })).toBeVisible();

    await signIn(page, "hod");
    await page.goto(at("hod", "/overview") + "&all=1");
    await page.getByRole("main").getByRole("link", { name: "Department laboratories" }).click();
    await page.getByLabel("From").fill(date(3));
    await page.getByRole("combobox", { name: "Show", exact: true }).selectOption("week");
    await page.getByRole("button", { name: "Show availability" }).click();
    await expect(page.getByRole("group", { name: `Signals lab ${tag}` }).getByText("Free 8:00", { exact: false }).first()).toBeVisible();
    const form = page.getByRole("region", { name: "Request a lab allocation" });
    await form.getByLabel("Laboratory").selectOption({ label: `Signals lab ${tag}` });
    await form.getByLabel("Course section").selectOption({ index: 1 });
    await form.getByLabel("Repeat").selectOption("weekly");
    await form.getByLabel("First date").fill(date(4));
    await form.getByLabel("Last date").fill(date(18));
    await form.getByLabel("Starts at").fill("14:00");
    await form.getByLabel("Purpose").fill(`Practicals ${tag}`);
    await form.getByRole("button", { name: "Send to the office" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Request sent to the office." })).toBeVisible();
    const mine = page.getByRole("article", { name: new RegExp(`Signals lab ${tag}`) });
    await expect(mine.locator(".tag").first()).toHaveText("Waiting for the office");

    await signIn(page, "admin");
    await page.goto(at("admin", "/facilities/labs"));
    const request = page.getByRole("article", { name: new RegExp(`Signals lab ${tag}`) });
    await request.getByLabel("Reason").fill("Lab assistant on duty");
    await request.getByRole("button", { name: "Record decision for waiting dates" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Every waiting date is approved." })).toBeVisible();

    await signIn(page, "hod");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("hod", "/facilities/labs"));
      await expect(page.getByRole("article", { name: new RegExp(`Signals lab ${tag}`) }).locator(".tag").first()).toHaveText("Approved");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({ path: testInfo.outputPath(`department-labs-${width}.png`), fullPage: true });
    }
  } finally {
    await db.query("DELETE FROM facility_booking WHERE institution_id=$1 AND resource_id=$2", [f.institution, lab]);
    await db.query("DELETE FROM lab_allocation WHERE institution_id=$1 AND resource_id=$2", [f.institution, lab]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, lab]);
    await db.end();
  }
});
