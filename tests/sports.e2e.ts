// covers: SP-003, SP-004, SP-005, SP-007, SP-010, SP-011, SP-017
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Sign out" }).isVisible()) await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
// Yesterday 22:00 in Kolkata: in the past, so the official can record, and outside class hours.
const lastNight = `${new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() - 86400000))}T22:00`;

// covers: SP-003, SP-004, SP-005, SP-007, SP-010, SP-011, SP-017
test("the office sets up a league, a coach selects a student, the official records the result, and the student sees the standings", async ({ page }, testInfo) => {
  const tag = randomUUID().slice(0, 6);
  const sport = `Kabaddi ${tag}`, venue = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [f.institution, venue, `Arena ${tag}`]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.204.17" });
    await signIn(page, "admin");
    await page.goto(at("admin", "/sports"));
    const office = page.getByRole("region", { name: "Sports office" });
    await office.getByText("New tournament").click();
    await office.getByLabel("Tournament name").fill(`League ${tag}`);
    await office.getByLabel("Sport", { exact: true }).fill(sport);
    await office.getByLabel("Starts").first().fill("2026-11-01");
    await office.getByLabel("Ends").fill("2027-01-31");
    await office.getByRole("button", { name: "Create tournament" }).click();
    await expect(office.getByRole("status").first()).toHaveText("Tournament created.");
    for (const name of [`ECE ${tag}`, `ECE B ${tag}`]) {
      await page.goto(at("admin", "/sports"));
      await office.getByText("New team or external opponent").click();
      await office.getByLabel("Team name").fill(name);
      await office.getByLabel("Team sport").fill(sport);
      await office.getByLabel("Department (department teams only)").selectOption({ label: "Electronics and Communication Engineering" });
      await office.getByRole("button", { name: "Create team" }).click();
      await expect(page.getByRole("article", { name: name })).toBeVisible();
    }
    for (const name of [`ECE ${tag}`, `ECE B ${tag}`]) {
      await page.goto(at("admin", "/sports"));
      await office.getByText("Enter a team in a tournament").click();
      await office.locator("select[name=tournament]").first().selectOption({ label: `League ${tag}` });
      await office.locator("select[name=team]").selectOption({ label: `${name} · ${sport}` });
      await office.getByRole("button", { name: "Enter team" }).click();
      await expect(office.getByRole("status").first()).toHaveText("Team entered.");
    }
    const ece = page.getByRole("article", { name: `ECE ${tag}`, exact: true });
    await ece.getByLabel("Coach").selectOption({ label: "Riya Rao" });
    await ece.getByRole("button", { name: "Assign coach" }).click();
    await expect(ece).toContainText("Coach: Riya Rao");

    await signIn(page, "faculty");
    await page.goto(at("faculty", "/sports"));
    await page.getByRole("article", { name: `ECE ${tag}`, exact: true }).getByRole("button", { name: "Open trials" }).click();
    await expect(page.getByRole("article", { name: `ECE ${tag}`, exact: true })).toContainText("Trials open");

    await signIn(page, "student");
    await page.goto(at("student", "/sports"));
    await page.getByRole("article", { name: `ECE ${tag}`, exact: true }).getByRole("button", { name: "Request a trial" }).click();
    await expect(page.getByRole("article", { name: `ECE ${tag}`, exact: true })).toContainText("Trial requested");

    await signIn(page, "faculty");
    await page.goto(at("faculty", "/sports"));
    const team = page.getByRole("article", { name: `ECE ${tag}`, exact: true });
    await team.getByText("Decide trial: Asha Sen").click();
    await team.getByLabel("Reason").fill("Quick raider");
    await team.getByRole("button", { name: "Record decision" }).click();
    await expect(team).toContainText("Squad: Asha Sen");

    await signIn(page, "admin");
    await page.goto(at("admin", "/sports"));
    await office.getByText("Schedule a fixture").click();
    await office.locator("select[name=tournament]").last().selectOption({ label: `League ${tag}` });
    await office.getByLabel("Home team").selectOption({ label: `ECE ${tag}` });
    await office.getByLabel("Away team").selectOption({ label: `ECE B ${tag}` });
    await office.locator("select[name=venue]").selectOption({ label: `Arena ${tag}` });
    await office.getByLabel("Official").selectOption({ label: "Riya Rao" });
    await office.locator("input[name=start]").fill(lastNight);
    await office.getByRole("button", { name: "Schedule fixture" }).click();
    await expect(page.getByRole("article", { name: `ECE ${tag} v ECE B ${tag}` })).toContainText("Scheduled");

    await signIn(page, "faculty");
    await page.goto(at("faculty", "/sports"));
    const match = page.getByRole("article", { name: `ECE ${tag} v ECE B ${tag}` });
    await match.getByText("Record result").first().click();
    await match.getByLabel(`ECE ${tag} score`).fill("31");
    await match.getByLabel(`ECE B ${tag} score`).fill("27");
    await match.getByRole("button", { name: "Record result" }).click();
    await expect(match.locator(".tag")).toHaveText("31–27");
    await match.getByLabel("Asha Sen").check();
    await match.getByRole("button", { name: "Verify players" }).click();
    await expect(match).toContainText("Played: Asha Sen");

    await signIn(page, "student");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(at("student", "/sports"));
    await expect(page.getByRole("article", { name: `ECE ${tag}`, exact: true })).toContainText("Selected · Quick raider");
    const standings = page.getByRole("table", { name: `Standings for League ${tag}` });
    await expect(standings.getByRole("row", { name: new RegExp(`^ECE ${tag} 1 1 0 0 31 27 3$`) })).toBeVisible();
    const achievements = page.getByRole("region", { name: "My verified sporting achievements" });
    const achievement = achievements.getByRole("listitem").filter({ hasText: `ECE ${tag} v ECE B ${tag}` });
    await achievement.getByRole("button", { name: "Add to my portfolio" }).click();
    await expect(achievement.getByRole("button", { name: "Remove from my portfolio" })).toBeVisible();
    await page.reload();
    await achievement.getByRole("button", { name: "Remove from my portfolio" }).click();
    await expect(achievement.getByRole("button", { name: "Add to my portfolio" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({ path: testInfo.outputPath("sports-student-390.png"), fullPage: true });
  } finally {
    const teams = (await db.query("SELECT id FROM sport_team WHERE institution_id=$1 AND sport=$2", [f.institution, sport])).rows.map(r => r.id);
    const fixtures = (await db.query("SELECT id FROM sport_fixture WHERE institution_id=$1 AND home_team_id=ANY($2)", [f.institution, teams])).rows.map(r => r.id);
    await db.query("DELETE FROM portfolio_item WHERE institution_id=$1 AND source='participation' AND source_id=ANY($2)", [f.institution, fixtures]);
    await db.query("DELETE FROM fixture_participant WHERE institution_id=$1 AND fixture_id=ANY($2)", [f.institution, fixtures]);
    await db.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND home_team_id=ANY($2)", [f.institution, teams]);
    for (const table of ["team_player", "tournament_entry"]) await db.query(`DELETE FROM ${table} WHERE institution_id=$1 AND team_id=ANY($2)`, [f.institution, teams]);
    await db.query("DELETE FROM sport_team WHERE institution_id=$1 AND id=ANY($2)", [f.institution, teams]);
    await db.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND sport=$2", [f.institution, sport]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, venue]);
    await db.end();
  }
});

// covers: SP-001, SP-002, SP-015, SP-018
test("sports discovery applies course rules and shows the approved calendar; players control profile sharing", async ({ page }, testInfo) => {
  const tag = randomUUID().slice(0, 6);
  const owner = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  const i = f.institution, first = randomUUID(), second = randomUUID(), season = randomUUID(), date = randomUUID();
  const sporting = `Hockey ${tag}`;
  const account = (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")])).rows[0].id;
  const officer = (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id;
  try {
    await owner.query(`INSERT INTO sport_team (institution_id,id,name,sport,department_id,trials_open,created_by)
      VALUES ($1,$2,$3,$4,$5,true,$8),($1,$6,$7,$4,$9,true,$8)`,
    [i, first, `Campus side ${tag}`, sporting, f.department, second, `Other division ${tag}`, officer, f.otherDepartment]);
    await owner.query(`INSERT INTO sport_tournament (institution_id,id,name,sport,level,starts_on,ends_on,created_by)
      VALUES ($1,$2,$3,$4,'intramural','2026-12-01','2026-12-31',$5)`, [i, season, `Winter season ${tag}`, sporting, officer]);
    await owner.query(`INSERT INTO sport_calendar_date (institution_id,id,tournament_id,title,day,published_by)
      VALUES ($1,$2,$3,$4,'2026-12-08',$5)`, [i, date, season, `Season briefing ${tag}`, officer]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.204.19" });
    await signIn(page, "student");
    await page.goto(at("student", "/sports"));
    const filter = page.getByRole("form", { name: "Find a sports team" });
    await filter.getByLabel("Filter by sport").selectOption(sporting);
    await filter.getByLabel("Trials I can request now").check();
    await filter.getByRole("button", { name: "Apply filters" }).click();
    await expect(page.getByRole("article", { name: `Campus side ${tag}` })).toContainText("Your current courses meet this rule.");
    await expect(page.getByRole("article", { name: `Other division ${tag}` })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Season calendar" })).toContainText(`Season briefing ${tag}`);

    const profile = page.getByRole("region", { name: "Sporting profiles" });
    await profile.getByText("Edit my sporting profile").click();
    await profile.getByLabel("My sport").fill(sporting);
    await profile.getByLabel("Position or event").fill("Goalkeeper");
    await profile.getByLabel("Share my name, sport and position within my college").check();
    await profile.getByRole("button", { name: "Save sporting profile" }).click();
    await expect(profile.getByText(`${sporting} · Goalkeeper`)).toBeVisible();
    await page.reload();
    await expect(profile.getByText(`${sporting} · Goalkeeper`)).toBeVisible();
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: testInfo.outputPath(`sports-discovery-${width}.png`), fullPage: true });
    }
    await profile.getByText("Edit my sporting profile").click();
    await profile.getByLabel("Share my name, sport and position within my college").uncheck();
    await profile.getByRole("button", { name: "Save sporting profile" }).click();
    await expect(profile.getByText(`${sporting} · Goalkeeper`)).toHaveCount(0);
  } finally {
    await owner.query("DELETE FROM sport_player_profile WHERE institution_id=$1 AND student_id=$2", [i, account]);
    await owner.query("DELETE FROM sport_calendar_date WHERE institution_id=$1 AND id=$2", [i, date]);
    await owner.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=$2", [i, season]);
    await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id IN ($2,$3)", [i, first, second]);
    await owner.end();
  }
});

// covers: SP-008, SP-009, SP-012, SP-024
test("sports office publishes a bracket and awards a winner from the assigned official's confirmed score", async ({ page }, testInfo) => {
  const tag = randomUUID().slice(0, 6), owner = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  const i = f.institution, cup = randomUUID(), home = randomUUID(), away = randomUUID(), venue = randomUUID();
  const officer = (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id;
  const title = `Bracket Cup ${tag}`, homeName = `Alpha ${tag}`, awayName = `Beta ${tag}`, ground = `Pitch ${tag}`;
  try {
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [i,venue,ground]);
    await owner.query("INSERT INTO sport_venue (institution_id,resource_id,venue_type) VALUES ($1,$2,'field')", [i,venue]);
    await owner.query(`INSERT INTO sport_team (institution_id,id,name,sport,created_by) VALUES ($1,$2,$3,'Hockey',$6),($1,$4,$5,'Hockey',$6)`,
      [i,home,homeName,away,awayName,officer]);
    await owner.query(`INSERT INTO sport_tournament (institution_id,id,name,sport,level,starts_on,ends_on,created_by,format)
      VALUES ($1,$2,$3,'Hockey','intramural',current_date-5,current_date+10,$4,'knockout')`, [i,cup,title,officer]);
    await owner.query("INSERT INTO tournament_entry (institution_id,tournament_id,team_id) VALUES ($1,$2,$3),($1,$2,$4)", [i,cup,home,away]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.204.21" });
    await signIn(page,"admin");
    await page.goto(at("admin","/sports"));
    const bracket = page.getByRole("region", { name:"Knockout brackets" });
    await bracket.getByRole("button",{name:"Publish bracket"}).click();
    await expect(bracket.getByRole("heading",{name:"Final"})).toBeVisible();
    await bracket.getByText("Schedule this match").click();
    await bracket.getByLabel("Knockout venue").selectOption({label:ground});
    await bracket.getByLabel("Match official").selectOption({label:"Riya Rao"});
    await bracket.getByLabel("Match starts").fill(lastNight);
    await bracket.getByRole("button",{name:"Schedule knockout match"}).click();
    await expect(page.getByRole("article",{name:`${homeName} v ${awayName}`})).toContainText("Scheduled");
    await signIn(page,"faculty");
    await page.goto(at("faculty","/sports"));
    const match = page.getByRole("article",{name:`${homeName} v ${awayName}`});
    await match.getByText("Record result").first().click();
    await match.getByLabel(`${homeName} score`).fill("3");
    await match.getByLabel(`${awayName} score`).fill("3");
    await match.getByRole("button",{name:"Record result"}).click();
    await expect(match.getByRole("alert")).toContainText("Knockout scores need a winner");
    await expect(match.locator(".tag")).toHaveText("Scheduled");
    await expect(bracket.getByText(/^Winner:/)).toHaveCount(0);
    expect((await owner.query("SELECT state,home_score,away_score FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2", [i,cup])).rows[0])
      .toEqual({state:"scheduled",home_score:null,away_score:null});
    await match.getByLabel(`${homeName} score`).fill("3");
    await match.getByLabel(`${awayName} score`).fill("1");
    await match.getByRole("button",{name:"Record result"}).click();
    await expect(bracket.getByText(`Winner: ${homeName}`)).toBeVisible();
    const availability = page.getByRole("form",{name:"Check a sports venue"});
    await availability.getByLabel("Venue to check").selectOption({label:ground});
    await availability.getByLabel("Day to check").fill(lastNight.slice(0,10));
    await availability.getByRole("button",{name:"Find free times"}).click();
    await expect(page.getByText("Fictional campus · Playing field")).toBeVisible();
    await expect(page.getByText("Free times are not reservations.")).toBeVisible();
    for (const width of [390,1366]) {
      await page.setViewportSize({width,height:width===390 ? 844 : 768});
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({path:testInfo.outputPath(`sports-bracket-${width}.png`), fullPage:true});
    }
  } finally {
    await owner.query("DELETE FROM sport_bracket_match WHERE institution_id=$1 AND tournament_id=$2", [i,cup]);
    await owner.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2", [i,cup]);
    await owner.query("DELETE FROM tournament_entry WHERE institution_id=$1 AND tournament_id=$2", [i,cup]);
    await owner.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=$2", [i,cup]);
    await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id IN ($2,$3)", [i,home,away]);
    await owner.query("DELETE FROM sport_venue WHERE institution_id=$1 AND resource_id=$2", [i,venue]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i,venue]);
    await owner.end();
  }
});
