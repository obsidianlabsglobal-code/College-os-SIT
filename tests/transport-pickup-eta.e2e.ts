// covers: TR-011
import "../scripts/environment";
import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { demoEmail, demoPassword, fixtures as f } from "../scripts/fixtures";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";
import { changeTransportCatalog, transportCatalog } from "../lib/transport/catalog";
import { changeTransportTrip } from "../lib/transport/trips";
import { publishFictionalTransportPosition } from "../lib/transport/telemetry";
import { saveTransportPreferences } from "../lib/transport/pickup-alerts";
import { fictionalTransportRoutes } from "../lib/transport/demo-fixtures";

test("phone-width Chromium shows the estimated time to the student's pickup stop from the fictional fixture", async ({ browserName, page }, info) => {
  test.skip(browserName !== "chromium" || process.env.NEXUS_TRANSPORT_LOCAL_TEST !== "1", "Explicit fictional transport browser fixture.");
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const gate = await grantFakeTransportOffice(owner);
  const office = { institution: f.institution, account: gate.account, role: "transport" } as const;
  const student = { institution: f.institution, role: "student", account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("student")])).rows[0].id } as const;
  const tag = randomUUID().slice(0, 7), routeCode = "ETA" + tag, title = "Fictional pickup bus " + tag;
  let trip = "";
  // The 5-minute line shows only for a rider who opted into arrival reminders; restore the demo student's saved choice afterwards.
  const { rows: [saved] } = await owner.query("SELECT phone_alerts,arrival_reminders,notice_language FROM transport_rider_preference WHERE institution_id=$1 AND student_id=$2", [f.institution, student.account]);
  try {
    await saveTransportPreferences(student, { locale: "en", phoneAlerts: false, arrivalReminders: true });
    const route = await changeTransportCatalog(office, { operation: "create-route", code: routeCode, title, direction: "inbound" });
    await changeTransportCatalog(office, { operation: "publish-stops", route, expected: 0, stops: fictionalTransportRoutes[0].stops.slice(0, 2).map((stop, i) => ({ ...stop, offset: i * 4 })) });
    const vehicle = await changeTransportCatalog(office, { operation: "create-vehicle", title, seats: 36, capacity: 40 });
    const schedule = await changeTransportCatalog(office, { operation: "create-schedule", route, vehicle, weekday: 3, departure: "07:20" });
    const pickup = (await transportCatalog(student))!.routes.find(r => r.id === route)!.stops[1];
    await changeTransportCatalog(student, { operation: "student-choice", route, stop: pickup.id });
    trip = await changeTransportTrip(office, { operation: "create-trip", schedule, day: "2026-12-02", mode: "simulated" });
    await changeTransportTrip(office, { operation: "start-trip", trip });
    const approach = fictionalTransportRoutes[0].stops[0];
    await publishFictionalTransportPosition(office, { trip, fix: { observedAt: new Date().toISOString(), lat: approach.lat, lon: approach.lon, accuracy: 8, speedKmh: 0 } });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": `198.18.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}` });
    await page.goto("/login");
    await page.getByLabel("Email").fill(demoEmail("student"));
    await page.getByLabel("Password").fill(demoPassword);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page.getByRole("button", { name: "Your account" })).toBeVisible();
    await page.goto(`/transport?institution=${f.institution}&role=student`);
    const sheet = page.getByRole("region", { name: "Active bus trip" });
    const stopName = pickup.label.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
    await expect(sheet.getByText(new RegExp(`^(Arrives|Now arriving) at ${stopName} at \\d{1,2}:\\d{2}`))).toBeVisible();
    await expect(sheet.getByText("No live ETA", { exact: true })).toHaveCount(0);
    await expect(sheet.getByText("Your pickup", { exact: true })).toBeVisible();
    await expect(page.getByText("Your bus is estimated about 5 minutes away.")).toBeVisible();
    await expect(page.getByText("Simulated signal", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
    await page.screenshot({ path: info.outputPath("chromium-pickup-eta-390.png"), fullPage: true });
  } finally {
    if (trip) {
      for (const t of ["transport_pickup_alert", "transport_boarding", "transport_position", "transport_trip_rider"])
        await owner.query(`DELETE FROM ${t} WHERE institution_id=$1 AND trip_id=$2`, [f.institution, trip]);
      await owner.query("DELETE FROM transport_trip WHERE institution_id=$1 AND id=$2", [f.institution, trip]);
    }
    if (saved) await owner.query("UPDATE transport_rider_preference SET phone_alerts=$3,arrival_reminders=$4,notice_language=$5 WHERE institution_id=$1 AND student_id=$2",
      [f.institution, student.account, saved.phone_alerts, saved.arrival_reminders, saved.notice_language]);
    else await owner.query("DELETE FROM transport_rider_preference WHERE institution_id=$1 AND student_id=$2", [f.institution, student.account]);
    await clearTransportFixture(owner, [routeCode], [title], gate);
    await owner.end();
  }
});
