// covers: AD-002, AD-023, OP-011
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { ChannelError, statusCategory, type FetchLike } from "../lib/channel-transport";
import { mailConfigured, mailStatus, sendMail } from "../lib/email";
import { e164, sendSms, smsStatus } from "../lib/sms";

// Provider selection comes only from the environment, and every provider call goes through a stub transport. The real
// fetch is replaced by one that fails the test, so nothing here can reach the network.
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const local = "postgresql://nexus_app:x@127.0.0.1:55432/nexus";
const remote = "postgresql://nexus_app:x@db.example.invalid:5432/nexus";
const SID = `AC${"0123456789abcdef".repeat(2)}`, SERVICE = `MG${"fedcba9876543210".repeat(2)}`;
const resendEnv = { DATABASE_URL: remote, NEXUS_MAIL_PROVIDER: "resend", RESEND_API_KEY: "re_test_not_a_real_key", NEXUS_MAIL_FROM: "NEXUS <alerts@college.example>" };
const twilioEnv = { DATABASE_URL: remote, NEXUS_SMS_PROVIDER: "twilio", TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: "token-not-real", TWILIO_FROM: "+15005550006" };
const realFetch = globalThis.fetch;
type Call = { url: string; init: RequestInit };
const stub = (answer: () => Response | Promise<Response>) => {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => { calls.push({ url, init }); return answer(); };
  return { calls, fetch };
};
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const category = (expected: string) => (error: unknown) => error instanceof ChannelError && error.category === expected;

before(() => {
  globalThis.fetch = (() => { throw new Error("Tests must never call the real network."); }) as typeof fetch;
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
});
after(async () => {
  globalThis.fetch = realFetch;
  await Promise.all([db.end(), owner.end()]);
});

test("email provider is chosen only from the environment and its status never shows the key", () => {
  assert.deepEqual(mailStatus({ DATABASE_URL: local }).state, "test", "console on a local database");
  assert.equal(mailStatus({ DATABASE_URL: remote, NEXUS_FICTIONAL_PILOT: "true" }).state, "test", "console on the fictional pilot");
  assert.deepEqual(mailStatus({ DATABASE_URL: remote }), { state: "not_configured", provider: "console",
    detail: "Not configured: the development mailbox works only on a local or fictional pilot database." });
  assert.equal(mailStatus({ ...resendEnv, RESEND_API_KEY: "" }).state, "not_configured");
  assert.equal(mailStatus({ ...resendEnv, NEXUS_MAIL_FROM: "not an address" }).state, "not_configured");
  assert.equal(mailStatus({ ...resendEnv, NEXUS_MAIL_FROM: "alerts@college.example" }).state, "live");
  assert.deepEqual(mailStatus({ DATABASE_URL: local, NEXUS_MAIL_PROVIDER: "sendgrid" }), { state: "not_configured", provider: null,
    detail: "Not configured: NEXUS_MAIL_PROVIDER names a provider NEXUS does not support." });
  const live = mailStatus(resendEnv);
  assert.deepEqual(live, { state: "live", provider: "resend", detail: "Sent through Resend from college.example." });
  assert.ok(!JSON.stringify(live).includes(resendEnv.RESEND_API_KEY));
  // AD-002: sign-in codes go out only where a provider can send them.
  assert.equal(mailConfigured(resendEnv), true);
  assert.equal(mailConfigured({ ...resendEnv, RESEND_API_KEY: undefined }), false);
  assert.equal(mailConfigured({ DATABASE_URL: remote }), false);
  assert.equal(mailConfigured(), true, "the test database is local, so the console adapter is allowed");
});

test("Resend gets one POST with the key, the sender, the recipient, an idempotency key and no redirects", async () => {
  const { calls, fetch } = stub(() => json(200, { id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c" }));
  const logged: string[] = [];
  const [info, error] = [console.info, console.error];
  console.info = console.error = (...values: unknown[]) => { logged.push(values.map(String).join(" ")); };
  try {
    const sent = await sendMail({ to: " riya@college.example ", subject: "482913 is your NEXUS\r\nsign-in code", text: "Your code is 482913." },
      { env: resendEnv, fetch, idempotencyKey: "nexus-delivery-a-1" });
    assert.deepEqual(sent, { provider: "resend", id: "4ef9a417-02e9-4d39-ad75-9611e0fcc33c" });
  } finally { [console.info, console.error] = [info, error]; }
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(init.method, "POST");
  assert.equal(init.redirect, "error");
  assert.ok(init.signal instanceof AbortSignal, "every call has a timeout");
  assert.deepEqual(init.headers, { Authorization: "Bearer re_test_not_a_real_key", "Content-Type": "application/json", "Idempotency-Key": "nexus-delivery-a-1" });
  assert.deepEqual(JSON.parse(String(init.body)), { from: "NEXUS <alerts@college.example>", to: ["riya@college.example"],
    subject: "482913 is your NEXUS sign-in code", text: "Your code is 482913." });
  assert.ok(!logged.some(line => /riya@|482913/.test(line)), "no recipient, subject or body in the logs");
});

test("Resend failures become plain categories, retryable only when a later try can help", async () => {
  const cases: [() => Response | Promise<Response>, string, boolean][] = [
    [() => json(401, { message: "API key is invalid for riya@college.example" }), "auth", false],
    [() => json(403, {}), "auth", false],
    [() => json(422, { message: "Invalid `to` field" }), "rejected", false],
    [() => json(429, {}), "rate_limited", true],
    [() => json(500, {}), "provider_unavailable", true],
    [() => json(503, {}), "provider_unavailable", true],
    [() => new Response(null, { status: 302, headers: { Location: "https://elsewhere.example" } }), "network", true],
    [() => { throw new TypeError("fetch failed"); }, "network", true],
    [() => { throw new DOMException("The operation timed out.", "TimeoutError"); }, "timeout", true],
  ];
  for (const [answer, expected, retryable] of cases) {
    const { fetch } = stub(answer);
    await assert.rejects(sendMail({ to: "riya@college.example", subject: "s", text: "t" }, { env: resendEnv, fetch }), (error: unknown) => {
      assert.ok(error instanceof ChannelError);
      assert.equal(error.category, expected);
      assert.equal(error.retryable, retryable, expected);
      assert.ok(!error.message.includes("riya@"), "the error never carries the recipient or the provider's text");
      return true;
    });
  }
  // A 2xx without a usable id still counts as accepted, so it is not retried into a duplicate.
  assert.deepEqual(await sendMail({ to: "riya@college.example", subject: "s", text: "t" }, { env: resendEnv, fetch: stub(() => new Response("ok")).fetch }),
    { provider: "resend", id: null });
  assert.deepEqual([statusCategory(400), statusCategory(404), statusCategory(502)], ["rejected", "rejected", "provider_unavailable"]);
});

test("nothing is sent when email is not configured or the address is unusable", async () => {
  const { calls, fetch } = stub(() => json(200, { id: "x" }));
  await assert.rejects(sendMail({ to: "riya@college.example", subject: "s", text: "t" }, { env: { ...resendEnv, RESEND_API_KEY: "" }, fetch }), category("not_configured"));
  await assert.rejects(sendMail({ to: "riya@college.example", subject: "s", text: "t" }, { env: { DATABASE_URL: remote }, fetch }), category("not_configured"));
  for (const to of ["", "riya", "riya@college", "a@b.example, c@d.example", "Riya <riya@college.example>"])
    await assert.rejects(sendMail({ to, subject: "s", text: "t" }, { env: resendEnv, fetch }), category("invalid_destination"), to);
  assert.equal(calls.length, 0);
});

test("the console email and SMS adapters store locally and log nothing personal", async () => {
  const address = `${randomUUID()}@nexus.example.invalid`, phone = "+91 98450 12345";
  const body = `Safety ${randomUUID()}`;
  const logged: string[] = [];
  const info = console.info;
  console.info = (...values: unknown[]) => { logged.push(values.map(String).join(" ")); };
  try {
    assert.deepEqual(await sendMail({ to: address, subject: "Subject 1", text: "Body" }), { provider: "console", id: null });
    assert.deepEqual(await sendSms({ to: phone, body }, { env: { DATABASE_URL: process.env.DATABASE_URL } }), { provider: "console", id: null });
  } finally { console.info = info; }
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM dev_mailbox WHERE to_email=$1 AND subject='Subject 1'", [address])).rows[0].n, 1);
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM dev_sms WHERE to_phone='+919845012345' AND body=$1", [body])).rows[0].n, 1);
  assert.ok(!logged.some(line => line.includes(address) || line.includes("98450") || line.includes(body)));
  await owner.query("DELETE FROM dev_mailbox WHERE to_email=$1", [address]);
  await owner.query("DELETE FROM dev_sms WHERE body=$1", [body]);
  await assert.rejects(sendSms({ to: phone, body }, { env: { DATABASE_URL: remote } }), category("not_configured"));
});

test("SMS provider is chosen only from the environment; numbers must be E.164", () => {
  assert.equal(smsStatus({ DATABASE_URL: local }).state, "test");
  assert.equal(smsStatus({ DATABASE_URL: remote }).state, "not_configured");
  assert.deepEqual(smsStatus(twilioEnv), { state: "live", provider: "twilio", detail: "Sent through Twilio." });
  assert.equal(smsStatus({ ...twilioEnv, TWILIO_FROM: undefined, TWILIO_MESSAGING_SERVICE_SID: SERVICE }).state, "live");
  for (const broken of [{ TWILIO_ACCOUNT_SID: "AC123" }, { TWILIO_AUTH_TOKEN: "" }, { TWILIO_FROM: "9845012345" }, { TWILIO_FROM: undefined },
    { TWILIO_FROM: undefined, TWILIO_MESSAGING_SERVICE_SID: "MG1" }])
    assert.equal(smsStatus({ ...twilioEnv, ...broken }).state, "not_configured", JSON.stringify(broken));
  assert.equal(smsStatus({ DATABASE_URL: local, NEXUS_SMS_PROVIDER: "msg91" }).provider, null);
  const status = JSON.stringify(smsStatus(twilioEnv));
  for (const secret of [SID, "token-not-real", "+15005550006"]) assert.ok(!status.includes(secret));
  assert.deepEqual([e164("+91 98450 12345"), e164("+1-415-555-0100"), e164("9845012345"), e164("+0123456789"), e164("+91 98"), e164(null)],
    ["+919845012345", "+14155550100", null, null, null, null]);
});

test("Twilio gets one form-encoded POST with basic auth, the number and From or MessagingServiceSid", async () => {
  const { calls, fetch } = stub(() => json(201, { sid: "SM0123456789abcdef0123456789abcdef" }));
  assert.deepEqual(await sendSms({ to: "+91 98450 12345", body: "NEXUS safety alert" }, { env: twilioEnv, fetch }),
    { provider: "twilio", id: "SM0123456789abcdef0123456789abcdef" });
  await sendSms({ to: "+919845012345", body: "Second" }, { env: { ...twilioEnv, TWILIO_FROM: undefined, TWILIO_MESSAGING_SERVICE_SID: SERVICE }, fetch });
  assert.equal(calls.length, 2);
  const [first, second] = calls;
  assert.equal(first.url, `https://api.twilio.com/2010-04-01/Accounts/${SID}/Messages.json`);
  assert.equal(first.init.method, "POST");
  assert.equal(first.init.redirect, "error");
  assert.ok(first.init.signal instanceof AbortSignal);
  assert.deepEqual(first.init.headers, { Authorization: `Basic ${Buffer.from(`${SID}:token-not-real`).toString("base64")}`,
    "Content-Type": "application/x-www-form-urlencoded" });
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(first.init.body))), { To: "+919845012345", Body: "NEXUS safety alert", From: "+15005550006" });
  assert.deepEqual(Object.fromEntries(new URLSearchParams(String(second.init.body))), { To: "+919845012345", Body: "Second", MessagingServiceSid: SERVICE });

  for (const [status, expected] of [[400, "rejected"], [401, "auth"], [429, "rate_limited"], [500, "provider_unavailable"]] as const)
    await assert.rejects(sendSms({ to: "+919845012345", body: "x" }, { env: twilioEnv, fetch: stub(() => json(status, { message: "To +919845012345" })).fetch }),
      (error: unknown) => error instanceof ChannelError && error.category === expected && !error.message.includes("98450"));
  const none = stub(() => json(201, {}));
  for (const to of ["9845012345", "+91", "phone"]) await assert.rejects(sendSms({ to, body: "x" }, { env: twilioEnv, fetch: none.fetch }), category("invalid_destination"));
  assert.equal(none.calls.length, 0);
});
