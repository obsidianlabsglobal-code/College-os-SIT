// covers: SL-002
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { heightOf } from "./support/size";

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;

test("SL-002: a student sees their sports specialization with the matching teams at phone and laptop sizes", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6);
  const sport = `Kho kho ${tag}`, dept = randomUUID(), open = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const student = (await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")])).rows[0].id;
  const office = (await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id;
  const before = (await db.query("SELECT sport,position,visible FROM sport_player_profile WHERE institution_id=$1 AND student_id=$2", [f.institution, student])).rows[0];
  try {
    await db.query(`INSERT INTO sport_team (institution_id,id,name,sport,department_id,trials_open,created_by)
      VALUES ($1,$2,$3,$4,$5,true,$6),($1,$7,$8,$4,NULL,false,$6)`, [f.institution, dept, `Department chasers ${tag}`, sport, f.department, office, open, `College chasers ${tag}`]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.204.31" });
    await signIn(page, "student");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(at("student", "/sports"));
    const profile = page.getByRole("region", { name: "Sporting profiles" });
    await profile.getByText("Edit my sporting profile").click();
    await profile.getByLabel("My sport", { exact: true }).fill(sport.toLowerCase());
    await profile.getByLabel("Position or event", { exact: true }).fill("Chaser");
    await profile.getByLabel("Share my sporting profile").uncheck();
    await profile.getByRole("button", { name: "Save sporting profile" }).click();
    await page.waitForLoadState("networkidle");  // let the profile save before reloading

    await page.reload();
    const mine = page.getByRole("region", { name: "My sports specialization" });
    await expect(mine).toContainText(`${sport.toLowerCase()} · Chaser`);
    await expect(mine).toContainText("Private to me");
    const table = mine.getByRole("table", { name: "Teams for my sport" });
    await expect(table.getByRole("row", { name: new RegExp(`Department chasers ${tag}`) })).toContainText("Trials open · you can request one below");
    await expect(table.getByRole("row", { name: new RegExp(`College chasers ${tag}`) })).toContainText("Trials closed");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1366);
    await page.screenshot({ path: info.outputPath("sport-specialization-1366.png"), fullPage: true });

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(table).toBeHidden();
    await expect(mine.getByRole("heading", { name: `Department chasers ${tag}` })).toBeVisible();
    const show = mine.getByRole("link", { name: `Show only ${sport} teams` });
    expect(await heightOf(show)).toBeGreaterThanOrEqual(44);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: info.outputPath("sport-specialization-390.png"), fullPage: true });
    await show.click();
    await expect(page.getByRole("article", { name: `Department chasers ${tag}` })).toBeVisible();
  } finally {
    await db.query("DELETE FROM sport_player_profile WHERE institution_id=$1 AND student_id=$2", [f.institution, student]);
    if (before) await db.query("INSERT INTO sport_player_profile (institution_id,student_id,sport,position,visible) VALUES ($1,$2,$3,$4,$5)",
      [f.institution, student, before.sport, before.position, before.visible]);
    await db.query("DELETE FROM sport_team WHERE institution_id=$1 AND id IN ($2,$3)", [f.institution, dept, open]);
    await db.end();
  }
});
