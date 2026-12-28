// covers: TO-004, TO-005
// The Transport page says how far trips are made, which days are left out and why; the office cancels a new holiday's trips in one
// press and turns automatic trips off and on; a rider sees the holiday by name. 390 px and 1366x768.
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { changeTransportCatalog } from "../lib/transport/catalog";
import { fictionalTransportRoutes } from "../lib/transport/demo-fixtures";
import { changeTransportTrip } from "../lib/transport/trips";
import { tripDays } from "../lib/transport/week-trips";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

const sizes = [{ width: 390, height: 844, ip: "198.19.209.11" }, { width: 1366, height: 768, ip: "198.19.209.12" }];
for (const { ip, ...size } of sizes) test(`trips make themselves around a holiday at ${size.width} px`, async ({ page, browser }) => {
  test.skip(process.env.NEXUS_TRANSPORT_LOCAL_TEST !== "1" || process.env.NEXUS_TRANSPORT_LIVE_ENABLED !== "true", "Explicit live transport local test mode.");
  test.setTimeout(180_000);
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), i = f.institution;
  const gate = await grantFakeTransportOffice(owner), office: Scope = { institution: i, account: gate.account, role: "transport" };
  const code = `W${randomUUID().slice(0, 6)}`, title = `Fictional bus ${code}`, holiday = `Fictional holiday ${code}`;
  const student: Scope = { institution: i, role: "student", account: (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")])).rows[0]!.id };
  const choice = (await owner.query<{ route_id: string; stop_id: string }>("SELECT route_id,stop_id FROM transport_choice WHERE institution_id=$1 AND student_id=$2", [i, student.account])).rows[0];
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const day = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const signIn = async (p: typeof page, alias: string) => {
    await p.goto("/login");
    await p.getByLabel("Email").fill(demoEmail(alias));
    await p.getByLabel("Password").fill(demoPassword);
    await p.getByRole("button", { name: "Sign in" }).click();
    await expect(p.getByRole("button", { name: "Your account" })).toBeVisible();
  };
  await page.setViewportSize(size);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": ip });
  try {
    const route = await changeTransportCatalog(office, { operation: "create-route", code, title: "Fictional week route", direction: "inbound" });
    await changeTransportCatalog(office, { operation: "publish-stops", route, expected: 0, stops: fictionalTransportRoutes[0].stops });
    const vehicle = await changeTransportCatalog(office, { operation: "create-vehicle", title, seats: 40, capacity: 40 });
    for (let n = 1; n <= 6; n++) await changeTransportCatalog(office, { operation: "create-schedule", route, vehicle, weekday: new Date(`${day(n)}T00:00:00Z`).getUTCDay() || 7, departure: "07:20" });
    const stop = (await owner.query<{ id: string }>("SELECT stop_id AS id FROM transport_route_stop WHERE route_id=$1 ORDER BY stop_order LIMIT 1", [route])).rows[0]!.id;
    await changeTransportCatalog(student, { operation: "student-choice", route, stop });

    await signIn(page, "replacement");
    await page.goto(`/transport?institution=${i}&role=transport`);
    const panel = page.getByRole("region", { name: "Trips for the next 7 days" });
    // Today has no service of its own, so nothing is missing before tomorrow.
    await expect(panel.getByText(`No trips after ${tripDays([day(0)])}.`)).toBeVisible();
    await panel.getByRole("button", { name: "Create trips for the next 7 days" }).click();
    await expect(panel.getByText(`Trips are made up to ${tripDays([day(6)])}.`)).toBeVisible();
    await expect(panel.getByText("Next check tonight.")).toBeVisible();
    await expect(panel.getByRole("list", { name: "Trips on each day" }).getByRole("listitem")).toHaveCount(7);

    await owner.query("INSERT INTO calendar_entry(institution_id,title,kind,starts_on,ends_on,created_by) VALUES($1,$2,'holiday',$3,$3,$4)", [i, holiday, day(2), gate.account]);
    await page.reload();
    const offer = panel.getByRole("group", { name: `Trips on a holiday: ${holiday}` });
    await expect(offer.getByText("1 trip still planned on a holiday")).toBeVisible();
    await offer.getByRole("button", { name: "Cancel 1 trip" }).click();
    await page.getByRole("button", { name: "Cancel trips and tell riders" }).click();
    await expect(offer).toHaveCount(0);
    await expect(panel.getByText(`${tripDays([day(2)])}: ${holiday}`)).toBeVisible();

    await panel.getByRole("button", { name: "Turn off automatic trips" }).click();
    await expect(panel.getByText("Make trips automatically: Off")).toBeVisible();
    await panel.getByRole("button", { name: "Turn on automatic trips" }).click();
    await expect(panel.getByText("Make trips automatically: On")).toBeVisible();
    const low = await panel.getByRole("button").evaluateAll(all => all.filter(b => b.getClientRects().length && b.getBoundingClientRect().height < 44).length);
    expect(low, "every button is at least 44 px high").toBe(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width);
    await panel.screenshot({ path: `test-results/week-trips-${size.width}.png` });

    // The same holiday today: the rider reads why there is no bus.
    await changeTransportTrip(office, { operation: "create-week-trips" });
    await owner.query("UPDATE calendar_entry SET starts_on=$3 WHERE institution_id=$1 AND title=$2", [i, holiday, today]);
    await owner.query("INSERT INTO transport_schedule(institution_id,route_id,revision,vehicle_id,weekday,departure) SELECT $1,$2,1,$3,$4,'07:20' WHERE NOT EXISTS (SELECT 1 FROM transport_schedule WHERE route_id=$2 AND weekday=$4 AND active)",
      [i, route, vehicle, new Date(`${today}T00:00:00Z`).getUTCDay() || 7]);
    const context = await browser.newContext({ viewport: size, extraHTTPHeaders: { "x-forwarded-for": ip } }), rider = await context.newPage();
    await signIn(rider, "student");
    await rider.goto(`/transport?institution=${i}&role=student`);
    await expect(rider.getByText(`No buses today: ${holiday}`)).toBeVisible();
    await expect(rider.getByRole("list", { name: "Days with no buses" }).getByText(tripDays([day(2)]))).toBeVisible();
    expect(await rider.evaluate(() => document.documentElement.scrollWidth)).toBe(size.width);
    await context.close();
  } finally {
    await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND route_id IN (SELECT id FROM transport_route WHERE institution_id=$1 AND code=$2)", [i, code]);
    await owner.query("DELETE FROM transport_trip_setting WHERE institution_id=$1", [i]);
    await owner.query("DELETE FROM calendar_entry WHERE institution_id=$1 AND title=$2", [i, holiday]);
    await clearTransportFixture(owner, [code], [title], gate);
    if (choice) await owner.query("INSERT INTO transport_choice(institution_id,student_id,route_id,stop_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING", [i, student.account, choice.route_id, choice.stop_id]);
    await owner.end();
  }
});
