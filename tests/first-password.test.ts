// Set a first password, change it, and what must be refused: the real server actions with a browser's cookies, the real sign-in
// library and a real database. Fictional people only.
import "../scripts/environment";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { formOf, outcomeOf } from "./support/act";
import { fixtures as f } from "../scripts/fixtures";

const load = createRequire(import.meta.url), origin = new URL(process.env.BETTER_AUTH_URL!).origin;
let jar = new Map<string, string>();
/** The cookies a request came with. Next keeps them in headers() to the end of the request, also when the action sets new ones. */
let came: string | null = null;
const cookieLine = () => [...jar].map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("; ");
Object.assign(load("next/headers"), {
  headers: async () => new Headers({ origin, "x-forwarded-for": "198.51.100.61", ...(came ?? cookieLine() ? { cookie: came ?? cookieLine() } : {}) }),
  cookies: async () => ({ get: (name: string) => jar.has(name) ? { name, value: jar.get(name)! } : undefined, has: (name: string) => jar.has(name),
    set: (name: string, value: string, options?: { maxAge?: number }) => { if (!value || options?.maxAge === 0) jar.delete(name); else jar.set(name, value); }, delete: (name: string) => jar.delete(name), toString: cookieLine }),
});
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8), mail = (who: string) => `${who}-${tag}@nexus.example.invalid`;
const first = "copper lantern river walk", next = "seven quiet yellow boats";
const ids = new Map<string, string>();
type State = { error?: string; message?: string; fields?: Record<string, string> };
const send = async (run: (state: object, form: FormData) => Promise<unknown>, fields: Record<string, string> = {}) => {
  let result: unknown;
  try { result = await run({}, formOf(fields)); } catch (error) { result = error; }
  return { ...result as State, kind: outcomeOf(result).kind, where: String((result as { digest?: string }).digest ?? "").split(";")[2] };
};
const session = () => import("../app/actions/session"), mine = () => import("../app/actions/account-security");
const me = async () => { const { auth } = await import("../lib/auth"); const { headers } = load("next/headers") as { headers: () => Promise<Headers> }; return (await auth.api.getSession({ headers: await headers() }))?.user.email ?? null; };
const putCode = async (email: string, code = "424242") => {
  await owner.query("DELETE FROM verification WHERE identifier=$1", [`sign-in-otp-${email}`]);
  await owner.query(`INSERT INTO verification (id,identifier,value,"expiresAt","createdAt","updatedAt") VALUES ($1,$2,$3,now()+interval '10 minutes',now(),now())`,
    [randomUUID(), `sign-in-otp-${email}`, `${createHash("sha256").update(code).digest("base64url")}:0`]);
  return code;
};
/** A browser that signs in with an email code. */
async function browser(email: string) {
  jar = new Map();
  assert.equal((await send((await session()).signInWithCode, { email, code: await putCode(email) })).where, "/");
  return jar;
}
const older = (email: string) => owner.query(`UPDATE session SET "createdAt"=now()-interval '11 minutes' WHERE "userId"=$1`, [ids.get(email)]);
const hasPassword = async (email: string) => (await owner.query<{ n: number }>(`SELECT count(*)::int AS n FROM account WHERE "userId"=$1 AND "providerId"='credential' AND password IS NOT NULL`, [ids.get(email)])).rows[0].n;
const both = (password: string) => ({ new: password, again: password });

before(async () => {
  for (const who of ["code", "old", "race", "planted", "guess", "lock"]) {
    const id = `first-${who}-${tag}`;
    ids.set(mail(who), id);
    await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,$2,$3,true,now(),now())`, [id, "Fictional Pupil", mail(who)]);
    await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [f.institution, id]);
  }
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [f.otherInstitution, ids.get(mail("code"))]);
});
after(async () => {
  const all = [...ids.values()];
  for (const table of ["sign_in_lock", "sign_in_failure", "sign_in_code_request"]) await owner.query(`DELETE FROM ${table} WHERE email LIKE $1`, [`%${tag}%`]);
  await owner.query("DELETE FROM dev_mailbox WHERE to_email LIKE $1", [`%${tag}%`]);
  await owner.query("DELETE FROM verification WHERE identifier LIKE $1", [`%${tag}%`]);
  await owner.query("DELETE FROM notification WHERE recipient_id=ANY($1)", [all]);
  await owner.query("ALTER TABLE audit_event DISABLE TRIGGER USER");
  await owner.query("DELETE FROM audit_event WHERE actor_id=ANY($1)", [all]);
  await owner.query("ALTER TABLE audit_event ENABLE TRIGGER USER");
  await owner.query("DELETE FROM membership WHERE account_id=ANY($1)", [all]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [all]);
  await owner.end(); await (await import("../lib/db")).db.end();
});

test("just signed in with an email code: a password is set, other devices are signed out, the person is told in every college and it opens the account", async () => {
  const email = mail("code"), there = await browser(email), here = await browser(email), { setPasswordAction } = await mine();
  const unlike = await send(setPasswordAction, { new: first, again: next });
  assert.deepEqual(Object.keys(unlike.fields ?? {}), ["again"], "said beside the second box");
  for (const weak of ["short", "Password@2026!", "fictional pupil"]) {
    const answer = await send(setPasswordAction, both(weak));
    assert.ok(answer.error && answer.fields?.new, `${weak} is refused beside its box`);
  }
  assert.equal(await hasPassword(email), 0);
  assert.match((await send(setPasswordAction, both(first))).message ?? "", /Password set/);
  assert.equal(await me(), email, "this device stays signed in");
  jar = there; assert.equal(await me(), null, "the other device was signed out");
  jar = here;
  const { rows: notes } = await owner.query<{ institution_id: string; title: string; action: string }>(`SELECT n.institution_id,n.title,e.action FROM notification n JOIN audit_event e ON (e.institution_id,e.id)=(n.institution_id,n.event_id)
    WHERE n.recipient_id=$1 AND n.kind='account' ORDER BY 1`, [ids.get(email)]);
  assert.deepEqual(notes.map(n => n.institution_id), [f.institution, f.otherInstitution].sort());
  assert.ok(notes.every(n => n.action === "account.password_set" && /was set for your account/.test(n.title)));
  const { notifications } = await import("../lib/automation");
  assert.ok((await notifications({ institution: f.institution, account: ids.get(email)!, role: "student" })).some(n => n.kind === "account"), "it shows in the app");
  assert.match((await send(setPasswordAction, both(next))).error ?? "", /already has a password/, "setting again is changing: the present one is needed");
  jar = new Map();
  assert.equal((await send((await session()).signIn, { email, password: first })).where, "/");
  assert.equal(await me(), email);
});

test("changing: the present password is needed, the message is beside its box, and the person is told", async () => {
  const email = mail("code"), { changePasswordAction } = await mine();
  assert.deepEqual((await send(changePasswordAction, { current: "not the present one", ...both(next) })).fields, { current: "Your present password is not right." });
  assert.ok((await send(changePasswordAction, { current: first, ...both(first) })).fields?.new, "the same password again is not a change");
  came = cookieLine();
  assert.match((await send(changePasswordAction, { current: first, ...both(next) })).message ?? "", /Password changed/);
  assert.equal(await me(), null, "the session the request came with has ended");
  const { account } = await import("../lib/scope"), { mySessions } = await import("../lib/my-sessions");
  assert.equal((await account()).email, email, "Settings is drawn again in the same request, for the person who is still signed in");
  assert.deepEqual((await mySessions()).map(s => s.current), [true]);
  came = null;
  assert.equal(await me(), email);
  assert.equal((await owner.query("SELECT 1 FROM notification WHERE recipient_id=$1 AND title LIKE 'Your password was changed%'", [ids.get(email)])).rowCount, 2);
});

test("a weak new password never clears the count of wrong tries at the present one", async () => {
  const email = mail("lock"), { setPasswordAction, changePasswordAction } = await mine();
  await browser(email);
  assert.ok((await send(setPasswordAction, both(first))).message);
  for (let n = 0; n < 6; n++) {
    await owner.query('DELETE FROM "rateLimit"');  // the limit per network address is another one
    assert.match((await send(changePasswordAction, { current: `wrong guess ${n}`, ...both(next) })).error ?? "", /present password is not right/, `try ${n + 1}`);
    assert.ok((await send(changePasswordAction, { current: `wrong guess ${n}`, ...both("password123") })).fields?.new);
  }
  assert.match((await send(changePasswordAction, { current: first, ...both(next) })).error ?? "", /Too many wrong tries/);
});

test("signed in a while ago: refused without a new code from the person's own inbox; the code works once", async () => {
  const email = mail("old"), { setPasswordAction, sendPasswordCode } = await mine();
  await browser(email); await older(email);
  assert.match((await send(setPasswordAction, both(first))).error ?? "", /more than 10 minutes ago/);
  assert.match((await send(sendPasswordCode)).message ?? "", new RegExp(`Code sent to ${email}`));
  assert.match((await send(sendPasswordCode)).error ?? "", /less than a minute ago/, "the same limits as every code");
  const { rows: [letter] } = await owner.query<{ subject: string; body: string }>("SELECT subject,body FROM dev_mailbox WHERE to_email=$1 ORDER BY id DESC LIMIT 1", [email]);
  assert.match(letter.subject, /^\d{6} is your NEXUS code to set a password$/);
  assert.doesNotMatch(letter.body, /login\/code/, "no sign-in link in it");
  const code = letter.subject.slice(0, 6), wrong = code === "111111" ? "222222" : "111111";
  assert.ok((await send(setPasswordAction, { ...both(first), code: "12" })).fields?.code);
  assert.ok((await send(setPasswordAction, { ...both(first), code: wrong })).fields?.code);
  assert.equal(await hasPassword(email), 0);
  assert.match((await send(setPasswordAction, { ...both(first), code: `${code.slice(0, 3)} ${code.slice(3)}` })).message ?? "", /Password set/);
  assert.equal(await hasPassword(email), 1);
  jar = new Map();
  assert.ok((await send((await session()).signInWithCode, { email, code })).error, "the code opens nothing else");
});

test("wrong codes are counted: after six the next one waits, even with a new right code", async () => {
  const email = mail("guess"), { setPasswordAction } = await mine();
  await browser(email); await older(email);
  for (let n = 0; n < 6; n++) { await putCode(email); assert.match((await send(setPasswordAction, { ...both(first), code: "000000" })).error ?? "", /not right/); }
  const code = await putCode(email);
  assert.match((await send(setPasswordAction, { ...both(first), code })).error ?? "", /Too many wrong tries/);
  assert.equal(await hasPassword(email), 0);
});

test("two forms sent together set one password", async () => {
  const email = mail("race"), { setPasswordAction } = await mine();
  await browser(email);
  const answers = await Promise.all([send(setPasswordAction, both(first)), send(setPasswordAction, both(next))]);
  assert.equal(answers.filter(a => a.message).length, 1, JSON.stringify(answers));
  assert.equal(await hasPassword(email), 1);
});

test("the library's rule stays: a password typed before the email was confirmed goes at the first email code, and the person can set their own at once", async () => {
  const email = mail("planted"), { auth } = await import("../lib/auth"), { setPasswordAction } = await mine();
  await owner.query('UPDATE "user" SET "emailVerified"=false WHERE id=$1', [ids.get(email)]);
  await owner.query(`INSERT INTO account (id,"accountId","providerId","userId",password,"createdAt","updatedAt") VALUES ($1,$2,'credential',$2,$3,now(),now())`,
    [randomUUID(), ids.get(email), await (await auth.$context).password.hash("planted by a stranger")]);
  jar = new Map();
  assert.equal((await send((await session()).signIn, { email, password: "planted by a stranger" })).where, "/");
  const stranger = jar;
  await browser(email);
  assert.equal(await hasPassword(email), 0, "the planted password is gone");
  const own = jar;
  jar = stranger; assert.equal(await me(), null); jar = own;
  assert.match((await send(setPasswordAction, both(first))).message ?? "", /Password set/);
});

test("signed out, nothing is sent or set", async () => {
  jar = new Map();
  const { setPasswordAction, sendPasswordCode, changePasswordAction } = await mine();
  for (const run of [setPasswordAction, sendPasswordCode, changePasswordAction]) assert.equal((await send(run, { current: first, ...both(next) })).kind, "sent");
});
