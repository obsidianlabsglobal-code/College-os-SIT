// covers: OP-009
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string) => `/facilities?institution=${f.institution}&role=${role}`;
const slot = (hour: number) => `${new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date(Date.now() + 5 * 86400000))}T${hour}:00`;
async function fits(page: Page, name: string, info: { outputPath: (p: string) => string }, widths: number[][]) {
  for (const [width, height] of widths) {
    await page.setViewportSize({ width, height });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });
  }
}

test("the office approves a lab request into a lab that seats everyone, and cannot approve one that nothing fits", async ({ page }, info) => {
  const tag = randomUUID().slice(0, 6), small = randomUUID(), large = randomUUID();
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query(`INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity,room_type) VALUES ($1,$2,$3,'room','Fictional block',12,'lab'),
      ($1,$4,$5,'room','Fictional block',48,'lab')`, [f.institution, small, `Small lab ${tag}`, large, `Large lab ${tag}`]);
    await page.setExtraHTTPHeaders({ "x-forwarded-for": "198.19.202.167" });
    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    for (const [purpose, people, hour] of [[`Sensor workshop ${tag}`, "30", 10], [`Hackathon ${tag}`, "200", 14]] as const) {
      const form = page.getByRole("region", { name: "Request a room or lab" });
      await form.getByLabel("Room or lab").selectOption({ label: `Small lab ${tag}` });
      await form.getByLabel("Purpose").fill(purpose);
      await form.getByLabel("People expected").fill(people);
      await form.locator("input[name=start]").fill(slot(hour));
      await form.getByRole("button", { name: "Request booking" }).click();
      await expect(page.getByRole("article", { name: `Small lab ${tag} · ${purpose}` })).toContainText(`${people} expected`);
    }

    await signIn(page, "admin");
    await page.goto(at("admin"));
    const workshop = page.getByRole("article", { name: `Small lab ${tag} · Sensor workshop ${tag}` });
    await expect(workshop).toContainText("The room asked for does not fit; these rooms do.");
    await expect(workshop.getByLabel("Room")).toHaveValue(large);
    const hackathon = page.getByRole("article", { name: `Small lab ${tag} · Hackathon ${tag}` });
    await expect(hackathon).toContainText("No room of the right type is free with enough recorded seats at this time.");
    await hackathon.getByLabel("Decision").selectOption("approved");
    await hackathon.getByLabel("Reason").fill("Try it");
    await hackathon.getByRole("button", { name: "Record decision" }).click();
    await expect(hackathon.getByRole("alert")).toHaveText("This room does not have recorded seats for everyone expected.");
    await fits(page, "room-allocation-office", info, [[390, 844], [1366, 768], [1920, 1080]]);
    await workshop.getByLabel("Reason").fill("Moved to the large lab for 30 people");
    await workshop.getByRole("button", { name: "Record decision" }).click();
    await expect(page.getByRole("article", { name: `Large lab ${tag} · Sensor workshop ${tag}` })).toContainText("Approved");

    const use = page.getByRole("region", { name: "Room use · next 7 days" });
    await use.getByText("Record a room’s seats and type").click();
    await use.getByRole("combobox", { name: /^Room\b/ }).selectOption({ label: `Small lab ${tag}` });
    await use.getByLabel("Seats").fill("16");
    await use.getByLabel("Type").selectOption({ label: "Lab" });
    await use.getByRole("button", { name: "Save room details" }).click();
    await expect(use.getByRole("status")).toHaveText("Room details saved.");

    await signIn(page, "faculty");
    await page.goto(at("faculty"));
    const mine = page.getByRole("article", { name: `Large lab ${tag} · Sensor workshop ${tag}` });
    await expect(mine).toContainText(`Assigned by the office; you asked for Small lab ${tag}.`);
    await fits(page, "room-allocation-requester", info, [[390, 844], [1366, 768]]);
  } finally {
    await db.query("DELETE FROM facility_booking WHERE institution_id=$1 AND (resource_id=ANY($2) OR requested_resource_id=ANY($2))", [f.institution, [small, large]]);
    await db.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=ANY($2)", [f.institution, [small, large]]);
    await db.end();
  }
});
