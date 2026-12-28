// covers: DH-021
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

// DH-021 journey: the HOD sees who is away for a match on a day and flags a concern on the fixture.
async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

test("the HOD checks the away list for a match day and flags a concern on the fixture", async ({ page },info) => {
  const tag = randomUUID().slice(0, 6), venue = randomUUID(), tournament = randomUUID(), home = randomUUID(), away = randomUUID(), fixture = randomUUID();
  const session=randomUUID(),classRoom=randomUUID();
  const day = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 12 * 86400000));
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
    const [admin, coach, asha] = [await id("admin"), await id("faculty"), await id("student")];
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [f.institution, venue, `Turf ${tag}`]);
    await db.query(`INSERT INTO sport_tournament (institution_id,id,name,sport,level,starts_on,ends_on,created_by)
      VALUES ($1,$2,$3,$4,'intercollege',$5::date-30,$5::date+30,$6)`, [f.institution, tournament, `Cup ${tag}`, `Hockey ${tag}`, day, admin]);
    await db.query(`INSERT INTO sport_team (institution_id,id,sport,name,department_id,external,coach_id,created_by) VALUES
      ($1,$2,$4,$5,$6,false,$7,$8),($1,$3,$4,$9,NULL,true,NULL,$8)`, [f.institution, home, away, `Hockey ${tag}`, `ECE ${tag}`, f.department, coach, admin, `Rival ${tag}`]);
    await db.query(`INSERT INTO team_player (institution_id,team_id,student_id,state,reason,decided_by,decided_at) VALUES ($1,$2,$3,'selected','Fictional',$4,now())`,
      [f.institution, home, asha, coach]);
    await db.query(`INSERT INTO sport_fixture (institution_id,id,tournament_id,home_team_id,away_team_id,venue_id,official_id,slot,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,tstzrange(($8::date + time '10:00') AT TIME ZONE 'Asia/Kolkata',($8::date + time '12:00') AT TIME ZONE 'Asia/Kolkata'),$7)`,
    [f.institution, fixture, tournament, home, away, venue, admin, day]);
    await db.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,'Fictional teaching room','room','Fictional')",[f.institution,classRoom]);
    await db.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at)
      SELECT $1,$2,$2,$3,o.section_id,$4,$5,tstzrange(($6::date+time '11:00') AT TIME ZONE 'Asia/Kolkata',($6::date+time '12:00') AT TIME ZONE 'Asia/Kolkata'),'published',$4,now()
      FROM offering o WHERE o.institution_id=$1 AND o.id=$3`,[f.institution,session,f.offering,coach,classRoom,day]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.204.32" });

    await signIn(page, "hod");
    await page.goto(`/sports/department?institution=${f.institution}&role=hod`);
    await page.getByRole("textbox", { name: "Day", exact: true }).fill(day);
    await page.getByRole("button", { name: "Show this day" }).click();
    await expect(page.getByRole("region", { name: "Students away for sports" })).toContainText(`Asha Sen`);
    await expect(page.getByRole("region", { name: "Students away for sports" })).toContainText(`ECE ${tag} v Rival ${tag}`);

    const item = page.getByRole("article", { name: `ECE ${tag} v Rival ${tag}` });
    await item.getByLabel("Review").selectOption({ label: "Flag a concern" });
    await item.getByLabel("Reason (needed for a concern)").fill("Clashes with the lab internal.");
    await item.getByRole("button", { name: "Save review" }).click();
    await expect(page.getByRole("status").first()).toContainText("Concern recorded.");
    await expect(page.getByRole("article", { name: `ECE ${tag} v Rival ${tag}` })).toContainText("Concern flagged by Dev Iyer");
    await expect(page).toHaveURL(new RegExp(`day=${day}`));
    await signIn(page,"faculty");await page.goto(`/sports/department?institution=${f.institution}&role=faculty&day=${day}`);
    const teaching=page.getByRole("region",{name:"Students away for sports"});
    await expect(teaching).toContainText("Asha Sen");await expect(teaching).toContainText("Introduction to Programming");
    await expect(page.getByRole("button",{name:"Save review"})).toHaveCount(0);
    await page.getByRole("button",{name:"Show this day"}).focus();
    await Promise.all([page.waitForNavigation({waitUntil:"domcontentloaded"}),page.keyboard.press("Enter")]);
    await expect(teaching).toContainText("Asha Sen");await expect(teaching).toContainText("Introduction to Programming");
    for(const [width,height] of [[390,844],[1366,768]]){
      await page.setViewportSize({width,height});
      const table=teaching.getByRole("table",{name:"Students away for sports",exact:true});
      const cards=teaching.getByRole("list",{name:"Students away cards",exact:true});
      if(width===390){await expect(cards).toBeVisible();await expect(table).toBeHidden();await expect(cards).toContainText("Asha Sen");}
      else{await expect(table).toBeVisible();await expect(cards).toBeHidden();await expect(table).toContainText("Asha Sen");}
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await teaching.screenshot({path:info.outputPath(`teaching-away-${width}.png`)});
    }
  } finally {
    await db.query("DELETE FROM class_session WHERE institution_id=$1 AND id=$2",[f.institution,session]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2",[f.institution,classRoom]);
    await db.query("DELETE FROM sport_department_review WHERE institution_id=$1 AND fixture_id=$2", [f.institution, fixture]);
    await db.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND id=$2", [f.institution, fixture]);
    await db.query("DELETE FROM team_player WHERE institution_id=$1 AND team_id=$2", [f.institution, home]);
    await db.query("DELETE FROM sport_team WHERE institution_id=$1 AND id IN ($2,$3)", [f.institution, home, away]);
    await db.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=$2", [f.institution, tournament]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [f.institution, venue]);
    await db.end();
  }
});
