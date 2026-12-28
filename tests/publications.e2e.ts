// covers: FC-022
import { expect, test } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

test("a teacher adds a publication with provenance, finds it by keyword and copies its citations", async ({ browser, baseURL }, info) => {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Local test database required.");
  const owner = new Client({ connectionString: url });
  await owner.connect();
  const [a, b, c] = randomBytes(3);
  const tag = randomBytes(4).toString("hex");
  const title = `Fictional FC-022 e2e ${tag} campus noise mapping`;
  const page = await browser.newPage({ baseURL, extraHTTPHeaders: { "x-forwarded-for": `198.${18 + a % 2}.${b}.${c}` }, viewport: { width: 390, height: 844 } });
  try {
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    await page.goto(`/growth?institution=${fixtures.institution}&role=faculty`);
    await page.getByRole("link", { name: "Search and cite the department publication library" }).click();
    await expect(page.getByRole("heading", { name: "Publication library" })).toBeVisible();

    const form = page.getByRole("region", { name: "Add a publication" });
    await form.getByLabel("Title").fill(title);
    await form.getByLabel("Authors").fill("Rao, Riya; Sen, Asha");
    await form.getByLabel("Year", { exact: true }).fill("2025");
    await form.getByLabel("Journal, conference or publisher").fill("Fictional Acoustics Letters");
    await form.getByLabel("Pages (optional)").fill("3-9");
    await form.getByLabel("DOI or https link").fill(`10.5555/e2e.${tag}`);
    await form.getByRole("button", { name: "Add to library" }).click();
    await expect(page.getByText("Publication added to the library.")).toBeVisible();

    const search = page.getByRole("form", { name: "Search publications" });
    await search.getByLabel("Keywords").fill(`${tag} noise`);
    await search.getByRole("button", { name: "Search" }).click();
    await expect(page.getByRole("heading", { name: "Results (1)" })).toBeVisible();
    const entry = page.getByRole("article", { name: title });
    await expect(entry.getByText("Added by Riya Rao on")).toBeVisible();
    await entry.getByText("Cite").click();
    await expect(entry.getByText(`R. Rao and A. Sen, “${title},” Fictional Acoustics Letters, pp. 3–9, 2025, doi: 10.5555/e2e.${tag}.`)).toBeVisible();
    await expect(entry.getByText(`Rao, R., & Sen, A. (2025). ${title}. Fictional Acoustics Letters, 3–9. https://doi.org/10.5555/e2e.${tag}`)).toBeVisible();
    for (const width of [390, 1366]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({ path: info.outputPath(`publications-${width}.png`), fullPage: true });
    }
  } finally {
    await page.close();
    try { await owner.query("DELETE FROM publication WHERE institution_id=$1 AND title=$2", [fixtures.institution, title]); } finally { await owner.end(); }
  }
});
