// Exercises AD-019, AD-025 and AD-026 in a browser (not run on the build computer: Chromium cannot be downloaded there).
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Sign out", exact: true }).isVisible()) await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
async function fits(page: Page, shot: string, info: { outputPath: (name: string) => string }) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${shot}-${width}.png`), fullPage: true });
  }
}

test("the office lends a lab to a teacher, who records a fault there; the office reviews and applies a catalogue file", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const tag = randomUUID().slice(0, 6), lab = randomUUID(), scope = randomUUID();
  const labName = `Electronics lab ${tag}`, itemName = `Oscilloscope ${tag}`, source = `District reading room ${tag}`;
  try {
    await db.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room','Fictional block',30),($1,$4,$5,'equipment','Fictional store',NULL)`,
      [f.institution, lab, labName, scope, itemName]);
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "admin");
    await page.goto(at("admin", "/admin") + "&view=people");
    const lend = page.getByRole("region", { name: "Office duties lent to staff" });
    await lend.locator("select[name=duty]").selectOption("lab");
    await lend.locator("select[name=delegate]").selectOption({ label: "Rohan Roy" });
    await lend.locator("select[name=lab]").selectOption({ label: labName });
    await lend.locator("input[name=reason]").fill(`Lab cover ${tag}`);
    await lend.getByRole("button", { name: "Lend duty", exact: true }).click();
    await expect(lend.getByText(new RegExp(`Lab staff · ${labName} · Rohan Roy · until .* · active`))).toBeVisible();

    await page.goto(at("admin", "/facilities/desk"));
    const place = page.getByRole("region", { name: "Place equipment in a lab" });
    await place.locator("select[name=equipment]").selectOption({ label: itemName });
    await place.locator("select[name=lab]").selectOption({ label: labName });
    await place.getByRole("button", { name: "Place equipment", exact: true }).click();
    await expect(page.getByRole("region", { name: labName }).getByRole("article", { name: itemName })).toContainText("Available");

    const catalogue = page.getByRole("region", { name: "Import from another library’s catalogue" });
    await catalogue.locator("input[name=source]").fill(source);
    await catalogue.locator("textarea[name=text]").fill(`245a,100a,020a,copies\nCircuit Basics ${tag},A. Writer,,2\nCircuit Basics ${tag},A. Writer,,1`);
    await catalogue.getByRole("button", { name: "Load for review", exact: true }).click();
    const file = catalogue.getByRole("article", { name: `Catalogue ${source}` });
    await expect(file.getByRole("article", { name: `Line 3 · Circuit Basics ${tag}` })).toContainText("Repeats an earlier line");
    await fits(page, "desk-office-review", info);
    await file.getByRole("button", { name: "Apply reviewed file", exact: true }).click();
    await expect(catalogue.getByRole("article", { name: `Catalogue ${source}` })).toContainText("1 new, 0 added to held books, 1 skipped");

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "replacement");
    await page.goto(at("faculty", "/facilities"));
    await page.getByRole("link", { name: "Open your desk duties", exact: true }).click();
    const mine = page.getByRole("region", { name: labName });
    await mine.getByText("Record maintenance or a fault").click();
    await mine.locator("select[name=equipment]").selectOption({ label: itemName });
    await mine.locator("select[name=kind]").selectOption("fault");
    await mine.locator("input[name=note]").fill("Channel 2 shows no trace");
    await mine.locator("input[name=out_of_service]").check();
    await mine.getByRole("button", { name: "Record maintenance", exact: true }).click();
    await expect(mine.getByRole("article", { name: itemName }).filter({ hasText: "Out of service" }).first()).toBeVisible();
    await fits(page, "desk-lab-staff", info);
  } finally {
    await db.query("DELETE FROM lab_maintenance WHERE institution_id=$1 AND lab_id=$2", [f.institution, lab]);
    await db.query("DELETE FROM lab_equipment WHERE institution_id=$1 AND lab_id=$2", [f.institution, lab]);
    await db.query("DELETE FROM delegation WHERE institution_id=$1 AND reason LIKE $2", [f.institution, `% ${tag}`]);
    const imports = (await db.query("SELECT id FROM library_import WHERE institution_id=$1 AND source=$2", [f.institution, source])).rows.map(r => r.id);
    await db.query("DELETE FROM library_import_row WHERE institution_id=$1 AND import_id=ANY($2)", [f.institution, imports]);
    await db.query("DELETE FROM library_import WHERE institution_id=$1 AND id=ANY($2)", [f.institution, imports]);
    await db.query("DELETE FROM library_item WHERE institution_id=$1 AND title LIKE $2", [f.institution, `% ${tag}`]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [f.institution, [lab, scope]]);
    await db.end();
  }
});
