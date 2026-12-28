import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { onlyFor, stale } from "./workflow-error";

// AD-033: team travel to a tournament, requested by the team's coach and approved or declined by the office with a reason.
const unavailable = stale;
const lockMember = (client: PoolClient, scope: Scope) => client.query(
  "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account, scope.role]).then(r => !!r.rowCount);
const local = z.iso.datetime({ local: true });

const requestInput = z.object({ team: z.uuid(), tournament: z.uuid(), destination: z.string().trim().min(1).max(200), purpose: z.string().trim().min(1).max(500),
  departs: local, returns: local });
/** The coach of an internal team asks to travel with the currently selected squad to a tournament the team is entered in. */
export function requestTravel(scope: Scope, raw: unknown) {
  const input = requestInput.parse(raw);
  if (scope.role !== "faculty" && scope.role !== "hod") throw onlyFor("faculty", "hod");
  return transaction(async client => {
    if (!(await lockMember(client, scope))) throw unavailable();
    const { rows: [team] } = await client.query<{ coach_id: string | null }>("SELECT coach_id FROM sport_team WHERE institution_id=$1 AND id=$2 FOR SHARE",
      [scope.institution, input.team]);
    if (!team || team.coach_id !== scope.account) throw unavailable();
    const { rowCount: entered } = await client.query("SELECT 1 FROM tournament_entry WHERE institution_id=$1 AND tournament_id=$2 AND team_id=$3",
      [scope.institution, input.tournament, input.team]);
    if (!entered) throw new WorkflowError("This team is not entered in that tournament.");
    const { rows: [when] } = await client.query<{ journey: string; future: boolean; ordered: boolean }>(`SELECT CASE WHEN b > a THEN tstzrange(a,b)::text END AS journey,a > clock_timestamp() AS future,b > a AS ordered
      FROM (SELECT $1::timestamp AT TIME ZONE i.timezone AS a,$2::timestamp AT TIME ZONE i.timezone AS b FROM institution i WHERE i.id=$3) t`,
      [input.departs, input.returns, scope.institution]);
    if (!when.ordered) throw new WorkflowError("The return must be after the departure.");
    if (!when.future) throw new WorkflowError("Choose a future departure.");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO sport_travel (institution_id,team_id,tournament_id,destination,purpose,journey,requested_by)
      VALUES ($1,$2,$3,$4,$5,$6::tstzrange,$7) RETURNING id`, [scope.institution, input.team, input.tournament, input.destination, input.purpose, when.journey, scope.account]);
    // The squad is the selected players who are still current students.
    const { rowCount: squad } = await client.query(`INSERT INTO sport_traveller (institution_id,travel_id,student_id)
      SELECT p.institution_id,$3,p.student_id FROM team_player p JOIN membership m ON (m.institution_id,m.account_id)=(p.institution_id,p.student_id)
      WHERE p.institution_id=$1 AND p.team_id=$2 AND p.state='selected' AND m.role='student' AND m.ended_at IS NULL`, [scope.institution, input.team, row.id]);
    if (!squad) throw new WorkflowError("Select players for the team before asking to travel.");
    await audit(client, scope, row.id, "sport.travel_requested");
    return row.id;
  });
}

/** The office approves or declines a waiting request with a reason. */
export function decideTravel(scope: Scope, raw: unknown) {
  const input = z.object({ travel: z.uuid(), decision: z.enum(["approved", "declined"]), reason: z.string().trim().min(1).max(500) }).parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    if (!(await lockMember(client, scope))) throw unavailable();
    const { rows: [t] } = await client.query<{ state: string; future: boolean }>(
      "SELECT state,lower(journey) > clock_timestamp() AS future FROM sport_travel WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, input.travel]);
    if (!t || t.state !== "requested") throw new WorkflowError("This request is unavailable or already decided.");
    if (input.decision === "approved" && !t.future) throw new WorkflowError("The departure time has passed.");
    await client.query("UPDATE sport_travel SET state=$3,decided_by=$4,reason=$5 WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.travel, input.decision, scope.account, input.reason]);
    await audit(client, scope, input.travel, `sport.travel_${input.decision}`);
  });
}

/** The requesting coach withdraws a request that is still waiting. */
export function withdrawTravel(scope: Scope, raw: unknown) {
  const travel = z.uuid().parse(raw);
  return transaction(async client => {
    if (!(await lockMember(client, scope))) throw unavailable();
    const { rowCount } = await client.query("UPDATE sport_travel SET state='withdrawn' WHERE institution_id=$1 AND id=$2 AND requested_by=$3 AND state='requested'",
      [scope.institution, travel, scope.account]);
    if (!rowCount) throw new WorkflowError("This request can no longer be withdrawn.");
    await audit(client, scope, travel, "sport.travel_withdrawn");
  });
}

export type Travel = { id: string; team: string; tournament: string; destination: string; purpose: string; departs: Date; returns: Date; state: string;
  reason: string | null; coach: string; mine: boolean; squad: string[] };
/** The office reads every request; the coach reads their own; a student reads requests that list them. */
export async function travelRequests(scope: Scope) {
  return (await db.query<Travel>(`SELECT t.id,st.name AS team,tr.name AS tournament,t.destination,t.purpose,lower(t.journey) AS departs,upper(t.journey) AS returns,
      t.state,t.reason,cu.name AS coach,t.requested_by=$2 AS mine,
      (SELECT coalesce(array_agg(${studentName("$1", "u.id", "u.name")} ORDER BY ${studentName("$1", "u.id", "u.name")}),'{}') FROM sport_traveller x JOIN "user" u ON u.id=x.student_id
        WHERE (x.institution_id,x.travel_id)=(t.institution_id,t.id)) AS squad
    FROM sport_travel t JOIN sport_team st ON (st.institution_id,st.id)=(t.institution_id,t.team_id)
    JOIN sport_tournament tr ON (tr.institution_id,tr.id)=(t.institution_id,t.tournament_id) JOIN "user" cu ON cu.id=t.requested_by
    WHERE t.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND ($3='admin' OR t.requested_by=$2 OR ($3='student' AND t.state<>'withdrawn'
        AND EXISTS (SELECT 1 FROM sport_traveller x WHERE (x.institution_id,x.travel_id)=(t.institution_id,t.id) AND x.student_id=$2)))
    ORDER BY (t.state='requested') DESC,lower(t.journey) DESC LIMIT 60`, [scope.institution, scope.account, scope.role])).rows;
}
