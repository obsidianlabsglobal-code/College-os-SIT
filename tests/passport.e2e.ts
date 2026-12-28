// covers: INV-012
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

async function signIn(page: Page, role: "student") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(role));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}

async function noOverflow(page: Page, name: string, outputPath: (name: string) => string) {
  for (const width of [390, 1366]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("a student issues a passport, a verifier checks it without signing in, and the student revokes it", async ({ browser, baseURL }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Local test database required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const [a, b, c] = randomBytes(3);
  const extraHTTPHeaders = { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` };
  const purpose = `Fictional internship ${randomBytes(4).toString("hex")}`;
  const { rows: [who] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
  const { rows: [office] } = await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")]);
  const { rows: [certificate] } = await owner.query<{ id: string }>(`INSERT INTO certificate (institution_id,student_id,kind,body,sources,state,drafted_by,issued_by,issued_at,verification_code)
    VALUES ($1,$2,'bonafide','Fictional e2e certificate','[]','issued',$3,$3,clock_timestamp(),$4) RETURNING id`,
  [fixtures.institution, who.id, office.id, randomBytes(6).toString("hex").toUpperCase()]);
  const student = await browser.newPage({ baseURL, extraHTTPHeaders, viewport: { width: 390, height: 844 } });
  const verifier = await browser.newPage({ baseURL, extraHTTPHeaders });
  try {
    await signIn(student, "student");
    await student.goto(`/profile?institution=${fixtures.institution}&role=student`);
    await student.getByRole("link", { name: "Share verified records outside the college with an achievement passport" }).click();
    await expect(student.getByRole("heading", { name: "Achievement passport" })).toBeVisible();
    await student.getByLabel("What is it for?").fill(purpose);
    await student.getByRole("checkbox", { name: /Bonafide \(enrollment\) certificate/ }).first().check();
    await student.getByRole("button", { name: "Issue passport" }).click();
    await student.getByRole("button", { name: "Issue", exact: true }).click();
    const status = student.getByRole("status");
    await expect(status).toContainText("Passport issued. Copy this link now");
    const link = (await status.textContent())!.match(/\/passport\/[A-Za-z0-9_-]{43}/)![0];
    await noOverflow(student, "passport-student", info.outputPath.bind(info));

    await verifier.goto(link);
    await expect(verifier.getByRole("heading", { name: /^A\. S\. · / })).toBeVisible();
    await expect(verifier.getByText(purpose)).toBeVisible();
    await expect(verifier.getByRole("heading", { name: "Bonafide (enrollment) certificate" })).toBeVisible();
    await expect(verifier.getByText("Valid", { exact: true })).toBeVisible();
    await expect(verifier.getByRole("button", { name: "Your account" })).toHaveCount(0);
    await noOverflow(verifier, "passport-check", info.outputPath.bind(info));

    await student.reload();
    const card = student.getByRole("article", { name: `Passport: ${purpose}` });
    await expect(card.getByText("Checked 1 time")).toBeVisible();
    await card.getByRole("button", { name: "Revoke passport" }).click();
    await card.getByRole("button", { name: "Revoke", exact: true }).click();
    await expect(student.getByText("Passport revoked. The link now shows no records.")).toBeVisible();
    await verifier.reload();
    await expect(verifier.getByRole("heading", { name: "The holder revoked this passport" })).toBeVisible();
    await expect(verifier.getByText(purpose)).toHaveCount(0);
  } finally {
    await Promise.all([student.close(), verifier.close()]);
    try {
      const passports = "SELECT id FROM skill_passport WHERE institution_id=$1 AND purpose=$2";
      await owner.query(`DELETE FROM skill_passport_verification WHERE institution_id=$1 AND passport_id IN (${passports})`, [fixtures.institution, purpose]);
      await owner.query(`DELETE FROM skill_passport_item WHERE institution_id=$1 AND passport_id IN (${passports})`, [fixtures.institution, purpose]);
      await owner.query("DELETE FROM skill_passport WHERE institution_id=$1 AND purpose=$2", [fixtures.institution, purpose]);
      await owner.query("DELETE FROM certificate WHERE institution_id=$1 AND id=$2", [fixtures.institution, certificate.id]);
    } finally { await owner.end(); }
  }
});
