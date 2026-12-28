// Accounts: the wait after wrong passwords, weak passwords, the library's own addresses, and the optional second step at sign-in,
// through the real sign-in library and real PostgreSQL. Fictional people only.
import "../scripts/environment";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { betterAuth } from "better-auth";
import { auth, CODES_PER_EMAIL_PER_HOUR, WAIT_CODE, WEAK_CODE } from "../lib/auth";
import { GET as authGet, POST as authPost } from "../app/api/auth/[...all]/route";
import { db } from "../lib/db";
import { weakPassword } from "../lib/password-rules";
import { TRIES_BEFORE_WAIT, waitAfter } from "../lib/sign-in-lock";
import { secondStepState, staffSecondSteps, switchOffFor } from "../lib/second-step";
import { fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8), password = "copper-lantern-river-42";
const people = new Map<string, { id: string; email: string }>();
const base = process.env.BETTER_AUTH_URL!;
let address = 0;

/** One visitor with their own cookies; every request comes from a new network address unless one is given. */
function visitor() {
  const jar = new Map<string, string>();
  return {
    jar,
    async post(path: string, body: unknown, options: { through?: "handler" | "route"; from?: string } = {}) {
      const request = new Request(new URL(`/api/auth${path}`, base), { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: new URL(base).origin,
        "x-forwarded-for": options.from ?? `198.18.${Math.floor(++address / 250)}.${address % 250 + 1}`, ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}) } });
      const response = await (options.through === "route" ? authPost(request) : auth.handler(request));
      for (const line of response.headers.getSetCookie()) {
        const [pair, ...rest] = line.split("; "), at = pair.indexOf("=");
        if (rest.some(part => /^max-age=0$/i.test(part)) || at === pair.length - 1) jar.delete(pair.slice(0, at)); else jar.set(pair.slice(0, at), pair.slice(at + 1));
      }
      return { status: response.status, headers: response.headers, body: await response.json().catch(() => null) as Record<string, unknown> | null };
    },
    async signedIn() {
      const session = await auth.api.getSession({ headers: new Headers({ cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") }) });
      return session?.user.email ?? null;
    },
  };
}
/** The 6 numbers an authenticator app would show for this key now (RFC 6238). */
function appCode(uri: string, steps = 0) {
  const secret = new URL(uri).searchParams.get("secret")!, letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bits = [...secret.replace(/=+$/, "")].map(letter => letters.indexOf(letter).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(bits.match(/.{8}/g)!.map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + steps));
  const hash = createHmac("sha1", key).update(counter).digest(), at = hash[19] & 15;
  return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
async function emailCode(email: string) {
  const code = "424242", { createHash } = await import("node:crypto");
  await owner.query("DELETE FROM verification WHERE identifier=$1", [`sign-in-otp-${email}`]);
  await owner.query(`INSERT INTO verification (id,identifier,value,"expiresAt","createdAt","updatedAt") VALUES ($1,$2,$3,now()+interval '10 minutes',now(),now())`,
    [randomUUID(), `sign-in-otp-${email}`, `${createHash("sha256").update(code).digest("base64url")}:0`]);
  return code;
}

before(async () => {
  const maker = betterAuth({ database: db, emailAndPassword: { enabled: true }, rateLimit: { enabled: false } });
  for (const [key, role] of [["office", "admin"], ["head", "hod"], ["second", "admin"], ["pupil", "student"]] as const) {
    const email = `${key}-${tag}@nexus.example.invalid`;
    const { user } = await maker.api.signUpEmail({ body: { email, password, name: `Fictional ${key}` } });
    await owner.query("INSERT INTO membership (institution_id,account_id,role,department_id) VALUES ($1,$2,$3,$4)", [f.institution, user.id, role, role === "hod" ? f.department : null]);
    // An address the person has already confirmed; the library drops a password set before that, the first time a code is used.
    await owner.query('UPDATE "user" SET "emailVerified"=true WHERE id=$1', [user.id]);
    people.set(key, { id: user.id, email });
  }
});
after(async () => {
  const ids = [...people.values()].map(person => person.id);
  await owner.query("DELETE FROM sign_in_lock WHERE email LIKE $1", [`%${tag}%`]);
  await owner.query("DELETE FROM sign_in_code_request WHERE email LIKE $1", [`%${tag}%`]);
  await owner.query("DELETE FROM dev_mailbox WHERE to_email LIKE $1", [`%${tag}%`]).catch(() => undefined);
  await owner.query("DELETE FROM verification WHERE identifier LIKE $1 OR value = ANY($2)", [`%${tag}%`, ids]);
  await owner.query("DELETE FROM membership WHERE account_id = ANY($1)", [ids]);
  await owner.query("ALTER TABLE audit_event DISABLE TRIGGER USER; ");
  await owner.query("DELETE FROM audit_event WHERE actor_id = ANY($1) OR subject_id = ANY($1)", [ids]);
  await owner.query("ALTER TABLE audit_event ENABLE TRIGGER USER");
  await owner.query('DELETE FROM "user" WHERE id = ANY($1)', [ids]);
  await owner.end(); await db.end();
});

test("the wait grows and never becomes permanent", () => {
  assert.deepEqual([1, 5, 6, 7, 8, 9, 10, 11, 12, 13, 500].map(waitAfter), [0, 0, 1, 2, 4, 8, 15, 30, 60, 60, 60]);
});

test("six wrong passwords from six addresses make the next try wait, even with the right password, and say the same for an email without an account", async () => {
  const answers: string[] = [];
  for (const email of [people.get("pupil")!.email, `nobody-${tag}@nexus.example.invalid`]) {
    for (let n = 0; n < TRIES_BEFORE_WAIT; n++) {
      const wrong = await visitor().post("/sign-in/email", { email: n % 2 ? email.toUpperCase() : email, password: "not-the-password-1" });
      assert.equal(wrong.status, 401, `try ${n + 1} is checked`);
    }
    const held = await visitor().post("/sign-in/email", { email, password });
    assert.equal(held.status, 429);
    assert.equal(held.body?.code, WAIT_CODE);
    answers.push(String(held.body?.message));
  }
  assert.equal(answers[0], answers[1], "nothing says whether the account exists");
  assert.match(answers[0], /Try again in 1 minute, or sign in with an email code/);
  // A minute later the right password works, and the count starts again.
  await owner.query("UPDATE sign_in_lock SET last_at=now()-interval '2 minutes',locked_until=now()-interval '1 second' WHERE email=$1", [people.get("pupil")!.email]);
  const pupil = visitor();
  assert.equal((await pupil.post("/sign-in/email", { email: people.get("pupil")!.email, password })).status, 200);
  assert.equal(await pupil.signedIn(), people.get("pupil")!.email);
  assert.equal((await owner.query("SELECT 1 FROM sign_in_lock WHERE email=$1", [people.get("pupil")!.email])).rowCount, 0);
});

test("a wrong try after the wait waits longer; many tries at the same moment cannot slip past; an email code still works", async () => {
  const { email } = people.get("head")!;
  await owner.query("INSERT INTO sign_in_lock (email,tries,last_at,locked_until) VALUES ($1,6,now()-interval '2 minutes',now()-interval '1 second')", [email]);
  assert.equal((await visitor().post("/sign-in/email", { email, password: "still-not-right" })).status, 401);
  const { rows: [row] } = await owner.query<{ tries: number; minutes: number }>("SELECT tries,round(extract(epoch FROM locked_until-last_at)/60)::int AS minutes FROM sign_in_lock WHERE email=$1", [email]);
  assert.deepEqual(row, { tries: 7, minutes: 2 });
  const code = await emailCode(email), head = visitor();
  assert.equal((await head.post("/sign-in/email-otp", { email, otp: code })).status, 200);
  assert.equal(await head.signedIn(), email, "the person is not shut out");
  await owner.query("DELETE FROM sign_in_lock WHERE email=$1", [email]);
  const together = await Promise.all(Array.from({ length: 12 }, () => visitor().post("/sign-in/email", { email, password: "guess-guess-guess" })));
  assert.equal(together.filter(answer => answer.status === 401).length, TRIES_BEFORE_WAIT, "only six were checked");
  await owner.query("DELETE FROM sign_in_lock WHERE email=$1", [email]);
});

test("weak and well-known passwords, and the person's own name or email, are refused with a reason; good ones pass", () => {
  for (const bad of ["short", "password123", "Password@2026!", "P@ssw0rd2026", "1234567890", "qwerty123456", "aaaaaaaaaaaa", "abababababab", "Welcome@123", "abcdefghijkl"]) assert.ok(weakPassword(bad), bad);
  for (const own of ["AshaSen2026", "asha.sen@99", "northfield1"]) assert.match(weakPassword(own, ["Asha Sen", "asha.sen@college.example", "Northfield Institute"]) ?? "", /too close to your name/, own);
  for (const good of [password, "blue kettle seven monsoon", "Tq7!vWz9#LpR", "asha likes paper boats"]) assert.equal(weakPassword(good, ["Asha Sen"]), null, good);
});

test("changing a password checks the old one, refuses a weak one and signs out other devices", async () => {
  const { email } = people.get("pupil")!, here = visitor(), there = visitor();
  await here.post("/sign-in/email", { email, password }); await there.post("/sign-in/email", { email, password });
  const weak = await here.post("/change-password", { currentPassword: password, newPassword: "Password@2026!", revokeOtherSessions: true });
  assert.equal(weak.body?.code, WEAK_CODE);
  const named = await here.post("/change-password", { currentPassword: password, newPassword: "fictional pupil", revokeOtherSessions: true });
  assert.equal(named.body?.code, WEAK_CODE);
  assert.notEqual((await here.post("/change-password", { currentPassword: "wrong-wrong-wrong", newPassword: "seven quiet yellow boats" })).status, 200);
  assert.equal((await here.post("/change-password", { currentPassword: password, newPassword: "seven quiet yellow boats", revokeOtherSessions: true })).status, 200);
  assert.equal(await here.signedIn(), email);
  assert.equal(await there.signedIn(), null);
});

test("only the addresses a browser needs are open; names, emails, passwords and codes of other kinds go through this app's own rules", async () => {
  const { email } = people.get("pupil")!, pupil = visitor();
  await pupil.post("/sign-in/email", { email, password: "seven quiet yellow boats" });
  for (const [path, body] of [["/update-user", { name: "Someone Else" }], ["/change-email", { newEmail: `x-${tag}@nexus.example.invalid` }], ["/email-otp/request-password-reset", { email }],
    ["/email-otp/reset-password", { email, otp: "000000", password: "seven loud yellow boats" }], ["/change-password", {}], ["/two-factor/disable", {}], ["/two-factor/enable", {}], ["/sign-up/email", {}], ["/delete-user", {}]] as const)
    assert.equal((await pupil.post(path, body, { through: "route" })).status, 404, path);
  assert.equal((await owner.query<{ name: string }>('SELECT name FROM "user" WHERE email=$1', [email])).rows[0].name, "Fictional pupil");
  assert.equal((await authGet(new Request(new URL("/api/auth/list-sessions", base)))).status, 404);
  assert.equal((await visitor().post("/sign-in/email", { email, password: "seven quiet yellow boats" }, { through: "route" })).status, 200, "signing in is open");
});

test("past the hourly limit no new code exists at all, however it is asked for", async () => {
  const email = `codes-${tag}@nexus.example.invalid`;
  for (let n = 0; n < CODES_PER_EMAIL_PER_HOUR; n++) await owner.query("INSERT INTO sign_in_code_request (email) VALUES ($1)", [email]);
  assert.equal((await visitor().post("/email-otp/send-verification-otp", { email, type: "sign-in" }, { through: "route" })).status, 200, "the same answer as always");
  assert.equal((await visitor().post("/email-otp/send-verification-otp", { email, type: "forget-password" }, { through: "route" })).status, 400);
  assert.equal((await owner.query("SELECT 1 FROM verification WHERE identifier LIKE $1", [`%-otp-${email}`])).rowCount, 0);
});

test("the second step: set up, asked after a password and after an email code, a kept code works once, and it can be switched off", async () => {
  const { id, email } = people.get("office")!, office = visitor();
  await office.post("/sign-in/email", { email, password });
  assert.notEqual((await office.post("/two-factor/enable", { password: "not-it-not-it", method: "totp" })).status, 200, "needs the password");
  const started = await office.post("/two-factor/enable", { password, method: "totp" });
  const uri = String(started.body?.totpURI), codes = started.body?.backupCodes as string[];
  assert.equal(codes.length, 10);
  assert.equal((await secondStepState(id)).on, false, "nothing changes before a code proves it works");
  assert.equal((await visitor().post("/sign-in/email", { email, password })).body?.twoFactorRedirect, undefined);
  assert.equal((await office.post("/two-factor/verify-totp", { code: appCode(uri) })).status, 200);
  assert.deepEqual(await secondStepState(id), { on: true, offered: true, password: true });
  const { rows: [kept] } = await owner.query<{ secret: string; backupCodes: string }>('SELECT secret,"backupCodes" FROM "twoFactor" WHERE "userId"=$1', [id]);
  assert.ok(!kept.backupCodes.includes(codes[0]) && !uri.includes(kept.secret), "stored encrypted");

  for (const way of ["password", "email code"]) {
    const person = visitor();
    const answer = way === "password" ? await person.post("/sign-in/email", { email, password }) : await person.post("/sign-in/email-otp", { email, otp: await emailCode(email) });
    assert.equal(answer.body?.twoFactorRedirect, true, `${way} alone is not enough`);
    assert.equal(answer.body?.token, undefined);
    assert.equal((await owner.query("SELECT 1 FROM sign_in_lock WHERE email=$1", [email])).rowCount, 0, "a right password is not counted as a wrong one");
    assert.equal(await person.signedIn(), null, `no session after the ${way}`);
    assert.notEqual((await person.post("/two-factor/verify-totp", { code: "000000" })).status, 200);
    assert.equal(await person.signedIn(), null);
    assert.equal((await person.post("/two-factor/verify-totp", { code: appCode(uri) })).status, 200);
    assert.equal(await person.signedIn(), email);
  }
  const lost = visitor();
  await lost.post("/sign-in/email", { email, password });
  assert.equal((await lost.post("/two-factor/verify-backup-code", { code: codes[0] })).status, 200);
  assert.equal(await lost.signedIn(), email);
  const again = visitor();
  await again.post("/sign-in/email", { email, password });
  assert.notEqual((await again.post("/two-factor/verify-backup-code", { code: codes[0] })).status, 200, "a kept code works once");
  assert.equal((await visitor().post("/two-factor/verify-totp", { code: appCode(uri) })).status, 401, "a code without the first step does nothing");

  assert.notEqual((await office.post("/two-factor/disable", { password: "not-it-not-it" })).status, 200);
  assert.equal((await office.post("/two-factor/disable", { password })).status, 200);
  assert.equal((await secondStepState(id)).on, false);
  assert.equal((await visitor().post("/sign-in/email", { email, password })).body?.twoFactorRedirect, undefined);
});

test("Google sign-in is asked for the second step too: the browser is sent to its page without a session", async () => {
  const { secondStep, SECOND_STEP_PAGE } = await import("../lib/second-step-plugin");
  const hook = secondStep().hooks.after[0];
  for (const path of ["/sign-in/email", "/sign-in/email-otp", "/sign-in/social", "/callback/:id"]) assert.ok(hook.matcher({ path } as never), path);
  for (const path of ["/get-session", "/two-factor/verify-totp", "/sign-out"]) assert.equal(hook.matcher({ path } as never), false, path);
  assert.equal(SECOND_STEP_PAGE, "/login/second-step");
});

test("the office sees who has it on and can switch it off for someone else at this college only, with every session ended", async () => {
  const office: Scope = { institution: f.institution, account: people.get("second")!.id, role: "admin" }, { id, email } = people.get("head")!;
  const head = visitor();
  await head.post("/sign-in/email", { email, password });
  const uri = String((await head.post("/two-factor/enable", { password, method: "totp" })).body?.totpURI);
  await head.post("/two-factor/verify-totp", { code: appCode(uri) });
  assert.equal((await staffSecondSteps(office)).find(person => person.account === id)?.on, true);
  assert.deepEqual(await staffSecondSteps({ ...office, account: id, role: "hod" }), []);
  await assert.rejects(() => switchOffFor({ ...office, account: id, role: "hod" }, { account: id, checked: "on" }), /unavailable/);
  await assert.rejects(() => switchOffFor({ ...office, institution: f.otherInstitution }, { account: id, checked: "on" }), /unavailable/);
  await assert.rejects(() => switchOffFor(office, { account: office.account, checked: "on" }), /Settings/);
  await assert.rejects(() => switchOffFor(office, { account: id }), /who is asking/);
  const post = await owner.query<{ id: string }>("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'faculty') RETURNING id", [f.otherInstitution, id]);
  await assert.rejects(() => switchOffFor(office, { account: id, checked: "on" }), /this college's own/);
  await owner.query("DELETE FROM membership WHERE id=$1", [post.rows[0].id]);
  await switchOffFor(office, { account: id, checked: "on" });
  assert.equal((await secondStepState(id)).on, false);
  assert.equal(await head.signedIn(), null);
  assert.equal((await owner.query("SELECT 1 FROM audit_event WHERE action='account.second_step_off_by_office' AND actor_id=$1 AND subject_id=$2", [office.account, id])).rowCount, 1);
});
