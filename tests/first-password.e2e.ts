// A first password in Settings on a phone and a laptop, for someone who signed in with an email code. Fictional person only.
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { fixtures as f } from "../scripts/fixtures";

for (const [width, height] of [[390, 844], [1366, 768]] as const) test(`set a first password, then change it, at ${width} px`, async ({ page }, testInfo) => {
  const id = `e2e-first-${randomUUID().slice(0, 8)}`, email = `${id}@nexus.example.invalid`, first = "copper lantern river walk", next = "seven quiet yellow boats";
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const letter = async () => (await db.query<{ code: string }>("SELECT left(subject,6) AS code FROM dev_mailbox WHERE to_email=$1 ORDER BY id DESC LIMIT 1", [email])).rows[0].code;
  try {
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,'Fictional Newcomer',$2,true,now(),now())`, [id, email]);
    await db.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [f.institution, id]);
    await page.setViewportSize({ width, height });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.19.210.${width === 390 ? 1 : 2}` });
    await page.goto("/login/code");
    await page.getByLabel("Email").fill(email);
    await page.getByRole("button", { name: "Email me a code" }).click();
    await expect(page).toHaveURL(/\/login\/code\?email=/);
    await page.getByLabel("6-digit code").fill(await letter());
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).not.toHaveURL(/login/);
    await db.query(`UPDATE session SET "createdAt"=now()-interval '11 minutes' WHERE "userId"=$1`, [id]);
    await db.query("UPDATE sign_in_code_request SET requested_at=now()-interval '2 minutes' WHERE email=$1", [email]);

    await page.goto(`/settings?institution=${f.institution}&role=student`);
    const section = page.getByRole("region", { name: /^Password/ });
    await expect(section).toContainText("Not set");
    await section.getByRole("button", { name: "Email me a code" }).click();
    await expect(section.getByRole("status")).toContainText("Code sent");
    await section.getByLabel("6 numbers from the email").fill(await letter());
    await section.getByLabel("New password", { exact: true }).fill(first);
    await section.getByLabel("New password again").fill(next);
    await section.getByRole("button", { name: "Set password" }).click();
    await expect(section.getByText("The two new passwords are not the same.").first()).toBeVisible();
    await expect(section.getByLabel("New password again")).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath(`first-password-${width}.png`), fullPage: true });
    await section.getByLabel("New password again").fill(first);
    await section.getByRole("button", { name: "Set password" }).click();
    await expect(section.getByRole("status")).toContainText("Password set");
    await section.getByLabel("Present password").fill(first);
    await section.getByLabel("New password", { exact: true }).fill(next);
    await section.getByLabel("New password again").fill(next);
    await section.getByRole("button", { name: "Change password" }).click();
    await expect(section.getByRole("status")).toContainText("Password changed");
  } finally {
    for (const table of ["session", "account"]) await db.query(`DELETE FROM "${table}" WHERE "userId"=$1`, [id]);
    await db.query("UPDATE membership SET ended_at=now() WHERE account_id=$1", [id]);
    await db.end();
  }
});
