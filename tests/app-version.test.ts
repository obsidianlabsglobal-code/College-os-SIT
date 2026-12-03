import test from "node:test";
import assert from "node:assert/strict";
import { isNewVersion } from "../lib/app-version";

test("an open app is told to update only when a different real deployment is live", () => {
  assert.equal(isNewVersion("dpl_a", "dpl_b"), true);
  assert.equal(isNewVersion("dpl_a", "dpl_a"), false);
  assert.equal(isNewVersion("dev", "dpl_b"), false);
  assert.equal(isNewVersion("dpl_a", "dev"), false);
  assert.equal(isNewVersion("dpl_a", ""), false);
  assert.equal(isNewVersion("dpl_a", undefined), false);
  assert.equal(isNewVersion("dpl_a", 42), false);
});
