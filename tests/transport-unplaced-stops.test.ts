// Route stops that wait for their position (db/999_zzzzzzzzzzz_bus_trips.sql): every position calculation skips them,
// recorded arrivals still move the trip along, and maps draw only placed stops while the bus is always drawn.
import assert from "node:assert/strict";
import { test } from "node:test";
import { computeTransportEta, isPlaced, routeProjection, type RoutePoint } from "../lib/transport/eta";
import { schematicFrame } from "../lib/transport/map-layout";
import { fleetProjection } from "../lib/transport/fleet-map";
import { mergeLive, type RailStop } from "../lib/transport/bus-list-sheet";
import { guardianBusView } from "../lib/transport/guardian-map";

const at = (id: string, offset: number, lat: number | null, lon: number | null, arrival: string | null = null): RoutePoint =>
  ({ id, label: id, offset, lat, lon, arrival });
const departure = "2026-12-02T01:50:00Z";
const time = (t: string) => "2026-12-02T01:" + t + "Z";
const fix = (lat: number, lon: number, t: string) => ({ lat, lon, observedAt: time(t), receivedAt: time(t) });

test("a fix is projected on the placed stops only, and stops between two placed stops pass by their minutes", () => {
  const stops = [at("A", 0, 12.25, 76.62), at("B", 5, null, null), at("C", 10, 12.258, 76.61), at("D", 15, null, null), at("E", 20, 12.266, 76.6)];
  const p = routeProjection(stops, { lat: 12.2555, lon: 76.6131 })!;
  assert.deepEqual([p.from, p.to], [0, 2], "the fix lies between A and C, the two placed stops around B");
  const t = computeTransportEta({ departure, stops, pickup: "D", now: new Date(time("58:05")), fix: fix(12.2555, 76.6131, "58:00") });
  assert.equal(t.state, "fresh");
  assert.deepEqual(t.timeline.map(s => s.passed), [true, true, false, false, false], "B is passed: the bus is past its minute on the A to C leg");
  assert.ok(t.timeline.slice(2).every(s => s.expected), "every stop ahead has a live time, placed or not");
  assert.equal(t.next?.name, "C");
  assert.notEqual(t.next?.km, null, "a distance only to a placed stop");
  assert.deepEqual(t.position, { lat: 12.2555, lon: 76.6131 });
});

test("no stop placed: no projection, but the bus is drawn and arrivals move the trip along with live times", () => {
  const none = [at("A", 0, null, null), at("B", 5, null, null), at("C", 10, null, null)];
  assert.equal(routeProjection(none, { lat: 12.25, lon: 76.62 }), null);
  const quiet = computeTransportEta({ departure, stops: none, pickup: "C", now: new Date(time("55:05")), fix: fix(12.25, 76.62, "55:00") });
  assert.ok(quiet.timeline.every(s => !s.passed && s.expected === null), "nothing is guessed without a projection or an arrival");
  assert.deepEqual(quiet.position, { lat: 12.25, lon: 76.62 }, "the bus is still drawn");
  assert.equal(quiet.next, null);
  assert.equal(quiet.closeToPickup, false);

  // The driver tapped "Reached stop" at B four minutes late: A and B are passed, C is expected four minutes late.
  const reached = [at("A", 0, null, null), at("B", 5, null, null, "2026-12-02T01:59:00.000Z"), at("C", 10, null, null)];
  const t = computeTransportEta({ departure, stops: reached, pickup: "C", now: new Date(time("59:30")), fix: null });
  assert.equal(t.state, "no-signal");
  assert.deepEqual(t.timeline.map(s => s.passed), [true, true, false]);
  assert.equal(t.timeline[2].expected, "2026-12-02T02:04:00.000Z");
  assert.equal(t.timeline[2].delay, 4);
  assert.equal(t.next?.name, "C");
  assert.equal(t.next?.km, null);
  assert.equal(t.position, null, "an old or missing fix is never drawn");
});

test("an arrival further on wins over a projection that lags behind it", () => {
  const stops = [at("A", 0, 12.25, 76.62), at("B", 5, 12.254, 76.615), at("C", 10, 12.258, 76.61, "2026-12-02T02:01:00.000Z"), at("D", 15, 12.262, 76.605)];
  const t = computeTransportEta({ departure, stops, pickup: "D", now: new Date(time("59:05")), fix: fix(12.252, 76.6175, "59:00") });
  assert.deepEqual(t.timeline.map(s => s.passed), [true, true, true, false]);
  assert.equal(t.next?.name, "D");
});

test("isPlaced and the plain schematic skip stops with no position and keep the bus in the frame", () => {
  assert.equal(isPlaced({ lat: null, lon: null }), false);
  assert.equal(isPlaced({ lat: 0, lon: 0 }), true);
  const pt = schematicFrame([{ lat: null, lon: null }, { lat: 12.25, lon: 76.62 }, { lat: 12.26, lon: 76.6 }]);
  for (const p of [pt({ lat: 12.25, lon: 76.62 }), pt({ lat: 12.26, lon: 76.6 })]) assert.ok(p.every(v => Number.isFinite(v) && v >= 0 && v <= 320));
  assert.deepEqual(schematicFrame([{ lat: 12.25, lon: 76.62 }])({ lat: 12.25, lon: 76.62 }), [160, 120], "a lone bus sits in the middle");
  assert.equal(fleetProjection([{ lat: Number.NaN, lon: 1 }]), null);
});

test("live stops match the bus list by the linked route stop first, then by name", () => {
  const rail: RailStop[] = [
    { id: "s1", label: "Gate", planned: 465, expected: null, passed: false, routeStop: "r1" },
    { id: "s2", label: "Gate", planned: 470, expected: null, passed: false, routeStop: "r2" },
    { id: "s3", label: "Lake Road", planned: 480, expected: null, passed: false },
  ];
  const merged = mergeLive(rail, [
    { id: "r1", label: "Gate", passed: true, expected: null },
    { id: "r2", label: "Gate", passed: false, expected: "2026-12-02T02:45:00.000Z" },
    { id: "r3", label: "lake road", passed: false, expected: "2026-12-02T02:55:00.000Z" },
  ]);
  assert.deepEqual(merged.map(s => [s.passed, s.expected]), [[true, null], [false, "2026-12-02T02:45:00.000Z"], [false, "2026-12-02T02:55:00.000Z"]]);
});

test("a parent's view keeps unplaced stops in the list with their times and arrivals", () => {
  const now = new Date("2026-12-11T02:30:00Z");
  const row = { route: "Line", direction: "inbound" as const, mode: "live" as const, status: "active" as const,
    departure: new Date("2026-12-11T02:10:00Z"), stop: "c",
    stops: [{ id: "a", label: "A", lat: null, lon: null, offset: 0, arrival: "2026-12-11T02:13:00.000Z", departure: null },
      { id: "b", label: "B", lat: null, lon: null, offset: 10, arrival: "2026-12-11T02:24:00.000Z", departure: null },
      { id: "c", label: "C", lat: null, lon: null, offset: 25, arrival: null, departure: null }],
    fix: { lat: 12.305, lon: 76.605, observedAt: "2026-12-11T02:29:50Z", receivedAt: "2026-12-11T02:29:50Z" } };
  const view = guardianBusView(row, now);
  assert.deepEqual(view.stops.map(s => [s.passed, s.lat]), [[true, null], [true, null], [false, null]]);
  assert.equal(view.stops[2].expected, "2026-12-11T02:39:00.000Z", "four minutes late, from the arrival at B");
  assert.deepEqual(view.position, { lat: 12.305, lon: 76.605 });
  assert.deepEqual(view.eta, { low: 9, high: 10 }, "the high end allows for the time since the last position");
});
