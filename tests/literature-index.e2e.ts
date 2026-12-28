// covers: FC-022
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

// The server runs with NEXUS_LITERATURE_INDEX=fixture (playwright.config.ts): fictional records in the OpenAlex shape,
// never an outside service.
const doi = "10.5555/fixture.campus.1";
const title = "Fictional study of campus noise and attention";

test("a teacher's search also shows the external index with provenance, cites it and saves it to the library", async ({ browser, baseURL }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Local test database required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const [a, b, c] = randomBytes(3);
  const page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, viewport: { width: 390, height: 844 } });
  const cleanup = async () => {
    await owner.query("DELETE FROM publication WHERE institution_id=$1 AND doi=$2", [fixtures.institution, doi]);
    await owner.query(`DELETE FROM literature_index_search WHERE institution_id=$1 AND account_id=(SELECT id FROM "user" WHERE email=$2)`, [fixtures.institution, demoEmail("faculty")]);
  };
  await cleanup();
  try {
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    await page.goto(`/publications?institution=${fixtures.institution}&role=faculty`);
    const outside = page.getByRole("region", { name: "External index" });
    await expect(outside).toContainText("Test index: fictional records for local and pilot use.");

    const search = page.getByRole("form", { name: "Search publications" });
    await search.getByLabel("Keywords").fill("campus noise");
    await search.getByRole("button", { name: "Search" }).click();
    await expect(outside).toContainText("Sent: “campus noise”.");
    const record = outside.getByRole("article", { name: title });
    await expect(record.getByText("Open access", { exact: true })).toBeVisible();
    await expect(record).toContainText(/From Test index \(fictional records\), record W900000001, retrieved \d{2} [A-Z][a-z]{2} \d{4}, \d{1,2}:\d{2} [AP]M/);
    await expect(outside.getByRole("article", { name: "Fictional sensor networks for campus buildings" }).getByText("Access not confirmed")).toBeVisible();
    await record.getByText("Cite").click();
    await expect(record.getByText(`K. Menon and A. Pillai, “${title},” Fictional Journal of Learning Spaces, vol. 8, no. 1, pp. 11–24, 2024, doi: ${doi}.`)).toBeVisible();
    await expect(record.getByText(`Menon, K., & Pillai, A. (2024). ${title}. Fictional Journal of Learning Spaces, 8(1), 11–24. https://doi.org/${doi}`)).toBeVisible();

    await record.getByText("Save to the library").click();
    await record.getByRole("button", { name: "Save to library" }).click();
    await expect(record.getByText("Saved to the library with its source and retrieval time.")).toBeVisible();
    await page.reload();
    const library = page.getByRole("region", { name: /^Results/ });
    await expect(library.getByRole("article", { name: title })).toContainText(/Added by Riya Rao on .*, from Test index \(fictional records\) \(record W900000001, retrieved /);
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      await page.screenshot({ path: info.outputPath(`literature-index-${width}.png`), fullPage: true });
    }
  } finally {
    await page.close();
    try { await cleanup(); } finally { await owner.end(); }
  }
});
