// Exercises AI-010 (AI spending page), AI-015 (agent evaluation page), AI-011 and AI-017 (knowledge assistant and Ask AURA).
// Not run on the build computer (Chromium download blocked), so it carries no coverage marker.
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";

async function signIn(page: Page, person: string) {
  const [a, b, c] = randomBytes(3);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` });
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
}
async function noOverflow(page: Page) {
  for (const [width, height] of [[390, 844], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
}
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", dateStyle: "short" }).format(new Date());

test("the office sets an AI spending limit and reconciles a fictional provider statement from a phone", async ({ page }, info) => {
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  const reference = `Fictional statement ${randomUUID().slice(0, 6)}`;
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "admin");
    await page.goto(`/aura/agents?institution=${f.institution}&role=admin`);
    await page.getByRole("link", { name: "AI spending", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "AI spending" })).toBeVisible();
    await page.locator('select[name="feature"]').first().selectOption("study_tutor");
    await page.locator('select[name="period"]').first().selectOption("month");
    await page.locator('input[name="usd"]').fill("2.5");
    await page.getByRole("button", { name: "Save limit", exact: true }).click();
    await expect(page.getByText("Limit saved.")).toBeVisible();
    await expect(page.getByText("Study tutor explanations", { exact: true }).first()).toBeVisible();
    await page.locator('input[name="reference"]').fill(reference);
    await page.locator('input[name="provider"]').fill("Fictional AI provider");
    await page.locator('input[name="from"]').fill(today());
    await page.locator('input[name="to"]').fill(today());
    await page.locator('textarea[name="csv"]').fill(`request_id,date,model,input_tokens,output_tokens,amount_usd\nreq_e2e_${randomUUID().slice(0, 6)},${today()},fixture-model,10,2,0.0001`);
    await page.getByRole("button", { name: "Import and check", exact: true }).click();
    await expect(page.getByRole("heading", { name: `Statement ${reference}` })).toBeVisible();
    await expect(page.getByText("Billed but not recorded in NEXUS").first()).toBeVisible();
    await noOverflow(page);
    await page.screenshot({ path: info.outputPath("ai-spending.png"), fullPage: true });
    // Review every open difference; the statement then shows as reconciled.
    await page.setViewportSize({ width: 390, height: 844 });
    while (await page.getByRole("button", { name: "Save review", exact: true }).count()) {
      await page.locator('textarea[name="note"]').first().fill("Checked against the fictional provider export.");
      await page.getByRole("button", { name: "Save review", exact: true }).first().click();
      await expect(page.getByText("Review note saved.")).toBeVisible();
    }
    await expect(page.locator("#statement").getByText("Reconciled", { exact: true })).toBeVisible();
    await page.locator('select[name="feature"]').nth(1).selectOption("study_tutor");
    await page.locator('select[name="period"]').nth(1).selectOption("month");
    await page.getByRole("button", { name: "Remove limit", exact: true }).click();
    await expect(page.getByText("Limit removed.")).toBeVisible();
  } finally {
    await db.query("DELETE FROM aura_spend_cap WHERE institution_id=$1 AND feature='study_tutor' AND period='month'", [f.institution]);
    const { rows } = await db.query<{ id: string }>("SELECT id FROM aura_provider_statement WHERE institution_id=$1 AND reference=$2", [f.institution, reference]);
    for (const { id } of rows) for (const table of ["aura_reconciliation_item", "aura_statement_line"])
      await db.query(`DELETE FROM ${table} WHERE institution_id=$1 AND statement_id=$2`, [f.institution, id]);
    await db.query("DELETE FROM aura_provider_statement WHERE institution_id=$1 AND reference=$2", [f.institution, reference]);
    await db.end();
  }
});

test("the office runs the agent evaluation and the principal reads the stored results", async ({ browser, baseURL }, info) => {
  const office = await browser.newPage({ baseURL });
  try {
    await signIn(office, "admin");
    await office.goto(`/aura/evaluation?institution=${f.institution}&role=admin`);
    await expect(office.getByRole("heading", { level: 1, name: "Agent evaluation" })).toBeVisible();
    await office.getByRole("button", { name: "Run evaluation", exact: true }).click();
    await expect(office.getByText("Evaluation finished and saved.")).toBeVisible();
    await expect(office.getByText(/^\d+ of \d+ passed$/).first()).toBeVisible();
    await expect(office.getByText("Prompt injection", { exact: false }).first()).toBeVisible();
    await noOverflow(office);
    await office.screenshot({ path: info.outputPath("evaluation-office.png"), fullPage: true });
  } finally { await office.close(); }
  const principal = await browser.newPage({ baseURL });
  try {
    await signIn(principal, "principal");
    await principal.goto(`/aura/evaluation?institution=${f.institution}&role=principal`);
    await expect(principal.getByRole("heading", { name: /^Results from / })).toBeVisible();
    await expect(principal.getByRole("button", { name: "Run evaluation", exact: true })).toHaveCount(0);
    await principal.goto(`/aura/spend?institution=${f.institution}&role=principal`);
    await expect(principal.getByRole("heading", { level: 1, name: "AI spending" })).toBeVisible();
    await expect(principal.getByRole("button", { name: "Save limit", exact: true })).toHaveCount(0);
    await noOverflow(principal);
  } finally { await principal.close(); }
});

test("a student asks the knowledge assistant about an enrollment letter and sees cited sources and a draft request", async ({ page }, info) => {
  // Its own approved source, so the answer does not depend on what other tests left in the database.
  const owner = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  const policy = randomUUID();
  const person = async (alias: string) => (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
  const [admin, principal] = [await person("admin"), await person("principal")];
  await owner.query("INSERT INTO policy (institution_id,id,kind,title,audience,created_by) VALUES ($1,$2,'service',$3,'students',$4)",
    [f.institution, policy, `Enrollment letter requests ${policy.slice(0, 6)}`, admin]);
  await owner.query(`INSERT INTO policy_version (institution_id,policy_id,version,body,state,drafted_by,decided_by,decided_at,decision_reason)
    VALUES ($1,$2,1,'To get an enrollment letter, send a service request to the academic office; the letter is ready in two working days.','approved',$3,$4,now(),'Approved')`,
    [f.institution, policy, admin, principal]);
  try {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "student");
  await page.goto(`/aura/agents/knowledge-assistant?institution=${f.institution}&role=student`);
  await expect(page.getByRole("heading", { level: 1, name: "Institutional knowledge assistant" })).toBeVisible();
  await page.locator('textarea[name="question"]').fill("How do I get an enrollment letter?");
  await page.locator('input[name="purpose"]').fill("Fictional scholarship form");
  await page.getByRole("button", { name: "Prepare", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Result", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "What the approved sources say" })).toBeVisible();
  await expect(page.getByText("Needs an approved AI model", { exact: true })).toBeVisible();
  // A draft is offered only when an approved source answers and no letter request is open; it is discarded here.
  const discard = page.getByRole("button", { name: "Discard draft", exact: true });
  if (await discard.count()) {
    await expect(page.locator('textarea[name="draft.description"]')).toHaveValue(/Fictional scholarship form/);
    await discard.click();
    await expect(page.getByText("Draft discarded. Nothing was saved.")).toBeVisible();
  }
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath("knowledge-assistant.png"), fullPage: true });
  await page.goto(`/aura/ask?institution=${f.institution}&role=student&q=${encodeURIComponent("enrollment letter")}`);
  await expect(page.getByText(/No embedding model is approved/)).toBeVisible();
  await noOverflow(page);
  } finally {
    // Ask AURA stores the policy versions it quoted (AI-019); those citations go before the test policy does.
    await owner.query("DELETE FROM aura_ask_citation WHERE institution_id=$1 AND policy_id=$2", [f.institution, policy]);
    await owner.query("DELETE FROM policy_version WHERE institution_id=$1 AND policy_id=$2", [f.institution, policy]);
    await owner.query("DELETE FROM policy WHERE institution_id=$1 AND id=$2", [f.institution, policy]);
    await owner.end();
  }
});
