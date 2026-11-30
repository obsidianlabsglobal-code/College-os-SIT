import { expect, test } from "@playwright/test";
import { demoEmail, demoPassword, fixtures } from "../scripts/fixtures";

for (const width of [390, 1366]) {
  // covers: CL-002, CL-003, CL-004, CL-006, CL-007, CL-020
  test(`category-compatible club proposal templates at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height:width === 390 ? 844 : 768 });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.44.${width === 390 ? 39 : 136}` });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("faculty"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button",{name:"Sign in",exact:true}).click();
    await expect(page.getByRole("button",{name:"Sign out",exact:true})).toBeVisible();
    await page.goto(`/clubverse?institution=${fixtures.institution}&role=faculty&q=Catalog+rehearsal`);
    const form = page.locator("section").filter({has:page.getByRole("heading",{name:"Create club",exact:true})});
    await expect(form).toBeVisible();
    const category = form.getByRole("combobox",{name:"Category",exact:true});
    const template = form.getByRole("combobox",{name:"Template (optional)",exact:true});
    await expect(category).toBeEnabled();
    await category.selectOption({label:"Technical and engineering"});
    await expect(template.getByRole("option",{name:"Technical society"})).toHaveCount(1);
    await template.selectOption({label:"Technical society"});
    await category.selectOption({label:"Academic and research"});
    await expect(template).toHaveValue("");
    await expect(template.getByRole("option",{name:"Technical society"})).toHaveCount(0);
    await expect(template.getByRole("option",{name:"Academic community"})).toHaveCount(1);
    await category.selectOption({label:"Faculty and staff"});
    await expect(template).toHaveValue("");
    await expect(form.getByText("Membership is limited to faculty.")).toBeVisible();
    await expect(form.getByLabel("Audience")).toHaveCount(0);
    await template.selectOption({label:"Faculty club"});
    await expect(form.getByText("Membership is limited to faculty.")).toBeVisible();
    await expect(form.getByLabel("Audience")).toHaveCount(0);
    await category.selectOption({label:"Entrepreneurship and professional"});
    await expect(template.getByRole("option",{name:"Entrepreneurship cell"})).toHaveCount(1);
    await template.selectOption({label:"Professional chapter"});
    await expect(form.getByRole("textbox",{name:/Professional organization/})).toHaveAttribute("required","");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path:info.outputPath(`club-catalog-${width}.png`),fullPage:true });
  });
}
