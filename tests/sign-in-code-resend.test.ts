// AD-002: "Send a new code" on the sign-in code page waits a minute per email. The page's button and the server's check
// (app/actions/session.ts requestSignInCode) both read secondsUntilNewCode, against real PostgreSQL.
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { auth, CODES_PER_EMAIL_PER_HOUR, NEW_CODE_AFTER_SECONDS, secondsUntilNewCode, signInCodesThisHour } from "../lib/auth";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8);
const emails: string[] = [];
const address = (name: string) => { const email = `${name}-${tag}@nexus.example.invalid`; emails.push(email); return email; };

after(async () => {
  await owner.query("DELETE FROM sign_in_code_request WHERE email = ANY($1)", [emails]);
  await owner.query("DELETE FROM dev_mailbox WHERE to_email = ANY($1)", [emails]).catch(() => undefined);
  await owner.end(); await db.end();
});

test("an email with no code yet may be sent one now", async () => {
  assert.deepEqual(await secondsUntilNewCode(address("fresh")), { seconds: 0, sentAt: null });
});

test("right after a code, the next one waits the rest of the minute; any capitals or spaces are the same email", async () => {
  const email = address("waiting");
  await db.query("INSERT INTO sign_in_code_request (email) VALUES ($1)", [email]);
  const { seconds, sentAt } = await secondsUntilNewCode(`  ${email.toUpperCase()} `);
  assert.ok(seconds >= NEW_CODE_AFTER_SECONDS - 2 && seconds <= NEW_CODE_AFTER_SECONDS, `waits about a minute, got ${seconds}`);
  assert.ok(sentAt);
});

test("a minute after the last code, a new one may be sent; only the newest request counts", async () => {
  const email = address("later");
  await owner.query("INSERT INTO sign_in_code_request (email,requested_at) VALUES ($1,clock_timestamp()-interval '5 minutes'),($1,clock_timestamp()-interval '61 seconds')", [email]);
  assert.equal((await secondsUntilNewCode(email)).seconds, 0);
  await owner.query("INSERT INTO sign_in_code_request (email,requested_at) VALUES ($1,clock_timestamp()-interval '45 seconds')", [email]);
  const { seconds } = await secondsUntilNewCode(email);
  assert.ok(seconds >= 13 && seconds <= 15, `waits the rest of the minute, got ${seconds}`);
  // Another email is not held back by this one.
  assert.equal((await secondsUntilNewCode(address("other"))).seconds, 0);
});

test("a code really sent by the sign-in code sender starts the minute, and the hourly limit still applies", async () => {
  const email = address("sent");
  const response = await auth.handler(new Request(new URL("/api/auth/email-otp/send-verification-otp", process.env.BETTER_AUTH_URL), {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.19.77.${Math.floor(Math.random() * 250) + 1}` },
    body: JSON.stringify({ email, type: "sign-in" }) }));
  assert.equal(response.status, 200);
  assert.ok((await secondsUntilNewCode(email)).seconds > 0, "the minute started");
  assert.equal(await signInCodesThisHour(email), 1);
  assert.equal(CODES_PER_EMAIL_PER_HOUR, 5, "the hourly limit is unchanged");
});
