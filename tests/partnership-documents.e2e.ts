// covers: LE-013
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { toStep } from "./support/size";

async function signIn(page: Page, person: string) {
  await page.context().clearCookies();
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const day = (days: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + days * 86400000));

test("the office uploads the signed agreement, readers download it privately, and a renewal shows as due", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const partner = `Test renewal partner e2e ${randomUUID().slice(0, 6)}`;
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.203.13" });
    await signIn(page, "admin");
    await page.goto(`/partnerships?institution=${f.institution}&role=admin`);
    const record = page.getByRole("region", { name: "Record an agreement" });
    await record.getByLabel("Partner").fill(partner);
    await record.getByLabel("Purpose and terms").fill("Final-year projects with an industry mentor");
    await record.getByLabel("Starts").fill(day(-200));
    await record.getByLabel("Ends").fill(day(20));
    await record.getByLabel("Renewal reminder, in days before the end date").fill("30");
    await record.getByRole("button", { name: "Send to the principal" }).click();
    await expect(page.getByRole("article", { name: partner })).toContainText("Awaiting the principal");

    await signIn(page, "principal");
    await page.goto(`/partnerships?institution=${f.institution}&role=principal`);
    const card = page.getByRole("article", { name: partner });
    await card.getByLabel("Reason").fill("Signed copy to follow");
    await card.getByRole("button", { name: "Record decision" }).click();
    await expect(card).toContainText("Approved · in force");

    await signIn(page, "admin");
    await page.goto(`/partnerships?institution=${f.institution}&role=admin`);
    const approved = page.getByRole("article", { name: partner });
    await expect(approved).toContainText("No agreement document uploaded yet.");
    await approved.getByText("Upload the agreement document").click();
    // A text file is refused; the signed PDF is accepted.
    await approved.getByLabel("Agreement (PDF, up to 4 MiB)").setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Fictional notes") });
    await approved.getByRole("button", { name: "Upload document" }).click();
    await expect(approved.getByRole("alert")).toContainText("Upload the agreement as a PDF file.");
    await approved.getByLabel("Agreement (PDF, up to 4 MiB)").setInputFiles({ name: "signed-agreement.pdf", mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n% Fictional signed agreement\n%%EOF\n") });
    await approved.getByRole("button", { name: "Upload document" }).click();
    const download = approved.getByRole("link", { name: "Download the agreement (signed-agreement.pdf)" });
    await expect(download).toBeVisible();
    const href = (await download.getAttribute("href"))!;
    const file = await page.request.get(href);
    expect(file.status()).toBe(200);
    expect(file.headers()["content-type"]).toBe("application/pdf");
    expect(file.headers()["cache-control"]).toContain("no-store");
    await expect(page.getByRole("region", { name: "Renewals due" })).toContainText(partner);
    await expect(approved).toContainText("Renewal due");

    for (const [width, height] of [[390, 844], [1366, 768], [1920, 1080]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`/partnerships?institution=${f.institution}&role=admin`);
      await expect(page.getByRole("article", { name: partner }).getByRole("link", { name: /Download the agreement/ })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const box = await page.getByRole("article", { name: partner }).getByText("Upload the agreement document").boundingBox();
      expect(toStep(box!.height)).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: info.outputPath(`partnership-documents-${width}.png`), fullPage: true });
    }

    // The download is private: a student gets nothing, even with the link.
    await signIn(page, "student");
    expect((await page.request.get(href.replace("role=admin", "role=student"))).status()).toBe(404);
    expect((await page.request.get(href)).status()).toBe(404);
  } finally {
    const ids = "SELECT id FROM partnership_agreement WHERE partner=$1";
    await db.query(`DELETE FROM notification WHERE entity_id IN (${ids})`, [partner]);
    await db.query(`DELETE FROM audit_event WHERE entity_id IN (${ids})`, [partner]);
    await db.query(`DELETE FROM partnership_document WHERE agreement_id IN (${ids})`, [partner]);
    await db.query("DELETE FROM partnership_agreement WHERE partner=$1", [partner]);
    await db.end();
  }
});
