// covers: SL-004
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { academicSocieties } from "../lib/academic-societies";
import { changeClub } from "../lib/clubverse";
import { db } from "../lib/db";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = f.institution): Scope => ({ institution, account: id.get(alias)!, role });
before(async () => {
  for (const alias of ["student", "faculty", "admin", "hod", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
});
after(async () => { await Promise.all([db.end(), owner.end()]); });

test("students find active academic societies they may join and join through CLUBVERSE", async () => {
  const tag = randomUUID().slice(0, 6), asha = as("student", "student");
  const c = { open: randomUUID(), approval: randomUUID(), technical: randomUUID(), suspended: randomUUID(), staff: randomUUID(), tenant: randomUUID() };
  const rows: [string, string, string, string, string, string][] = [
    [f.institution, c.open, "academic", `Power Systems Society ${tag}`, "open", "campus"],
    [f.institution, c.approval, "academic", `IEEE student branch ${tag}`, "approval", "students"],
    [f.institution, c.technical, "technical", `Drone club ${tag}`, "open", "campus"],
    [f.institution, c.suspended, "academic", `Paused society ${tag}`, "open", "campus"],
    [f.institution, c.staff, "academic", `Faculty reading circle ${tag}`, "open", "faculty"],
    [f.otherInstitution, c.tenant, "academic", `Other college society ${tag}`, "open", "campus"],
  ];
  try {
    for (const [institution, club, category, name, joining, audience] of rows) {
      await owner.query(`INSERT INTO club_proposal (institution_id,id,founder_id,category_id,name,purpose,rules,joining,audience,state)
        VALUES ($1,$2,$3,$4,$5,'Fictional subject community','Fictional',$6,$7,'approved')`,
      [institution, club, institution === f.institution ? id.get("admin") : id.get("tenant"), category, name, joining, audience]);
      await owner.query("INSERT INTO club (institution_id,id,state) VALUES ($1,$2,$3)", [institution, club, club === c.suspended ? "suspended" : "active"]);
    }
    const names = async (who: Scope) => (await academicSocieties(who, tag)).map(s => s.name).sort();
    assert.deepEqual(await names(asha), [`IEEE student branch ${tag}`, `Power Systems Society ${tag}`]);
    assert.deepEqual(await names(as("faculty", "faculty")), [`Faculty reading circle ${tag}`, `Power Systems Society ${tag}`]);
    assert.deepEqual(await names(as("hod", "hod")), []);
    assert.deepEqual(await names(as("tenant", "student", f.otherInstitution)), [`Other college society ${tag}`]);
    assert.deepEqual(await names(as("student", "student", f.otherInstitution)), [], "no membership in the other college");

    await changeClub(asha, { operation: "join", club: c.open });
    await changeClub(asha, { operation: "join", club: c.approval });
    await assert.rejects(changeClub(asha, { operation: "join", club: c.staff }), /unavailable/);
    await assert.rejects(changeClub(asha, { operation: "join", club: c.suspended }), /unavailable/);
    const state = Object.fromEntries((await academicSocieties(asha, tag)).map(s => [s.id, s.membership]));
    assert.deepEqual(state, { [c.open]: "active", [c.approval]: "requested" });
  } finally {
    const ids = Object.values(c);
    await owner.query("DELETE FROM audit_event WHERE entity_id=ANY($1::uuid[])", [ids]);
    await owner.query("DELETE FROM club_member WHERE club_id=ANY($1::uuid[])", [ids]);
    await owner.query("DELETE FROM club WHERE id=ANY($1::uuid[])", [ids]);
    await owner.query("DELETE FROM club_proposal WHERE id=ANY($1::uuid[])", [ids]);
  }
});
