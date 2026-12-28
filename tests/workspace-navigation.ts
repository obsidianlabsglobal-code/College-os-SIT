import {expect, type Page} from "@playwright/test";

/** Opens a page from the menu as a person does: straight from the everyday pages, or by opening its group first (in the side menu
 * on a laptop, in the More sheet on a phone). */
export async function openWorkflow(page:Page, name:string | RegExp) {
  const link = await menuLink(page,name), before = page.url(), to = new URL((await link.getAttribute("href"))!, before);
  await link.click();
  // Until the new page is there the old one still answers: a menu opened on it would close under the reader's hand.
  await expect(page).toHaveURL(url => url.pathname === to.pathname && (url.href !== before || before === to.href));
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
  const link = menu.getByRole("link",{name,exact:true});
  // A page in a closed group is found by its written label: in the phone's sheet a hidden link would also be named by the hint under it.
  const words = typeof name === "string" ? new RegExp(`^${name.replace(/[.*+?^$()|[\]\\{}]/g,"\\$&")}$`) : name;
  const label = page.locator(".nx-link-text > span:first-child").filter({hasText:words});
  if (!await link.isVisible()) await menu.locator("details").filter({has:label}).locator("summary").click();
  await expect(link).toBeVisible();
  return link;
}

/** The charts, lists and reports of the person's role: from the menu's own link, in the same workspace. */
export async function openOverview(page:Page) {
  // The menu's own link: right after signing in the address of Today names no workspace yet, and every other page needs one.
  // Its parts are closed until one is opened; ?all=1 opens them all.
  await page.goto(`${(await page.locator("#workspace-navigation a[href^='/overview?']").first().getAttribute("href"))!}&all=1`);
  await expect(page.getByRole("heading",{name:"Full overview",level:1})).toBeVisible();
}
