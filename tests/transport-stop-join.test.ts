import assert from "node:assert/strict";
import test from "node:test";
import { joinGroups, sameStopSpelling } from "../lib/transport/stop-names";

const stop = (id: string, label: string, time: string | null, riders = 1) => ({ id, label, time, riders });

test("spelling-only look-alikes next to each other with the same time join; others are left to check", () => {
  const { groups, check } = joinGroups([
    stop("a", "Mill Circle", "07:50", 1),
    stop("b", "Mil circle", "07:50", 3),
    stop("c", "Mill cicrle", "07:50", 1),
    stop("d", "Rose Garden School", "08:00"),
    stop("e", "Rose Garden", "08:00"),
    stop("f", "Hill Gate", "08:05"),
    stop("g", "Hil Gate", "08:10"),
    stop("h", "Park Arch", "08:15"),
    stop("i", "Park", "08:15"),
    stop("j", "Mill Circle", "08:20"),
  ]);
  assert.deepEqual(groups.map(g => [g.keep.id, g.drop.map(d => d.id)]), [["b", ["a", "c"]]]);
  assert.deepEqual(check.filter(c => c.why !== "apart").map(c => [c.a.id, c.b.id, c.why]), [["d", "e", "name"], ["f", "g", "time"], ["h", "i", "name"]]);
  assert.ok(check.some(c => c.why === "apart" && c.b.id === "j"));
  assert.equal(sameStopSpelling("Park Arch", "Park"), false);
  assert.equal(sameStopSpelling("Station road", "Station"), true);
});
