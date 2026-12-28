// covers: SL-011
import "../scripts/environment";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { signOut } from "./sign-out";
import { heightOf } from "./support/size";

async function signIn(page: Page, person: string) {
  if (await page.getByRole("button", { name: "Your account" }).isVisible()) await signOut(page);
  await page.goto("/login");
  await page.getByLabel("Email").fill(demoEmail(person));
  await page.getByLabel("Password").fill(demoPassword);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
}
const at = (role: string, path: string) => `${path}?institution=${f.institution}&role=${role}`;
const noOverflow = async (page: Page, width: number) => expect(await page.evaluate(() => document.documentElement.scrollWidth), `no horizontal overflow at ${width} px`).toBe(width);

test("a member chooses notifications per kind and channel and reads only their own delivery history on phone and laptop", async ({ page }, testInfo) => {
  const tag = randomUUID().slice(0, 6);
  const db = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    const { rows: [student] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")]);
    const { rows: [faculty] } = await db.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("faculty")]);
    const { rows: [letter] } = await db.query("INSERT INTO case_record (institution_id,kind,subject_id,opened_by,title,body) VALUES ($1,'letter',$2,$2,$3,'Fictional') RETURNING id",
      [f.institution, student.id, `Leave request ${tag}`]);
    const { rows: [event] } = await db.query("INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$2,$3,'case.opened') RETURNING id", [f.institution, student.id, letter.id]);
    await db.query("INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title) VALUES ($1,$2,$3,'case',$4,$5)",
      [f.institution, student.id, event.id, letter.id, `Letter received ${tag}`]);
    await db.query("INSERT INTO push_message (institution_id,account_id,title,body,url,kind) VALUES ($1,$2,$3,'','/transport',$4)", [f.institution, student.id, `Bus approaching ${tag}`, "bus"]);
    await db.query("UPDATE push_message SET phone_state='sent',phone_attempted_at=now(),fetched_at=now() WHERE title=$1", [`Bus approaching ${tag}`]);
    await db.query("INSERT INTO push_message (institution_id,account_id,title,body,url) VALUES ($1,$2,$3,'','/transport')", [f.institution, faculty.id, `Driver report ${tag}`]);

    await db.query(`INSERT INTO channel_setting (institution_id,changed_by,quick_alerts) VALUES ($1,$2,false) ON CONFLICT (institution_id) DO UPDATE SET quick_alerts=false`, [f.institution, faculty.id]);

    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, "student");
    await page.goto(at("student", "/settings"));
    await page.getByRole("link", { name: "Notifications and delivery history" }).click();
    await expect(page.getByRole("heading", { name: "Notifications", level: 1 })).toBeVisible();
    const receive = page.getByRole("region", { name: "What you receive" });
    await receive.getByRole("group", { name: "Cases and requests" }).getByLabel("In the app").uncheck();
    await expect(receive.getByRole("group", { name: "Bus approaching your stop" }).getByLabel("On your phone")).toBeChecked();
    // Loan reminders are prepared at night, when no phone is woken: no phone switch, plainly the app only, on a server where alerts do not go
    // out through the day (this college's switch is off below). The held book is sent at once.
    const loans = receive.getByRole("group", { name: "Library books and borrowed equipment" });
    await expect(loans).toContainText("In the app only");
    await expect(loans.getByLabel("On your phone")).toHaveCount(0);
    await expect(receive.getByRole("group", { name: "ready to collect" }).getByLabel("On your phone")).toBeVisible();
    await receive.getByRole("button", { name: "Save notification choices" }).click();
    await expect(receive.getByRole("status")).toHaveText("Notification choices saved.");
    await page.reload();
    await expect(receive.getByRole("group", { name: "Cases and requests" }).getByLabel("In the app")).not.toBeChecked();
    await expect(receive.getByRole("group", { name: "Bus approaching your stop" }).getByLabel("On your phone")).toBeChecked();

    const cards = page.getByRole("list", { name: "Delivery history" });
    await expect(cards).toBeVisible();
    await expect(cards.getByRole("listitem").filter({ hasText: `Letter received ${tag}` })).toContainText("Hidden: you turned this off");
    await expect(cards.getByRole("listitem").filter({ hasText: `Bus approaching ${tag}` })).toContainText("Shown on your phone");
    await expect(page.getByText(`Driver report ${tag}`)).toHaveCount(0);
    for (const link of await cards.getByRole("link").all()) expect(await heightOf(link)).toBeGreaterThanOrEqual(44);
    await noOverflow(page, 390);
    await page.screenshot({ path: testInfo.outputPath("notifications-390.png"), fullPage: true });

    await page.setViewportSize({ width: 1366, height: 768 });
    const table = page.getByRole("table", { name: "Delivery history" });
    await expect(table).toBeVisible();
    await expect(cards).toBeHidden();
    await expect(table.getByRole("row").filter({ hasText: `Bus approaching ${tag}` })).toContainText("Phone");
    await expect(table.getByRole("row").filter({ hasText: `Letter received ${tag}` })).toContainText("In the app");
    await noOverflow(page, 1366);
    await page.screenshot({ path: testInfo.outputPath("notifications-1366.png"), fullPage: true });

    // Muting phone alerts keeps the in-app record; a later message is recorded as muted for the phone.
    await receive.getByRole("group", { name: "Bus approaching your stop" }).getByLabel("On your phone").uncheck();
    await receive.getByRole("button", { name: "Save notification choices" }).click();
    await expect(receive.getByRole("status")).toHaveText("Notification choices saved.");
    await db.query("INSERT INTO push_message (institution_id,account_id,title,body,url,kind) VALUES ($1,$2,$3,'','/transport','bus')", [f.institution, student.id, `Bus again ${tag}`]);
    await page.reload();
    await expect(table.getByRole("row").filter({ hasText: `Bus again ${tag}` })).toContainText("Not sent to your phone: you turned this off");

    await signIn(page, "faculty");
    await page.goto(at("faculty", "/notifications"));
    await expect(page.getByText(`Driver report ${tag}`).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByText(`Letter received ${tag}`)).toHaveCount(0);
    await expect(page.getByText(`Bus approaching ${tag}`)).toHaveCount(0);
  } finally {
    await db.query("UPDATE channel_setting SET quick_alerts=true WHERE institution_id=$1", [f.institution]);
    await db.query("DELETE FROM push_message WHERE title LIKE $1", [`% ${tag}`]);
    const ids = (await db.query("SELECT id FROM case_record WHERE institution_id=$1 AND title=$2", [f.institution, `Leave request ${tag}`])).rows.map(r => r.id);
    await db.query("DELETE FROM notification WHERE institution_id=$1 AND entity_id=ANY($2)", [f.institution, ids]);
    await db.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [f.institution, ids]);
    await db.query("DELETE FROM case_record WHERE institution_id=$1 AND id=ANY($2)", [f.institution, ids]);
    await db.query("DELETE FROM account_preference WHERE institution_id=$1", [f.institution]);
    await db.end();
  }
});
