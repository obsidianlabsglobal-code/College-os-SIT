import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

test("a teacher fills in their profile on a phone; their head reads it on a laptop and can print it", async ({ browser, baseURL }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Local test database required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const clear = async () => { for (const table of ["faculty_work_item", "faculty_profile"]) await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND account_id=(SELECT id FROM "user" WHERE email=$2)`, [f.institution, demoEmail("faculty")]); };
  const title = `Fictional quiet motors ${randomBytes(4).toString("hex")}`;
  const open = async (alias: string, size: { width: number; height: number }) => {
    const [a, b, c] = randomBytes(3), page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, viewport: size });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail(alias));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    await page.goto(`/teacher-profile?institution=${f.institution}&role=${alias}`);
    return page;
  };
  try {
    await clear();
    const page = await open("faculty", { width: 390, height: 844 });
    await expect(page.getByRole("heading", { level: 1, name: "My profile" })).toBeVisible();
    await expect(page.getByText("Only you, your head of department and the principal see this.")).toBeVisible();
    const details = page.getByRole("region", { name: "Riya Rao" });
    await details.getByLabel("Designation").fill("Assistant Professor");
    await details.getByLabel("ORCID iD (optional)").fill("0000-0002-1825-0098");
    await details.getByRole("button", { name: "Save details" }).click();
    await expect(details.getByLabel("ORCID iD (optional)")).toHaveAttribute("aria-invalid", "true");
    await expect(details.getByLabel("Designation")).toHaveValue("Assistant Professor");
    await details.getByLabel("ORCID iD (optional)").fill("0000-0002-1825-0097");
    await details.getByRole("button", { name: "Save details" }).click();
    await expect(page.getByText("Your details are saved.")).toBeVisible();
    const work = page.getByRole("region", { name: "Papers, courses and other work" });
    await work.getByLabel("What is it").selectOption("journal");
    await work.getByLabel("Title").fill(title);
    await work.getByLabel("Year", { exact: true }).fill("2025");
    await work.getByRole("button", { name: "Add to my profile" }).click();
    await expect(page.getByText("Added to your profile.")).toBeVisible();
    await expect(work.getByRole("listitem").filter({ hasText: title })).toBeVisible();
    await expect(work.getByLabel("Title")).toHaveValue("");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({ path: info.outputPath("teacher-profile-390.png"), fullPage: true });
    await page.close();

    const head = await open("hod", { width: 1366, height: 768 });
    await expect(head.getByRole("heading", { level: 1, name: "Teacher profiles" })).toBeVisible();
    await head.getByRole("table").getByRole("link", { name: "Riya Rao" }).click();
    await expect(head.getByRole("heading", { level: 1, name: "Riya Rao" })).toBeVisible();
    await expect(head.getByText(title, { exact: true })).toBeVisible();
    await expect(head.getByRole("button", { name: "Save details" })).toHaveCount(0);
    expect(await head.evaluate(() => document.documentElement.scrollWidth)).toBe(1366);
    await head.screenshot({ path: info.outputPath("teacher-profile-1366.png"), fullPage: true });
    await head.emulateMedia({ media: "print" });
    await expect(head.getByRole("navigation").first()).toBeHidden();
    await expect(head.getByText("Printed on")).toBeVisible();
    await head.close();
  } finally { try { await clear(); } finally { await owner.end(); } }
});
