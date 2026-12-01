// covers: SP-008, SP-021, SP-022, SP-024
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
const at = (role: string, query = "") => `/sports?institution=${f.institution}&role=${role}${query}`;
const day = (d: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + d * 86400000));
const sizes = [[390, 844], [1366, 768]] as const;

// covers: SP-008, SP-022, SP-024
test("the office seeds a three-team knockout with a bye, and a level score is settled by the penalty shootout", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), cup = randomUUID(), ground = randomUUID(), sport = `Hockey ${tag}`;
  const names = ["Alpha", "Bravo", "Charlie"].map(n => `${n} ${tag}`);
  const teams = names.map(() => randomUUID());
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const officer = (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id as string;
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [f.institution, ground, `Turf ${tag}`]);
    await db.query(`INSERT INTO sport_tournament (institution_id,id,name,sport,level,starts_on,ends_on,created_by,format,tiebreak)
      VALUES ($1,$2,$3,$4,'intramural',current_date-5,current_date+10,$5,'knockout','penalties')`, [f.institution, cup, `Seeded cup ${tag}`, sport, officer]);
    for (const [n, id] of teams.entries()) {
      await db.query("INSERT INTO sport_team (institution_id,id,sport,name,created_by) VALUES ($1,$2,$3,$4,$5)", [f.institution, id, sport, names[n], officer]);
      await db.query("INSERT INTO tournament_entry (institution_id,tournament_id,team_id) VALUES ($1,$2,$3)", [f.institution, cup, id]);
    }
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.206.71" });
    await signIn(page, "admin");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(at("admin"));
    const bracket = page.getByRole("region", { name: "Knockout brackets" });
    await bracket.getByText("Seeds", { exact: true }).click();
    await bracket.getByLabel(`Seed for ${names[2]}`).fill("1");
    await bracket.getByRole("button", { name: `Save seed for ${names[2]}` }).click();
    await expect(bracket.getByText(`${names[2]} (seed 1) · bye to the next round`)).toBeVisible();
    await expect(bracket.getByText(`${names[0]} v ${names[1]}`)).toBeVisible();
    await bracket.getByRole("button", { name: "Publish bracket" }).click();
    await expect(bracket.getByText(`Advances: ${names[2]}`)).toBeVisible();
    await bracket.getByText("Schedule this match").first().click();
    await bracket.getByLabel("Knockout venue").selectOption({ label: `Turf ${tag}` });
    await bracket.getByLabel("Match official").selectOption({ label: "Riya Rao" });
    await bracket.getByLabel("Match starts").fill(`${day(-1)}T21:00`);
    await bracket.getByRole("button", { name: "Schedule knockout match" }).click();
    await expect(page.getByRole("article", { name: `${names[0]} v ${names[1]}` })).toContainText("Scheduled");

    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    const match = page.getByRole("article", { name: `${names[0]} v ${names[1]}` });
    await match.getByText("Record result").first().click();
    await match.getByLabel(`${names[0]} score`).fill("2");
    await match.getByLabel(`${names[1]} score`).fill("2");
    await match.getByRole("button", { name: "Record result" }).click();
    await expect(match.getByRole("alert")).toContainText("penalty shootout score as well");
    await match.getByLabel(`${names[0]} penalty shootout score`).fill("4");
    await match.getByLabel(`${names[1]} penalty shootout score`).fill("5");
    await match.getByRole("button", { name: "Record result" }).click();
    await expect(match).toContainText("Penalty shootout 4–5");
    await expect(page.getByRole("region", { name: "Knockout brackets" }).getByText(`Winner: ${names[1]}`)).toBeVisible();
    expect((await db.query("SELECT tiebreak_home,tiebreak_away FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2", [f.institution, cup])).rows[0])
      .toEqual({ tiebreak_home: 4, tiebreak_away: 5 });

    await signIn(page, "student");
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.goto(at("student"));
      const view = page.getByRole("region", { name: "Knockout brackets" });
      await expect(view.getByText(`${names[2]} · bye`)).toBeVisible();
      await expect(view.getByText(`${names[2]} v ${names[1]}`)).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await view.screenshot({ path: info.outputPath(`sports-seeded-bracket-${width}.png`) });
    }
  } finally {
    await db.query("DELETE FROM sport_bracket_match WHERE institution_id=$1 AND tournament_id=$2", [f.institution, cup]);
    await db.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2", [f.institution, cup]);
    await db.query("DELETE FROM tournament_entry WHERE institution_id=$1 AND tournament_id=$2", [f.institution, cup]);
    await db.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=$2", [f.institution, cup]);
    await db.query("DELETE FROM sport_team WHERE institution_id=$1 AND id=ANY($2)", [f.institution, teams]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, ground]);
    await db.end();
  }
});

// covers: SP-021, SP-022
test("the office verifies an external opponent and a coach drafts a training plan without publishing it", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), visitor = randomUUID(), squad = randomUUID(), ground = randomUUID(), sport = `Volleyball ${tag}`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
    const [officer, coach] = [await id("admin"), await id("faculty")];
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [f.institution, ground, `Court ${tag}`]);
    await db.query("INSERT INTO sport_team (institution_id,id,sport,name,external,created_by) VALUES ($1,$2,$3,$4,true,$5)", [f.institution, visitor, sport, `Visitors ${tag}`, officer]);
    await db.query("INSERT INTO sport_team (institution_id,id,sport,name,coach_id,created_by) VALUES ($1,$2,$3,$4,$5,$6)", [f.institution, squad, sport, `Squad ${tag}`, coach, officer]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.206.72" });

    await signIn(page, "admin");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(at("admin"));
    const office = page.getByRole("region", { name: "Sports office" });
    await office.getByText(/^External opponents/).click();
    const card = office.getByRole("article", { name: `External opponent Visitors ${tag}` });
    await card.getByLabel("College name").fill(`Fictional Institute ${tag}`);
    await card.getByLabel("Contact’s role at that college").fill("coach@example.invalid");
    await card.getByLabel("How the college confirmed this team").selectOption({ label: "Letter on the college’s letterhead" });
    await card.getByRole("button", { name: "Record verification" }).click();
    await expect(card.getByRole("alert")).toContainText("not a personal email or phone number");
    await card.getByLabel("Contact’s role at that college").fill("Physical Education Director");
    await card.getByRole("button", { name: "Record verification" }).click();
    await expect(card).toContainText(`Verified: Fictional Institute ${tag} · Physical Education Director · Letter on the college’s letterhead · by Mira Bose`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await signIn(page, "faculty");
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height });
      await page.goto(at("faculty"));
      const planner = page.getByRole("region", { name: "Training plan assistant" });
      await planner.getByLabel("Team to plan").selectOption({ label: `Squad ${tag}` });
      await planner.getByLabel("Training venue").selectOption({ label: `Court ${tag}` });
      await planner.getByLabel("First day").fill(day(20));
      await planner.getByLabel("Sessions wanted").fill("2");
      await planner.getByRole("button", { name: "Draft training plan" }).click();
      await expect(page.getByRole("region", { name: "Training plan assistant" }).getByText(/^Draft session:/)).toHaveCount(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Training plan assistant" }).screenshot({ path: info.outputPath(`sports-training-plan-${width}.png`) });
    }
    expect((await db.query("SELECT count(*)::int AS n FROM team_training WHERE institution_id=$1 AND team_id=$2", [f.institution, squad])).rows[0].n).toBe(0);
  } finally {
    await db.query("DELETE FROM sport_team WHERE institution_id=$1 AND id IN ($2,$3)", [f.institution, visitor, squad]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, ground]);
    await db.end();
  }
});
