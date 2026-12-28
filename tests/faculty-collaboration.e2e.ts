// covers: FC-023
import { expect, test, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

async function openSharing(page: Page, alias: "faculty" | "replacement" | "hod") {
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
  await page.goto(`/collaboration?institution=${fixtures.institution}&role=${alias === "hod" ? "hod" : "faculty"}`);
}

test("a teacher shares a question across departments after head approval, then revokes it", async ({ browser, baseURL }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Local test database required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const [a, b, c] = randomBytes(3);
  const extraHTTPHeaders = { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` };
  const lead = await browser.newPage({ baseURL, extraHTTPHeaders });
  const head = await browser.newPage({ baseURL, extraHTTPHeaders });
  const peer = await browser.newPage({ baseURL, extraHTTPHeaders, viewport: { width: 390, height: 844 } });
  const topic = `Fictional filters ${randomBytes(4).toString("hex")}`;
  const { rows: [{ id: leadId }] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")]);
  const { rows: [{ id: peerId }] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("replacement")]);
  // The colleague must teach outside the item's department for this journey, so pause any of their teaching rosters.
  const { rows: paused } = await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL RETURNING offering_id",
    [fixtures.institution, peerId]);
  const { rows: [{ id: question }] } = await owner.query("INSERT INTO bank_question(institution_id,owner_id,department_id,topic) VALUES($1,$2,$3,$4) RETURNING id",
    [fixtures.institution, leadId, fixtures.department, topic]);
  await owner.query("INSERT INTO bank_question_version(institution_id,question_id,version,prompt,marks) VALUES($1,$2,1,'Fictional: design a low-pass filter.',5)",
    [fixtures.institution, question]);
  try {
    await openSharing(lead, "faculty");
    await lead.getByLabel("Item").selectOption({ label: `Question: ${topic} (Electronics and Communication Engineering)` });
    await lead.locator('select[name="collaborator"]').selectOption({ label: "Rohan Roy" });
    await lead.getByLabel("Note for your colleague (optional)").fill("Fictional question for the joint lab.");
    await lead.getByRole("button", { name: "Share with colleague" }).click();
    await expect(lead.getByText("Sent to the department head for approval.")).toBeVisible();
    await openSharing(peer, "replacement");
    await expect(peer.getByText(topic)).toHaveCount(0);
    await openSharing(head, "hod");
    const request = head.getByRole("article", { name: topic });
    await request.getByLabel("Decision").selectOption("approve");
    await request.getByLabel("Reason").fill("Fictional joint lab course");
    await request.getByRole("button", { name: "Record sharing decision" }).click();
    await expect(head.getByText("Approved. Your colleague can now read it.")).toBeVisible();
    await peer.reload();
    const shared = peer.getByRole("article", { name: topic });
    await expect(shared.getByText("Fictional: design a low-pass filter.")).toBeVisible();
    await expect(shared.getByText("Shared by Riya Rao", { exact: false })).toBeVisible();
    for (const width of [390, 1366]) {
      await peer.setViewportSize({ width, height: width === 1366 ? 768 : 844 });
      expect(await peer.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await peer.screenshot({ path: info.outputPath(`faculty-collaboration-${width}.png`), fullPage: true });
    }
    await lead.reload();
    await lead.getByRole("article", { name: `${topic} with Rohan Roy` }).getByRole("button", { name: "Revoke access for Rohan Roy" }).click();
    await lead.getByRole("dialog").getByRole("button", { name: "Revoke access" }).click();
    await expect(lead.getByText("Access revoked.")).toBeVisible();
    await peer.reload();
    await expect(peer.getByText(topic)).toHaveCount(0);
  } finally {
    await Promise.all([lead.close(), head.close(), peer.close()]);
    try {
      await owner.query("DELETE FROM collaboration_share WHERE institution_id=$1 AND question_id=$2", [fixtures.institution, question]);
      await owner.query("DELETE FROM bank_question_version WHERE institution_id=$1 AND question_id=$2", [fixtures.institution, question]);
      await owner.query("DELETE FROM bank_question WHERE institution_id=$1 AND id=$2", [fixtures.institution, question]);
      await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND offering_id=ANY($3)",
        [fixtures.institution, peerId, paused.map(row => row.offering_id)]);
    } finally { await owner.end(); }
  }
});
