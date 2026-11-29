import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// DH-020 journey: the HOD coordinates a club linked to the department; the club lead reads it on the club page.
async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Sign out" }).isVisible()) await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
}
const at = (role: string, path: string) => `${path}${path.includes("?") ? "&" : "?"}institution=${f.institution}&role=${role}`;

test("the HOD names a coordinator, returns an event with a reason and sends a request the club lead sees", async ({ page }) => {
  const tag = randomUUID().slice(0, 6), club = randomUUID(), event = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
    const [lead, admin] = [await id("student"), await id("admin")];
    await db.query(`INSERT INTO club_proposal (institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
      VALUES ($1,$2,$3,'technical',$4,'Talks.','Monthly.','open','campus','approved')`, [f.institution, club, lead, `Signals Society ${tag}`]);
    await db.query("INSERT INTO club (institution_id,id) VALUES ($1,$2)", [f.institution, club]);
    await db.query("INSERT INTO club_member (institution_id,club_id,account_id,state) VALUES ($1,$2,$3,'active')", [f.institution, club, lead]);
    await db.query("INSERT INTO club_grant (institution_id,club_id,account_id,kind) VALUES ($1,$2,$3,'lead')", [f.institution, club, lead]);
    await db.query("INSERT INTO club_department (institution_id,club_id,department_id,linked_by) VALUES ($1,$2,$3,$4)", [f.institution, club, f.department, admin]);
    await db.query(`INSERT INTO club_event (institution_id,id,club_id,author_id,title,location,requirements,audience,starts_at,ends_at,capacity,state)
      VALUES ($1,$2,$3,$4,$5,'Seminar hall','None','eligible',now()+interval '3 days',now()+interval '3 days 2 hours',40,'pending_approval')`,
    [f.institution, event, club, lead, `Filter workshop ${tag}`]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.204.31" });

    await signIn(page, "hod");
    await page.goto(at("hod", "/department-clubs"));
    const panel = page.getByRole("region", { name: `Signals Society ${tag}` });
    await panel.getByText("Name a faculty coordinator").click();
    await panel.getByLabel("Faculty coordinator").selectOption({ label: "Riya Rao" });
    await panel.getByRole("button", { name: "Save coordinator" }).click();
    await expect(page.getByRole("status").first()).toHaveText("Faculty coordinator saved.");
    await expect(panel).toContainText("Faculty coordinator: Riya Rao");

    const item = panel.getByRole("article", { name: `Filter workshop ${tag}` });
    await item.getByLabel("Department position").selectOption({ label: "Return to the club" });
    await item.getByLabel("Reason (needed to return)").fill("Clashes with the internal assessment week.");
    await item.getByRole("button", { name: "Save department position" }).click();
    await expect(page.getByRole("status").first()).toContainText("Event returned");
    await expect(page.getByRole("article", { name: `Filter workshop ${tag}` })).toContainText("Returned by Dev Iyer");

    await page.getByRole("region", { name: `Signals Society ${tag}` }).getByLabel("Type").selectOption({ label: "Request" });
    await page.getByRole("region", { name: `Signals Society ${tag}` }).getByLabel("Message").fill("Share the speaker list with the department.");
    await page.getByRole("region", { name: `Signals Society ${tag}` }).getByRole("button", { name: "Send to club leads" }).click();
    await expect(page.getByRole("status").first()).toHaveText("Sent to the club leads.");

    await signIn(page, "student");
    await page.goto(at("student", `/clubverse/${club}`));
    await expect(page.getByText("Faculty coordinator: Riya Rao")).toBeVisible();
    await expect(page.getByRole("region", { name: "From the department" })).toContainText("Share the speaker list with the department.");
    await expect(page.locator("p", { hasText: "Returned by the department" })).toContainText("Clashes with the internal assessment week.");
  } finally {
    await db.query("DELETE FROM club_department_note WHERE institution_id=$1 AND club_id=$2", [f.institution, club]);
    await db.query("DELETE FROM club_event_endorsement WHERE institution_id=$1 AND event_id=$2", [f.institution, event]);
    await db.query("DELETE FROM club_event WHERE institution_id=$1 AND id=$2", [f.institution, event]);
    await db.query("DELETE FROM club_department WHERE institution_id=$1 AND club_id=$2", [f.institution, club]);
    await db.query("DELETE FROM club_grant WHERE institution_id=$1 AND club_id=$2", [f.institution, club]);
    await db.query("DELETE FROM club_member WHERE institution_id=$1 AND club_id=$2", [f.institution, club]);
    await db.query("DELETE FROM club WHERE institution_id=$1 AND id=$2", [f.institution, club]);
    await db.query("DELETE FROM club_proposal WHERE institution_id=$1 AND id=$2", [f.institution, club]);
    await db.end();
  }
});
