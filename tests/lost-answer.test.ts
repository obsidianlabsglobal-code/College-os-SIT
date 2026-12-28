// A form whose answer is lost on the way keeps what was typed and its send key, so the second press finds the first record.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, globSync } from "node:fs";
import { noAnswer, orLost } from "../lib/lost-answer";
import type { ActionState } from "../app/actions/workflow";

const form = new FormData(), throwing = (error: unknown) => orLost<ActionState>(async () => { throw error; }, true)({}, form);

test("a lost connection is an answer in the form, not a failed page", async () => {
  assert.match((await throwing(new TypeError("Failed to fetch"))).error!, /connection was lost.*still here\. Press the button again; nothing is sent twice\.$/);
  assert.match((await orLost<ActionState>(async () => { throw new TypeError("Load failed"); }, false)({}, form)).error!, /look before you press the button again\.$/, "a form without a send key promises nothing");
  assert.deepEqual(await orLost<ActionState>(async () => ({ message: "Saved." }), true)({}, form), { message: "Saved." });
});

test("a redirect, a page that is not found and a failure of the server still reach Next.js", async () => {
  for (const error of [Object.assign(new Error("NEXT_REDIRECT"), { digest: "NEXT_REDIRECT;push;/notices;303;" }), Object.assign(new TypeError("x"), { digest: "123" }), new Error("An unexpected response was received from the server.")])
    await assert.rejects(throwing(error), (thrown: unknown) => thrown === error);
});

test("a button without a form says it in words too", () => {
  assert.match(noAnswer(new TypeError("Failed to fetch")).error!, /connection was lost.*press the button again/);
  assert.throws(() => noAnswer(new Error("server")), /server/);
});

// One form that forgets this loses a whole page of typing the first time the signal drops, so the rule is kept here for all of them.
test("every form that sends in the background catches a lost connection", () => {
  const files = globSync("app/**/*.tsx"), wrong = files.filter(file => /useActionState\((?!orLost\()/.test(readFileSync(file, "utf8")));
  assert.ok(files.length > 200);
  assert.deepEqual(wrong, []);
});
