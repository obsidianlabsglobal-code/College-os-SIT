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

test("phone numbers pass with the separators people type, keeping every digit", async () => {
  const { phoneField, optionalPhone } = await import("../lib/phone");
  for (const [typed, kept] of [["9845012345", "9845012345"], ["+91 98450 12345", "+91 98450 12345"], ["+91-98450-12345", "+91 98450 12345"],
    ["(0821) 241 1234", "0821 241 1234"], ["98450.12345 ", "98450 12345"], ["+91 9845012345\u200b", "+91 9845012345"], ["+ 91 98 45 01 23 45", "+919845012345"]] as const)
    assert.equal(phoneField.parse(typed), kept, typed);
  for (const bad of ["12345", "98450 1234x", "++919845012345", "1234567890123456"]) assert.equal(phoneField.safeParse(bad).success, false, bad);
  assert.equal(optionalPhone.parse(""), undefined);
  assert.equal(optionalPhone.parse("  "), undefined);
});
