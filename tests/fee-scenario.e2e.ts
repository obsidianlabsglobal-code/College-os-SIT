// covers: LE-018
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

test("the principal compares lowering a fee, moving its due date and waiving its late fee", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const code = `LE18E-${randomUUID().slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, "X")}`;
  try {
    const id = async (alias: string) => (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id as string;
    const [asha, neel, office, principal] = await Promise.all([id("student"), id("outsider"), id("admin"), id("principal")]);
    const today = (await db.query("SELECT to_char((now() AT TIME ZONE timezone)::date,'YYYY-MM-DD') AS d FROM institution WHERE id=$1", [f.institution])).rows[0].d as string;
    const shift = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
    // Two fictional ₹10,000 fees: Asha's was due 10 days ago, Neel's is due in 20 days. Neither has a matched payment.
    await db.query(`INSERT INTO fee_record (institution_id,student_id,code,label,amount_paise,due_on,state,recorded_by,decided_by,decided_at,decision_reason)
      VALUES ($1,$2,$4,'Fictional exam fee',1000000,$5,'approved',$6,$7,now(),'Fictional approval'),
             ($1,$3,$4,'Fictional exam fee',1000000,$8,'approved',$6,$7,now(),'Fictional approval')`,
    [f.institution, asha, neel, code, shift(-10), office, principal, shift(20)]);

    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.194" });
    await signIn(page, "principal");
    await page.goto(`/decisions?institution=${f.institution}&role=principal`);
    const section = page.getByRole("region", { name: "Fee change scenario" });
    await expect(section).toContainText("not reconciled with the college's own accounts");
    await expect(section).toContainText("Nothing is changed");
    const form = page.getByRole("form", { name: "Fee scenario" });
    await form.getByRole("combobox", { name: /^Fee\b/ }).selectOption({ label: `Fictional exam fee · ${code} · 2 students` });
    await form.getByLabel("New amount (₹)").fill("8000");
    await form.getByLabel("New due date").fill(shift(5));
    await form.getByLabel("Late fee per student (₹)").fill("500");
    await form.getByLabel("Waive the late fee for this fee").check();
    await form.getByLabel("Expected collection by").fill(shift(30));
    await form.getByRole("button", { name: "Compare" }).click();
    const results = page.getByRole("region", { name: "Fee scenario results" });
    await expect(results).toContainText("Students affected");
    await expect(results).toContainText("−₹4,000");
    await expect(results).toContainText("−₹500");
    await expect(results).toContainText("₹16,000");
    await expect(results).not.toContainText("Asha Sen");
    await expect(results).not.toContainText("Neel Das");
    const url = page.url();
    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.goto(url);
      await expect(page.getByRole("region", { name: "Fee scenario results" })).toContainText(code);
      if (width >= 1366) await expect(page.getByRole("table", { name: "Fee comparison" })).toContainText("Still owed");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.getByRole("region", { name: "Fee change scenario" }).screenshot({ path: info.outputPath(`fee-scenario-${width}.png`) });
    }
    // Choosing no change is refused with a plain message, and nothing was written.
    await page.goto(`/decisions?institution=${f.institution}&role=principal&fee_code=${code}`);
    await expect(page.getByRole("alert").filter({ hasText: "Choose a new amount, a new due date or waive the late fee." })).toBeVisible();
    const { rows } = await db.query("SELECT amount_paise::int AS a,to_char(due_on,'YYYY-MM-DD') AS d FROM fee_record WHERE code=$1 ORDER BY due_on", [code]);
    expect(rows).toEqual([{ a: 1000000, d: shift(-10) }, { a: 1000000, d: shift(20) }]);

    for (const person of ["admin", "student"]) {
      await signIn(page, person);
      expect((await page.goto(`/decisions?institution=${f.institution}&role=${person}&fee_code=${code}&fee_amount=8000`))?.status()).toBe(404);
    }
    // Bible p18: the HOD's scenarios page has no fee scenario.
    await signIn(page, "hod");
    expect((await page.goto(`/decisions?institution=${f.institution}&role=hod&fee_code=${code}&fee_amount=8000`))?.status()).toBe(200);
    await expect(page.getByRole("region", { name: "Fee change scenario" })).toHaveCount(0);
  } finally {
    await db.query("DELETE FROM fee_record WHERE code=$1", [code]);
    await db.end();
  }
});
