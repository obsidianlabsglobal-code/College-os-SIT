// covers: AD-033
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const at = (role: string) => `/sports?institution=${f.institution}&role=${role}`;
const day = (d: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + d * 86400000));

test("a coach asks to take the squad to a tournament, the office approves, and the player sees it", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), team = randomUUID(), cup = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
    const [admin, coach, student] = [await id("admin"), await id("faculty"), await id("student")];
    await db.query("INSERT INTO sport_tournament (institution_id,id,name,sport,level,starts_on,ends_on,created_by) VALUES ($1,$2,$3,'Football','intercollege',current_date+10,current_date+12,$4)",
      [f.institution, cup, `Zonal cup ${tag}`, admin]);
    await db.query("INSERT INTO sport_team (institution_id,id,sport,name,coach_id,created_by) VALUES ($1,$2,'Football',$3,$4,$5)", [f.institution, team, `Eleven ${tag}`, coach, admin]);
    await db.query("INSERT INTO tournament_entry (institution_id,tournament_id,team_id) VALUES ($1,$2,$3)", [f.institution, cup, team]);
    await db.query("INSERT INTO team_player (institution_id,team_id,student_id,state,reason,decided_by,decided_at) VALUES ($1,$2,$3,'selected','Fit',$4,now())", [f.institution, team, student, coach]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.206.64" });

    await signIn(page, "faculty");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(at("faculty"));
    const panel = page.getByRole("region", { name: "Team travel" });
    await panel.getByText("Ask to travel").click();
    await panel.getByLabel("Team and tournament").selectOption({ label: `Eleven ${tag} · Zonal cup ${tag}` });
    await panel.getByLabel("Destination").fill("Fictional Stadium");
    await panel.getByLabel("Purpose").fill("Quarter-final");
    await panel.getByLabel("Departs").fill(`${day(10)}T07:00`);
    await panel.getByLabel("Returns").fill(`${day(10)}T20:00`);
    await panel.getByRole("button", { name: "Send travel request" }).click();
    await expect(panel.getByRole("article", { name: `Eleven ${tag} to Fictional Stadium` })).toContainText("Waiting for the office");

    await signIn(page, "admin");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(at("admin"));
    const request = page.getByRole("article", { name: `Eleven ${tag} to Fictional Stadium` });
    await expect(request).toContainText("Squad: Asha Sen");
    await request.getByLabel("Reason").fill("Bus and escort confirmed");
    await request.getByRole("button", { name: "Record decision" }).click();
    await expect(request.locator(".tag")).toHaveText("Approved");

    await signIn(page, "student");
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await page.goto(at("student"));
      const trip = page.getByRole("article", { name: `Eleven ${tag} to Fictional Stadium` });
      await expect(trip).toContainText("Office: Bus and escort confirmed");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Team travel" }).screenshot({ path: info.outputPath(`sports-travel-${width}.png`) });
    }
  } finally {
    await db.query("DELETE FROM sport_traveller WHERE institution_id=$1 AND travel_id IN (SELECT id FROM sport_travel WHERE institution_id=$1 AND team_id=$2)", [f.institution, team]);
    await db.query("DELETE FROM sport_travel WHERE institution_id=$1 AND team_id=$2", [f.institution, team]);
    await db.query("DELETE FROM team_player WHERE institution_id=$1 AND team_id=$2", [f.institution, team]);
    await db.query("DELETE FROM tournament_entry WHERE institution_id=$1 AND team_id=$2", [f.institution, team]);
    await db.query("DELETE FROM sport_team WHERE institution_id=$1 AND id=$2", [f.institution, team]);
    await db.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=$2", [f.institution, cup]);
    await db.end();
  }
});
