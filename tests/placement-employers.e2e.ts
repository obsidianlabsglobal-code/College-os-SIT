// Exercises employer records on the Careers page (registry row for the placement office): the office adds an employer,
// links a placement drive to it and sees its contact; the principal sees the employer and its outcomes without contacts.
// Not run on the build computer: Chromium is blocked there.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function open(page: Page, alias: "principal" | "admin") {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await page.goto(`/careers?institution=${f.institution}&role=${alias}`);
  return page.getByRole("region", { name: "Placement employers" });
}

test("the office keeps an employer record for a placement drive; the principal sees outcomes but not contacts", async ({ browser, baseURL }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw Error("Local fixtures required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const tag = randomUUID().slice(0, 8), listing = randomUUID(), name = `Fictional Semiconductors ${tag}`, drive = `Fictional campus drive ${tag}`;
  const [a, b, c] = randomBytes(3);
  const page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, reducedMotion: "reduce" });
  const admin = (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id;
  await owner.query(`INSERT INTO opportunity_listing (institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by)
    VALUES ($1,$2,'placement',$3,'Fictional sponsor','Final-year students','https://example.org/fictional',current_date+20,$4)`, [f.institution, listing, drive, admin]);
  try {
    let panel = await open(page, "admin");
    await panel.getByText("Add an employer", { exact: true }).click();
    await panel.locator("input[name=name]").fill(name);
    await panel.locator("input[name=sector]").first().fill("Chip design");
    await panel.locator("input[name=contactName]").first().fill("Fictional Recruiter");
    await panel.locator("input[name=contactEmail]").first().fill("talent@semis.example.invalid");
    await panel.getByRole("button", { name: "Add employer", exact: true }).click();
    await expect(panel.getByText("Employer recorded.")).toBeVisible();
    await page.reload();
    await panel.getByText("Link a placement drive to an employer", { exact: true }).click();
    const link = panel.locator("details").filter({ hasText: "Link a placement drive to an employer" });
    await link.locator("select[name=listing]").selectOption(listing);
    await link.locator("select[name=employer]").selectOption({ label: name });
    await link.getByRole("button", { name: "Link drive", exact: true }).click();
    await expect(link.getByText("Drive linked to the employer.")).toBeVisible();
    await page.reload();
    await expect(panel.getByText("talent@semis.example.invalid").filter({ visible: true }).first()).toBeVisible();
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await panel.screenshot({ path: info.outputPath(`employers-office-${width}.png`) });
    }

    panel = await open(page, "principal");
    await expect(panel.getByText(name).filter({ visible: true }).first()).toBeVisible();
    await expect(panel.getByText("talent@semis.example.invalid")).toHaveCount(0);
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  } finally {
    await owner.query("DELETE FROM placement_drive_employer WHERE institution_id=$1 AND listing_id=$2", [f.institution, listing]);
    await owner.query("DELETE FROM placement_employer WHERE institution_id=$1 AND name=$2", [f.institution, name]);
    await owner.query("DELETE FROM opportunity_listing WHERE institution_id=$1 AND id=$2", [f.institution, listing]);
    await owner.end();
    await page.close();
  }
});
