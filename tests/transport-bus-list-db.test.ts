// Bus list (11 Dec) against PostgreSQL: import with preview and signed confirm, account linking, a rider's own change,
// the office's change log and number plate, and a re-import that keeps riders' own choices. Every name is invented.
import "../scripts/environment";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";
import { busChoices, changeMyBus, importBusSheet, markBusChangesSeen, myBus, officeBusList, setBusDetails, type BusImportPreview } from "../lib/transport/bus-list";
import { grantFakeTransportOffice } from "./transport-fixture";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8);
const codes = [`T${tag}-1`, `T${tag}-2`];
const people: string[] = [];
let office: Awaited<ReturnType<typeof grantFakeTransportOffice>> | undefined;

after(async () => {
  try {
    const buses = "SELECT id FROM transport_bus WHERE institution_id=$1 AND code=ANY($2)";
    const args = [f.institution, codes];
    await owner.query(`DELETE FROM transport_bus_change WHERE institution_id=$1 AND (to_bus IN (${buses}) OR from_bus IN (${buses}))`, args);
    await owner.query(`DELETE FROM transport_bus_rider WHERE institution_id=$1 AND bus_id IN (${buses})`, args);
    await owner.query(`DELETE FROM transport_bus_stop WHERE institution_id=$1 AND bus_id IN (${buses})`, args);
    await owner.query("DELETE FROM transport_bus WHERE institution_id=$1 AND code=ANY($2)", args);
    if (people.length) await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2::text[])", [f.institution, people]);
    if (office?.granted) await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='transport'", [f.institution, office.account]);
  } finally { await Promise.all([db.end(), owner.end()]); }
});

async function fictionalStudent(name: string) {
  const id = `bus-list-${randomUUID()}`;
  await owner.query(`INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)`, [id, name, `${id}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')", [f.institution, id]);
  people.push(id);
  return { institution: f.institution, account: id, role: "student" } as Scope;
}
const accountOf = async (alias: string) => (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id;
const preview = async (s: Scope, text: string) => {
  const p = await importBusSheet(s, text) as BusImportPreview;
  assert.ok(p.token, p.problems.join(" "));
  return p;
};

test("the office imports a bus list, riders see their own bus and change it, and the office sees every change", async () => {
  office = await grantFakeTransportOffice(owner);
  const transport: Scope = { institution: f.institution, account: office.account, role: "transport" };
  const admin: Scope = { institution: f.institution, account: await accountOf("admin"), role: "admin" };
  const principal: Scope = { institution: f.institution, account: await accountOf("principal"), role: "principal" };
  const faculty: Scope = { institution: f.institution, account: await accountOf("faculty"), role: "faculty" };
  const tess = await fictionalStudent(`Tess Varo ${tag}`), ola = await fictionalStudent(`Ola Brin ${tag}`);
  const facultyName = (await owner.query<{ name: string }>('SELECT name FROM "user" WHERE id=$1', [faculty.account])).rows[0].name;
  const head = "route\tarea\tdriver\tdriver_phone\tincharge\tincharge_phone\tno\tname\tpickup\tyear\ttime";
  const sheet = (northOnly = false) => [head,
    `${codes[0]}\tNorth side\tFictional Driver ${tag}\t90000 44444\tProf. Fictional Incharge\t9000055555\t1\tMs. Tess Varo ${tag}\tNorth Gate\t1st year\t7.45 AM`,
    `${codes[0]}\t\t\t\t\t\t2\tPell Quin ${tag}\tnorth gate\t2nd year\t7.45 AM`,
    northOnly ? `${codes[0]}\t\t\t\t\t\t3\tLark Dunn ${tag}\tLake Road\t1st year\t8:00 AM`
      : `${codes[0]}\t\t\t\t\t\t3\tDr. ${facultyName}\tMill Cross\tFaculty\t8:00 AM`,
    `${codes[1]}\tSouth side\t\t\t\t\t1\tOla Brin ${tag}\tSouth Gate\t2nd year\t8.10 AM`,
    `${codes[1]}\t\t\t\t\t\t2\tFen Oaks ${tag}\tRiver Bend\t3rd year\t8.20 AM`,
  ].join("\n");

  // Preview: nothing written; only the office (admin or transport) may import.
  const first = await preview(transport, sheet());
  assert.deepEqual(first.buses.map(b => [b.code, b.stops, b.riders, b.links]), [[codes[0], 2, 3, 1], [codes[1], 2, 2, 1]]);
  assert.ok(first.odd.some(o => o.text === `${codes[1]} has no driver name.`));
  assert.equal((await owner.query("SELECT 1 FROM transport_bus WHERE institution_id=$1 AND code=ANY($2)", [f.institution, codes])).rowCount, 0);
  await assert.rejects(() => importBusSheet(tess, sheet()));
  await assert.rejects(() => importBusSheet(faculty, sheet()));
  await assert.rejects(() => importBusSheet(transport, sheet(), "1.abc"), /Preview the sheet again/);
  await assert.rejects(() => importBusSheet(transport, sheet(true), first.token), /preview expired or the sheet changed/);
  const saved = await importBusSheet(transport, sheet(), first.token);
  assert.deepEqual(saved, { buses: 2, created: 2, stops: 4, riders: 5, linked: 2 });

  // A linked student sees their bus, stop, contacts and counts only; an unlinked teacher sees none yet.
  const mine = await myBus(tess);
  assert.equal(mine?.bus.code, codes[0]);
  assert.equal(mine?.bus.driverPhone, "9000044444");
  assert.equal(mine?.bus.plate, null);
  assert.deepEqual(mine?.bus.stops.map(s => [s.label, s.time, s.riders]), [["North Gate", 465, 2], ["Mill Cross", 480, 1]]);
  assert.equal(mine?.stop, mine?.bus.stops[0].id);
  assert.equal(mine?.liveTrip, null);
  assert.equal(JSON.stringify(mine).includes("Pell Quin"), false, "no other rider's name reaches a student");
  assert.equal(await myBus(faculty), null);
  const choices = await busChoices(faculty);
  const bus1 = choices.find(b => b.code === codes[0])!, bus2 = choices.find(b => b.code === codes[1])!;
  assert.ok(bus1 && bus2);
  assert.deepEqual(await busChoices(transport), []);

  // Changes: a teacher claims their own unlinked row; a student moves bus; the same choice again is refused.
  await changeMyBus(faculty, { bus: bus1.id, stop: bus1.stops[1].id });
  assert.equal((await myBus(faculty))?.bus.stops[1].riders, 1, "the listed row was claimed, not added twice");
  await changeMyBus(tess, { bus: bus2.id, stop: bus2.stops[1].id });
  await assert.rejects(() => changeMyBus(tess, { bus: bus2.id, stop: bus2.stops[1].id }), /already your bus and stop/);
  await assert.rejects(() => changeMyBus(tess, { bus: bus1.id, stop: bus2.stops[0].id }), /Choose a bus and one of its stops/);
  await assert.rejects(() => changeMyBus(transport, { bus: bus1.id, stop: bus1.stops[0].id }));
  assert.equal((await myBus(tess))?.bus.code, codes[1]);

  // The office sees riders, links and changes (newest first, unseen first); the principal reads; students see nothing.
  const list = (await officeBusList(transport))!;
  const office1 = list.buses.find(b => b.code === codes[0])!, office2 = list.buses.find(b => b.code === codes[1])!;
  assert.deepEqual([office1.riders.length, office1.linked, office1.waiting], [2, 1, 1]);
  assert.deepEqual([office2.riders.length, office2.linked], [3, 2]);
  assert.ok(office2.notes.includes(`${codes[1]} has no driver name.`));
  const ours = list.changes.filter(c => c.to.startsWith(`T${tag}`));
  assert.deepEqual(ours.map(c => [c.from, c.to, c.seen]), [[`${codes[0]} · North Gate`, `${codes[1]} · River Bend`, false], [null, `${codes[0]} · Mill Cross`, false]]);
  assert.equal((await officeBusList(principal))?.write, false);
  assert.equal(await officeBusList(tess), null);
  await assert.rejects(() => markBusChangesSeen(principal, { change: "" }));
  await assert.rejects(() => markBusChangesSeen(tess, { change: "" }));
  assert.equal(await markBusChangesSeen(admin, { change: ours[0].id }), 1);
  assert.equal((await officeBusList(transport))!.changes.find(c => c.id === ours[0].id)?.seen, true);

  // Number plate: tidied to capitals, checked, office only.
  await setBusDetails(transport, { bus: bus1.id, plate: "ka 09 ab 1234", route: "" });
  assert.equal((await myBus(faculty))?.bus.plate, "KA 09 AB 1234");
  await assert.rejects(() => setBusDetails(transport, { bus: bus1.id, plate: "K", route: "" }), /number plate/);
  await assert.rejects(() => setBusDetails(tess, { bus: bus1.id, plate: "KA 01", route: "" }));

  // Re-import: North Gate keeps its id, Mill Cross is retired, sheet riders are replaced, own choices stay.
  const again = await preview(admin, sheet(true));
  assert.equal(again.buses[0].existing, true);
  await importBusSheet(admin, sheet(true), again.token);
  const teacher = await myBus(faculty);
  assert.equal(teacher?.bus.code, codes[0], "the teacher's own choice stays on the bus");
  assert.equal(teacher?.stop, null, "their stop is gone from the list");
  assert.deepEqual(teacher?.bus.stops.map(s => s.label), ["North Gate", "Lake Road"]);
  assert.equal(teacher?.bus.stops[0].id, bus1.stops[0].id);
  assert.equal(teacher?.bus.plate, "KA 09 AB 1234", "the plate survives a re-import");
  assert.equal((await myBus(tess))?.bus.code, codes[1], "a student who moved stays where they chose");
  const relisted = (await officeBusList(transport))!.buses.find(b => b.code === codes[0])!;
  const tessRow = relisted.riders.find(r => r.name.includes("Tess Varo"))!;
  assert.equal(tessRow.linked, false);
  assert.equal(tessRow.note, "Already chose a bus or stop in the app.");
  assert.equal(relisted.riders.length, 4);
  assert.equal((await owner.query("SELECT 1 FROM transport_bus_rider WHERE institution_id=$1 AND bus_id=$2 AND NOT active", [f.institution, bus1.id])).rowCount, 1, "the old sheet row that was not moved");
  assert.equal(await markBusChangesSeen(transport, { change: "" }) >= 1, true);
  assert.equal((await officeBusList(transport))!.changes.filter(c => c.to.startsWith(`T${tag}`) && !c.seen).length, 0);
  assert.equal((await myBus(ola))?.bus.code, codes[1], "a linked student is linked again after a re-import");
});
