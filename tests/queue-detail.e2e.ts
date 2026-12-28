// covers: ID-015
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

// ID-015 queue/detail: at 1366x768 the list and the chosen case sit side by side; at 390 px the chosen case shows on its
// own with a way back to the list. The choice is kept in the address (?item=<id>). Fictional data only.
async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

test("cases and service requests open beside the list on a laptop and on their own on a phone", async ({ page }, testInfo) => {
  const tag = randomUUID().slice(0, 6), titles = [`Fictional queue case A ${tag}`, `Fictional queue case B ${tag}`];
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.77" });
    await page.setViewportSize({ width: 1366, height: 768 });
    await signIn(page, "student");
    for (const title of titles) {
      await page.goto(`/cases?institution=${f.institution}&role=student&kind=grievance`);
      await page.getByLabel("Subject").fill(title);
      await page.getByLabel("Details").fill("Fictional details for the queue view.");
      await page.getByRole("button", { name: "Submit grievance" }).click();
      await expect(page.getByRole("article", { name: title })).toBeVisible();
    }
    await signIn(page, "admin");
    await page.goto(`/cases?institution=${f.institution}&role=admin&kind=grievance`);
    await page.getByRole("link", { name: titles[0] }).click();
    await expect(page).toHaveURL(/item=/);
    const list = page.getByRole("navigation", { name: "All grievances" });
    const chosen = page.getByRole("region", { name: "Chosen case" });
    await expect(list).toBeVisible();
    await expect(chosen.getByRole("article", { name: titles[0] })).toBeVisible();
    await expect(list.getByRole("link", { name: new RegExp(titles[0]) })).toHaveAttribute("aria-current", "true");
    const [listBox, detailBox] = [await list.boundingBox(), await chosen.boundingBox()];
    expect(listBox && detailBox && listBox.x + listBox.width <= detailBox.x).toBe(true);
    await expect(chosen.getByRole("link", { name: "Back to all grievances" })).toBeHidden();
    // Choosing another case keeps the list and swaps the detail.
    await list.getByRole("link", { name: new RegExp(titles[1]) }).click();
    await expect(chosen.getByRole("article", { name: titles[1] })).toBeVisible();
    // Acting in the detail keeps the same case open.
    await chosen.getByLabel("Owner").selectOption({ label: "Mira Bose" });
    await chosen.getByRole("button", { name: "Assign" }).click();
    await expect(chosen.getByRole("article", { name: titles[1] })).toContainText("Owner Mira Bose");
    await noSidewaysScroll(page);
    await page.screenshot({ path: testInfo.outputPath("queue-detail-1366.png"), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(list).toBeHidden();
    await expect(chosen.getByRole("article", { name: titles[1] })).toBeVisible();
    await noSidewaysScroll(page);
    await page.screenshot({ path: testInfo.outputPath("queue-detail-390.png"), fullPage: true });
    await chosen.getByRole("link", { name: "Back to all grievances" }).click();
    await expect(page.getByRole("article", { name: titles[0] })).toBeVisible();
    await expect(page.getByRole("region", { name: "Chosen case" })).toHaveCount(0);

    // Service requests use the same view.
    await page.setViewportSize({ width: 1366, height: 768 });
    const letter = `Fictional queue letter ${tag}`;
    await db.query(`INSERT INTO service_request (institution_id,student_id,description) SELECT $1,id,$2 FROM "user" WHERE email=$3`, [f.institution, letter, demoEmail("student")]);
    await page.goto(`/requests?institution=${f.institution}&role=admin&view=all`);
    await page.getByRole("article").filter({ hasText: letter }).getByRole("link").first().click();
    await expect(page.getByRole("region", { name: "Chosen request" })).toContainText(letter);
    await expect(page.getByRole("navigation", { name: "All requests in this view" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Chosen request" }).getByRole("article")).toHaveCount(1);
    await noSidewaysScroll(page);

    // Another person's case renders nothing.
    const { rows: [mine] } = await db.query<{ id: string }>("SELECT id FROM case_record WHERE title=$1", [titles[0]]);
    await signIn(page, "outsider");
    await page.goto(`/cases?institution=${f.institution}&role=student&kind=grievance&item=${mine.id}`);
    await expect(page.getByRole("region", { name: "Chosen case" })).toContainText("not available");
    await expect(page.getByText(titles[0])).toHaveCount(0);
  } finally {
    await db.query("DELETE FROM notification WHERE entity_id IN (SELECT id FROM case_record WHERE title=ANY($1))", [titles]);
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id IN (SELECT id FROM case_record WHERE title=ANY($1)))", [titles]);
    await db.query("DELETE FROM case_note WHERE case_id IN (SELECT id FROM case_record WHERE title=ANY($1))", [titles]);
    await db.query("DELETE FROM case_record WHERE title=ANY($1)", [titles]);
    await db.query("DELETE FROM service_request WHERE description=$1", [`Fictional queue letter ${tag}`]);
    await db.end();
  }
});
