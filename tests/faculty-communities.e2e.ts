// covers: FC-024
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

async function openCommunities(page: Page, alias: "faculty" | "replacement" | "hod") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
  await page.goto(`/communities?institution=${fixtures.institution}&role=${alias === "hod" ? "hod" : "faculty"}`);
}

test("a restricted faculty group reviews a draft and releases version 1", async ({ browser, baseURL }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Local test database required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const [a, b, c] = randomBytes(3);
  const extraHTTPHeaders = { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` };
  const lead = await browser.newPage({ baseURL, extraHTTPHeaders });
  const peer = await browser.newPage({ baseURL, extraHTTPHeaders, viewport: { width: 390, height: 844 } });
  const head = await browser.newPage({ baseURL, extraHTTPHeaders });
  const name = `Fictional filter circle ${randomBytes(4).toString("hex")}`;
  const abstract = "Fictional abstract on adaptive filters.";
  try {
    await openCommunities(lead, "faculty");
    await lead.getByText("Start a group").click();
    await lead.getByLabel("Group name").fill(name);
    await lead.getByLabel("Purpose").fill("Fictional reading group for filter drafts.");
    await lead.getByRole("button", { name: "Create group" }).click();
    await expect(lead.getByText("Group created.")).toBeVisible();
    await lead.reload();
    await lead.getByRole("link", { name: `Open ${name}` }).click();
    await lead.getByLabel("Colleague").selectOption({ label: "Rohan Roy" });
    await lead.getByRole("button", { name: "Send invitation" }).click();
    await expect(lead.getByText("Invitation sent.")).toBeVisible();

    await openCommunities(peer, "replacement");
    await peer.getByRole("article", { name }).getByRole("button", { name: "Accept invitation" }).click();
    await expect(peer.getByText("Response saved.")).toBeVisible();

    await lead.reload();
    await lead.getByText("Share a draft").click();
    await lead.getByLabel("Title").fill("Fictional abstract");
    await lead.getByLabel("Draft text").fill(abstract);
    await lead.getByRole("button", { name: "Send draft for review" }).click();
    await expect(lead.getByText("Draft sent for review.")).toBeVisible();

    await peer.reload();
    await peer.getByRole("link", { name: `Open ${name}` }).click();
    const draft = peer.getByRole("article", { name: "Fictional abstract" });
    await expect(draft.getByText(abstract)).toBeVisible();
    await draft.getByLabel("Review").selectOption("approve");
    await draft.getByRole("button", { name: "Save review" }).click();
    await expect(peer.getByText("Review saved.")).toBeVisible();

    await lead.reload();
    await lead.getByRole("button", { name: "Release revision 1" }).click();
    await lead.getByRole("dialog").getByRole("button", { name: "Release" }).click();
    await expect(lead.getByText("Released as version 1.")).toBeVisible();
    await peer.reload();
    await expect(peer.getByText("Released as version 1")).toBeVisible();

    await openCommunities(head, "hod");
    await expect(head.getByText(name)).toBeVisible();
    await expect(head.getByText(abstract)).toHaveCount(0);
    for (const width of [390, 1366]) {
      await peer.setViewportSize({ width, height: 900 });
      expect(await peer.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await peer.screenshot({ path: info.outputPath(`faculty-communities-${width}.png`), fullPage: true });
    }
  } finally {
    await Promise.all([lead.close(), peer.close(), head.close()]);
    try {
      const args = [fixtures.institution, name];
      const groups = "SELECT id FROM faculty_group WHERE institution_id=$1 AND name=$2";
      const drafts = `SELECT id FROM faculty_group_draft WHERE institution_id=$1 AND group_id IN (${groups})`;
      for (const table of ["faculty_group_release", "faculty_group_review", "faculty_group_draft_revision"]) {
        await owner.query(`DELETE FROM ${table} WHERE institution_id=$1 AND draft_id IN (${drafts})`, args);
      }
      await owner.query(`DELETE FROM faculty_group_draft WHERE institution_id=$1 AND group_id IN (${groups})`, args);
      await owner.query(`DELETE FROM faculty_group_post WHERE institution_id=$1 AND group_id IN (${groups})`, args);
      await owner.query(`DELETE FROM faculty_group_member WHERE institution_id=$1 AND group_id IN (${groups})`, args);
      await owner.query("DELETE FROM faculty_group WHERE institution_id=$1 AND name=$2", args);
    } finally { await owner.end(); }
  }
});
