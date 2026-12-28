// covers: OP-010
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
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

test("the office sends a closure notice to one building and only people with a class there see it", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), building = `Block ${tag}`, room = randomUUID(), session = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room',$4)", [f.institution, room, `Room ${tag}`, building]);
    await db.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,gen_random_uuid(),$3,o.section_id,u.id,$4,tstzrange(now()+interval '2 days',now()+interval '2 days 1 hour'),'published',u.id,now()
      FROM offering o,"user" u WHERE o.institution_id=$1 AND o.id=$3 AND u.email=$5`, [f.institution, session, f.offering, room, demoEmail("faculty")]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.94" });
    await signIn(page, "admin");
    await page.goto(`/notices?institution=${f.institution}&role=admin`);
    await page.getByLabel("Audience").selectOption({ label: `Only people using ${building}` });
    await page.getByLabel("Title").fill(`Water off ${tag}`);
    await page.getByLabel("Notice", { exact: true }).fill("No water on Friday morning.");
    await page.getByText("More choices: files, an end date, a draft").click();
    await page.getByLabel("Kind").selectOption("operational");
    await page.getByLabel(/Save as a draft instead/).check();
  await page.getByRole("button", { name: "Post notice" }).click();
    const notice = page.getByRole("article").filter({ hasText: `Water off ${tag}` });
    await notice.getByRole("button", { name: "Publish notice" }).click();
    await expect(notice).toContainText(building);
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`building-notice-${width}.png`), fullPage: true });
    }
    await signIn(page, "student");
    await page.goto(`/notices?institution=${f.institution}&role=student`);
    await expect(page.getByRole("heading", { name: `Water off ${tag}` })).toBeVisible();
    await signIn(page, "outsider");
    await page.goto(`/notices?institution=${f.institution}&role=student`);
    await expect(page.getByRole("heading", { name: `Water off ${tag}` })).toHaveCount(0);
  } finally {
    await db.query("DELETE FROM job WHERE event_id IN (SELECT e.id FROM audit_event e JOIN notice n ON n.id=e.entity_id WHERE n.title LIKE $1)", [`% ${tag}`]);
    await db.query("DELETE FROM notice WHERE title LIKE $1", [`% ${tag}`]);
    await db.query("DELETE FROM class_session WHERE id=$1", [session]);
    await db.query("DELETE FROM campus_resource WHERE id=$1", [room]);
    await db.end();
  }
});
