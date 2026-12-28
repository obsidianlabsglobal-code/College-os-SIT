// The forms themselves, one person from Settings to the next sign-in: change the password, switch the second step on, be asked for it,
// tick "do not ask on this device", and switch it off. The real server actions with a browser's cookies. Fictional person.
import "../scripts/environment";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { formOf, outcomeOf } from "./support/act";
import { fixtures as f } from "../scripts/fixtures";

const load = createRequire(import.meta.url), jar = new Map<string, string>(), origin = new URL(process.env.BETTER_AUTH_URL!).origin;
Object.assign(load("next/headers"), {
  headers: async () => new Headers({ origin, "x-forwarded-for": "198.51.100.44", ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ") } : {}) }),
  cookies: async () => ({ get: (name: string) => jar.has(name) ? { name, value: jar.get(name)! } : undefined, has: (name: string) => jar.has(name),
    set: (name: string, value: string, options?: { maxAge?: number }) => { if (!value || options?.maxAge === 0) jar.delete(name); else jar.set(name, value); }, delete: (name: string) => jar.delete(name),
    toString: () => [...jar].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ") }),
});
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const email = `forms-${randomUUID().slice(0, 8)}@nexus.example.invalid`, first = "copper-lantern-river-42", next = "seven quiet yellow boats";
let id = "";
before(async () => {
  const { betterAuth } = await import("better-auth"), { db } = await import("../lib/db");
  const { user } = await betterAuth({ database: db, emailAndPassword: { enabled: true }, rateLimit: { enabled: false } }).api.signUpEmail({ body: { email, password: first, name: "Fictional Office" } });
  id = user.id;
  await owner.query('UPDATE "user" SET "emailVerified"=true WHERE id=$1', [id]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'admin')", [f.institution, id]);
});
after(async () => {
  await owner.query("DELETE FROM verification WHERE value=$1", [id]);
  await owner.query("DELETE FROM sign_in_lock WHERE email LIKE $1", [`${email}%`]);
  await owner.query("DELETE FROM sign_in_failure WHERE email=$1", [email]);
  await owner.query("DELETE FROM notification WHERE recipient_id=$1", [id]);
  await owner.query("ALTER TABLE audit_event DISABLE TRIGGER USER");
  await owner.query("DELETE FROM audit_event WHERE actor_id=$1", [id]);
  await owner.query("ALTER TABLE audit_event ENABLE TRIGGER USER");
  await owner.query("DELETE FROM membership WHERE account_id=$1", [id]);
  await owner.query('DELETE FROM "user" WHERE id=$1', [id]);
  await owner.end(); await (await import("../lib/db")).db.end();
});
const send = async (run: (state: object, form: FormData) => Promise<unknown>, fields: Record<string, string>) => {
  let result: unknown;
  try { result = await run({}, formOf(fields)); } catch (error) { result = error; }
  return { state: result as { error?: string; message?: string; setup?: { key: string; codes: string[]; picture: { size: number; path: string } } }, ...outcomeOf(result), where: String((result as { digest?: string }).digest ?? "").split(";")[2] };
};
function appCode(key: string) {
  const bits = [...key].map(letter => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(letter).toString(2).padStart(5, "0")).join("");
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const hash = createHmac("sha1", Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2)))).update(counter).digest(), at = hash[19] & 15;
  return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
const hasSession = async () => { const { auth } = await import("../lib/auth"); const { headers } = load("next/headers") as { headers: () => Promise<Headers> }; return !!await auth.api.getSession({ headers: await headers() }); };

test("password, second step on, asked at sign-in, this device remembered, and off again", async () => {
  const session = await import("../app/actions/session"), mine = await import("../app/actions/account-security");
  assert.equal((await send(session.signIn, { email, password: first })).where, "/");
  assert.ok(await hasSession());

  assert.match((await send(mine.changePasswordAction, { current: first, new: next, again: "something else entirely" })).state.error!, /not the same/);
  assert.match((await send(mine.changePasswordAction, { current: first, new: "password2026", again: "password2026" })).state.error!, /most used/);
  assert.match((await send(mine.changePasswordAction, { current: "not the present one", new: next, again: next })).state.error!, /present password is not right/);
  assert.match((await send(mine.changePasswordAction, { current: first, new: next, again: next })).state.message!, /Password changed/);
  assert.ok(await hasSession(), "this device stays signed in");

  assert.match((await send(mine.startSecondStep, { password: first })).state.error!, /password is not right/);
  const { setup } = (await send(mine.startSecondStep, { password: next })).state;
  assert.equal(setup!.codes.length, 10); assert.ok(setup!.picture.size > 20 && setup!.picture.path.startsWith("M"));
  assert.match((await send(mine.confirmSecondStep, { code: "12" })).state.error!, /6 numbers/);
  assert.match((await send(mine.confirmSecondStep, { code: appCode(setup!.key).replace(/(...)/, "$1 ") })).state.message!, /is on/);
  assert.ok(await hasSession());

  jar.clear();
  assert.equal((await send(session.signIn, { email, password: next })).where, "/login/second-step");
  assert.equal(await hasSession(), false, "the password alone opens nothing");
  assert.match((await send(mine.finishSignIn, { code: "000000" })).state.error!, /not right/);
  assert.equal((await send(mine.finishSignIn, { code: appCode(setup!.key), trust: "on", next: "https://elsewhere.example" })).where, "/", "and it never sends anyone to another site");
  assert.ok(await hasSession());

  for (const name of [...jar.keys()]) if (/session/.test(name)) jar.delete(name);
  assert.equal(await hasSession(), false);
  assert.equal((await send(session.signIn, { email, password: next })).where, "/", "this device was remembered");
  assert.ok(await hasSession());

  assert.match((await send(mine.stopSecondStep, { code: "000000", password: next })).state.error!, /code is not right/);
  assert.match((await send(mine.stopSecondStep, { code: setup!.codes[0], password: "not the present one" })).state.error!, /password is not right/);
  assert.match((await send(mine.stopSecondStep, { code: setup!.codes[1], password: next })).state.message!, /is off/);
  jar.clear();
  assert.equal((await send(session.signIn, { email, password: next })).where, "/");
  jar.clear();
  assert.match((await send(mine.finishSignIn, { code: "123456" })).state.error!, /took too long/);
});

test("six wrong passwords in the sign-in form: the words say how long to wait and that an email code still works", async () => {
  const session = await import("../app/actions/session");
  jar.clear();
  for (let n = 0; n < 6; n++) assert.match((await send(session.signIn, { email, password: "not the present one" })).state.error!, /Check your email and password/);
  assert.match((await send(session.signIn, { email, password: next })).state.error!, /Try again in 1 minute, or sign in with an email code/);
});
