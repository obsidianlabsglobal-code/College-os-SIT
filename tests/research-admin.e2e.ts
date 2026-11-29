// Exercises the research administration overview on Development and research (registry row for research administration):
// the principal sees an overdue milestone on a project disclosed to the institution; the office sees grants only.
// Not run on the build computer: Chromium is blocked there.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function open(page: Page, alias: "principal" | "admin" | "hod") {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await page.goto(`/growth?institution=${f.institution}&role=${alias}`);
  return page.getByRole("region", { name: "Research administration" });
}

test("research administration shows overdue milestones to the principal and department head, and grants only to the office", async ({ browser, baseURL }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw Error("Local fixtures required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const tag = randomUUID().slice(0, 8), project = randomUUID(), title = `Fictional water sensing ${tag}`;
  const [a, b, c] = randomBytes(3);
  const page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, reducedMotion: "reduce" });
  const lead = (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")])).rows[0].id;
  await owner.query(`INSERT INTO research_project (institution_id,id,department_id,lead_id,title,summary,state,disclosure)
    VALUES ($1,$2,$3,$4,$5,'Fictional summary.','approved','institution')`, [f.institution, project, f.department, lead, title]);
  await owner.query(`INSERT INTO research_milestone (institution_id,project_id,title,due_on)
    VALUES ($1,$2,$3,(clock_timestamp() AT TIME ZONE (SELECT timezone FROM institution WHERE id=$1))::date-4)`, [f.institution, project, `Field calibration ${tag}`]);
  try {
    for (const alias of ["principal", "hod"] as const) {
      const panel = await open(page, alias);
      await expect(panel.getByText(title).filter({ visible: true }).first()).toBeVisible();
      await expect(panel.getByRole("list", { name: "Milestones past due" }).getByText(`Field calibration ${tag}`)).toBeVisible();
      for (const width of [390, 1366]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await panel.screenshot({ path: info.outputPath(`research-admin-${alias}-${width}.png`) });
      }
    }
    const office = await open(page, "admin");
    await expect(office.getByRole("heading", { name: "Grants", exact: true })).toBeVisible();
    await expect(office.getByText(title)).toHaveCount(0);
  } finally {
    await owner.query("DELETE FROM research_milestone WHERE institution_id=$1 AND project_id=$2", [f.institution, project]);
    await owner.query("DELETE FROM research_project WHERE institution_id=$1 AND id=$2", [f.institution, project]);
    await owner.end();
    await page.close();
  }
});
