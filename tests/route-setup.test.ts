// covers: TO-001, TO-002, TO-003 (route setup: map editor drafts, spreadsheet import, setup checklist)
import "../scripts/environment";
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import type { Scope } from "../lib/scope";
import { db } from "../lib/db";
import { changeTransportCatalog, transportCatalog } from "../lib/transport/catalog";
import { editorLayout, fitView, parseRouteSheet, sameStops, sheetErrorCount, sheetTime, stopListProblem, typedPosition } from "../lib/transport/route-setup";
import { discardRouteDraft, draftFloor, importRouteSheet, publishRouteDraft, routeDrafts, routeSetupStatus, saveRouteDraft, setupSteps } from "../lib/transport/route-setup-store";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

const header = "Route code,Route name,Stop order,Stop name,Latitude,Longitude,Pickup time";

test("route sheet parser groups routes, sorts by stop order and turns pickup times into minutes from the first stop", () => {
  const sheet = parseRouteSheet([header,
    'R1,"Fictional Kuvempunagar, north",2,Second Gate,12.2851,76.6223,7:12 AM',
    "R1,\"Fictional Kuvempunagar, north\",1,First Gate,12.28,76.62,07:05",
    "R1,\"Fictional Kuvempunagar, north\",3,Campus,12.3051234567,76.6551,07:40:00",
    "R2,Fictional Ring Road,1,Depot,12.31,76.60,7:00",
    "R2,Fictional Ring Road,2,Circle,12.32,76.61,7:20"].join("\r\n"));
  assert.equal(sheetErrorCount(sheet), 0);
  assert.equal(sheet.routes.length, 2);
  const [r1] = sheet.routes;
  assert.equal(r1.name, "Fictional Kuvempunagar, north");
  assert.equal(r1.direction, "inbound");
  assert.equal(r1.first, "07:05");
  assert.deepEqual(r1.stops.map(s => [s.label, s.offset]), [["First Gate", 0], ["Second Gate", 7], ["Campus", 35]]);
  assert.equal(r1.stops[2].lat, 12.305123, "positions keep six decimal places like the database");
  assert.equal(stopListProblem(r1.stops), null);
});

test("route sheet parser accepts rows pasted from Excel (tab-separated) and a direction column", () => {
  const sheet = parseRouteSheet(["route_code\troute_name\tstop_order\tstop_name\tlat\tlng\tpickup_time\tdirection",
    "E1\tFictional evening\t1\tCampus\t12.30\t76.65\t16:30\tFrom campus", "E1\tFictional evening\t2\tMarket\t12.29\t76.64\t4:50 pm\tFrom campus"].join("\n"));
  assert.equal(sheetErrorCount(sheet), 0);
  assert.equal(sheet.routes[0].direction, "outbound");
  assert.deepEqual(sheet.routes[0].stops.map(s => s.offset), [0, 20]);
});

test("route sheet parser marks each bad row instead of failing the whole file", () => {
  const sheet = parseRouteSheet([header,
    "R1,Fictional A,1,Gate,12.28,76.62,07:05",
    "R1,Fictional A,1,Other,12.28,76.62,07:10",
    "R1,Fictional B,3,Gate,95,76.62,7:00",
    "R1,Fictional A,4,Late,0,0,25:00",
    "R9,Fictional lonely,1,Only,12.2,76.6,07:00"].join("\n"));
  const errors = Object.fromEntries(sheet.rows.map(r => [r.row, r.errors.join(" ")]));
  assert.equal(errors[2], "");
  assert.match(errors[3], /Stop order 1 is used twice/);
  assert.match(errors[4], /Latitude must be/);
  assert.match(errors[4], /called “Fictional A”/);
  assert.match(errors[4], /“Gate” is listed twice/);
  assert.match(errors[4], /later than stop 1/);
  assert.match(errors[5], /both 0/);
  assert.match(errors[5], /Pickup time/);
  assert.match(errors[6], /needs at least two stops/);
  assert.equal(sheet.rows[0].row, 2, "row numbers match the spreadsheet, with the header as row 1");
  assert.match(parseRouteSheet("code,name\nA,B").problems[0], /Missing: stop order, stop name, latitude, longitude, pickup time/);
  assert.match(parseRouteSheet(header + '\nR1,"open quote,1,A,1,1,07:00').problems[0], /never closed/);
  assert.equal(parseRouteSheet("").problems.length, 1);
  assert.equal(parseRouteSheet(header + "\n" + "x".repeat(65_000)).problems.length, 1);
});

test("pickup times, stop rules, typed positions and the map projection", () => {
  assert.equal(sheetTime("7:05 AM"), 425);
  assert.equal(sheetTime("12:10 am"), 10);
  assert.equal(sheetTime("12:10 PM"), 730);
  assert.equal(sheetTime("13:10 PM"), null);
  assert.equal(sheetTime("24:00"), null);
  const ok = [{ label: "A", lat: 12.3, lon: 76.6, offset: 0 }, { label: "B", lat: 12.31, lon: 76.61, offset: 5 }];
  assert.equal(stopListProblem(ok), null);
  assert.match(stopListProblem([ok[0]])!, /at least two/);
  assert.match(stopListProblem([ok[0], { ...ok[1], offset: 0 }])!, /after stop 1/);
  assert.match(stopListProblem([ok[0], { ...ok[1], label: " a " }])!, /share the name/);
  assert.match(stopListProblem([ok[0], { ...ok[1], lat: NaN }])!, /position/);
  assert.match(stopListProblem([{ ...ok[0], offset: 3 }, ok[1]])!, /minute 0/);
  assert.ok(sameStops(ok, ok.map(s => ({ ...s, lat: s.lat + 1e-8 }))));
  assert.ok(!sameStops(ok, [...ok].reverse()));
  assert.deepEqual(typedPosition("12.3051, 76.6551"), { lat: 12.3051, lon: 76.6551 });
  assert.equal(typedPosition("Mysuru"), null);
  const view = fitView(ok)!;
  const layout = editorLayout(view);
  const [x, y] = layout.toScreen(12.3, 76.6);
  const back = layout.toPosition(x, y);
  assert.ok(Math.abs(back.lat - 12.3) < 1e-5 && Math.abs(back.lon - 76.6) < 1e-5, "a click lands back on the same position");
  assert.ok(layout.tiles.length > 0 && layout.tiles.every(t => t.z === view.zoom));
  assert.equal(fitView([]), null);
});

test("only the college's transport office can save, publish or import route drafts; publishing uses the existing stop rules", async () => {
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  const grant = await grantFakeTransportOffice(owner);
  const tag = randomUUID().slice(0, 7);
  const codes = [`MAP-${tag}`, `IMP-${tag}`, `IMQ-${tag}`];
  const office: Scope = { institution: f.institution, account: grant.account, role: "transport" };
  const person = async (alias: string) => (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
  const student: Scope = { institution: f.institution, account: await person("student"), role: "student" };
  const otherCollege: Scope = { ...office, institution: f.otherInstitution };
  const pretender: Scope = { ...student, role: "transport" };
  try {
    const route = String(await changeTransportCatalog(office, { operation: "create-route", code: codes[0], title: "Fictional map route", direction: "inbound" }));
    const stops = [{ label: "Fictional Depot", lat: 12.25, lon: 76.62, offset: 0 }, { label: "Fictional Square", lat: 12.255, lon: 76.61, offset: 8 }];
    for (const who of [student, pretender, otherCollege]) {
      await assert.rejects(() => saveRouteDraft(who, { route, after: 0, stops }), /unavailable/);
      await assert.rejects(() => importRouteSheet(who, `${header}\n${codes[1]},X,1,A,12.2,76.6,07:00\n${codes[1]},X,2,B,12.3,76.6,07:10`), /unavailable/);
    }
    assert.equal((await routeDrafts(student)).size, 0);
    assert.equal(await routeSetupStatus(student), null);
    assert.equal(await routeSetupStatus(pretender), null);

    await assert.rejects(() => saveRouteDraft(office, { route, after: 0, stops: [stops[0], { ...stops[1], offset: 0 }] }), /after stop 1/);
    const first = await saveRouteDraft(office, { route, after: 0, stops });
    assert.ok(first >= draftFloor);
    await assert.rejects(() => saveRouteDraft(office, { route, after: 0, stops }), /another window/);
    let state = (await routeDrafts(office)).get(route)!;
    assert.equal(state.draft?.revision, first);
    // Riders and every published reader still see nothing: the draft is not the published revision.
    assert.equal((await transportCatalog(office))!.routes.find(r => r.id === route)!.published_revision, null);
    assert.ok(!(await transportCatalog(student))!.routes.some(r => r.id === route));
    // Re-saving keeps the stop identities the editor opened.
    const second = await saveRouteDraft(office, { route, after: first, stops: [...state.draft!.stops, { label: "Fictional Campus", lat: 12.3, lon: 76.65, offset: 20 }] });
    state = (await routeDrafts(office)).get(route)!;
    assert.deepEqual(state.draft!.stops.slice(0, 2).map(s => s.id), (await owner.query("SELECT stop_id FROM transport_route_stop WHERE institution_id=$1 AND route_id=$2 AND revision=$3 ORDER BY stop_order LIMIT 2", [f.institution, route, first])).rows.map(r => r.stop_id));

    await assert.rejects(() => publishRouteDraft(student, { route, draft: second }), /unavailable/);
    await assert.rejects(() => publishRouteDraft(office, { route, draft: first }), /no longer the newest/);
    await publishRouteDraft(office, { route, draft: second });
    const published = (await transportCatalog(student))!.routes.find(r => r.id === route)!;
    assert.equal(published.published_revision, 1, "the existing publish step counts published revisions 1, 2, 3");
    assert.deepEqual(published.stops.map(s => [s.label, s.offset]), [["Fictional Depot", 0], ["Fictional Square", 8], ["Fictional Campus", 20]]);
    assert.equal((await routeDrafts(office)).get(route)!.draft, null);

    // A rider's chosen stop is protected by the existing rule when a later draft drops it.
    const kept = published.stops[1].id;
    await owner.query("INSERT INTO transport_choice(institution_id,student_id,route_id,stop_id) VALUES($1,$2,$3,$4) ON CONFLICT (institution_id,student_id) DO UPDATE SET route_id=EXCLUDED.route_id,stop_id=EXCLUDED.stop_id", [f.institution, student.account, route, kept]);
    const live = (await routeDrafts(office)).get(route)!;
    const third = await saveRouteDraft(office, { route, after: live.latest, stops: [published.stops[0], published.stops[2]].map(s => ({ id: s.id, label: s.label, lat: Number(s.lat), lon: Number(s.lon), offset: s.offset })) });
    await assert.rejects(() => publishRouteDraft(office, { route, draft: third }), /selected by riders/);
    assert.equal((await transportCatalog(office))!.routes.find(r => r.id === route)!.published_revision, 1, "a refused publish writes nothing");
    await discardRouteDraft(office, { route, draft: third });
    assert.equal((await routeDrafts(office)).get(route)!.draft, null);

    // Spreadsheet import: a dry run writes nothing; a signed confirm creates routes and saves drafts only.
    const sheet = [header, `${codes[1]},Fictional import east,1,East Gate,12.24,76.6,07:00`, `${codes[1]},Fictional import east,2,East Circle,12.25,76.61,07:15`,
      `${codes[2]},Fictional import west,1,West Gate,12.26,76.58,7:30 AM`, `${codes[2]},Fictional import west,2,West Market,12.27,76.59,7:45 AM`].join("\n");
    const preview = await importRouteSheet(office, sheet);
    assert.ok("token" in preview && preview.token);
    assert.equal(preview.plan.length, 2);
    assert.ok(preview.plan.every(p => p.existing === null));
    assert.equal((await owner.query("SELECT 1 FROM transport_route WHERE institution_id=$1 AND code=ANY($2)", [f.institution, codes.slice(1)])).rowCount, 0);
    const bad = await importRouteSheet(office, sheet.replace("07:15", "06:15"));
    assert.ok("rows" in bad && !bad.token);
    await assert.rejects(() => importRouteSheet(office, sheet.replace("East Circle", "East Circus"), preview.token), /Preview the sheet again/);
    await assert.rejects(() => importRouteSheet(student, sheet, preview.token), /unavailable/);
    assert.deepEqual(await importRouteSheet(office, sheet, preview.token), { routes: 2, created: 2, stops: 4 });
    const imported = (await transportCatalog(office))!.routes.filter(r => codes.slice(1).includes(r.code));
    assert.equal(imported.length, 2);
    assert.ok(imported.every(r => r.published_revision === null && r.stops.length === 0), "imported routes wait as drafts");
    const drafts = await routeDrafts(office);
    assert.deepEqual(imported.map(r => drafts.get(r.id)!.draft!.stops.map(s => s.offset)), [[0, 15], [0, 15]]);
    // Importing the same codes again adds a newer draft to the existing routes instead of a second route.
    const again = await importRouteSheet(office, sheet.replace("07:15", "07:20"));
    assert.ok("plan" in again && again.plan.every(p => p.existing && p.replaces));

    const status = (await routeSetupStatus(office))!;
    assert.ok(status.routes >= 3 && status.drafts >= 2 && status.published >= 1);
    const steps = setupSteps(status);
    assert.equal(steps.length, 7);
    assert.equal(steps.find(x => x.key === "stops")!.done, false, "routes with only drafts are not set up yet");
  } finally {
    await owner.query("DELETE FROM transport_choice WHERE institution_id=$1 AND student_id=$2 AND route_id IN (SELECT id FROM transport_route WHERE institution_id=$1 AND code=ANY($3))",
      [f.institution, student.account, codes]);
    await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id IN (SELECT id FROM transport_route WHERE institution_id=$1 AND code=ANY($2)) AND action LIKE 'transport.route_draft_%'", [f.institution, codes]);
    await clearTransportFixture(owner, codes, [], grant);
    await Promise.all([owner.end(), db.end()]);
  }
});
