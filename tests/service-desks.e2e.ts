// covers: OP-012, OP-013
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
const at = (role: string, view = "all") => `/requests?institution=${f.institution}&role=${role}&view=${view}`;
async function fits(page: Page, name: string, info: { outputPath: (p: string) => string }, widths: number[][]) {
  for (const [width, height] of widths) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("the office routes examination requests to a staffed desk; only that desk's member can take them", async ({ page }, info) => {
  const text = `Revaluation of the physics paper ${randomUUID().slice(0, 8)}`;
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const { rows: [rohan] } = await db.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("replacement")]);
  await db.query(`INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'admin')
    ON CONFLICT (institution_id,account_id,role,department_id) DO UPDATE SET ended_at=NULL`, [f.institution, rohan.id]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.171" });
    await signIn(page, "admin");
    await page.goto(at("admin"));
    const desks = page.getByRole("region", { name: "Service desks" });
    await desks.getByText("Put someone on a desk").click();
    await desks.getByRole("combobox", { name: /^Desk\b/ }).last().selectOption({ label: "Examinations desk" });
    await desks.getByLabel("Office staff member").selectOption({ label: "Rohan Roy" });
    await desks.getByRole("button", { name: "Add to desk" }).click();
    await expect(desks.getByRole("group", { name: "Examinations desk" })).toContainText("Rohan Roy");
    await desks.getByText("Change who handles a kind of request").click();
    await desks.getByLabel("Kind of request").selectOption({ label: "Examinations" });
    await desks.getByRole("combobox", { name: /^Desk\b/ }).first().selectOption({ label: "Examinations desk" });
    await desks.getByRole("button", { name: "Save routing" }).click();
    await expect(desks.getByRole("table", { name: "Request routing" }).getByRole("row", { name: /^Examinations/ })).toContainText("Examinations desk");
    await fits(page, "service-desks-office", info, [[390, 844], [1366, 768], [1920, 1080]]);

    await signIn(page, "student");
    await page.goto(at("student"));
    await page.getByLabel("Kind of request").selectOption({ label: "Examinations" });
    await page.getByLabel("Purpose and delivery needs").fill(text);
    await page.getByRole("button", { name: "Submit request" }).click();
    const mine = page.getByRole("article").filter({ hasText: text });
    await expect(mine).toContainText("Examinations desk");
    await fits(page, "service-desks-student", info, [[390, 844], [1366, 768]]);

    await signIn(page, "admin");
    await page.goto(at("admin"));
    const queued = page.getByRole("article").filter({ hasText: text });
    await expect(queued).toContainText("Examinations desk");
    await expect(queued.getByRole("button", { name: "Start review" })).toHaveCount(0);
    await expect(queued.getByLabel("Owner").locator("option")).toHaveText(["Rohan Roy"]);

    await signIn(page, "replacement");
    await page.goto(at("admin", "desk"));
    const desk = page.getByRole("article").filter({ hasText: text });
    await expect(desk).toContainText("your desk");
    await desk.getByRole("button", { name: "Start review" }).click();
    await expect(desk.getByRole("button", { name: "Record outcome" })).toBeVisible();
    await fits(page, "service-desks-member", info, [[390, 844], [1366, 768], [1920, 1080]]);
  } finally {
    const ids = (await db.query("SELECT id FROM service_request WHERE institution_id=$1 AND description=$2", [f.institution, text])).rows.map(r => r.id);
    await db.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [f.institution, ids]);
    await db.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [f.institution, ids]);
    await db.query("DELETE FROM service_request WHERE institution_id=$1 AND id=ANY($2)", [f.institution, ids]);
    await db.query("DELETE FROM service_desk_member WHERE institution_id=$1", [f.institution]);
    await db.query("DELETE FROM service_request_route WHERE institution_id=$1", [f.institution]);
    await db.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='admin'", [f.institution, rohan.id]);
    await db.end();
  }
});
