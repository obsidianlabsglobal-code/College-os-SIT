// covers: ID-014
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { search } from "../lib/search";
import { changeTransportCatalog } from "../lib/transport/catalog";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import { clearTransportFixture, grantFakeTransportOffice } from "./transport-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("search finds a published bus route by name or stop, only for riders and the transport office", async () => {
  const tag = randomUUID().slice(0, 6).toUpperCase(), code = `S${tag}`, title = `Fictional Searchline ${tag}`;
  const gate = await grantFakeTransportOffice(owner);
  const office: Scope = { institution: f.institution, role: "transport", account: gate.account };
  const id = async (alias: string) => (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
  const student: Scope = { institution: f.institution, role: "student", account: await id("student") };
  const faculty: Scope = { institution: f.institution, role: "faculty", account: await id("faculty") };
  try {
    const route = await changeTransportCatalog(office, { operation: "create-route", code, title, direction: "inbound" });
    assert.equal((await search(office, `searchline ${tag}`)).hits.some(h => h.kind === "Bus route"), false, "unpublished routes are not searchable");
    await changeTransportCatalog(office, { operation: "publish-stops", route, expected: 0,
      stops: [{ label: `Quarrytown ${tag}`, lat: 12.25, lon: 76.6, offset: 0 }, { label: `Fictional College Gate ${tag}`, lat: 12.26, lon: 76.61, offset: 10 }] });
    const byName = (await search(student, `searchline ${tag}`)).hits.find(h => h.kind === "Bus route");
    assert.equal(byName?.title, title);
    assert.equal(byName?.detail, "To campus · 2 stops");
    assert.equal(byName?.path, `/transport#route-${route}`);
    const byStop = (await search(student, `quarrytown ${tag}`)).hits.find(h => h.kind === "Bus stop");
    assert.equal(byStop?.title, `Quarrytown ${tag}`);
    assert.match(byStop?.path ?? "", new RegExp(`^/transport#stop-${route}-[0-9a-f-]{36}$`));
    assert.ok((await search(office, `searchline ${tag}`)).hits.some(h => h.kind === "Bus route"));
    assert.equal((await search(faculty, `searchline ${tag}`)).hits.some(h => h.kind === "Bus route" || h.kind === "Bus stop"), false);
    assert.equal((await search({ ...student, institution: randomUUID() }, `quarrytown ${tag}`)).hits.some(h => h.kind === "Bus stop"), false);
  } finally {
    await clearTransportFixture(owner, [code], [], gate);
  }
});
