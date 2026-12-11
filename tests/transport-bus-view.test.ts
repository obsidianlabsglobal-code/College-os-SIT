// The train-style bus view's plain helpers: lateness colour and the pickup line at the top.
import assert from "node:assert/strict";
import { test } from "node:test";
import { lateness, minutesLate, pickupLine } from "../lib/transport/bus-view";
const stops = [
  { id: "a", label: "Lake Gate", planned: 7 * 60 + 45, expected: null, passed: true },
  { id: "b", label: "Hill Circle", planned: 8 * 60, expected: "2026-12-11T02:33:00Z", passed: false }, // 8:03 IST
];
test("lateness bands: on time under 3 minutes, late 3 to 9, very late 10 or more", () => {
  assert.equal(minutesLate(8 * 60, "2026-12-11T02:33:00Z"), 3);
  assert.equal(lateness(null), "ontime"); assert.equal(lateness(2), "ontime");
  assert.equal(lateness(3), "late"); assert.equal(lateness(10), "verylate");
});
test("pickup line says live or planned, and whose pickup it is", () => {
  assert.equal(pickupLine(stops, "b", true), "Your pickup at Hill Circle: expected 8:03 AM (planned 8:00 AM) · live");
  assert.equal(pickupLine(stops, "b", false), "Your pickup at Hill Circle: 8:00 AM · planned time from the bus list");
  assert.equal(pickupLine(stops, "b", false, "Asha’s"), "Asha’s pickup at Hill Circle: 8:00 AM · planned time from the bus list");
  assert.equal(pickupLine(stops, "a", true), "The bus has passed the pickup stop, Lake Gate.");
  assert.equal(pickupLine(stops, null, false), null);
});
