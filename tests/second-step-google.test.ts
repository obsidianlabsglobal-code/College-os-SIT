// Google sign-in with the second step on, end to end, with a stand-in for Google's token address. Nothing leaves this machine.
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { Pool } from "pg";

process.env.GOOGLE_CLIENT_ID = "fictional-client"; process.env.GOOGLE_CLIENT_SECRET = "fictional-value";
const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = randomUUID(), email = `google-${id.slice(0, 8)}@nexus.example.invalid`, base = process.env.BETTER_AUTH_URL!;
const real = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  assert.ok(url.startsWith("https://oauth2.googleapis.com/token"), `unexpected address ${url}`);
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url"), now = Math.floor(Date.now() / 1000);
  const token = `${part({ alg: "none" })}.${part({ iss: "https://accounts.google.com", aud: "fictional-client", sub: `g-${id}`, email, email_verified: true, name: "Fictional Head", iat: now, exp: now + 600 })}.x`;
  return new Response(JSON.stringify({ access_token: "fictional", id_token: token, token_type: "Bearer", expires_in: 600 }), { headers: { "content-type": "application/json" } });
}) as typeof fetch;
after(async () => {
  globalThis.fetch = real;
  await owner.query("DELETE FROM verification WHERE value=$1", [id]);
  await owner.query('DELETE FROM "user" WHERE id=$1', [id]);
  await owner.end(); await (await import("../lib/db")).db.end();
});

async function throughGoogle() {
  const { auth } = await import("../lib/auth");
  const jar = new Map<string, string>(), keep = (response: Response) => { for (const line of response.headers.getSetCookie()) { const [pair] = line.split("; "), at = pair.indexOf("="), value = pair.slice(at + 1);
    if (!value || /max-age=0/i.test(line)) jar.delete(pair.slice(0, at)); else jar.set(pair.slice(0, at), value); } };
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
  const start = await auth.handler(new Request(new URL("/api/auth/sign-in/social", base), { method: "POST", headers: { "content-type": "application/json", origin: new URL(base).origin }, body: JSON.stringify({ provider: "google", callbackURL: "/learn" }) }));
  keep(start);
  const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state");
  const back = await auth.handler(new Request(new URL(`/api/auth/callback/google?code=fictional&state=${state}`, base), { headers: { cookie: cookie() } }));
  keep(back);
  return { status: back.status, location: back.headers.get("location"), session: await auth.api.getSession({ headers: new Headers({ cookie: cookie() }) }), jar };
}

test("without the second step Google signs in; with it on, the person lands on the code page and has no session", async () => {
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified","createdAt","updatedAt") VALUES ($1,'Fictional Head',$2,true,now(),now())`, [id, email]);
  const off = await throughGoogle();
  assert.equal(off.location, "/learn"); assert.equal(off.session?.user.email, email);
  await owner.query('UPDATE "user" SET "twoFactorEnabled"=true WHERE id=$1', [id]);
  const before = (await owner.query('SELECT 1 FROM session WHERE "userId"=$1', [id])).rowCount;
  const on = await throughGoogle();
  assert.equal(on.status, 302); assert.equal(on.location, "/login/second-step");
  assert.equal(on.session, null);
  assert.ok([...on.jar.keys()].some(name => name.includes("two_factor")), "the code page knows who is signing in");
  assert.equal((await owner.query('SELECT 1 FROM session WHERE "userId"=$1', [id])).rowCount, before, "no session was left behind");
});
