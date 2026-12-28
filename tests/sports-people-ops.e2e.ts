// covers: SP-002, SP-014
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
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;

// covers: SP-002, SP-014
test("a player shares a team-only profile with a verified result, and the squad sees the college vehicle the office assigned", async ({ page }, testInfo) => {
  const tag = randomUUID().slice(0, 6), i = f.institution, owner = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  const id = { cup: randomUUID(), team: randomUUID(), rival: randomUUID(), venue: randomUUID(), played: randomUUID(), next: randomUUID(), trip: randomUUID(), bus: randomUUID() };
  const person = async (alias: string) => (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
  const [admin, coach, player, mate] = await Promise.all(["admin", "faculty", "student", "outsider"].map(person));
  const sport = `Netball ${tag}`, squad = `Netball squad ${tag}`, bus = `College coach ${tag}`;
  try {
    await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional')", [i, id.venue, `Court ${tag}`]);
    await owner.query("INSERT INTO transport_vehicle (institution_id,id,label,seat_capacity,permitted_capacity) VALUES ($1,$2,$3,30,30)", [i, id.bus, bus]);
    await owner.query(`INSERT INTO sport_team (institution_id,id,name,sport,created_by,coach_id,external) VALUES ($1,$2,$3,$4,$5,$6,false),($1,$7,$8,$4,$5,NULL,true)`,
      [i, id.team, squad, sport, admin, coach, id.rival, `Guests ${tag}`]);
    await owner.query("INSERT INTO team_player (institution_id,team_id,student_id,state,decided_by,decided_at) VALUES ($1,$2,$3,'selected',$5,now()),($1,$2,$4,'selected',$5,now())",
      [i, id.team, player, mate, coach]);
    await owner.query(`INSERT INTO sport_tournament (institution_id,id,name,sport,level,starts_on,ends_on,created_by)
      VALUES ($1,$2,$3,$4,'intercollege',current_date-10,current_date+10,$5)`, [i, id.cup, `Shield ${tag}`, sport, admin]);
    await owner.query(`INSERT INTO sport_fixture (institution_id,id,tournament_id,home_team_id,away_team_id,venue_id,official_id,slot,created_by,state,home_score,away_score)
      VALUES ($1,$2,$3,$4,$5,$6,$7,tstzrange(now()-interval '30 hours',now()-interval '29 hours'),$8,'completed',5,2),
             ($1,$9,$3,$4,$5,$6,$7,tstzrange(now()+interval '60 hours',now()+interval '61 hours'),$8,'scheduled',NULL,NULL)`,
    [i, id.played, id.cup, id.team, id.rival, id.venue, coach, admin, id.next]);
    await owner.query("INSERT INTO fixture_participant (institution_id,fixture_id,student_id,verified_by) VALUES ($1,$2,$3,$4)", [i, id.played, player, coach]);
    await owner.query(`INSERT INTO sport_travel_request (institution_id,id,team_id,fixture_id,requester_id,destination,seats,depart_at,return_at)
      VALUES ($1,$2,$3,$4,$5,$6,14,now()+interval '57 hours',now()+interval '64 hours')`, [i, id.trip, id.team, id.next, coach, `Away court ${tag}`]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.204.41" });
    await signIn(page, "student");
    await page.goto(at("student", "/sports"));
    const profile = page.getByRole("region", { name: "Sporting profiles" });
    await profile.getByText("Edit my sporting profile").click();
    await profile.getByLabel("My sport", { exact: true }).fill(sport);
    await profile.getByLabel("Position or event", { exact: true }).fill("Goal attack");
    await profile.getByLabel("Share my sporting profile").check();
    await profile.getByLabel("Who can see it").selectOption("team");
    await profile.getByLabel("Show my position or event").check();
    await profile.getByLabel(`${squad} v Guests ${tag}`, { exact: false }).check();
    await profile.getByRole("button", { name: "Save sporting profile" }).click();
    await expect(profile.getByText("Your profile is shared with your team-mates and coach.")).toBeVisible();
    await page.reload();
    await expect(profile.getByText(`${sport} · Goal attack`)).toBeVisible();
    await expect(profile.getByText(/Verified result: .* 5–2/)).toBeVisible();

    await signIn(page, "outsider");
    await page.goto(at("student", "/sports"));
    await expect(profile.getByText(`${sport} · Goal attack`)).toBeVisible();
    await expect(profile.getByText(/Verified result: .* 5–2/)).toBeVisible();

    await signIn(page, "replacement");
    await page.goto(at("faculty", "/sports"));
    await expect(profile.getByText(`${sport} · Goal attack`)).toHaveCount(0);

    await signIn(page, "admin");
    await page.goto(at("admin", "/sports"));
    const travel = page.getByRole("region", { name: "Competition travel" });
    const tripRow = travel.getByRole("listitem").filter({ hasText: `Away court ${tag}` });
    await tripRow.getByLabel("Reason").fill("Approved without a vehicle");
    await tripRow.getByRole("button", { name: "Record travel decision" }).click();
    await expect(tripRow.getByText("Choose a college vehicle for this trip.")).toBeVisible();
    await tripRow.getByLabel("College vehicle (needed to approve)").selectOption({ label: `${bus} · 30 seats` });
    await tripRow.getByLabel("Reason").fill("Approved with the college coach");
    await tripRow.getByRole("button", { name: "Record travel decision" }).click();
    await expect(tripRow).toContainText(`College vehicle: ${bus}`);

    await signIn(page, "student");
    await page.goto(at("student", "/sports"));
    const trips = page.getByRole("region", { name: "My team trips" });
    await expect(trips).toContainText(`Away court ${tag}`);
    await expect(trips).toContainText(`College vehicle: ${bus}`);
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await trips.screenshot({ path: testInfo.outputPath(`sports-team-trip-${width}.png`) });
      await profile.screenshot({ path: testInfo.outputPath(`sports-profile-${width}.png`) });
    }
  } finally {
    await owner.query("DELETE FROM sport_profile_result WHERE institution_id=$1 AND student_id=$2", [i, player]);
    await owner.query("DELETE FROM sport_player_profile WHERE institution_id=$1 AND student_id=$2", [i, player]);
    await owner.query("DELETE FROM sport_trip_vehicle WHERE institution_id=$1 AND vehicle_id=$2", [i, id.bus]);
    await owner.query("DELETE FROM sport_travel_request WHERE institution_id=$1 AND team_id=$2", [i, id.team]);
    await owner.query("DELETE FROM fixture_participant WHERE institution_id=$1 AND fixture_id=$2", [i, id.played]);
    await owner.query("DELETE FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2", [i, id.cup]);
    await owner.query("DELETE FROM sport_tournament WHERE institution_id=$1 AND id=$2", [i, id.cup]);
    await owner.query("DELETE FROM team_player WHERE institution_id=$1 AND team_id=$2", [i, id.team]);
    await owner.query("DELETE FROM sport_team WHERE institution_id=$1 AND id IN ($2,$3)", [i, id.team, id.rival]);
    await owner.query("DELETE FROM transport_vehicle WHERE institution_id=$1 AND id=$2", [i, id.bus]);
    await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, id.venue]);
    await owner.end();
  }
});
