// covers: OP-007, OP-015
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string, kind: string) => `/cases?institution=${f.institution}&role=${role}&kind=${kind}`;
async function fits(page: Page, name: string, info: { outputPath: (p: string) => string }) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}
function chunk(type: string, data: Buffer) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  let crc = ~0;
  for (const byte of body) { crc ^= byte; for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1)); }
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE((~crc) >>> 0, body.length + 4);
  return out;
}
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk("IHDR", Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])), chunk("IDAT", deflateSync(Buffer.from([0, 200, 80, 40]))), chunk("IEND", Buffer.alloc(0))]);
const pdf = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n", "latin1");

test("a repair is reported with a photo, resolved with evidence the reporter can open, and other members cannot open the files", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6);
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.141" });
    await signIn(page, "student");
    await page.goto(at("student", "facility"));
    // A file that only pretends to be a photo is refused, and nothing is reported.
    await page.getByLabel("Subject").fill(`Window latch ${tag}`);
    await page.getByLabel("Details").fill("The window latch in Room 101 is broken.");
    await page.getByLabel(/^Photos/).setInputFiles({ name: "latch.png", mimeType: "image/png", buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>') });
    await page.getByRole("button", { name: "Report repair" }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Attach a JPEG or PNG photo" })).toBeVisible();
    await expect(page.getByRole("article", { name: `Window latch ${tag}` })).toHaveCount(0);
    await page.getByLabel("Subject").fill(`Window latch ${tag}`);
    await page.getByLabel("Details").fill("The window latch in Room 101 is broken.");
    await page.getByLabel(/^Photos/).setInputFiles({ name: "latch.png", mimeType: "image/png", buffer: png });
    await page.getByRole("button", { name: "Report repair" }).click();
    const mine = page.getByRole("article", { name: `Window latch ${tag}` });
    await expect(mine.getByRole("group", { name: "Photos from the report" }).getByRole("img", { name: /Report photo 1: latch\.png/ })).toBeVisible();
    const photo = await mine.getByRole("group", { name: "Photos from the report" }).getByRole("link").getAttribute("href");
    expect(photo).toBeTruthy();
    const download = await page.request.get(photo!);
    expect(download.status()).toBe(200);
    expect(download.headers()["content-type"]).toBe("image/png");
    expect(download.headers()["x-content-type-options"]).toBe("nosniff");
    expect(download.headers()["content-disposition"]).toMatch(/^inline;/);
    expect(download.headers()["cache-control"]).toContain("no-store");
    await fits(page, "repair-photo-reported", info);

    await signIn(page, "outsider");
    expect((await page.request.get(photo!)).status()).toBe(404);

    await signIn(page, "admin");
    await page.goto(at("admin", "facility"));
    const repair = page.getByRole("article", { name: `Window latch ${tag}` });
    await expect(repair.getByRole("img", { name: /Report photo 1/ })).toBeVisible();
    await repair.getByLabel("Owner").selectOption({ label: "Mira Bose" });
    await repair.getByRole("button", { name: "Assign" }).click();
    await repair.getByText("Close this case").click();
    await repair.getByLabel("Reason").fill("Fitted a new latch");
    await repair.getByLabel(/^Evidence of the fix/).setInputFiles({ name: "work-order.pdf", mimeType: "application/pdf", buffer: pdf });
    await repair.getByRole("button", { name: "Record outcome" }).click();
    await expect(repair).toContainText("Outcome: Fitted a new latch");
    await expect(repair.getByRole("group", { name: "Evidence of the fix" })).toContainText("work-order.pdf");
    await page.setViewportSize({ width: 1920, height: 1080 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1920);
    await fits(page, "repair-evidence-office", info);

    await signIn(page, "student");
    await page.goto(at("student", "facility"));
    const back = page.getByRole("article", { name: `Window latch ${tag}` });
    const fix = back.getByRole("group", { name: "Evidence of the fix" }).getByRole("link", { name: "Download work-order.pdf" });
    const pdfHref = await fix.getAttribute("href");
    const file = await page.request.get(pdfHref!);
    expect(file.headers()["content-type"]).toBe("application/pdf");
    expect(file.headers()["content-disposition"]).toMatch(/^attachment;/);
    await back.getByText("History").click();
    await expect(back).toContainText("Evidence of the fix added");
    await back.getByRole("button", { name: "Confirm it is fixed" }).click();
    await expect(back).toContainText("confirmed fixed");
    await fits(page, "repair-evidence-confirmed", info);
  } finally {
    const caseIds = (await db.query("SELECT id FROM case_record WHERE title LIKE $1", [`% ${tag}`])).rows.map(r => r.id);
    await db.query("DELETE FROM notification WHERE entity_id=ANY($1)", [caseIds]);
    await db.query("DELETE FROM job WHERE event_id IN (SELECT id FROM audit_event WHERE entity_id=ANY($1))", [caseIds]);
    await db.query("DELETE FROM case_evidence WHERE case_id=ANY($1)", [caseIds]);
    await db.query("DELETE FROM case_note WHERE case_id=ANY($1)", [caseIds]);
    await db.query("DELETE FROM case_record WHERE id=ANY($1)", [caseIds]);
    await db.end();
  }
});
