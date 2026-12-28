// covers: SL-003
import "../scripts/environment";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { db } from "../lib/db";
import { addRehearsal, addRole, decideRequest, productionsView, recordProduction, requestRole } from "../lib/cultural-productions";
import { demoEmail, fixtures as f } from "../scripts/fixtures";
import type { Scope } from "../lib/scope";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const tag = randomUUID().slice(0, 8);
const lead = randomUUID(), officer = randomUUID(), dancer = randomUUID();
const club = randomUUID(), techClub = randomUUID(), facultyClub = randomUUID();
let admin: Scope, teacher: Scope, asha: Scope, neel: Scope, tenant: Scope, leadScope: Scope, officerScope: Scope, dancerScope: Scope;
let at: (hours: number) => string;
const actor = async (alias: string, role: Scope["role"], institution: string = f.institution): Promise<Scope> => ({
  role, institution, account: (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id,
});
const actions = async (entity: string) => (await owner.query<{ action: string; subject_id: string | null }>(
  "SELECT action,subject_id FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [f.institution, entity])).rows.map(r => [r.action, r.subject_id]);
const addClub = async (id: string, category: string, audience: string, name: string, founder: string, members: string[]) => {
  await owner.query(`INSERT INTO club_proposal(institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
    VALUES($1,$2,$3,$4,$5,'Fictional performances.','Be on time.','open',$6,'approved')`, [f.institution, id, founder, category, `${name} ${tag}`, audience]);
  await owner.query("INSERT INTO club(institution_id,id) VALUES($1,$2)", [f.institution, id]);
  for (const who of members) await owner.query("INSERT INTO club_member(institution_id,club_id,account_id,state) VALUES($1,$2,$3,'active')", [f.institution, id, who]);
  await owner.query("INSERT INTO club_grant(institution_id,club_id,account_id,kind) VALUES($1,$2,$3,'lead')", [f.institution, id, founder]);
};
const show = (overrides: Record<string, unknown> = {}) => ({ club, title: `Fictional monsoon play ${tag}`, summary: "A fictional play about the first rain.",
  venue: "Fictional open-air theatre", performs: at(24 * 14), ...overrides });

before(async () => {
  for (const url of [process.env.DATABASE_URL, process.env.MIGRATION_DATABASE_URL]) assert.ok(url && ["localhost", "127.0.0.1"].includes(new URL(url).hostname));
  [admin, teacher, asha, neel, tenant] = await Promise.all([actor("admin", "admin"), actor("faculty", "faculty"), actor("student", "student"),
    actor("outsider", "student"), actor("tenant", "student", f.otherInstitution)]);
  const { rows: [{ timezone }] } = await owner.query<{ timezone: string }>("SELECT timezone FROM institution WHERE id=$1", [f.institution]);
  at = (hours: number) => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short", timeStyle: "short", timeZone: timezone })
    .format(new Date(Date.now() + hours * 3600000)).replace(" ", "T");
  for (const [id, name] of [[lead, "Fictional Director"], [officer, "Fictional Stage Manager"], [dancer, "Fictional Dancer"]]) {
    await owner.query('INSERT INTO "user"(id,name,email,"emailVerified") VALUES($1,$2,$3,true)', [id, `${name} ${tag}`, `${id}@nexus.example.invalid`]);
    await owner.query("INSERT INTO membership(institution_id,account_id,role) VALUES($1,$2,'student')", [f.institution, id]);
  }
  leadScope = { role: "student", institution: f.institution, account: lead };
  officerScope = { role: "student", institution: f.institution, account: officer };
  dancerScope = { role: "student", institution: f.institution, account: dancer };
  await addClub(club, "creative", "campus", "Fictional Theatre Circle", lead, [lead, officer]);
  await owner.query("INSERT INTO club_grant(institution_id,club_id,account_id,kind) VALUES($1,$2,$3,'officer')", [f.institution, club, officer]);
  await addClub(techClub, "technical", "campus", "Fictional Robot Makers", lead, [lead]);
  await addClub(facultyClub, "creative", "faculty", "Fictional Staff Choir", teacher.account, [teacher.account]);
});

after(async () => {
  const productions = (await owner.query<{ id: string }>("SELECT id FROM cultural_production WHERE institution_id=$1 AND club_id=ANY($2)", [f.institution, [club, techClub, facultyClub]])).rows.map(r => r.id);
  const roles = (await owner.query<{ id: string }>("SELECT id FROM cultural_role WHERE institution_id=$1 AND production_id=ANY($2)", [f.institution, productions])).rows.map(r => r.id);
  const rehearsals = (await owner.query<{ id: string }>("SELECT id FROM cultural_rehearsal WHERE institution_id=$1 AND production_id=ANY($2)", [f.institution, productions])).rows.map(r => r.id);
  const entities = [...productions, ...roles, ...rehearsals];
  await owner.query("DELETE FROM job WHERE institution_id=$1 AND event_id IN (SELECT id FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2))", [f.institution, entities]);
  await owner.query("DELETE FROM audit_event WHERE institution_id=$1 AND entity_id=ANY($2)", [f.institution, entities]);
  await owner.query("DELETE FROM cultural_role_request WHERE institution_id=$1 AND role_id=ANY($2)", [f.institution, roles]);
  await owner.query("DELETE FROM cultural_role WHERE institution_id=$1 AND id=ANY($2)", [f.institution, roles]);
  await owner.query("DELETE FROM cultural_rehearsal WHERE institution_id=$1 AND id=ANY($2)", [f.institution, rehearsals]);
  await owner.query("DELETE FROM cultural_production WHERE institution_id=$1 AND id=ANY($2)", [f.institution, productions]);
  for (const id of [club, techClub, facultyClub]) {
    await owner.query("DELETE FROM club_grant WHERE institution_id=$1 AND club_id=$2", [f.institution, id]);
    await owner.query("DELETE FROM club_member WHERE institution_id=$1 AND club_id=$2", [f.institution, id]);
    await owner.query("DELETE FROM club WHERE institution_id=$1 AND id=$2", [f.institution, id]);
    await owner.query("DELETE FROM club_proposal WHERE institution_id=$1 AND id=$2", [f.institution, id]);
  }
  await owner.query("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", [f.institution, [lead, officer, dancer]]);
  await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [[lead, officer, dancer]]);
  await Promise.all([owner.end(), db.end()]);
});

test("a cultural club records a production with rehearsals and parts; students find it, ask for a part and the club decides", async () => {
  // Recording: only a current lead or officer of an active cultural club, for a future performance.
  await assert.rejects(recordProduction(leadScope, show({ performs: at(-2) })), /in the future/);
  await assert.rejects(recordProduction(leadScope, show({ title: " " })));
  await assert.rejects(recordProduction(leadScope, show({ club: techClub })), /unavailable/, "not a cultural club");
  for (const who of [dancerScope, asha, teacher, admin, tenant, { ...leadScope, institution: f.otherInstitution }, { ...leadScope, role: "faculty" as const }])
    await assert.rejects(recordProduction(who, show()), /unavailable/);
  assert.deepEqual((await productionsView(leadScope)).clubs.map(c => c.id), [club]);
  assert.deepEqual((await productionsView(dancerScope)).clubs, []);
  const same = show();  // one time for both: the minute may change between two calls
  const id = await recordProduction(leadScope, same);
  await assert.rejects(recordProduction(officerScope, same), /already recorded this production/);
  assert.deepEqual(await actions(id), [["culture.production_recorded", null]]);

  // Rehearsals start ahead and end before the performance; parts have a kind, a unique name and places.
  await assert.rejects(addRehearsal(officerScope, { production: id, starts: at(-1), ends: at(1), location: "Fictional hall" }), /start in the future/);
  await assert.rejects(addRehearsal(officerScope, { production: id, starts: at(5), ends: at(4), location: "Fictional hall" }), /end after it starts/);
  await assert.rejects(addRehearsal(officerScope, { production: id, starts: at(24 * 14 - 1), ends: at(24 * 14 + 1), location: "Fictional hall" }), /before the performance/);
  await assert.rejects(addRehearsal(officerScope, { production: id, starts: at(48), ends: at(48 + 13), location: "Fictional hall" }), /at most 12 hours/);
  await assert.rejects(addRehearsal(dancerScope, { production: id, starts: at(48), ends: at(50), location: "Fictional hall" }), /unavailable/);
  await assert.rejects(addRehearsal(tenant, { production: id, starts: at(48), ends: at(50), location: "Fictional hall" }), /unavailable/);
  const rehearsal = await addRehearsal(officerScope, { production: id, starts: at(48), ends: at(50), location: "Fictional rehearsal hall" });
  await addRehearsal(leadScope, { production: id, starts: at(96), ends: at(99), location: "Fictional open-air theatre" });
  assert.deepEqual(await actions(rehearsal), [["culture.rehearsal_added", null]]);
  await assert.rejects(addRole(leadScope, { production: id, kind: "orchestra", name: "Flute", places: 1 }));
  await assert.rejects(addRole(leadScope, { production: id, kind: "cast", name: "Lead", places: 0 }));
  await assert.rejects(addRole(asha, { production: id, kind: "cast", name: "Lead", places: 1 }), /unavailable/);
  const lead1 = await addRole(leadScope, { production: id, kind: "cast", name: "The rain spirit", places: 1 });
  const crew = await addRole(officerScope, { production: id, kind: "crew", name: "Lighting", places: "2" });
  await assert.rejects(addRole(leadScope, { production: id, kind: "crew", name: " the rain SPIRIT ", places: 1 }), /already has a part with this name/);
  assert.deepEqual(await actions(lead1), [["culture.role_added", null]]);

  // Discovery: current students and campus teachers of this college see upcoming productions with rehearsals and parts.
  const found = (await productionsView(asha)).upcoming.find(p => p.id === id)!;
  assert.deepEqual([found.club, found.venue, found.rehearsals.length], [`Fictional Theatre Circle ${tag}`, "Fictional open-air theatre", 2]);
  assert.deepEqual(found.rehearsals.map(r => r.location), ["Fictional rehearsal hall", "Fictional open-air theatre"]);
  assert.deepEqual(found.parts.map(p => [p.kind, p.name, p.places, p.taken, p.my_state, p.requests.length]),
    [["cast", "The rain spirit", 1, 0, null, 0], ["crew", "Lighting", 2, 0, null, 0]]);
  assert.ok((await productionsView(teacher)).upcoming.some(p => p.id === id));
  assert.ok((await productionsView(admin)).upcoming.some(p => p.id === id));
  assert.ok(!(await productionsView(tenant)).upcoming.some(p => p.id === id), "another college sees nothing");
  assert.ok(!(await productionsView({ ...asha, institution: f.otherInstitution })).upcoming.some(p => p.id === id));
  assert.deepEqual(await productionsView({ ...admin, role: "principal" }), { upcoming: [], managing: [], clubs: [] });

  // Asking for a part: current students only, once per part, while places are left.
  for (const who of [teacher, admin, tenant, { ...asha, institution: f.otherInstitution }]) await assert.rejects(requestRole(who, { role: lead1 }), /unavailable/);
  await requestRole(asha, { role: lead1, note: "I acted in the fictional school play." });
  await requestRole(dancerScope, { role: lead1, note: "" });
  await requestRole(neel, { role: crew });
  await assert.rejects(requestRole(asha, { role: lead1 }), /already asked for this part/);
  assert.deepEqual(await actions(lead1), [["culture.role_added", null], ["culture.role_requested", asha.account], ["culture.role_requested", dancer]]);
  const ashaSees = (await productionsView(asha)).upcoming.find(p => p.id === id)!;
  assert.equal(ashaSees.parts.find(p => p.id === lead1)!.my_state, "requested");
  assert.deepEqual(ashaSees.parts.flatMap(p => p.requests), [], "students never see who else asked");

  // The club decides: officers see every request; nobody decides their own; declining needs a reason; places are enforced.
  const managed = (await productionsView(officerScope)).managing.find(p => p.id === id)!;
  assert.deepEqual(managed.parts.find(p => p.id === lead1)!.requests.map(r => [r.student, r.note, r.state]),
    [["Asha Sen", "I acted in the fictional school play.", "requested"], [`Fictional Dancer ${tag}`, null, "requested"]]);
  assert.deepEqual((await productionsView(asha)).managing, []);
  for (const who of [asha, teacher, admin, tenant]) await assert.rejects(decideRequest(who, { role: lead1, student: dancer, decision: "accepted" }), /unavailable/);
  await assert.rejects(decideRequest(officerScope, { role: lead1, student: asha.account, decision: "declined", reason: " " }), /reason for declining/);
  await assert.rejects(decideRequest(officerScope, { role: lead1, student: lead, decision: "accepted" }), /not waiting for a decision/);
  await decideRequest(officerScope, { role: lead1, student: dancer, decision: "accepted" });
  await assert.rejects(decideRequest(leadScope, { role: lead1, student: asha.account, decision: "accepted" }), /All places for this part are taken/);
  await assert.rejects(decideRequest(leadScope, { role: lead1, student: dancer, decision: "declined", reason: "Changed" }), /not waiting for a decision/, "no repeated decision");
  await decideRequest(leadScope, { role: lead1, student: asha.account, decision: "declined", reason: "The part is cast; join the crew instead." });
  await assert.rejects(requestRole(neel, { role: lead1 }), /All places for this part are taken/);
  assert.deepEqual((await actions(lead1)).slice(3), [["culture.request_accepted", dancer], ["culture.request_declined", asha.account]]);
  const decided = (await productionsView(asha)).upcoming.find(p => p.id === id)!.parts.find(p => p.id === lead1)!;
  assert.deepEqual([decided.my_state, decided.my_reason, decided.taken], ["declined", "The part is cast; join the crew instead.", 1]);

  // An officer's own request is decided by another officer.
  await requestRole(officerScope, { role: crew });
  await assert.rejects(decideRequest(officerScope, { role: crew, student: officer, decision: "accepted" }), /Another officer must decide/);
  await decideRequest(leadScope, { role: crew, student: officer, decision: "accepted" });

  // A student who leaves the college cannot be accepted.
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [f.institution, neel.account]);
  try {
    await assert.rejects(decideRequest(leadScope, { role: crew, student: neel.account, decision: "accepted" }), /no longer a current student/);
  } finally {
    await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [f.institution, neel.account]);
  }
  await decideRequest(leadScope, { role: crew, student: neel.account, decision: "accepted" });
  assert.equal((await productionsView(neel)).upcoming.find(p => p.id === id)!.parts.find(p => p.id === crew)!.my_state, "accepted");
});

test("audiences, ended grants, suspended clubs and past performances close access", async () => {
  // A faculty-only cultural club: its teacher officer records; students neither see nor ask.
  const staffShow = await recordProduction(teacher, show({ club: facultyClub, title: `Fictional staff concert ${tag}` }));
  const choir = await addRole(teacher, { production: staffShow, kind: "cast", name: "Tenor", places: 4 });
  assert.ok(!(await productionsView(asha)).upcoming.some(p => p.id === staffShow));
  assert.ok((await productionsView(teacher)).managing.some(p => p.id === staffShow));
  await assert.rejects(requestRole(asha, { role: choir }), /unavailable/);

  const id = await recordProduction(leadScope, show({ title: `Fictional dance drama ${tag}` }));
  const part = await addRole(leadScope, { production: id, kind: "cast", name: "Chorus", places: 10 });

  // The officer's grant ends: no more managing.
  await owner.query("UPDATE club_grant SET ended_at=now() WHERE institution_id=$1 AND club_id=$2 AND account_id=$3 AND kind='officer'", [f.institution, club, officer]);
  await assert.rejects(addRole(officerScope, { production: id, kind: "crew", name: "Sound", places: 1 }), /unavailable/);
  assert.ok(!(await productionsView(officerScope)).managing.some(p => p.id === id));
  await requestRole(asha, { role: part });
  await assert.rejects(decideRequest(officerScope, { role: part, student: asha.account, decision: "accepted" }), /unavailable/);

  // A suspended club's productions leave discovery and take no requests or changes.
  await owner.query("UPDATE club SET state='suspended' WHERE institution_id=$1 AND id=$2", [f.institution, club]);
  try {
    assert.ok(!(await productionsView(dancerScope)).upcoming.some(p => p.id === id));
    await assert.rejects(requestRole(dancerScope, { role: part }), /unavailable/);
    await assert.rejects(decideRequest(leadScope, { role: part, student: asha.account, decision: "accepted" }), /unavailable/);
  } finally {
    await owner.query("UPDATE club SET state='active' WHERE institution_id=$1 AND id=$2", [f.institution, club]);
  }

  // Once the performance time passes the production leaves discovery and closes.
  await owner.query("UPDATE cultural_production SET performs_at=now()-interval '1 hour' WHERE institution_id=$1 AND id=$2", [f.institution, id]);
  assert.ok(!(await productionsView(dancerScope)).upcoming.some(p => p.id === id));
  await assert.rejects(requestRole(dancerScope, { role: part }), /already been performed/);
  await assert.rejects(decideRequest(leadScope, { role: part, student: asha.account, decision: "accepted" }), /already been performed/);
  await assert.rejects(addRole(leadScope, { production: id, kind: "crew", name: "Sound", places: 1 }), /already been performed/);

  // A former student sees nothing.
  await owner.query("UPDATE membership SET ended_at=now() WHERE institution_id=$1 AND account_id=$2", [f.institution, dancer]);
  assert.deepEqual(await productionsView(dancerScope), { upcoming: [], managing: [], clubs: [] });
  await owner.query("UPDATE membership SET ended_at=NULL WHERE institution_id=$1 AND account_id=$2", [f.institution, dancer]);
});
