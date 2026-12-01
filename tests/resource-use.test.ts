// covers: OP-017
import "../scripts/environment";
import assert from "node:assert/strict";
import { test, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { correctResourceUse, recordResourceUse, resourceBuildings, resourceReport, WHOLE_CAMPUS } from "../lib/resource-use";
import { fixtures, demoEmail, personas } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const as = new Map<string, Scope>();
const i = fixtures.institution;
const tag = randomUUID().slice(0, 6);
const room = randomUUID();
const building = `Fictional block ${tag}`;
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) =>
  assert.rejects(async () => run(), (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));
// Last month in the college's time zone, and a reading date early in it.
const today = new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeZone: "Asia/Kolkata" }).format(new Date());
const last = new Date(`${today.slice(0, 7)}-01T00:00:00Z`);
last.setUTCMonth(last.getUTCMonth() - 1);
const month = last.toISOString().slice(0, 7);
const readOn = `${month}-05`;
const ids: string[] = [];

before(async () => {
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  for (const [alias, [, , role]] of Object.entries(personas)) {
    const { rows: [row] } = await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)]);
    as.set(alias, { account: row.id, role, institution: alias === "tenant" ? fixtures.otherInstitution : fixtures.institution });
  }
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location,capacity) VALUES ($1,$2,$3,'room',$4,30)", [i, room, `Room ${tag}`, building]);
});
after(async () => {
  await owner.query("DELETE FROM resource_entry_version WHERE institution_id=$1 AND entry_id=ANY($2)", [i, ids]);
  await owner.query("DELETE FROM resource_entry WHERE institution_id=$1 AND id=ANY($2)", [i, ids]);
  await owner.query("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", [i, room]);
  await Promise.all([db.end(), owner.end()]);
});

const reading = (overrides: Record<string, unknown> = {}) => ({ building, month, resource: "electricity", quantity: 1200.5, source_kind: "meter",
  source_ref: `Main meter ${tag}`, read_on: readOn, ...overrides });

test("the office records monthly figures with their source; other roles, buildings and dates are refused", async () => {
  const admin = as.get("admin")!;
  for (const alias of ["principal", "hod", "faculty", "student", "tenant"]) await rejects(() => recordResourceUse(as.get(alias)!, reading()));
  await rejects(() => recordResourceUse(admin, reading({ building: `Nowhere ${tag}` })), /building from the list/);
  await rejects(() => recordResourceUse(admin, reading({ resource: "gas" })));
  await rejects(() => recordResourceUse(admin, reading({ source_kind: "guess" })));
  await rejects(() => recordResourceUse(admin, reading({ quantity: -1 })));
  await rejects(() => recordResourceUse(admin, reading({ source_ref: " " })));
  await rejects(() => recordResourceUse(admin, reading({ month: "2999-01", read_on: "2999-01-05" })), /month that has started/);
  await rejects(() => recordResourceUse(admin, reading({ read_on: `${new Date(last.getTime() - 86400000).toISOString().slice(0, 10)}` })), /on or after the first day/);
  await rejects(() => recordResourceUse(admin, reading({ read_on: "2999-01-05" })), /not after today/);
  assert.ok((await resourceBuildings(admin)).includes(building));
  assert.equal((await resourceBuildings(admin))[0], WHOLE_CAMPUS);
  assert.deepEqual(await resourceBuildings(as.get("principal")!), []);

  ids.push(await recordResourceUse(admin, reading()));
  ids.push(await recordResourceUse(admin, reading({ quantity: 300, source_kind: "bill", source_ref: `Bill ${tag}`, read_on: `${month}-28` })));
  ids.push(await recordResourceUse(admin, reading({ building: WHOLE_CAMPUS, resource: "water", quantity: 42.25, source_ref: `Water meter ${tag}` })));
});

test("the month's report sums the latest version of each entry and lists every source", async () => {
  for (const alias of ["admin", "principal"]) {
    const report = (await resourceReport(as.get(alias)!, month))!;
    assert.equal(report.month, month);
    assert.ok(report.months.includes(month));
    const power = report.totals.find(t => t.building === building && t.resource === "electricity")!;
    assert.equal(power.total, 1500.5);
    assert.deepEqual(power.entries.map(e => [e.versions[0].source_kind, e.versions[0].source_ref, e.versions[0].read_on, e.versions[0].recorded_by]),
      [["meter", `Main meter ${tag}`, readOn, "Mira Bose"], ["bill", `Bill ${tag}`, `${month}-28`, "Mira Bose"]]);
    assert.ok(report.campus.find(c => c.resource === "electricity")!.total >= 1500.5);
    assert.ok(report.totals.some(t => t.building === WHOLE_CAMPUS && t.resource === "water" && t.entries.some(e => e.versions[0].quantity === 42.25)));
  }
  assert.equal((await resourceReport(as.get("admin")!, "not-a-month"))!.month, (await resourceReport(as.get("admin")!))!.month, "an invalid month falls back to the latest");
  for (const alias of ["hod", "faculty", "student", "tenant"]) assert.equal(await resourceReport(as.get(alias)!, month), null, alias);
  assert.equal(await resourceReport({ ...as.get("principal")!, institution: fixtures.otherInstitution }, month), null);
});

test("a correction is a new version with a reason; the earlier figure stays and the app cannot rewrite it", async () => {
  const admin = as.get("admin")!;
  const [meter] = ids;
  const fix = { entry: meter, version: 1, quantity: 1250, source_kind: "meter", source_ref: `Main meter ${tag}`, read_on: readOn, reason: "Meter photo re-read; the first figure was mistyped." };
  await rejects(() => correctResourceUse(as.get("principal")!, fix));
  await rejects(() => correctResourceUse(admin, { ...fix, reason: "" }));
  await rejects(() => correctResourceUse(admin, { ...fix, version: 2 }), /changed/);
  await rejects(() => correctResourceUse(admin, { ...fix, entry: randomUUID() }));
  await correctResourceUse(admin, fix);
  // A stale form cannot add a second correction on top.
  await rejects(() => correctResourceUse(admin, fix), /changed/);
  const power = (await resourceReport(as.get("principal")!, month))!.totals.find(t => t.building === building && t.resource === "electricity")!;
  assert.equal(power.total, 1550);
  const entry = power.entries.find(e => e.id === meter)!;
  assert.deepEqual(entry.versions.map(v => [v.version, v.quantity, v.reason]), [[2, 1250, fix.reason], [1, 1200.5, null]]);
  const { rows: events } = await owner.query("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, meter]);
  assert.deepEqual(events.map(e => [e.action, e.revision]), [["resource.recorded", 1], ["resource.corrected", 2]]);
  await assert.rejects(db.query("UPDATE resource_entry_version SET quantity=1 WHERE institution_id=$1 AND entry_id=$2", [i, meter]), /permission denied/);
  await assert.rejects(db.query("DELETE FROM resource_entry_version WHERE institution_id=$1 AND entry_id=$2", [i, meter]), /permission denied/);
  await assert.rejects(db.query("UPDATE resource_entry SET building='x' WHERE institution_id=$1 AND id=$2", [i, meter]), /permission denied/);
});
