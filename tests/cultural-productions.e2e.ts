// covers: SL-003
import "../scripts/environment";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, alias: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const at = (role: string) => `/clubverse/productions?institution=${f.institution}&role=${role}`;
const local = (hours: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: "Asia/Kolkata" })
  .format(new Date(Date.now() + hours * 3600000)).replace(" ", "T");
async function bothSizes(page: Page, info: TestInfo, name: string) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("SL-003: a cultural club records a production; a student finds its rehearsals, asks for a part and the club accepts", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6);
  const club = randomUUID(), title = `Monsoon play ${tag}`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const lead = (await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("outsider")])).rows[0].id;
  try {
    await db.query(`INSERT INTO club_proposal(institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
      VALUES($1,$2,$3,'creative',$4,'Fictional theatre.','Be on time.','open','campus','approved')`, [f.institution, club, lead, `Theatre circle ${tag}`]);
    await db.query("INSERT INTO club(institution_id,id) VALUES($1,$2)", [f.institution, club]);
    await db.query("INSERT INTO club_member(institution_id,club_id,account_id,state) VALUES($1,$2,$3,'active')", [f.institution, club, lead]);
    await db.query("INSERT INTO club_grant(institution_id,club_id,account_id,kind) VALUES($1,$2,$3,'lead')", [f.institution, club, lead]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.204.33" });

    // The club lead records the production, a rehearsal and a part.
    await page.setViewportSize({ width: 1366, height: 768 });
    await signIn(page, "outsider");
    await page.goto(`/clubverse?institution=${f.institution}&role=student`);
    await page.getByRole("navigation", { name: "Community operations" }).getByRole("link", { name: "Cultural productions" }).click();
    const record = page.getByRole("region", { name: "Record a production" });
    await record.getByText("New production").click();
    await record.getByRole("combobox", { name: "Club" }).selectOption({ label: `Theatre circle ${tag}` });
    await record.getByLabel("Title").fill(title);
    await record.getByLabel("What it is about").fill("A fictional play about the first rain.");
    await record.getByLabel("Venue").fill("Open-air theatre");
    await record.getByLabel("Performance starts").fill(local(24 * 14));
    await record.getByRole("button", { name: "Record production" }).click();
    await expect(record.getByRole("status").first()).toHaveText("Production recorded. Students can now find it.");
    await page.reload();
    const manage = page.getByRole("region", { name: `Manage ${title}` });
    await manage.getByText("Add a rehearsal").click();
    await manage.getByLabel("Rehearsal starts").fill(local(48));
    await manage.getByLabel("Rehearsal ends").fill(local(50));
    await manage.getByLabel("Where").fill("Rehearsal hall B");
    await manage.getByRole("button", { name: "Add rehearsal" }).click();
    await expect(manage.getByRole("status").first()).toHaveText("Rehearsal added.");
    await manage.getByText("Add a part").click();
    await manage.getByRole("combobox", { name: "Cast or crew" }).selectOption("crew");
    await manage.getByLabel("Part name").fill("Lighting");
    await manage.getByLabel("Places").fill("2");
    await manage.getByRole("button", { name: "Add part" }).click();
    await expect(manage.getByRole("status").nth(1)).toHaveText("Part added.");

    // A student finds it with its rehearsal and asks for the part.
    await signIn(page, "student");
    await page.goto(at("student"));
    const show = page.getByRole("article", { name: title });
    await expect(show.getByRole("table", { name: `Rehearsals for ${title}` })).toContainText("Rehearsal hall B");
    await expect(show.getByRole("table", { name: `Parts in ${title}` }).getByRole("row", { name: /Lighting/ })).toContainText("2 of 2");
    await show.getByText("Ask for a part").click();
    await show.getByRole("combobox", { name: "Part" }).selectOption({ label: "Lighting (Crew)" });
    await show.getByLabel("Anything the club should know (optional)").fill("I ran lights for the fictional fest.");
    await show.getByRole("button", { name: "Send request" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Request sent to the club." })).toBeVisible();  // shown by the page after the form leaves

    // The club accepts; the student sees the decision at phone and laptop sizes.
    await signIn(page, "outsider");
    await page.goto(at("student"));
    const decide = page.getByRole("region", { name: `Manage ${title}` });
    await expect(decide.getByRole("table", { name: `Requests for ${title}` })).toContainText("I ran lights for the fictional fest.");
    await decide.getByRole("combobox", { name: "Request" }).selectOption({ label: "Asha Sen · Lighting (2 places left)" });
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Decision recorded." })).toBeVisible();  // shown by the page after the form leaves
    await bothSizes(page, info, "productions-club");

    await signIn(page, "student");
    await page.goto(at("student"));
    await expect(page.getByRole("article", { name: title }).getByRole("table", { name: `Parts in ${title}` })).toContainText("Accepted");
    await page.setViewportSize({ width: 390, height: 844 });
    const card = page.getByRole("article", { name: title });
    await expect(card.getByRole("table", { name: `Parts in ${title}` })).toBeHidden();
    await expect(card.getByText("1 of 2 places left · Accepted")).toBeVisible();
    await expect(card.getByText("Rehearsal hall B").filter({ visible: true }).first()).toBeVisible();
    await bothSizes(page, info, "productions-student");
  } finally {
    const productions = (await db.query<{ id: string }>("SELECT id FROM cultural_production WHERE institution_id=$1 AND club_id=$2", [f.institution, club])).rows.map(r => r.id);
    const roles = (await db.query<{ id: string }>("SELECT id FROM cultural_role WHERE institution_id=$1 AND production_id=ANY($2)", [f.institution, productions])).rows.map(r => r.id);
    await db.query("DELETE FROM cultural_role_request WHERE institution_id=$1 AND role_id=ANY($2)", [f.institution, roles]);
    await db.query("DELETE FROM cultural_role WHERE institution_id=$1 AND id=ANY($2)", [f.institution, roles]);
    await db.query("DELETE FROM cultural_rehearsal WHERE institution_id=$1 AND production_id=ANY($2)", [f.institution, productions]);
    await db.query("DELETE FROM cultural_production WHERE institution_id=$1 AND id=ANY($2)", [f.institution, productions]);
    await db.query("DELETE FROM club_grant WHERE institution_id=$1 AND club_id=$2", [f.institution, club]);
    await db.query("DELETE FROM club_member WHERE institution_id=$1 AND club_id=$2", [f.institution, club]);
    await db.query("DELETE FROM club WHERE institution_id=$1 AND id=$2", [f.institution, club]);
    await db.query("DELETE FROM club_proposal WHERE institution_id=$1 AND id=$2", [f.institution, club]);
    await db.end();
  }
});
