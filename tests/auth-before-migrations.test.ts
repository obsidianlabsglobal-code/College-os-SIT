// A server of the new release may answer its first request seconds before the release's migrations have run. It must work as soon as they have:
// sign-in and sessions may not stay refused until somebody restarts it. Real sign-in library, real PostgreSQL, fictional account.
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { Pool } from "pg";
import { auth } from "../lib/auth";
import { db } from "../lib/db";
import { demoEmail, demoPassword } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL }), base = process.env.BETTER_AUTH_URL!;
after(async () => { await Promise.all([db.end(), owner.end()]); });
let visit = 0;
const signIn = () => auth.handler(new Request(new URL("/api/auth/sign-in/email", base), { method: "POST", body: JSON.stringify({ email: demoEmail("student"), password: demoPassword }),
  headers: { "content-type": "application/json", origin: new URL(base).origin, "x-forwarded-for": `198.18.77.${++visit}` } })).then(response => response.status, () => 500);

test("a server that met the older schema signs people in once the migrations have run, without a restart", async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  // The one column of the release that the library reads for every account, as it is before the migration.
  await owner.query('ALTER TABLE "user" RENAME COLUMN "twoFactorEnabled" TO "notYet"');
  try { await signIn(); } finally { await owner.query('ALTER TABLE "user" RENAME COLUMN "notYet" TO "twoFactorEnabled"'); }
  assert.equal(await signIn(), 200);
  assert.equal(await auth.api.getSession({ headers: new Headers() }), null, "and answers a visitor without a session");
});
