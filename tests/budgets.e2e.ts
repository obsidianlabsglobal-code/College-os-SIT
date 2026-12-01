// covers: LE-006
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const date = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));
const year = () => { const [y, m] = date(0).split("-").map(Number); const start = m >= 4 ? y : y - 1; return `${start}-${String((start + 1) % 100).padStart(2, "0")}`; };

test("the office drafts a budget, the principal approves it, spending is recorded and a department head sees only their heads", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const title = "Test budget browser", fy = year();
  const { rows: [{ name: department }] } = await db.query("SELECT name FROM department WHERE id=$1", [f.department]);
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.14" });
    await signIn(page, "admin");
    await page.goto(`/budgets?institution=${f.institution}&role=admin`);
    const draft = page.getByRole("region", { name: "Draft a budget" });
    await draft.getByLabel("Financial year (April to March)").fill(fy);
    await draft.getByLabel("Budget title").fill(title);
    const first = draft.getByRole("group", { name: "Budget head 1" }), second = draft.getByRole("group", { name: "Budget head 2 (optional)" });
    await first.getByLabel("Head", { exact: true }).fill("Test laboratory consumables");
    await first.getByLabel("Department").selectOption({ label: department });
    await first.getByLabel("Amount in rupees").fill("100000");
    await second.getByLabel("Head", { exact: true }).fill("Test library books");
    await second.getByLabel("Amount in rupees").fill("50000");
    await draft.getByRole("button", { name: "Send to the principal" }).click();
    await expect(page.getByRole("article", { name: title })).toContainText("Awaiting the principal");

    await signIn(page, "principal");
    await page.goto(`/budgets?institution=${f.institution}&role=principal`);
    const decide = page.getByRole("article", { name: `Decide ${title}` });
    await expect(decide).toContainText("₹1,50,000.00");
    await decide.getByLabel("Decision").selectOption({ label: "Return for changes" });
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(decide.getByRole("alert")).toContainText("Give a reason for returning the budget.");
    await decide.getByLabel("Decision").selectOption({ label: "Approve" });
    await decide.getByRole("button", { name: "Record decision" }).click();
    await expect(page.getByRole("region", { name: `${title} · ${fy}` })).toContainText("Approved by Leela Varma");

    await signIn(page, "admin");
    await page.goto(`/budgets?institution=${f.institution}&role=admin`);
    const budget = page.getByRole("region", { name: `${title} · ${fy}` });
    await budget.getByText("Record spending under a head").click();
    await budget.getByRole("combobox", { name: /^Budget head\b/ }).last().selectOption({ label: `Test laboratory consumables · ${department}` });
    await budget.getByLabel("Amount in rupees").fill("2500.50");
    await budget.getByLabel("Date spent").fill(date(1));
    await budget.getByLabel("Voucher or invoice reference").fill("INV-TEST-1");
    await budget.getByLabel("What it was for").fill("Fictional lab glassware");
    await budget.getByRole("button", { name: "Record spending" }).click();
    await expect(budget.getByRole("alert")).toContainText("Spending cannot be dated in the future.");
    // The form clears its fields after each submission (React form actions), so the office enters them again.
    await budget.getByRole("combobox", { name: /^Budget head\b/ }).last().selectOption({ label: `Test laboratory consumables · ${department}` });
    await budget.getByLabel("Amount in rupees").fill("2500.50");
    await budget.getByLabel("Date spent").fill(date(0));
    await budget.getByLabel("Voucher or invoice reference").fill("INV-TEST-1");
    await budget.getByLabel("What it was for").fill("Fictional lab glassware");
    await budget.getByRole("button", { name: "Record spending" }).click();
    await expect(budget.getByText(/^INV-TEST-1 · /)).toBeAttached();

    await signIn(page, "hod");
    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/budgets?institution=${f.institution}&role=hod`);
      const mine = page.getByRole("region", { name: `${title} · ${fy}` });
      await expect(mine.getByLabel(`Totals for ${title}`)).toContainText("Spent₹2,500.50");
      if (width > 1000) await expect(mine.getByRole("table", { name: `Budget heads for ${title}` })).toContainText("Test laboratory consumables");
      else await expect(mine.getByRole("list", { name: `Heads of ${title}` })).toContainText("Remaining ₹97,499.50");
      await expect(mine.getByText("Test library books")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`budgets-${width}.png`), fullPage: true });
    }
    await page.getByRole("region", { name: `${title} · ${fy}` }).getByText("Where the figures for Test laboratory consumables come from").click();
    await expect(page.getByRole("region", { name: "Sources for Test laboratory consumables" })).toContainText("INV-TEST-1");
    await signIn(page, "faculty");
    expect((await page.goto(`/budgets?institution=${f.institution}&role=faculty`))?.status()).toBe(404);
  } finally {
    const ids = "SELECT id FROM budget WHERE institution_id=$1 AND title=$2";
    await db.query(`DELETE FROM audit_event WHERE institution_id=$1 AND (entity_id IN (${ids}) OR entity_id IN (SELECT id FROM budget_expenditure WHERE budget_id IN (${ids})))`, [f.institution, title]);
    await db.query(`DELETE FROM budget_expenditure WHERE budget_id IN (${ids})`, [f.institution, title]);
    await db.query(`DELETE FROM budget_head WHERE budget_id IN (${ids})`, [f.institution, title]);
    await db.query("DELETE FROM budget WHERE institution_id=$1 AND title=$2", [f.institution, title]);
    await db.end();
  }
});

