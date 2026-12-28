// covers: ID-011
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { crc32, deflateSync } from "node:zlib";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

// A real, decodable PNG of one colour, so the header can show it.
function png(width: number, height: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0x3a)]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Sign out" }).isVisible()) {
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByLabel("Email")).toBeVisible();
  }
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
const logoUrl = (role: string, institution: string = f.institution) => `/college-logo?institution=${institution}&role=${role}`;
const noOverflow = async (page: Page, width: number) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth), `no horizontal overflow at ${width} px`).toBeLessThanOrEqual(width);
const headerLogo = (page: Page) => page.locator("header.app-top").getByRole("img", { name: "College logo" });

test("the office uploads the college logo and picks the date format; members see the logo in the header; it can be removed", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const ids = Object.fromEntries(await Promise.all(["admin", "student"].map(async a => [a, (await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(a)])).rows[0].id as string])));
  const { rows: [profile] } = await db.query("SELECT locale FROM institution_profile WHERE institution_id=$1", [f.institution]);
  const { rows: savedPrefs } = await db.query("SELECT account_id,locale FROM account_preference WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, Object.values(ids)]);
  await db.query("DELETE FROM institution_logo WHERE institution_id=$1", [f.institution]);
  await db.query("UPDATE account_preference SET locale=NULL WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, Object.values(ids)]);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "admin");
    await page.goto(at("admin", "/admin") + "&view=college");
    const college = page.getByRole("region", { name: "Name, logo and date format" });
    await expect(college.getByText("No logo yet.")).toBeVisible();
    await expect(headerLogo(page)).toHaveCount(0);

    // SVG is refused, whatever it is called.
    const file = college.getByLabel("Logo file (PNG, JPEG or WebP, up to 256 KB)");
    await file.setInputFiles({ name: "crest.png", mimeType: "image/png", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') });
    await college.getByRole("button", { name: "Upload logo" }).click();
    await expect(college.getByRole("alert")).toContainText("SVG files are not accepted");

    await file.setInputFiles({ name: "crest.png", mimeType: "image/png", buffer: png(120, 48) });
    await college.getByRole("button", { name: "Upload logo" }).click();
    await expect(college.getByText("Logo saved.")).toBeVisible();
    await expect(college.getByRole("img", { name: "Current college logo" })).toBeVisible();
    await expect(college.getByText(/120 × 48 px/)).toBeVisible();
    await page.reload();
    await expect(headerLogo(page)).toBeVisible();
    await expect.poll(() => headerLogo(page).evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(120);

    // The college's date and number format.
    const format = college.getByLabel("College date and number format");
    await expect(format).toHaveValue("en-IN");
    await format.selectOption("en-US");
    await college.getByRole("button", { name: "Save format" }).click();
    await expect(college.getByText("Date and number format saved.")).toBeVisible();
    await page.reload();
    await expect(page.getByRole("region", { name: "Name, logo and date format" }).getByLabel("College date and number format")).toHaveValue("en-US");

    // The logo is served to the college's own members only.
    const own = await page.request.get(logoUrl("admin"));
    expect(own.status()).toBe(200);
    expect(own.headers()["content-type"]).toBe("image/png");
    expect(own.headers()["x-content-type-options"]).toBe("nosniff");
    expect((await page.request.get(logoUrl("student"))).status(), "a role this account does not hold").toBe(404);
    expect((await page.request.get(logoUrl("admin", f.otherInstitution))).status(), "another college").toBe(404);

    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await expect(headerLogo(page)).toBeVisible();
      await noOverflow(page, width);
      await page.getByRole("region", { name: "Name, logo and date format" }).screenshot({ path: info.outputPath(`college-branding-office-${width}.png`) });
      await page.locator("header.app-top").screenshot({ path: info.outputPath(`college-branding-header-${width}.png`) });
    }

    // A student of the college sees the logo and follows the college's format.
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "student");
    await page.goto(at("student", "/settings"));
    await expect(headerLogo(page)).toBeVisible();
    const choice = page.getByLabel("Date and number format");
    await expect(choice).toHaveValue("en-US");
    await expect(choice.locator("option[value='en-US']")).toContainText("(college format)");
    expect((await page.request.get(logoUrl("student"))).status()).toBe(200);
    for (const [width, height] of [[390, 844], [1366, 768]]) {
      await page.setViewportSize({ width, height });
      await noOverflow(page, width);
      await page.locator("header.app-top").screenshot({ path: info.outputPath(`college-branding-student-header-${width}.png`) });
    }

    // Signed out, nothing is served.
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByLabel("Email")).toBeVisible();
    expect((await page.request.get(logoUrl("student"))).status()).toBe(404);

    // The office removes the logo; the header goes back to the name alone.
    await page.setViewportSize({ width: 1366, height: 768 });
    await signIn(page, "admin");
    await page.goto(at("admin", "/admin") + "&view=college");
    const details = page.getByRole("region", { name: "Name, logo and date format" });
    await details.getByRole("button", { name: "Remove logo" }).click();
    await details.getByRole("dialog").getByRole("button", { name: "Yes, remove it" }).click();
    await expect(details.getByText("Logo removed.")).toBeVisible();
    await page.reload();
    await expect(headerLogo(page)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Name, logo and date format" }).getByText("No logo yet.")).toBeVisible();
    expect((await page.request.get(logoUrl("admin"))).status()).toBe(404);
  } finally {
    await db.query("DELETE FROM institution_logo WHERE institution_id=$1", [f.institution]);
    await db.query("UPDATE institution_profile SET locale=$2 WHERE institution_id=$1", [f.institution, profile?.locale ?? "en-IN"]);
    for (const row of savedPrefs) await db.query("UPDATE account_preference SET locale=$3 WHERE institution_id=$1 AND account_id=$2", [f.institution, row.account_id, row.locale]);
    await db.end();
  }
});
