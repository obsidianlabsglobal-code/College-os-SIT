// covers: AGST-015
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a student moves a portfolio entry up and the saved order stays after reload, on a phone and a laptop", async ({ page }, info) => {
  const pool = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const ids = [randomUUID(), randomUUID()], tag = randomUUID().slice(0, 6);
  try {
    const { rows: [student] } = await pool.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
    const { rows: [admin] } = await pool.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")]);
    for (const [index, kind] of ["bonafide", "attendance"].entries()) {
      await pool.query(`INSERT INTO certificate (institution_id,id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code)
        VALUES ($1,$2,$3,$4,'Fictional certificate','[]','issued',$5,$5,now(),$6)`, [f.institution, ids[index], student.id, kind, admin.id, `PE-${tag}-${index}`]);
      await pool.query("INSERT INTO portfolio_item (institution_id,student_id,source,source_id,added_at) VALUES ($1,$2,'certificate',$3,now()+$4*interval '1 second')",
        [f.institution, student.id, ids[index], index]);
    }
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.79" });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
    const order = async () => (await page.getByRole("region", { name: "Portfolio", exact: true }).getByRole("listitem").filter({ hasText: /^Certificate: (bonafide|attendance)/ })
      .locator("strong").allTextContents());
    for (const [width, height, first] of [[390, 844, "Certificate: attendance"], [1366, 768, "Certificate: bonafide"]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/profile?institution=${f.institution}&role=student`);
      const portfolio = page.getByRole("region", { name: "Portfolio", exact: true });
      const second = portfolio.getByRole("listitem").filter({ hasText: /^Certificate: / }).nth(1);
      await second.getByRole("button", { name: "Move up" }).click();
      await expect(portfolio.getByRole("listitem").filter({ hasText: /^Certificate: / }).first().locator("strong")).toHaveText(first);
      await page.reload();
      expect((await order())[0]).toBe(first);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await portfolio.screenshot({ path: info.outputPath(`portfolio-order-${width}.png`) });
    }
  } finally {
    await pool.query("DELETE FROM portfolio_item WHERE institution_id=$1 AND source_id=ANY($2)", [f.institution, ids]);
    await pool.query("DELETE FROM certificate WHERE institution_id=$1 AND id=ANY($2)", [f.institution, ids]);
    await pool.end();
  }
});
