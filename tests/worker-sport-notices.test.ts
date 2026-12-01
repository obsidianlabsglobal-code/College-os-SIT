import "../scripts/environment";
import assert from "node:assert/strict";
import { test } from "node:test";
import { Pool } from "pg";

// The sport inbox notices (team selection, trial decision, team announcement) are written by the worker role. Other
// automation tests run jobs through the app role, which can read these tables, so they never saw the worker's missing
// read grant (db/900). This runs the same joins as lib/automation.ts as the worker itself, reading no rows.
test("the worker role can read the tables the sport selection and announcement notices join", async () => {
  assert.ok(process.env.WORKER_DATABASE_URL, "Set WORKER_DATABASE_URL for the nexus_worker role.");
  const worker = new Pool({ connectionString: process.env.WORKER_DATABASE_URL });
  try {
    await worker.query(`SELECT t.id FROM audit_event e JOIN sport_team t ON t.institution_id=e.institution_id AND t.id=e.entity_id
      JOIN team_player p ON (p.institution_id,p.team_id)=(t.institution_id,t.id) AND p.student_id=e.subject_id LIMIT 0`);
    await worker.query(`SELECT t.id FROM team_announcement a JOIN sport_team t ON (t.institution_id,t.id)=(a.institution_id,a.team_id)
      JOIN team_player p ON (p.institution_id,p.team_id)=(t.institution_id,t.id) LIMIT 0`);
    // Still read-only: the worker cannot change a team.
    await assert.rejects(worker.query("UPDATE sport_team SET name=name"), (error: { code?: string }) => error.code === "42501");
  } finally {
    await worker.end();
  }
});
