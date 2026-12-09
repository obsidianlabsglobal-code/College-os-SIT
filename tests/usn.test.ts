// The USN a student types is accepted as their college issued it (9 Dec: a real "4PQ24EE003" was refused on a phone).
import assert from "node:assert/strict";
import { test } from "node:test";
import { usnField } from "../lib/usn";

test("real USNs pass as typed, with only keyboard spaces dropped and letters uppercased", () => {
  for (const [typed, kept] of [["4PQ24EE003", "4PQ24EE003"], ["4PQ24EE003 ", "4PQ24EE003"], ["4pq24ee003", "4PQ24EE003"], [" 4PQ 24EE 003", "4PQ24EE003"],
    ["4PQ24EE003​", "4PQ24EE003"], ["1SI22EC045", "1SI22EC045"], ["4SI23EE400", "4SI23EE400"], ["U01PQ24E0003", "U01PQ24E0003"]] as const)
    assert.equal(usnField.parse(typed), kept, typed);
  for (const bad of ["", "12345", "4PQ-24EE003", "4PQ24EE003/1", "ABCDEFGHIJKLMNOPQ"]) assert.equal(usnField.safeParse(bad).success, false, bad);
});
