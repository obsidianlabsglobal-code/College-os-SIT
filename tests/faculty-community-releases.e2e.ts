// covers: FC-024
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

// FC-024: a member attaches files, the owner releases an abstract-only version and reads review turnaround, a member who did
// not review sees the abstract only and cannot download the draft's file, and a removed member loses every download.
const evidence = "docs/evidence/faculty-communities-2026-12-01";
mkdirSync(evidence, { recursive: true });

async function signIn(page: Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
  await page.goto(`/communities?institution=${fixtures.institution}&role=faculty`);
}

test("faculty group files stay private and an abstract-only release shows members the abstract alone", async ({ browser, baseURL }) => {
  test.setTimeout(180000);
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Local test database required.");
  const db = new Client({ connectionString: url });
  await db.connect();
  const hex = randomBytes(4).toString("hex");
  const newcomerId = `fc024-${randomUUID().slice(0, 8)}`, newcomerEmail = `${newcomerId}@nexus.example.invalid`, newcomerName = `Kiran Fictional ${hex}`;
  const [a, b, c] = randomBytes(3);
  const extraHTTPHeaders = { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` };
  const lead = await browser.newPage({ baseURL, extraHTTPHeaders, viewport: { width: 1366, height: 768 } });
  const peer = await browser.newPage({ baseURL, extraHTTPHeaders, viewport: { width: 390, height: 844 } });
  const newcomer = await browser.newPage({ baseURL, extraHTTPHeaders, viewport: { width: 390, height: 844 } });
  const head = await browser.newPage({ baseURL, extraHTTPHeaders, viewport: { width: 1366, height: 768 } });
  const anonymous = await browser.newContext({ baseURL, extraHTTPHeaders });
  const name = `Fictional antenna circle ${hex}`;
  const title = "Fictional array abstract";
  const fullText = "Fictional full text on a four-element array.";
  const abstract = "Fictional abstract: the array improves gain.";
  const pdf = Buffer.from("%PDF-1.4\n% fictional array notes\n%%EOF\n");
  try {
    // A fresh fictional colleague who signs in like the demo accounts, with the welcome tour turned off.
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,$2,$3,false)`, [newcomerId, newcomerName, newcomerEmail]);
    await db.query(`INSERT INTO account (id,"accountId","providerId","userId",password,"updatedAt")
      SELECT $1,$1,'credential',$1,a.password,now() FROM account a JOIN "user" u ON u.id=a."userId" WHERE u.email=$2 AND a."providerId"='credential'`,
    [newcomerId, demoEmail("faculty")]);
    await db.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'faculty')", [fixtures.institution, newcomerId]);
    await db.query("INSERT INTO guide_walkthrough (institution_id,account_id,role,outcome) VALUES ($1,$2,'faculty','turned_off')", [fixtures.institution, newcomerId]);

    await signIn(lead, demoEmail("faculty"));
    await lead.getByText("Start a group").click();
    await lead.getByLabel("Group name").fill(name);
    await lead.getByLabel("Purpose").fill("Fictional reading group for antenna drafts.");
    await lead.getByRole("button", { name: "Create group" }).click();
    await expect(lead.getByText("Group created.")).toBeVisible();
    await lead.reload();
    await lead.getByRole("link", { name: `Open ${name}` }).click();
    for (const colleague of ["Rohan Roy", newcomerName]) {
      await lead.getByLabel("Colleague").selectOption({ label: colleague });
      await lead.getByRole("button", { name: "Send invitation" }).click();
      await expect(lead.getByText("Invitation sent.")).toBeVisible();
      await lead.reload();
    }
    for (const [page, email] of [[peer, demoEmail("replacement")], [newcomer, newcomerEmail]] as const) {
      await signIn(page, email);
      await page.getByRole("article", { name }).getByRole("button", { name: "Accept invitation" }).click();
      await expect(page.getByText("Response saved.")).toBeVisible();
      await page.reload();
      await page.getByRole("link", { name: `Open ${name}` }).click();
    }

    // A post with a private text file; members download it through the access-checked route, nobody else can.
    const discussion = peer.getByRole("region", { name: "Discussion" });
    await discussion.getByLabel("Message").fill("Fictional reading list attached.");
    await discussion.getByLabel(/^File/).setInputFiles({ name: "reading-list.txt", mimeType: "text/plain", buffer: Buffer.from("Fictional reading list") });
    await discussion.getByRole("button", { name: "Post to group" }).click();
    await expect(peer.getByText("Posted.")).toBeVisible();
    await newcomer.reload();
    const postLink = newcomer.getByRole("region", { name: "Discussion" }).getByRole("link", { name: "Download reading-list.txt" });
    await expect(postLink).toBeVisible();
    const postHref = (await postLink.getAttribute("href"))!;
    const postFile = await newcomer.request.get(postHref);
    expect(postFile.status()).toBe(200);
    expect(await postFile.text()).toBe("Fictional reading list");
    expect(postFile.headers()["content-type"]).toBe("text/plain");
    expect(postFile.headers()["content-disposition"]).toMatch(/^attachment;/);
    expect(postFile.headers()["x-content-type-options"]).toBe("nosniff");
    expect(postFile.headers()["cache-control"]).toContain("no-store");
    expect((await anonymous.request.get(postHref)).status()).toBe(404);
    await signIn(head, demoEmail("hod"));
    expect((await head.request.get(postHref)).status()).toBe(404);

    // The owner shares a draft with a PDF; the turnaround shows it waiting for a first review.
    await lead.reload();
    const drafts = lead.getByRole("region", { name: "Drafts for review" });
    await drafts.getByText("Share a draft").click();
    const share = drafts.locator("details", { hasText: "Share a draft" });
    await share.getByLabel("Title").fill(title);
    await share.getByLabel("Draft text").fill(fullText);
    await share.getByLabel(/^File/).setInputFiles({ name: "array-notes.pdf", mimeType: "application/pdf", buffer: pdf });
    await share.getByRole("button", { name: "Send draft for review" }).click();
    await expect(lead.getByText("Draft sent for review.")).toBeVisible();
    await lead.reload();
    const turnaround = lead.getByRole("region", { name: "Review turnaround" });
    await expect(turnaround.locator("dl div", { hasText: "Waiting for a first review" }).locator("dd")).toHaveText("1");
    await expect(turnaround.getByRole("table", { name: "Review turnaround by draft" }).getByRole("row", { name: new RegExp(title) })).toContainText("Waiting");
    const draftLink = lead.getByRole("article", { name: title }).getByRole("link", { name: "Download array-notes.pdf" });
    const draftHref = (await draftLink.getAttribute("href"))!;

    await peer.reload();
    const review = peer.getByRole("article", { name: title });
    await expect(review.getByText(fullText)).toBeVisible();
    await expect(review.getByRole("link", { name: "Download array-notes.pdf" })).toBeVisible();
    await review.getByLabel("Review").selectOption("approve");
    await review.getByRole("button", { name: "Save review" }).click();
    await expect(peer.getByText("Review saved.")).toBeVisible();

    // Abstract-only release needs an abstract; the released version is final.
    await lead.reload();
    await expect(turnaround.locator("dl div", { hasText: "Waiting for a first review" }).locator("dd")).toHaveText("0");
    await expect(turnaround.locator("dl div", { hasText: "Revisions reviewed" }).locator("dd")).toHaveText("1 of 1");
    await expect(turnaround.getByRole("row", { name: new RegExp(title) })).toContainText("First review after");
    const owned = lead.getByRole("article", { name: title });
    await owned.getByLabel("Release as").selectOption("abstract");
    await owned.getByRole("button", { name: "Release revision 1" }).click();
    await lead.getByRole("dialog").getByRole("button", { name: "Release" }).click();
    await expect(owned.getByRole("alert")).toHaveText("Write the abstract.");
    await owned.getByLabel("Abstract (needed for an abstract-only release)").fill(abstract);
    await owned.getByRole("button", { name: "Release revision 1" }).click();
    await lead.getByRole("dialog").getByRole("button", { name: "Release" }).click();
    await expect(lead.getByText("Released as version 1.")).toBeVisible();

    // The member who did not review sees the abstract only; the reviewer keeps the full text and the file.
    await newcomer.reload();
    const outside = newcomer.getByRole("article", { name: title });
    await expect(outside.getByText("Only the author, the owner and members who reviewed this draft can read its full text and files.").first()).toBeVisible();
    await outside.getByText(/Version 1 · abstract only/).click();
    await expect(outside.getByText(abstract)).toBeVisible();
    await expect(outside.getByText(fullText)).toHaveCount(0);
    await expect(outside.getByRole("link", { name: "Download array-notes.pdf" })).toHaveCount(0);
    await expect(outside.getByRole("button", { name: "Save review" })).toHaveCount(0);
    expect((await newcomer.request.get(draftHref)).status()).toBe(404);
    await peer.reload();
    await expect(peer.getByRole("article", { name: title }).getByText(fullText).first()).toBeVisible();
    const reviewerFile = await peer.request.get(draftHref);
    expect(reviewerFile.status()).toBe(200);
    expect(reviewerFile.headers()["content-type"]).toBe("application/pdf");

    // Department heads see the group's turnaround numbers, never the draft.
    await head.goto(`/communities?institution=${fixtures.institution}&role=hod`);
    const listed = head.getByRole("listitem").filter({ hasText: name });
    await expect(listed).toContainText("median first review");
    await expect(listed).toContainText("0 waiting");
    await expect(head.getByText(title)).toHaveCount(0);

    for (const [page, label] of [[newcomer, "abstract-only-member"], [lead, "owner-turnaround"]] as const) {
      for (const width of [390, 1366]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth), `no horizontal overflow at ${width} px`).toBe(width);
        await page.screenshot({ path: `${evidence}/${label}-${width}.png`, fullPage: true });
      }
    }
    await lead.setViewportSize({ width: 390, height: 844 });
    await expect(lead.getByRole("region", { name: "Review turnaround" }).getByRole("listitem").filter({ hasText: title })).toContainText("First review after");

    // A removed member loses every download straight away.
    await lead.setViewportSize({ width: 1366, height: 768 });
    await lead.getByRole("button", { name: `Remove ${newcomerName}` }).click();
    await lead.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
    await expect(lead.getByText("Removed from the group.")).toBeVisible();
    expect((await newcomer.request.get(postHref)).status()).toBe(404);
  } finally {
    await Promise.all([lead.close(), peer.close(), newcomer.close(), head.close(), anonymous.close()]);
    try {
      const args = [fixtures.institution, name];
      const groups = "SELECT id FROM faculty_group WHERE institution_id=$1 AND name=$2";
      const drafts = `SELECT id FROM faculty_group_draft WHERE institution_id=$1 AND group_id IN (${groups})`;
      await db.query(`DELETE FROM faculty_group_attachment WHERE institution_id=$1 AND group_id IN (${groups})`, args);
      for (const table of ["faculty_group_release", "faculty_group_review", "faculty_group_draft_revision"]) {
        await db.query(`DELETE FROM ${table} WHERE institution_id=$1 AND draft_id IN (${drafts})`, args);
      }
      for (const table of ["faculty_group_draft", "faculty_group_post", "faculty_group_member"]) {
        await db.query(`DELETE FROM ${table} WHERE institution_id=$1 AND group_id IN (${groups})`, args);
      }
      await db.query("DELETE FROM faculty_group WHERE institution_id=$1 AND name=$2", args);
      await db.query("DELETE FROM audit_event WHERE actor_id=$1 OR subject_id=$1", [newcomerId]);
      for (const table of ["guide_walkthrough", "membership"]) await db.query(`DELETE FROM ${table} WHERE institution_id=$1 AND account_id=$2`, [fixtures.institution, newcomerId]);
      await db.query(`DELETE FROM session WHERE "userId"=$1`, [newcomerId]);
      await db.query(`DELETE FROM account WHERE "userId"=$1`, [newcomerId]);
      await db.query('DELETE FROM "user" WHERE id=$1', [newcomerId]);
    } finally { await db.end(); }
  }
});
