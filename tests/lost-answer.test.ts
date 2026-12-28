// A form whose answer is lost on the way keeps what was typed and its send key, so the second press finds the first record.
import assert from "node:assert/strict";
import { test } from "node:test";
import { orLost } from "../lib/lost-answer";

const form = new FormData(), throwing = (error: unknown) => orLost(async () => { throw error; }, true)({}, form);

test("a lost connection is an answer in the form, not a failed page", async () => {
  assert.match((await throwing(new TypeError("Failed to fetch"))).error!, /connection was lost.*still here\. Press the button again; nothing is sent twice\.$/);
  assert.match((await orLost(async () => { throw new TypeError("Load failed"); }, false)({}, form)).error!, /look before you press the button again\.$/, "a form without a send key promises nothing");
  assert.deepEqual(await orLost(async () => ({ message: "Saved." }), true)({}, form), { message: "Saved." });
});

test("a redirect, a page that is not found and a failure of the server still reach Next.js", async () => {
  for (const error of [Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/notices;303;" }), Object.assign(new TypeError("x"), { digest: "123" }), new Error("An unexpected response was received from the server.")])
    await assert.rejects(throwing(error), (thrown: unknown) => thrown === error);
});
