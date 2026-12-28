import {expect, type Page} from "@playwright/test";

/** Opens a page from the menu as a person does: straight from the everyday pages, or by opening its group first (in the side menu
 * on a laptop, in the More sheet on a phone). */
export async function openWorkflow(page:Page, name:string | RegExp) {
  await (await menuLink(page,name)).click();
}

/** The menu's link for a page, made visible: its group is opened when it sits in one. */
export async function menuLink(page:Page, name:string | RegExp) {
  const nav = page.getByRole("navigation",{name:"Campus workflows"});
  await expect(nav).toBeVisible();
  const primary = nav.getByRole("link",{name,exact:true});
  if (await primary.isVisible()) return primary;
  const more = nav.getByRole("button",{name:"More",exact:true});
  const phone = await more.isVisible();
  if (phone) await more.click();
  const menu = phone ? page.getByRole("dialog").getByRole("navigation",{name:"More workflows"}) : nav;
  const link = menu.getByRole("link",{name,exact:true}), hidden = page.getByRole("link",{name,exact:true,includeHidden:true});
  if (!await link.isVisible()) await menu.locator("details").filter({has:hidden}).locator("summary").click();
  await expect(link).toBeVisible();
  return link;
}

/** The charts, lists and reports of the person's role: the same workspace as the page they are on. */
export async function openOverview(page:Page) {
  // Its parts are closed until one is opened; ?all=1 opens them all.
  const search = new URL(page.url()).searchParams; search.set("all", "1");
  await page.goto(`/overview?${search}`);
  await expect(page.getByRole("heading",{name:"Full overview",level:1})).toBeVisible();
}
