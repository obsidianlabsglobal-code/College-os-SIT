// covers: SA-015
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
const at = (role: string) => `/exams?institution=${f.institution}&role=${role}`;
const fits = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

test("a teacher proposes CIE components, the department head approves and the student sees them beside the sitting", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const [room, sitting, tag] = [randomUUID(), randomUUID(), randomUUID().slice(0, 6)];
  const title = `CIE ${tag}`;
  const clean = async () => {
    await db.query("DELETE FROM cie_component WHERE institution_id=$1 AND plan_id IN (SELECT id FROM cie_plan WHERE institution_id=$1 AND offering_id=$2)", [f.institution, f.offering]);
    await db.query("DELETE FROM cie_plan WHERE institution_id=$1 AND offering_id=$2", [f.institution, f.offering]);
  };
  try {
    await clean();
    const { rows: [riya] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")]);
    const { rows: [mira] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")]);
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional',60)", [f.institution, room, `Hall ${tag}`]);
    // A published internal sitting far ahead, so it clashes with nothing else the suite schedules.
    const days = 200 + Math.floor(Math.random() * 300);
    await db.query(`INSERT INTO exam_sitting (institution_id,id,offering_id,section_id,kind,title,slot,room_id,invigilator_id,state,published_at,created_by)
      VALUES ($1,$2,$3,$4,'internal',$5,tstzrange(date_trunc('hour',now())+make_interval(days=>$6),date_trunc('hour',now())+make_interval(days=>$6,hours=>1)),$7,$8,'published',now(),$9)`,
    [f.institution, sitting, f.offering, f.section, title, days, room, riya.id, mira.id]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.190" });
    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    const mine = page.getByRole("article", { name: "Components for Introduction to Programming Section A" });
    await expect(mine).toContainText("No approved components yet");
    await expect(mine.getByRole("button", { name: "Record decision" })).toHaveCount(0);
    await mine.getByText("Propose components").click();
    const first = mine.getByRole("group", { name: "Component 1" });
    await first.getByLabel("Name").fill(title);
    await first.getByLabel("Kind").selectOption("written_test");
    await first.getByLabel("Maximum marks").fill("30");
    await first.getByLabel("Weight (%)").fill("60");
    await first.getByLabel("Held in sitting").selectOption(sitting);
    const second = mine.getByRole("group", { name: /Component 2/ });
    await second.getByLabel("Name").fill("Programming assignment");
    await second.getByLabel("Kind").selectOption("assignment");
    await second.getByLabel("Maximum marks").fill("20");
    await second.getByLabel("Weight (%)").fill("40");
    await mine.getByRole("button", { name: "Send for approval" }).click();
    await expect(mine).toContainText("Waiting for the department head");

    await signIn(page, "student");
    await page.goto(at("student"));
    await expect(page.getByRole("article", { name: "Components for Introduction to Programming Section A" })).toHaveCount(0);

    await signIn(page, "hod");
    await page.goto(at("hod"));
    const decide = page.getByRole("article", { name: "Components for Introduction to Programming Section A" });
    await decide.getByLabel("Decision").selectOption("approved");
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(decide).toContainText("Approved · version 1");
    for (const [width, height] of [[1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("hod"));
      await fits(page, width);
      await page.getByRole("region", { name: "Internal assessment components" }).screenshot({ path: info.outputPath(`cie-hod-${width}.png`) });
    }

    await signIn(page, "student");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("student"));
      const plan = page.getByRole("article", { name: "Components for Introduction to Programming Section A" });
      await expect(plan).toContainText("Approved · version 1");
      await expect(plan).toContainText("Programming assignment");
      await expect(plan.getByRole("button", { name: "Send for approval" })).toHaveCount(0);
      await expect(page.getByRole("article", { name: new RegExp(title) }).first()).toContainText(`Counts as ${title} (Written test): out of 30 marks, 60% of internal marks.`);
      await fits(page, width);
      await page.getByRole("region", { name: "How your internal marks are made up" }).screenshot({ path: info.outputPath(`cie-student-${width}.png`) });
    }

    await signIn(page, "outsider");
    await page.goto(at("student"));
    await expect(page.getByRole("article", { name: "Components for Introduction to Programming Section A" })).toHaveCount(0);
  } finally {
    await clean();
    await db.query("DELETE FROM exam_sitting WHERE institution_id=$1 AND id=$2", [f.institution, sitting]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, room]);
    await db.end();
  }
});
