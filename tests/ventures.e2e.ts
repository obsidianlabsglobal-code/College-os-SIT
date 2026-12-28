// Exercises the startup idea, incubation and invention disclosure workflows (registry rows CR-022, CR-023 and CR-035) on
// app/ventures. Not run on the build computer (Chromium download blocked); no coverage tag until it runs.
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function open(browser: Browser, baseURL: string | undefined, alias: string, role: string, width: number) {
  const [a, b, c] = randomBytes(3);
  const page = await browser.newPage({ baseURL, reducedMotion: "reduce", viewport: { width, height: width === 390 ? 844 : 768 },
    extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` } });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(alias));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
  await page.goto(`/ventures?institution=${f.institution}&role=${role}`);
  return page;
}
// Each form keeps its own "Saved." status, so wait on the status of the form that holds the button. A step that moves
// the record on (start a review, record a decision, file) removes its own form; then the state the later steps check is
// the result, and an error would have kept the form on the page with its message.
const form = (scope: Locator, button: string) => scope.locator("form").filter({ has: scope.page().getByRole("button", { name: button, exact: true }) });
async function save(scope: Locator, button: string, confirm?: string) {
  const target = form(scope, button);
  await target.getByRole("button", { name: button, exact: true }).click();
  if (confirm) await scope.page().getByRole("dialog").getByRole("button", { name: confirm, exact: true }).click();
  // ActionForm renames the submit button while saving. Wait until the label is stable before testing removal.
  await expect(scope.locator('form[aria-busy="true"]')).toHaveCount(0);
  await expect(async () => {
    if (await target.count() === 0) return;
    await expect(target.getByRole("alert")).toHaveCount(0, { timeout: 250 });
    await expect(target.getByRole("status")).toHaveText("Saved.", { timeout: 250 });
  }).toPass({ timeout: 8_000 });
}
async function noOverflow(page: Page) {
  for (const width of [390, 1366]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }
}

test("founders record a private idea, apply for incubation, and an inventor files a disclosure the principal decides", async ({ browser, baseURL }, info) => {
  test.setTimeout(180000);
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw Error("Local fixtures required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const tag = randomUUID().slice(0, 8), title = `Fictional idea ${tag}`, invention = `Fictional invention ${tag}`;
  const student = await open(browser, baseURL, "student", "student", 390);
  const peer = await open(browser, baseURL, "outsider", "student", 390);
  const admin = await open(browser, baseURL, "admin", "admin", 1366);
  const principal = await open(browser, baseURL, "principal", "principal", 1366);
  try {
    // The student records the idea privately and completes the ownership declaration.
    const ideas = student.getByRole("region", { name: "My startup ideas" });
    const create = ideas.locator("details:has(> summary:text-is('Record a new idea'))");
    await create.locator("summary").click();
    await create.getByLabel("Idea name").fill(title);
    await create.getByLabel("Summary").fill("A fictional low-cost soil sensor.");
    await create.getByRole("button", { name: "Save idea privately" }).click();
    const card = ideas.getByRole("article", { name: title });
    await expect(card.getByText("Private to the founders", { exact: true })).toBeVisible();
    await expect(card.getByRole("list", { name: "Still needed" })).toBeVisible();
    await card.getByText("Edit the idea and ownership declaration").click();
    await card.getByLabel("Were college labs, equipment or other college resources used?").selectOption("no");
    await card.getByLabel("Was any college or grant funding used?").selectOption("no");
    await card.getByLabel("Does this idea come from a faculty research project?").selectOption("no");
    await save(card, "Save idea");
    await card.getByText("Describe your contribution").click();
    await card.getByLabel("Your contribution").fill("Concept and firmware");
    await save(card, "Save contribution");
    await card.getByText("Invite a co-founder").click();
    await card.getByLabel("College email").fill(demoEmail("outsider"));
    await card.getByRole("button", { name: "Send invitation" }).click();
    await expect(card.getByText("Invitation pending")).toBeVisible();

    // The co-founder sees only the title until accepting, then describes their contribution.
    await peer.reload();
    const peerCard = peer.getByRole("article", { name: title });
    await expect(peerCard.getByText("A fictional low-cost soil sensor.")).toHaveCount(0);
    await peerCard.getByRole("button", { name: "Accept invitation" }).click();
    await expect(peerCard.getByText("A fictional low-cost soil sensor.")).toBeVisible();
    await peerCard.getByText("Describe your contribution").click();
    await peerCard.getByLabel("Your contribution").fill("Enclosure design");
    await save(peerCard, "Save contribution");

    // The office cannot see the idea until the owner shares it with the incubation cell.
    await admin.reload();
    await expect(admin.getByRole("article", { name: title })).toHaveCount(0);
    await student.reload();
    await card.getByText("Choose who else can see this idea").click();
    await card.getByLabel("Share with the incubation cell (office and principal)").check();
    await save(card, "Save sharing choice");
    await expect(card.getByText("Shared with the incubation cell", { exact: true })).toBeVisible();
    await student.reload();
    await expect(card.getByText("Shared with the incubation cell", { exact: true })).toBeVisible();
    await expect(card.getByRole("list", { name: "Still needed" })).toHaveCount(0);
    await card.getByText("Apply to the incubation cell").click();
    await card.getByLabel("What you are asking the incubation cell for").fill("Lab time and a mentor.");
    await card.getByRole("button", { name: "Submit application" }).click();
    await expect(card.locator(".tag", { hasText: "Submitted" })).toBeVisible();

    // The office records a decision with a reason and sets a milestone.
    await admin.reload();
    const cell = admin.getByRole("article", { name: title });
    await save(cell, "Start review");
    await admin.reload();
    await cell.getByText("Record a decision").click();
    await cell.locator("select[name=decision]").selectOption("accepted");
    await cell.getByLabel("Reason", { exact: true }).fill("Clear need and a tested prototype.");
    await save(cell, "Record decision", "Record");
    await admin.reload();
    await cell.getByText("Add a milestone").click();
    await cell.getByLabel("Milestone", { exact: true }).fill("Customer interviews");
    await cell.getByLabel("Due date").fill("2099-01-15");
    await save(cell, "Add milestone");
    await expect(admin.getByRole("table", { name: "Shared ideas" })).toBeVisible();

    // The founders see the status, the reason and the milestone, and send evidence.
    // The office's milestone form leaves the page as it saves; reload the founder's page until the milestone shows.
    await expect(async () => {
      await student.reload();
      await expect(card.getByRole("list", { name: `Milestones for ${title}` })).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await expect(card.locator(".tag", { hasText: "Accepted into incubation" })).toBeVisible();
    await expect(card.getByText("Clear need and a tested prototype.").first()).toBeVisible();
    await card.getByText("Send evidence for Customer interviews").click();
    await card.getByLabel("Evidence", { exact: true }).fill("Twelve fictional interview notes.");
    await save(card, "Send evidence");
    for (const page of [student, admin]) await noOverflow(page);
    await card.screenshot({ path: info.outputPath("venture-student.png") });

    // An invention disclosure goes privately to the principal, who records an assessment and a decision.
    const ip = student.getByRole("region", { name: "Invention disclosures" });
    const start = ip.locator("details:has(> summary:text-is('Start a disclosure'))");
    await start.locator("summary").click();
    await start.getByLabel("Invention title").fill(invention);
    await start.getByLabel("Description").fill("A fictional folded antenna.");
    await start.getByRole("button", { name: "Save draft" }).click();
    const draft = ip.getByRole("article", { name: invention });
    await draft.getByText("Edit the disclosure").click();
    await draft.getByLabel("Was it already published, presented or shown in public?").selectOption("no");
    await draft.getByLabel("Funding source").fill("None");
    await save(draft, "Save disclosure");
    await student.reload();
    await save(draft, "File for review", "File");
    await expect(async () => {
      await student.reload();
      await expect(draft.getByText("Filed for review")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await admin.reload();
    await expect(admin.getByRole("article", { name: invention })).toHaveCount(0);

    await principal.reload();
    const review = principal.getByRole("region", { name: "Invention disclosures to review" }).getByRole("article", { name: invention });
    await review.getByText("Record assessment and decision").click();
    await review.locator("select[name=decision]").selectOption("protect");
    await review.getByLabel("Assessment").fill("The tuning method appears novel.");
    await save(review, "Record decision", "Record");
    // The principal's form leaves the page as the decision is saved; reload the student's page until it shows.
    await expect(async () => {
      await student.reload();
      await expect(draft.getByText("Recommended for protection")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 15_000 });
    await expect(draft.getByText("The tuning method appears novel.")).toBeVisible();
    for (const page of [peer, principal, student]) await noOverflow(page);
  } finally {
    await Promise.all([student, peer, admin, principal].map(page => page.close()));
    try {
      const ideaIds = (await owner.query<{ id: string }>("SELECT id FROM startup_idea WHERE institution_id=$1 AND title=$2", [f.institution, title])).rows.map(r => r.id);
      const apps = `SELECT id FROM incubation_application WHERE institution_id=$1 AND idea_id=ANY($2::uuid[])`;
      await owner.query(`DELETE FROM incubation_event WHERE institution_id=$1 AND application_id IN (${apps})`, [f.institution, ideaIds]);
      await owner.query(`DELETE FROM incubation_milestone WHERE institution_id=$1 AND application_id IN (${apps})`, [f.institution, ideaIds]);
      await owner.query("DELETE FROM incubation_application WHERE institution_id=$1 AND idea_id=ANY($2::uuid[])", [f.institution, ideaIds]);
      await owner.query("DELETE FROM startup_idea_member WHERE institution_id=$1 AND idea_id=ANY($2::uuid[])", [f.institution, ideaIds]);
      await owner.query("DELETE FROM startup_idea WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, ideaIds]);
      const ips = (await owner.query<{ id: string }>("SELECT id FROM ip_disclosure WHERE institution_id=$1 AND title=$2", [f.institution, invention])).rows.map(r => r.id);
      await owner.query("DELETE FROM ip_inventor WHERE institution_id=$1 AND disclosure_id=ANY($2::uuid[])", [f.institution, ips]);
      await owner.query("DELETE FROM ip_disclosure WHERE institution_id=$1 AND id=ANY($2::uuid[])", [f.institution, ips]);
    } finally { await owner.end(); }
  }
});
