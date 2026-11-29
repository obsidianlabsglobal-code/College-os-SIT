// Exercises grant applications on Development and research (registry row for grant applications): the office records a call,
// a teacher drafts with a budget and sends it, the head and principal approve, the office records the award.
// Not run on the build computer: Chromium is blocked there.
import { expect, test, type Page, type Locator } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// A form that changes a record's state can leave the page with its confirmation. Wait for the request to finish, then accept
// the confirmation or, if its form has gone, the absence of any error; later steps check the saved state itself.
async function settled(message: Locator) {
  const page = message.page();
  await page.waitForLoadState("networkidle");
  await expect(async () => {
    if (await message.isVisible()) return;
    const errors = (await page.locator("p.error, [role=alert]").allTextContents()).map(text => text.trim()).filter(text => text && !/^NEXUS/.test(text));
    expect(errors, "no error is shown").toEqual([]);
  }).toPass({ timeout: 8000 });
}

async function open(page: Page, alias: "faculty" | "hod" | "principal" | "admin") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await page.goto(`/growth?institution=${f.institution}&role=${alias}`);
  return page.getByRole("region", { name: "Grant applications" });
}

test("a grant application goes from draft to an awarded decision", async ({ browser, baseURL }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw Error("Local fixtures required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const tag = randomUUID().slice(0, 8), call = "Fictional seed call " + tag, title = "Fictional drone survey " + tag;
  const [a, b, c] = randomBytes(3);
  const page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, reducedMotion: "reduce" });
  const future = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  try {
    let panel = await open(page, "admin");
    await panel.getByText("Record a funding call").click();
    await panel.getByLabel("Funder").fill("Fictional Board " + tag);
    await panel.getByLabel("Call").fill(call);
    await panel.getByLabel("Closes on").fill(future);
    await panel.getByLabel("Largest amount in whole rupees").fill("200000");
    await panel.getByRole("button", { name: "Record call" }).click();
    await settled(panel.getByText("Call recorded."));

    await page.context().clearCookies();
    panel = await open(page, "faculty");
    const start = panel.locator("details").filter({ hasText: "Start an application" });
    await start.getByText("Start an application").click();
    await start.getByLabel("Call").selectOption({ label: `${call} · Fictional Board ${tag}` });
    await start.getByLabel("Title").fill(title);
    await start.getByLabel("Summary").fill("Fictional six-month survey.");
    await start.getByRole("button", { name: "Create draft" }).click();
    await settled(start.getByText("Draft application created."));
    await page.reload();
    let item = panel.getByRole("article", { name: title });
    await item.getByText("Add a budget line").click();
    await item.getByLabel("Item").fill("Fictional drone");
    await item.getByLabel("Amount in whole rupees").fill("150000");
    await item.getByRole("button", { name: "Add line" }).click();
    await settled(item.getByText("Budget line added."));
    await page.reload();
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await expect(item.getByText("₹1,50,000").filter({ visible: true }).first()).toBeVisible();
      await page.screenshot({ path: info.outputPath(`grant-application-${width}.png`) });
    }
    await item.getByRole("button", { name: "Send to the department head" }).click();
    await expect(item.getByText("With the department head")).toBeVisible();  // the send form closes once the state changes

    for (const [alias, button] of [["hod", "Approve and send to the principal"], ["principal", "Approve for the funder"]] as const) {
      await page.context().clearCookies();
      panel = await open(page, alias);
      item = panel.getByRole("article", { name: title });
      await item.getByRole("button", { name: button }).click();
      await settled(item.getByText("Approval recorded."));
    }

    await page.context().clearCookies();
    panel = await open(page, "admin");
    item = panel.getByRole("article", { name: title });
    await item.getByLabel("Amount awarded in whole rupees").fill("120000");
    await item.getByLabel("Funder’s reference or letter").first().fill("Fictional letter " + tag);
    await item.getByRole("button", { name: "Record award" }).click();
    await settled(item.getByText("Funder's award recorded."));
    await page.reload();
    await expect(item.getByText("Awarded by the funder")).toBeVisible();
    await expect(item.getByText(/Awarded ₹1,20,000/)).toBeVisible();
  } finally {
    await page.close();
    try {
      const scope = "SELECT id FROM grant_application WHERE institution_id=$1 AND title=$2";
      await owner.query(`DELETE FROM grant_step WHERE institution_id=$1 AND application_id IN (${scope})`, [f.institution, title]);
      await owner.query(`DELETE FROM grant_budget_line WHERE institution_id=$1 AND application_id IN (${scope})`, [f.institution, title]);
      await owner.query("DELETE FROM grant_application WHERE institution_id=$1 AND title=$2", [f.institution, title]);
      await owner.query("DELETE FROM grant_call WHERE institution_id=$1 AND title=$2", [f.institution, call]);
    } finally { await owner.end(); }
  }
});
