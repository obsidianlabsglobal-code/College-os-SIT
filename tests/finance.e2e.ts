// Exercises fee reconciliation and finance office invoices on the Finance page (registry rows for fee workflows and the
// finance office): the office records a fee, the principal approves it, the office imports a fictional fee-system file and
// excludes a flagged line, the student sees the fee as paid; an invoice is approved, marked paid and reconciled.
// Not run on the build computer: Chromium is blocked there.
import { expect, test, type Page } from "@playwright/test";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function open(page: Page, alias: "student" | "principal" | "admin") {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await page.goto(`/finance?institution=${f.institution}&role=${alias}`);
}
async function noOverflow(page: Page, name: string, path: (width: number) => string) {
  for (const width of [390, 1366]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: path(width) });
  }
  void name;
}

test("a fee is approved, reconciled from an imported file and shown to its student; an invoice is approved, paid and reconciled", async ({ browser, baseURL }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw Error("Local fixtures required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const tag = randomUUID().slice(0, 6).toUpperCase().replace(/[^A-Z0-9]/g, "X");
  const [a, b, c] = randomBytes(3);
  const page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, reducedMotion: "reduce" });
  const student = (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")])).rows[0].id as string;
  const existing = (await owner.query<{ usn: string | null }>("SELECT usn FROM person_detail WHERE institution_id=$1 AND account_id=$2", [f.institution, student])).rows[0];
  const usn = existing?.usn ?? `4FE${String(randomInt(10_000_000)).padStart(7, "0")}E`;
  if (!existing) await owner.query("INSERT INTO person_detail (institution_id,account_id,usn) VALUES ($1,$2,$3)", [f.institution, student, usn]);
  else if (!existing.usn) await owner.query("UPDATE person_detail SET usn=$3 WHERE institution_id=$1 AND account_id=$2", [f.institution, student, usn]);
  const feeName = `Fictional lab fee ${tag}`, vendor = `Fictional Stationers ${tag}`;
  try {
    // The office records the fee.
    await open(page, "admin");
    let office = page.getByRole("region", { name: "Fee reconciliation" });
    await office.getByText("Record a fee", { exact: true }).click();
    await office.locator("input[name=usn]").fill(usn);
    await office.locator("input[name=code]").fill(`LAB-${tag}`);
    await office.locator("input[name=label]").fill(feeName);
    await office.locator("input[name=amount]").first().fill("2500");
    await office.locator("input[name=due]").first().fill("2026-12-20");
    await office.getByRole("button", { name: "Send to the principal", exact: true }).click();
    await expect(office.getByText("Fee recorded and sent to the principal.")).toBeVisible();

    // The principal approves it with a reason.
    await open(page, "principal");
    const decisions = page.getByRole("region", { name: "Fees waiting for your decision" });
    const pending = decisions.getByRole("article", { name: `${feeName} · Asha Sen` });
    await pending.locator("select[name=decision]").selectOption("approve");
    await pending.locator("input[name=reason]").fill("Matches the fictional lab fee schedule.");
    await pending.getByRole("button", { name: "Record decision", exact: true }).click();
    await page.waitForLoadState("networkidle");  // let the save finish before reloading
    await page.reload();
    await expect(decisions.getByRole("article", { name: `${feeName} · Asha Sen` })).toHaveCount(0);

    // The office imports a fictional file: one matched line and one unknown student, which it excludes with a reason.
    await open(page, "admin");
    office = page.getByRole("region", { name: "Fee reconciliation" });
    await office.getByText("Import a fee-system file", { exact: true }).click();
    await office.locator("textarea[name=contents]").fill(`transaction_ref,usn,fee_code,amount_rupees,paid_on\nLAB-PAY-${tag},${usn},LAB-${tag},2500,2026-11-20\nLAB-ODD-${tag},NOSUCH999,LAB-${tag},10,2026-11-20`);
    await office.getByRole("button", { name: "Import transactions", exact: true }).click();
    await expect(office.getByText("Imported 2 lines: 1 matched, 1 to resolve.")).toBeVisible();
    await page.reload();
    const batch = office.getByRole("article", { name: "Import Pasted transactions" }).filter({ hasText: `LAB-ODD-${tag}` });
    await batch.getByText("Resolve line 3", { exact: true }).click();
    await batch.locator("input[name=reason]").last().fill("Not a student of this college; refund outside NEXUS.");
    await batch.getByRole("button", { name: "Exclude this line", exact: true }).click();
    await expect(batch.getByText("Excluded by the office")).toBeVisible();
    await noOverflow(page, "office fees", width => info.outputPath(`finance-office-${width}.png`));

    // The student sees only their own fee, now paid.
    await open(page, "student");
    const mine = page.getByRole("region", { name: "Your fees" });
    await expect(mine.getByText(feeName).filter({ visible: true }).first()).toBeVisible();
    await expect(mine.getByText("Paid", { exact: true }).filter({ visible: true }).first()).toBeVisible();
    await expect(mine.getByText(`reference LAB-PAY-${tag}`, { exact: false })).toBeVisible();
    await noOverflow(page, "student fees", width => info.outputPath(`finance-student-${width}.png`));

    // Invoice: recorded by the office, approved by the principal, marked paid and reconciled by the office.
    await open(page, "admin");
    let invoices = page.getByRole("region", { name: "Invoices" });
    await invoices.getByText("Record an invoice", { exact: true }).click();
    await invoices.locator("input[name=vendor]").fill(vendor);
    await invoices.locator("input[name=number]").fill(`INV-${tag}`);
    await invoices.locator("textarea[name=description]").fill("Fictional exam stationery");
    await invoices.locator("input[name=amount]").fill("1200");
    await invoices.locator("input[name=invoiceDate]").fill("2026-11-01");
    await invoices.locator("input[name=due]").fill("2026-11-30");
    await invoices.getByRole("button", { name: "Send to the principal", exact: true }).click();
    await expect(invoices.getByText("Invoice recorded and sent to the principal.")).toBeVisible();

    await open(page, "principal");
    invoices = page.getByRole("region", { name: "Invoices" });
    let invoice = invoices.getByRole("article", { name: `${vendor} · INV-${tag}` });
    await invoice.locator("input[name=note]").first().fill("Within the fictional exam budget.");
    await invoice.getByRole("button", { name: "Approve", exact: true }).click();
    await page.waitForLoadState("networkidle");  // let the save finish before reloading
    await page.reload();
    await expect(invoice.getByText("Approved for payment")).toBeVisible();
    await noOverflow(page, "principal finance", width => info.outputPath(`finance-principal-${width}.png`));

    await open(page, "admin");
    invoices = page.getByRole("region", { name: "Invoices" });
    invoice = invoices.getByRole("article", { name: `${vendor} · INV-${tag}` });
    await invoice.getByText("Mark paid", { exact: true }).first().click();
    await invoice.locator("input[name=payment]").fill(`NEFT-${tag}`);
    await invoice.locator("input[name=paidOn]").fill("2026-11-10");
    await invoice.getByRole("button", { name: "Mark paid", exact: true }).click();
    await page.waitForLoadState("networkidle");  // let the save finish before reloading
    await page.reload();
    await expect(invoice.getByText("Marked paid", { exact: true }).first()).toBeVisible();
    await invoice.getByText("Reconcile with the statement", { exact: true }).click();
    await invoice.locator("input[name=statement]").fill(`STMT-${tag}`);
    await invoice.locator("input[name=payment]").fill(`NEFT-${tag}`);
    await invoice.locator("input[name=amount]").fill("1200");
    await invoice.getByRole("button", { name: "Reconcile", exact: true }).click();
    await page.waitForLoadState("networkidle");  // let the save finish before reloading
    await page.reload();
    await expect(invoice.getByText("Reconciled", { exact: true })).toBeVisible();
  } finally {
    await owner.query("DELETE FROM fee_import_line WHERE institution_id=$1 AND transaction_ref LIKE $2", [f.institution, `%-${tag}`]);
    await owner.query("DELETE FROM fee_import WHERE institution_id=$1 AND NOT EXISTS (SELECT 1 FROM fee_import_line l WHERE (l.institution_id,l.import_id)=(fee_import.institution_id,fee_import.id))", [f.institution]);
    await owner.query("DELETE FROM fee_record WHERE institution_id=$1 AND code=$2", [f.institution, `LAB-${tag}`]);
    await owner.query("DELETE FROM finance_invoice_step WHERE institution_id=$1 AND invoice_id IN (SELECT id FROM finance_invoice WHERE institution_id=$1 AND vendor=$2)", [f.institution, vendor]);
    await owner.query("DELETE FROM finance_invoice WHERE institution_id=$1 AND vendor=$2", [f.institution, vendor]);
    if (!existing) await owner.query("DELETE FROM person_detail WHERE institution_id=$1 AND account_id=$2", [f.institution, student]);
    else if (!existing.usn) await owner.query("UPDATE person_detail SET usn=NULL WHERE institution_id=$1 AND account_id=$2", [f.institution, student]);
    await owner.end();
    await page.close();
  }
});
