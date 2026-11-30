import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// SP-*: the office (admin) creates tournaments and teams, assigns coaches and match officials, and schedules fixtures.
// Coaches run trials, training and announcements for their own team. Officials record and revise results with a reason.
// Standings and achievements derive only from completed fixtures and verified participation.
const unavailable = () => new WorkflowError("This action is unavailable.");
export const canOfficiate = (role: Scope["role"]) => role === "faculty" || role === "hod" || role === "admin";
const text = (max: number) => z.string().trim().min(1).max(max);

async function holds(client: PoolClient, scope: Scope, role: Scope["role"]) {
  if (scope.role !== role) return false;
  return !!(await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role])).rowCount;
}
async function requireAdmin(client: PoolClient, scope: Scope) { if (!(await holds(client, scope, "admin"))) throw unavailable(); }
const isStaff = (client: PoolClient, scope: Scope, account: string) => client.query(
  "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role IN ('faculty','hod','admin') AND ended_at IS NULL", [scope.institution, account]).then(r => !!r.rowCount);

const rosterEvidence = (team: string, student: string) => `EXISTS (
  SELECT 1 FROM roster er JOIN offering eo ON (eo.institution_id,eo.id)=(er.institution_id,er.offering_id)
  JOIN course ec ON (ec.institution_id,ec.id)=(eo.institution_id,eo.course_id)
  WHERE er.institution_id=${team}.institution_id AND er.account_id=${student} AND er.role='student'
    AND er.ended_at IS NULL AND (${team}.department_id IS NULL OR ec.department_id=${team}.department_id))`;
const eligibleSql = (team: string, student: string) => `(NOT ${team}.external
  AND EXISTS (SELECT 1 FROM membership em WHERE em.institution_id=${team}.institution_id AND em.account_id=${student} AND em.role='student' AND em.ended_at IS NULL)
  AND ((${team}.department_id IS NULL AND NOT ${team}.needs_enrolment) OR ${rosterEvidence(team, student)}))`;

export function eligibilityReason(department: string | null, needsEnrolment: boolean) {
  return department ? `This team requires current enrolment in a ${department} course.`
    : needsEnrolment ? "This team requires at least one current course enrolment." : "This team is open to current students.";
}

export type Team = { id: string; sport: string; name: string; department: string | null; external: boolean; coach: string | null; coach_id: string | null;
  trials_open: boolean; needs_enrolment: boolean; roster_evidence: boolean; selected: number; my_state: string | null; my_reason: string | null; eligible: boolean;
  requests: { student_id: string; name: string; state: string }[]; announcements: { body: string; author: string; created_at: string }[];
  training: { id: string; venue: string; starts_at: string; ends_at: string }[] };
export type Fixture = { id: string; tournament_id: string; tournament: string; home: string; away: string; home_team_id: string; away_team_id: string; venue: string;
  official: string; official_id: string; starts_at: Date; ends_at: Date; state: string; home_score: number | null; away_score: number | null;
  result_reason: string | null; revision: number; participants: { id: string; name: string }[];
  format: "league" | "knockout"; tiebreak_rule: Tiebreak | null; tiebreak_home: number | null; tiebreak_away: number | null };
/** SP-024: how a level knockout score is settled, in plain words for forms and results. */
export const tiebreakLabel = { penalties: "Penalty shootout", extra_time: "Extra time", super_over: "Super over", sudden_death: "Sudden-death decider" } as const;
export type Tiebreak = keyof typeof tiebreakLabel;
const tiebreakRule = z.enum(Object.keys(tiebreakLabel) as [Tiebreak, ...Tiebreak[]]);
export type Standing = { tournament_id: string; team: string; played: number; won: number; drawn: number; lost: number; scored: number; conceded: number; points: number };

export async function sportsOverview(scope: Scope) {
  const params = [scope.institution, scope.account, scope.role];
  const member = `EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)`;
  // Team members (selected players) and the coach read announcements and training; the office reads everything.
  const inner = `($3='admin' OR t.coach_id=$2 OR EXISTS (SELECT 1 FROM team_player ip WHERE (ip.institution_id,ip.team_id)=(t.institution_id,t.id) AND ip.student_id=$2 AND ip.state='selected'))`;
  const [teams, tournaments, fixtures, standings] = await Promise.all([
    db.query<Team>(`SELECT t.id,t.sport,t.name,d.name AS department,t.external,cu.name AS coach,t.coach_id,t.trials_open,t.needs_enrolment,($3='student' AND ${rosterEvidence("t", "$2")}) AS roster_evidence,
        (SELECT count(*)::int FROM team_player s WHERE (s.institution_id,s.team_id)=(t.institution_id,t.id) AND s.state='selected') AS selected,
        mp.state AS my_state,mp.reason AS my_reason,($3='student' AND ${eligibleSql("t", "$2")}) AS eligible,
        CASE WHEN $3='admin' OR t.coach_id=$2 THEN coalesce((SELECT json_agg(json_build_object('student_id',p.student_id,'name',pu.name,'state',p.state) ORDER BY p.state,pu.name)
          FROM team_player p JOIN "user" pu ON pu.id=p.student_id WHERE (p.institution_id,p.team_id)=(t.institution_id,t.id)),'[]') ELSE '[]' END AS requests,
        CASE WHEN ${inner} THEN coalesce((SELECT json_agg(json_build_object('body',a.body,'author',au.name,'created_at',a.created_at) ORDER BY a.created_at DESC)
          FROM team_announcement a JOIN "user" au ON au.id=a.author_id WHERE (a.institution_id,a.team_id)=(t.institution_id,t.id)),'[]') ELSE '[]' END AS announcements,
        CASE WHEN ${inner} THEN coalesce((SELECT json_agg(json_build_object('id',x.id,'venue',r.name,'starts_at',lower(x.slot),'ends_at',upper(x.slot)) ORDER BY lower(x.slot))
          FROM team_training x JOIN campus_resource r ON (r.institution_id,r.id)=(x.institution_id,x.venue_id)
          WHERE (x.institution_id,x.team_id)=(t.institution_id,t.id) AND upper(x.slot) > clock_timestamp()),'[]') ELSE '[]' END AS training
      FROM sport_team t LEFT JOIN department d ON (d.institution_id,d.id)=(t.institution_id,t.department_id) LEFT JOIN "user" cu ON cu.id=t.coach_id
      LEFT JOIN team_player mp ON (mp.institution_id,mp.team_id)=(t.institution_id,t.id) AND mp.student_id=$2
      WHERE t.institution_id=$1 AND ${member} ORDER BY t.external,t.sport,t.name`, params),
    db.query<{ id: string; name: string; sport: string; level: string; format: "league" | "knockout"; tiebreak: Tiebreak | null; starts_on: string; ends_on: string;
        entries: { id: string; name: string; seed: number | null }[] }>(`SELECT s.id,s.name,s.sport,s.level,s.format,s.tiebreak,
        to_char(s.starts_on,'YYYY-MM-DD') AS starts_on,to_char(s.ends_on,'YYYY-MM-DD') AS ends_on,
        coalesce((SELECT json_agg(json_build_object('id',t.id,'name',t.name,'seed',e.seed) ORDER BY e.seed NULLS LAST,t.name) FROM tournament_entry e JOIN sport_team t ON (t.institution_id,t.id)=(e.institution_id,e.team_id)
          WHERE (e.institution_id,e.tournament_id)=(s.institution_id,s.id)),'[]') AS entries
      FROM sport_tournament s WHERE s.institution_id=$1 AND ${member} ORDER BY s.starts_on DESC`, params),
    db.query<Fixture>(`SELECT f.id,f.tournament_id,s.name AS tournament,h.name AS home,a.name AS away,f.home_team_id,f.away_team_id,r.name AS venue,ou.name AS official,f.official_id,
        lower(f.slot) AS starts_at,upper(f.slot) AS ends_at,f.state,f.home_score,f.away_score,f.result_reason,f.revision,
        s.format,s.tiebreak AS tiebreak_rule,f.tiebreak_home,f.tiebreak_away,
        coalesce((SELECT json_agg(json_build_object('id',p.student_id,'name',pu.name) ORDER BY pu.name) FROM fixture_participant p JOIN "user" pu ON pu.id=p.student_id
          WHERE (p.institution_id,p.fixture_id)=(f.institution_id,f.id)),'[]') AS participants
      FROM sport_fixture f JOIN sport_tournament s ON (s.institution_id,s.id)=(f.institution_id,f.tournament_id)
      JOIN sport_team h ON (h.institution_id,h.id)=(f.institution_id,f.home_team_id) JOIN sport_team a ON (a.institution_id,a.id)=(f.institution_id,f.away_team_id)
      JOIN campus_resource r ON (r.institution_id,r.id)=(f.institution_id,f.venue_id) JOIN "user" ou ON ou.id=f.official_id
      WHERE f.institution_id=$1 AND f.state<>'cancelled' AND ${member} ORDER BY lower(f.slot)`, params),
    standingsQuery(scope),
  ]);
  return { teams: teams.rows, tournaments: tournaments.rows, fixtures: fixtures.rows, standings };
}

/** SP-011: three points for a win, one for a draw, from completed fixtures only. */
async function standingsQuery(scope: Scope) {
  return (await db.query<Standing>(`WITH sides AS (
      SELECT f.institution_id,f.tournament_id,f.home_team_id AS team_id,f.home_score AS gf,f.away_score AS ga FROM sport_fixture f WHERE f.institution_id=$1 AND f.state='completed'
      UNION ALL SELECT f.institution_id,f.tournament_id,f.away_team_id,f.away_score,f.home_score FROM sport_fixture f WHERE f.institution_id=$1 AND f.state='completed')
    SELECT e.tournament_id,t.name AS team,count(s.team_id)::int AS played,count(*) FILTER (WHERE s.gf>s.ga)::int AS won,count(*) FILTER (WHERE s.gf=s.ga)::int AS drawn,
      count(*) FILTER (WHERE s.gf<s.ga)::int AS lost,coalesce(sum(s.gf),0)::int AS scored,coalesce(sum(s.ga),0)::int AS conceded,
      (3*count(*) FILTER (WHERE s.gf>s.ga)+count(*) FILTER (WHERE s.gf=s.ga))::int AS points
    FROM tournament_entry e JOIN sport_team t ON (t.institution_id,t.id)=(e.institution_id,e.team_id)
    LEFT JOIN sides s ON (s.institution_id,s.tournament_id,s.team_id)=(e.institution_id,e.tournament_id,e.team_id)
    WHERE e.institution_id=$1 AND EXISTS (SELECT 1 FROM sport_tournament t0 WHERE (t0.institution_id,t0.id)=(e.institution_id,e.tournament_id) AND t0.format = 'league') AND EXISTS (SELECT 1 FROM membership me WHERE me.institution_id=$1 AND me.account_id=$2 AND me.role=$3 AND me.ended_at IS NULL)
    GROUP BY e.tournament_id,t.name ORDER BY e.tournament_id,points DESC,(coalesce(sum(s.gf),0)-coalesce(sum(s.ga),0)) DESC,t.name`,
  [scope.institution, scope.account, scope.role])).rows;
}

const tournamentInput = z.object({ name: text(160), sport: text(60), level: z.enum(["intramural", "interdepartmental", "intercollege"]),
  format: z.enum(["league", "knockout"]).default("league"), tiebreak: tiebreakRule.optional(), starts_on: z.iso.date(), ends_on: z.iso.date() })
  .refine(v => v.ends_on >= v.starts_on, { message: "The end date cannot be before the start date." })
  .refine(v => !v.tiebreak || v.format === "knockout", { message: "Only knockout tournaments use a tie-break rule." });
export function createTournament(scope: Scope, raw: unknown) {
  const input = tournamentInput.parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO sport_tournament (institution_id,name,sport,level,starts_on,ends_on,created_by,format,tiebreak)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [scope.institution, input.name, input.sport, input.level, input.starts_on, input.ends_on, scope.account, input.format, input.tiebreak ?? null]);
      await audit(client, scope, row.id, "sport.tournament_created");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("A tournament with this name already exists.");
      throw error;
    }
  });
}

/** SP-024: the office sets or changes a knockout tournament's tie-break rule until a tie has been settled under it. */
export function setTiebreakRule(scope: Scope, raw: unknown) {
  const input = z.object({ tournament: z.uuid(), rule: tiebreakRule }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    await lockSportsSchedule(client, scope);
    const { rows: [t] } = await client.query<{ format: string }>("SELECT format FROM sport_tournament WHERE institution_id=$1 AND id=$2 FOR UPDATE",
      [scope.institution, input.tournament]);
    if (!t) throw unavailable();
    if (t.format !== "knockout") throw new WorkflowError("Only knockout tournaments use a tie-break rule.");
    if ((await client.query("SELECT 1 FROM sport_fixture WHERE institution_id=$1 AND tournament_id=$2 AND tiebreak_home IS NOT NULL LIMIT 1",
      [scope.institution, input.tournament])).rowCount) throw new WorkflowError("A tie has already been settled under the current rule, so it cannot change.");
    await client.query("UPDATE sport_tournament SET tiebreak=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, input.tournament, input.rule]);
    await audit(client, scope, input.tournament, "sport.tiebreak_rule_set");
  });
}

const teamInput = z.object({ sport: text(60), name: text(120), department: z.uuid().optional(), external: z.boolean() });
export function createTeam(scope: Scope, raw: unknown) {
  const input = teamInput.parse(raw);
  if (input.external && input.department) throw new WorkflowError("An external opponent has no department.");
  return transaction(async client => {
    await requireAdmin(client, scope);
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO sport_team (institution_id,sport,name,department_id,external,created_by)
        SELECT $1,$2,$3,$4::uuid,$5,$6 WHERE $4::uuid IS NULL OR EXISTS (SELECT 1 FROM department WHERE institution_id=$1 AND id=$4::uuid) RETURNING id`,
      [scope.institution, input.sport, input.name, input.department ?? null, input.external, scope.account]);
      if (!row) throw new WorkflowError("Choose a department of this institution.");
      await audit(client, scope, row.id, input.external ? "sport.opponent_added" : "sport.team_created");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("A team with this name already exists for the sport.");
      throw error;
    }
  });
}

async function lockTeam(client: PoolClient, scope: Scope, id: string) {
  const { rows: [team] } = await client.query<{ external: boolean; coach_id: string | null; department_id: string | null }>(
    "SELECT external,coach_id,department_id FROM sport_team WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, id]);
  if (!team) throw unavailable();
  return team;
}

/** SP-005: the office assigns a current teacher as coach. */
export function assignCoach(scope: Scope, raw: unknown) {
  const input = z.object({ team: z.uuid(), coach: z.string().min(1).max(100) }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    const team = await lockTeam(client, scope, input.team);
    if (team.external) throw new WorkflowError("External opponents have no coach here.");
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role IN ('faculty','hod') AND ended_at IS NULL",
      [scope.institution, input.coach]);
    if (!rowCount) throw new WorkflowError("Choose a current teacher as coach.");
    await client.query("UPDATE sport_team SET coach_id=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, input.team, input.coach]);
    await audit(client, scope, input.team, "sport.coach_assigned", undefined, input.coach);
  });
}

async function requireCoach(client: PoolClient, scope: Scope, teamId: string) {
  const team = await lockTeam(client, scope, teamId);
  const coachRole = scope.role === "faculty" || scope.role === "hod";
  if (!coachRole || team.coach_id !== scope.account || !(await holds(client, scope, scope.role))) throw unavailable();
  return team;
}

/** SP-004: the coach opens or closes trials for their team. */
export function setTrials(scope: Scope, raw: unknown) {
  const input = z.object({ team: z.uuid(), open: z.boolean() }).parse(raw);
  return transaction(async client => {
    await requireCoach(client, scope, input.team);
    await client.query("UPDATE sport_team SET trials_open=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, input.team, input.open]);
    await audit(client, scope, input.team, input.open ? "sport.trials_opened" : "sport.trials_closed");
  });
}

/** SP-004 / SP-015: an eligible student requests a trial while trials are open; the refusal says what to correct. */
export function requestTrial(scope: Scope, id: unknown) {
  const teamId = z.uuid().parse(id);
  return transaction(async client => {
    if (!(await holds(client, scope, "student"))) throw unavailable();
    const { rows: [team] } = await client.query<{ trials_open: boolean; eligible: boolean; department: string | null; needs_enrolment: boolean }>(
      `SELECT t.trials_open,t.needs_enrolment,${eligibleSql("t", "$3")} AS eligible,d.name AS department FROM sport_team t
       LEFT JOIN department d ON (d.institution_id,d.id)=(t.institution_id,t.department_id) WHERE t.institution_id=$1 AND t.id=$2 FOR SHARE OF t`,
      [scope.institution, teamId, scope.account]);
    if (!team || !team.trials_open) throw new WorkflowError("Trials are not open for this team.");
    if (!team.eligible) throw new WorkflowError(`${eligibilityReason(team.department, team.needs_enrolment)} Ask the office if your enrolment is missing.`);
    const added = await client.query("INSERT INTO team_player (institution_id,team_id,student_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING", [scope.institution, teamId, scope.account]);
    if (!added.rowCount) throw new WorkflowError("You already asked for a trial with this team.");
    await audit(client, scope, teamId, "sport.trial_requested");
  });
}

/** SP-003 / SP-004: the coach selects or declines a requested player, with a reason; a still-eligible player only. */
export function decideTrial(scope: Scope, raw: unknown) {
  const input = z.object({ team: z.uuid(), student: z.string().min(1).max(100), decision: z.enum(["selected", "declined"]), reason: text(500) }).parse(raw);
  return transaction(async client => {
    await requireCoach(client, scope, input.team);
    const { rows: [row] } = await client.query<{ eligible: boolean }>(`SELECT ${eligibleSql("t", "p.student_id")} AS eligible FROM team_player p
      JOIN sport_team t ON (t.institution_id,t.id)=(p.institution_id,p.team_id)
      WHERE p.institution_id=$1 AND p.team_id=$2 AND p.student_id=$3 AND p.state='requested' FOR UPDATE OF p`, [scope.institution, input.team, input.student]);
    if (!row) throw new WorkflowError("This request is unavailable or already decided.");
    if (input.decision === "selected" && !row.eligible) throw new WorkflowError("This student is no longer eligible for the team.");
    await client.query(`UPDATE team_player SET state=$4,reason=$5,decided_by=$6,decided_at=clock_timestamp()
      WHERE institution_id=$1 AND team_id=$2 AND student_id=$3`, [scope.institution, input.team, input.student, input.decision, input.reason, scope.account]);
    await audit(client, scope, input.team, `sport.player_${input.decision}`, undefined, input.student);
  });
}

const seedInput = z.coerce.number().int().min(1).max(32);
async function requireFreeSeed(client: PoolClient, scope: Scope, tournament: string, team: string, seed: number | undefined, format: string) {
  if (seed === undefined) return;
  if (format !== "knockout") throw new WorkflowError("Seeds apply to knockout tournaments only.");
  if ((await client.query("SELECT 1 FROM tournament_entry WHERE institution_id=$1 AND tournament_id=$2 AND seed=$3 AND team_id<>$4",
    [scope.institution, tournament, seed, team])).rowCount) throw new WorkflowError(`Seed ${seed} is already given to another team.`);
}

/** SP-008 / SP-020 / SP-021: entries follow the tournament level; a knockout entry may carry a seed. */
export function enterTeam(scope: Scope, raw: unknown) {
  const input = z.object({ tournament: z.uuid(), team: z.uuid(), seed: seedInput.optional() }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    await lockSportsSchedule(client, scope);
    const { rows: [t] } = await client.query<{ level: string; sport: string; format: string }>("SELECT level,sport,format FROM sport_tournament WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.tournament]);
    const team = await lockTeam(client, scope, input.team);
    const { rows: [{ sport }] } = await client.query("SELECT sport FROM sport_team WHERE institution_id=$1 AND id=$2", [scope.institution, input.team]);
    if (!t) throw unavailable();
    if ((await client.query("SELECT 1 FROM sport_bracket_match WHERE institution_id=$1 AND tournament_id=$2 LIMIT 1", [scope.institution, input.tournament])).rowCount) throw new WorkflowError("Entries are closed after the bracket is published.");
    if (sport !== t.sport) throw new WorkflowError("The team plays a different sport.");
    if (team.external && t.level !== "intercollege") throw new WorkflowError("External opponents can only enter intercollege tournaments.");
    if (t.level === "interdepartmental" && !team.department_id) throw new WorkflowError("Interdepartmental tournaments take department teams only.");
    await requireFreeSeed(client, scope, input.tournament, input.team, input.seed, t.format);
    const added = await client.query("INSERT INTO tournament_entry (institution_id,tournament_id,team_id,seed) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING",
      [scope.institution, input.tournament, input.team, input.seed ?? null]);
    if (!added.rowCount) throw new WorkflowError("The team is already entered.");
    await audit(client, scope, input.team, "sport.team_entered");
  });
}

/** SP-008: the office sets or clears an entrant's seed until the bracket is published. */
export function setEntrySeed(scope: Scope, raw: unknown) {
  const input = z.object({ tournament: z.uuid(), team: z.uuid(), seed: seedInput.optional() }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    await lockSportsSchedule(client, scope);
    const { rows: [t] } = await client.query<{ format: string }>("SELECT format FROM sport_tournament WHERE institution_id=$1 AND id=$2", [scope.institution, input.tournament]);
    if (!t || !(await client.query("SELECT 1 FROM tournament_entry WHERE institution_id=$1 AND tournament_id=$2 AND team_id=$3 FOR UPDATE",
      [scope.institution, input.tournament, input.team])).rowCount) throw unavailable();
    if (t.format !== "knockout") throw new WorkflowError("Seeds apply to knockout tournaments only.");
    if ((await client.query("SELECT 1 FROM sport_bracket_match WHERE institution_id=$1 AND tournament_id=$2 LIMIT 1", [scope.institution, input.tournament])).rowCount)
      throw new WorkflowError("Seeds are fixed once the bracket is published.");
    await requireFreeSeed(client, scope, input.tournament, input.team, input.seed, t.format);
    await client.query("UPDATE tournament_entry SET seed=$4 WHERE institution_id=$1 AND tournament_id=$2 AND team_id=$3",
      [scope.institution, input.tournament, input.team, input.seed ?? null]);
    await audit(client, scope, input.team, "sport.entry_seeded");
  });
}

const slotInput = { start: z.iso.datetime({ local: true }), minutes: z.coerce.number().int().min(15).max(480) };
const range = (start: string, minutes: number) => `[${start}+05:30,${new Date(new Date(`${start}+05:30`).getTime() + minutes * 60000).toISOString()})`;

/** Selected players of the given teams who have a published class during the slot (SP-009 academic conflicts). */
async function classClashes(client: PoolClient, scope: Scope, teams: string[], slot: string) {
  const { rows: [row] } = await client.query<{ n: number }>(`SELECT count(DISTINCT p.student_id)::int AS n FROM team_player p
    JOIN roster r ON r.institution_id=p.institution_id AND r.account_id=p.student_id AND r.role='student' AND r.ended_at IS NULL
    JOIN class_session s ON (s.institution_id,s.offering_id)=(r.institution_id,r.offering_id) AND s.state IN ('published','conducted') AND s.slot && $3::tstzrange
    WHERE p.institution_id=$1 AND p.team_id=ANY($2) AND p.state='selected'`, [scope.institution, teams, slot]);
  return row.n;
}

/** Selected players of the given teams who sit a published exam of one of their courses during the slot (SP-009). */
async function examClashes(client: PoolClient, scope: Scope, teams: string[], slot: string) {
  const { rows: [row] } = await client.query<{ n: number }>(`SELECT count(DISTINCT p.student_id)::int AS n FROM team_player p
    JOIN roster r ON r.institution_id=p.institution_id AND r.account_id=p.student_id AND r.role='student' AND r.ended_at IS NULL
    JOIN exam_sitting e ON (e.institution_id,e.offering_id)=(r.institution_id,r.offering_id) AND e.state='published' AND e.slot && $3::tstzrange
    WHERE p.institution_id=$1 AND p.team_id=ANY($2) AND p.state='selected'`, [scope.institution, teams, slot]);
  return row.n;
}

const lockSportsSchedule = (client: PoolClient, scope: Scope) =>
  client.query("SELECT pg_advisory_xact_lock(hashtextextended('nexus-sports:'||$1::text,0))", [scope.institution]);

const busySources = `
  SELECT slot,'class' AS kind FROM class_session WHERE institution_id=$1 AND room_id=$2 AND state IN ('published','conducted')
  UNION ALL SELECT slot,'booking' FROM facility_booking WHERE institution_id=$1 AND resource_id=$2 AND state='approved'
  UNION ALL SELECT slot,'booking' FROM resource_booking WHERE institution_id=$1 AND resource_id=$2 AND state='confirmed'
  UNION ALL SELECT slot,'fixture' FROM sport_fixture WHERE institution_id=$1 AND venue_id=$2 AND state<>'cancelled'
  UNION ALL SELECT slot,'training' FROM team_training WHERE institution_id=$1 AND venue_id=$2
  UNION ALL SELECT slot,'exam' FROM exam_sitting WHERE institution_id=$1 AND room_id=$2 AND state='published'`;

async function requireFreeVenue(client: PoolClient, scope: Scope, venue: string, slot: string) {
  if (!(await client.query("SELECT 1 FROM campus_resource WHERE institution_id=$1 AND id=$2 AND kind='room'", [scope.institution, venue])).rowCount)
    throw new WorkflowError("Choose a venue of this college.");
  const { rows } = await client.query<{ kind: string }>(`SELECT kind FROM (${busySources}) occupancy WHERE slot && $3::tstzrange`, [scope.institution, venue, slot]);
  if (rows.length) throw new WorkflowError(rows.every(r => r.kind === "training") ? "The venue already has a training session at that time."
    : "The venue is already in use at that time.");
}

const fixtureInput = z.object({ tournament: z.uuid(), home: z.uuid(), away: z.uuid(), venue: z.uuid(), official: z.string().min(1).max(100), ...slotInput });
type FixtureInput = z.infer<typeof fixtureInput>;

async function insertFixture(client: PoolClient, scope: Scope, input: FixtureInput, slot: string) {
  if (input.home === input.away) throw new WorkflowError("Choose two different teams.");
  const { rows: entries } = await client.query("SELECT team_id FROM tournament_entry WHERE institution_id=$1 AND tournament_id=$2 AND team_id IN ($3,$4)",
    [scope.institution, input.tournament, input.home, input.away]);
  if (entries.length !== 2) throw new WorkflowError("Both teams must be entered in the tournament.");
  if ((await client.query(`SELECT 1 FROM sport_team t WHERE t.institution_id=$1 AND t.id IN ($2,$3) AND t.external
      AND NOT EXISTS (SELECT 1 FROM sport_external_opponent o WHERE (o.institution_id,o.team_id)=(t.institution_id,t.id))`,
    [scope.institution, input.home, input.away])).rowCount) throw new WorkflowError("Record how the sports office verified this external opponent before scheduling a fixture.");
  if (!(await isStaff(client, scope, input.official))) throw new WorkflowError("Choose a current staff member as official.");
  const { rowCount: busy } = await client.query(`SELECT 1 FROM sport_fixture WHERE institution_id=$1 AND state<>'cancelled' AND slot && $2::tstzrange
    AND (home_team_id IN ($3,$4) OR away_team_id IN ($3,$4))`, [scope.institution, slot, input.home, input.away]);
  if (busy) throw new WorkflowError("One of the teams already has a fixture at that time.");
  const training = await client.query(`SELECT 1 FROM team_training WHERE institution_id=$1 AND team_id IN ($3,$4) AND slot && $2::tstzrange`,
    [scope.institution, slot, input.home, input.away]);
  if (training.rowCount) throw new WorkflowError("One of the teams already has training at that time.");
  const officialBusy = await client.query(`SELECT 1 FROM sport_fixture WHERE institution_id=$1 AND official_id=$2 AND state<>'cancelled' AND slot && $3::tstzrange
    UNION ALL SELECT 1 FROM class_session WHERE institution_id=$1 AND faculty_id=$2 AND state IN ('published','conducted') AND slot && $3::tstzrange
    UNION ALL SELECT 1 FROM exam_sitting WHERE institution_id=$1 AND invigilator_id=$2 AND state='published' AND slot && $3::tstzrange`,
    [scope.institution, input.official, slot]);
  const clashes = await classClashes(client, scope, [input.home, input.away], slot);
  if (clashes) throw new WorkflowError(`${clashes} selected ${clashes === 1 ? "player has" : "players have"} a class at that time. Choose another slot.`);
  const exams = await examClashes(client, scope, [input.home, input.away], slot);
  if (exams) throw new WorkflowError(`${exams} selected ${exams === 1 ? "player has" : "players have"} an exam at that time. Choose another slot.`);
  await requireFreeVenue(client, scope, input.venue, slot);
  if (officialBusy.rowCount) throw new WorkflowError("The match official already has a fixture, class or exam duty at that time.");
  const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO sport_fixture (institution_id,tournament_id,home_team_id,away_team_id,venue_id,official_id,slot,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7::tstzrange,$8) RETURNING id`, [scope.institution, input.tournament, input.home, input.away, input.venue, input.official, slot, scope.account]);
  await audit(client, scope, row.id, "sport.fixture_scheduled");
  return row.id;
}

export function scheduleFixture(scope: Scope, raw: unknown) {
  const input = fixtureInput.parse(raw);
  const slot = range(input.start, input.minutes);
  return transaction(async client => {
    await requireAdmin(client, scope);
    await lockSportsSchedule(client, scope);
    const { rows: [t] } = await client.query("SELECT format FROM sport_tournament WHERE institution_id=$1 AND id=$2", [scope.institution, input.tournament]);
    if (!t) throw unavailable();
    if (t.format === "knockout") throw new WorkflowError("Use the tournament bracket to schedule a knockout match.");
    return insertFixture(client, scope, input, slot);
  });
}

export type DrawEntry = { id: string; name: string; seed: number | null };
export type DrawPair = { position: number; home: DrawEntry; away: DrawEntry | null };
/**
 * SP-008: the first round for 2 to 32 entrants, already ranked (seeds first, then alphabetically). The draw fills the
 * next power-of-two bracket in standard seeding order, so seed 1 meets the lowest rank, the top seeds sit in separate
 * halves, and the missing places become byes for the top ranks. An unseeded field of 2, 4, 8, 16 or 32 keeps the
 * alphabetical pairing of neighbours.
 */
export function drawFirstRound(ranked: DrawEntry[]): { size: number; pairs: DrawPair[] } | null {
  const n = ranked.length;
  if (n < 2 || n > 32) return null;
  let size = 2;
  while (size < n) size *= 2;
  if (size === n && ranked.every(e => e.seed === null))
    return { size, pairs: Array.from({ length: size / 2 }, (_, p) => ({ position: p + 1, home: ranked[p * 2], away: ranked[p * 2 + 1] })) };
  let order = [1, 2];
  while (order.length < size) { const width = order.length * 2; order = order.flatMap(x => [x, width + 1 - x]); }
  return { size, pairs: Array.from({ length: size / 2 }, (_, p) => ({ position: p + 1, home: ranked[order[p * 2] - 1],
    away: order[p * 2 + 1] <= n ? ranked[order[p * 2 + 1] - 1] : null })) };
}
const rankedEntries = `SELECT t.id,t.name,e.seed FROM tournament_entry e JOIN sport_team t ON (e.institution_id,e.team_id)=(t.institution_id,t.id)
  WHERE e.institution_id=$1 AND e.tournament_id=$2 ORDER BY e.seed NULLS LAST,lower(t.name),t.id`;

/** SP-022: the office previews the first-round draw (with seeds and byes) before publishing. Read-only. */
export async function draftKnockoutDraw(scope: Scope, id: unknown) {
  const tournament = z.uuid().safeParse(id);
  if (scope.role !== "admin" || !tournament.success) return null;
  const { rows: [t] } = await db.query(`SELECT 1 FROM sport_tournament s WHERE s.institution_id=$1 AND s.id=$2 AND s.format='knockout'
    AND NOT EXISTS (SELECT 1 FROM sport_bracket_match b WHERE (b.institution_id,b.tournament_id)=(s.institution_id,s.id))
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$3 AND m.role='admin' AND m.ended_at IS NULL)`,
  [scope.institution, tournament.data, scope.account]);
  if (!t) return null;
  return drawFirstRound((await db.query<DrawEntry>(rankedEntries, [scope.institution, tournament.data])).rows);
}

export function startBracket(scope: Scope, id: unknown) {
  const tournament = z.uuid().parse(id);
  return transaction(async client => {
    await requireAdmin(client, scope);
    await lockSportsSchedule(client, scope);
    const { rows: [t] } = await client.query("SELECT format FROM sport_tournament WHERE institution_id=$1 AND id=$2", [scope.institution, tournament]);
    if (t?.format !== "knockout") throw unavailable();
    if ((await client.query("SELECT 1 FROM sport_bracket_match WHERE institution_id=$1 AND tournament_id=$2 LIMIT 1", [scope.institution, tournament])).rowCount)
      throw new WorkflowError("This bracket is already published.");
    const draw = drawFirstRound((await client.query<DrawEntry>(rankedEntries, [scope.institution, tournament])).rows);
    if (!draw) throw new WorkflowError("Enter 2 to 32 teams before publishing the bracket.");
    for (let round = 1, count = draw.size / 2; count >= 1; round++, count /= 2) {
      for (let position = 1; position <= count; position++) {
        const pair = round === 1 ? draw.pairs[position - 1] : null;
        await client.query(`INSERT INTO sport_bracket_match (institution_id,tournament_id,round,position,seed_home_id,seed_away_id)
          VALUES ($1,$2,$3,$4,$5,$6)`, [scope.institution, tournament, round, position, pair?.home.id ?? null, pair?.away?.id ?? null]);
      }
    }
    await audit(client, scope, tournament, "sport.bracket_published");
  });
}

export type BracketMatch = {
  tournament: string; round: number; position: number; fixture_id: string | null; home_id: string | null; away_id: string | null;
  home: string | null; away: string | null; winner: string | null; starts_at: Date | null; ready_after: Date | null; bye: boolean;
};
// SP-024: a level score advances the side that won the verified tie-break recorded with the result.
const winner = (fixture: string) => `CASE WHEN ${fixture}.state='completed' THEN
  CASE WHEN ${fixture}.home_score > ${fixture}.away_score THEN ${fixture}.home_team_id
    WHEN ${fixture}.away_score > ${fixture}.home_score THEN ${fixture}.away_team_id
    WHEN ${fixture}.tiebreak_home > ${fixture}.tiebreak_away THEN ${fixture}.home_team_id
    WHEN ${fixture}.tiebreak_away > ${fixture}.tiebreak_home THEN ${fixture}.away_team_id END END`;
// SP-008: a first-round bye advances its team without a fixture.
const advanced = (match: string, fixture: string) => `CASE WHEN ${match}.round=1 AND ${match}.seed_away_id IS NULL THEN ${match}.seed_home_id ELSE ${winner(fixture)} END`;
const bracketSql = `WITH resolved AS (
    SELECT b.institution_id,b.tournament_id AS tournament,b.round,b.position,b.fixture_id,(b.round=1 AND b.seed_away_id IS NULL) AS bye,
      coalesce(b.seed_home_id,${advanced("l", "fl")}) AS home_id,coalesce(b.seed_away_id,${advanced("r", "fr")}) AS away_id,
      lower(f.slot) AS starts_at,greatest(upper(fl.slot),upper(fr.slot)) AS ready_after,${advanced("b", "f")} AS winner_id
    FROM sport_bracket_match b
    LEFT JOIN sport_bracket_match l ON l.institution_id=b.institution_id AND l.tournament_id=b.tournament_id AND l.round=b.round-1 AND l.position=b.position*2-1
    LEFT JOIN sport_bracket_match r ON r.institution_id=b.institution_id AND r.tournament_id=b.tournament_id AND r.round=b.round-1 AND r.position=b.position*2
    LEFT JOIN sport_fixture f ON (f.institution_id,f.id)=(b.institution_id,b.fixture_id)
    LEFT JOIN sport_fixture fl ON (fl.institution_id,fl.id)=(l.institution_id,l.fixture_id)
    LEFT JOIN sport_fixture fr ON (fr.institution_id,fr.id)=(r.institution_id,r.fixture_id)
    WHERE b.institution_id=$1)
  SELECT b.*,h.name AS home,a.name AS away,w.name AS winner FROM resolved b
  LEFT JOIN sport_team h ON (h.institution_id,h.id)=(b.institution_id,b.home_id)
  LEFT JOIN sport_team a ON (a.institution_id,a.id)=(b.institution_id,b.away_id)
  LEFT JOIN sport_team w ON (w.institution_id,w.id)=(b.institution_id,b.winner_id)`;

export async function brackets(scope: Scope) {
  return (await db.query<BracketMatch>(`${bracketSql} WHERE EXISTS (SELECT 1 FROM membership m
    WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL) ORDER BY b.tournament,b.round,b.position`,
  [scope.institution, scope.account, scope.role])).rows;
}

export function scheduleBracketMatch(scope: Scope, raw: unknown) {
  const input = z.object({ tournament: z.uuid(), round: z.coerce.number().int().min(1).max(5), position: z.coerce.number().int().min(1).max(16),
    venue: z.uuid(), official: z.string().min(1).max(100), ...slotInput }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    await lockSportsSchedule(client, scope);
    const { rows: [b] } = await client.query<BracketMatch>(`${bracketSql} WHERE b.tournament=$2 AND b.round=$3 AND b.position=$4`,
      [scope.institution, input.tournament, input.round, input.position]);
    if (b?.bye) throw new WorkflowError("This team has a bye and advances without a match.");
    if (!b || b.fixture_id || !b.home_id || !b.away_id) throw new WorkflowError("Wait for both teams to qualify before scheduling this match.");
    if (b.ready_after && new Date(`${input.start}+05:30`) < b.ready_after) throw new WorkflowError("Schedule this match after both earlier matches end.");
    const id = await insertFixture(client, scope, { ...input, home: b.home_id, away: b.away_id }, range(input.start, input.minutes));
    await client.query(`UPDATE sport_bracket_match SET fixture_id=$5 WHERE institution_id=$1 AND tournament_id=$2 AND round=$3 AND position=$4`,
      [scope.institution, input.tournament, input.round, input.position,id]);
    return id;
  });
}

const winningSide = (home: number, away: number, tiebreakHome: number | null, tiebreakAway: number | null) =>
  home > away ? "home" : away > home ? "away" : tiebreakHome === null || tiebreakAway === null ? null : tiebreakHome > tiebreakAway ? "home" : "away";

/**
 * SP-010 / SP-023 / SP-024: only the assigned official records a result after the start; any revision needs a reason.
 * A level knockout score also needs the decisive score under the tournament's tie-break rule.
 */
export function recordResult(scope: Scope, raw: unknown) {
  const score = z.coerce.number().int().min(0).max(999);
  const input = z.object({ fixture: z.uuid(), home: score, away: score, tiebreakHome: score.optional(), tiebreakAway: score.optional(),
    reason: z.string().trim().max(500).optional() }).parse(raw);
  return transaction(async client => {
    await lockSportsSchedule(client, scope);
    const { rows: [f] } = await client.query<{ state: string; official_id: string; started: boolean; revision: number; home_score: number | null; away_score: number | null;
      tiebreak_home: number | null; tiebreak_away: number | null; rule: Tiebreak | null }>(
      `SELECT f.state,f.official_id,lower(f.slot) <= clock_timestamp() AS started,f.revision,f.home_score,f.away_score,f.tiebreak_home,f.tiebreak_away,t.tiebreak AS rule
       FROM sport_fixture f JOIN sport_tournament t ON (t.institution_id,t.id)=(f.institution_id,f.tournament_id)
       WHERE f.institution_id=$1 AND f.id=$2 FOR UPDATE OF f`,
      [scope.institution, input.fixture]);
    if (!f || f.official_id !== scope.account || f.state === "cancelled" || !canOfficiate(scope.role) || !(await holds(client, scope, scope.role))) throw unavailable();
    if (!f.started) throw new WorkflowError("Results can be recorded once the match has started.");
    const revising = f.state === "completed";
    const { rows: [bracket] } = await client.query<{ next_fixture: string | null }>(`SELECT p.fixture_id AS next_fixture
      FROM sport_bracket_match b LEFT JOIN sport_bracket_match p ON (p.institution_id,p.tournament_id,p.round,p.position)=(b.institution_id,b.tournament_id,b.round+1,(b.position+1)/2)
      WHERE b.institution_id=$1 AND b.fixture_id=$2`, [scope.institution, input.fixture]);
    const level = input.home === input.away;
    const tiebreakGiven = input.tiebreakHome !== undefined || input.tiebreakAway !== undefined;
    if (!bracket && tiebreakGiven) throw new WorkflowError("Only knockout matches record a tie-break score.");
    if (bracket && !level && tiebreakGiven) throw new WorkflowError("Enter a tie-break score only when the match ends level.");
    if (bracket && level) {
      if (!f.rule) throw new WorkflowError("Knockout scores need a winner. Ask the sports office to set this tournament’s tie-break rule.");
      if (input.tiebreakHome === undefined || input.tiebreakAway === undefined)
        throw new WorkflowError(`Knockout scores need a winner. Enter the ${tiebreakLabel[f.rule].toLowerCase()} score as well.`);
      if (input.tiebreakHome === input.tiebreakAway) throw new WorkflowError(`The ${tiebreakLabel[f.rule].toLowerCase()} score must have a winner.`);
    }
    const tiebreak = bracket && level ? [input.tiebreakHome!, input.tiebreakAway!] : [null, null];
    if (bracket?.next_fixture && revising && winningSide(input.home, input.away, tiebreak[0], tiebreak[1]) !== winningSide(f.home_score!, f.away_score!, f.tiebreak_home, f.tiebreak_away))
      throw new WorkflowError("This winner already has a scheduled next match. Ask the sports office to review the bracket.");
    if (revising && !input.reason) throw new WorkflowError("Give a reason to revise a recorded result.");
    await client.query(`UPDATE sport_fixture SET state='completed',home_score=$3,away_score=$4,result_reason=$5,result_by=$6,result_at=clock_timestamp(),revision=revision+$7,
      tiebreak_home=$8,tiebreak_away=$9 WHERE institution_id=$1 AND id=$2`,
    [scope.institution, input.fixture, input.home, input.away, revising ? input.reason : null, scope.account, revising ? 1 : 0, tiebreak[0], tiebreak[1]]);
    await audit(client, scope, input.fixture, revising ? "sport.result_revised" : "sport.result_recorded", f.revision + (revising ? 1 : 0));
  });
}

/** SP-016: the official verifies who actually played, from the two teams' selected players, after the result. */
export function verifyParticipation(scope: Scope, raw: unknown) {
  const input = z.object({ fixture: z.uuid(), students: z.array(z.string().min(1).max(100)).min(1).max(60) }).parse(raw);
  return transaction(async client => {
    const { rows: [f] } = await client.query<{ state: string; official_id: string; home_team_id: string; away_team_id: string }>(
      "SELECT state,official_id,home_team_id,away_team_id FROM sport_fixture WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, input.fixture]);
    if (!f || f.official_id !== scope.account || !canOfficiate(scope.role) || !(await holds(client, scope, scope.role))) throw unavailable();
    if (f.state !== "completed") throw new WorkflowError("Record the result first.");
    const { rows } = await client.query<{ student_id: string }>(`SELECT student_id FROM team_player WHERE institution_id=$1 AND team_id IN ($2,$3)
      AND state='selected' AND student_id=ANY($4)`, [scope.institution, f.home_team_id, f.away_team_id, input.students]);
    if (rows.length !== new Set(input.students).size) throw new WorkflowError("Only selected players of the two teams can be verified.");
    for (const { student_id } of rows) await client.query(`INSERT INTO fixture_participant (institution_id,fixture_id,student_id,verified_by) VALUES ($1,$2,$3,$4)
      ON CONFLICT DO NOTHING`, [scope.institution, input.fixture, student_id, scope.account]);
    await audit(client, scope, input.fixture, "sport.participation_verified");
  });
}

/** SP-006: the coach publishes a training session at a free venue; team members see it. */
export function addTraining(scope: Scope, raw: unknown) {
  const input = z.object({ team: z.uuid(), venue: z.uuid(), ...slotInput }).parse(raw);
  const slot = range(input.start, input.minutes);
  return transaction(async client => {
    await lockSportsSchedule(client, scope);
    await requireCoach(client, scope, input.team);
    await requireFreeVenue(client, scope, input.venue, slot);
    const overlaps = await client.query(`SELECT 1 FROM sport_fixture WHERE institution_id=$1 AND $2 IN (home_team_id,away_team_id) AND state<>'cancelled' AND slot && $3::tstzrange
      UNION ALL SELECT 1 FROM team_training WHERE institution_id=$1 AND team_id=$2 AND slot && $3::tstzrange`, [scope.institution, input.team, slot]);
    if (overlaps.rowCount) throw new WorkflowError("This team already has a fixture or training at that time.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO team_training (institution_id,team_id,venue_id,slot,created_by)
        VALUES ($1,$2,$3,$4::tstzrange,$5) RETURNING id`, [scope.institution, input.team, input.venue, slot, scope.account]);
      await audit(client, scope, row.id, "sport.training_added");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23P01") throw new WorkflowError("The venue already has a training session at that time.");
      throw error;
    }
  });
}

/** SP-019: the coach posts an update that only selected players, the coach and the office read. */
export function announce(scope: Scope, raw: unknown) {
  const input = z.object({ team: z.uuid(), body: text(1000) }).parse(raw);
  return transaction(async client => {
    await requireCoach(client, scope, input.team);
    const { rows: [row] } = await client.query<{ id: string }>("INSERT INTO team_announcement (institution_id,team_id,author_id,body) VALUES ($1,$2,$3,$4) RETURNING id",
      [scope.institution, input.team, scope.account, input.body]);
    await audit(client, scope, row.id, "sport.announcement_posted");
  });
}

/** Choices for the office's forms. */
export async function sportsChoices(scope: Scope) {
  if (scope.role !== "admin") return { venues: [], staff: [], teachers: [], departments: [] };
  const [venues, staff, departments] = await Promise.all([
    db.query<{ id: string; name: string }>("SELECT id,name FROM campus_resource WHERE institution_id=$1 AND kind='room' ORDER BY name", [scope.institution]),
    db.query<{ id: string; name: string; role: string }>(`SELECT DISTINCT ON (u.id) u.id,u.name,m.role FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.role IN ('faculty','hod','admin') AND m.ended_at IS NULL ORDER BY u.id,m.role`, [scope.institution]),
    db.query<{ id: string; name: string }>("SELECT id,name FROM department WHERE institution_id=$1 ORDER BY name", [scope.institution]),
  ]);
  return { venues: venues.rows, staff: staff.rows, teachers: staff.rows.filter(s => s.role !== "admin"), departments: departments.rows };
}

export async function venues(scope: Scope) {
  return (await db.query<{ id: string; name: string }>("SELECT id,name FROM campus_resource WHERE institution_id=$1 AND kind='room' ORDER BY name", [scope.institution])).rows;
}

/** SP-015: the office may require course evidence for campus-wide teams; departmental rules are never removed. */
export function setSportsEligibility(scope: Scope, raw: unknown) {
  const input = z.object({ team: z.uuid(), needsEnrolment: z.boolean() }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    const team = await lockTeam(client, scope, input.team);
    if (team.external || team.department_id) throw unavailable();
    await client.query("UPDATE sport_team SET needs_enrolment=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, input.team, input.needsEnrolment]);
    await audit(client, scope, input.team, "sport.eligibility_updated");
  });
}

/** SP-002: the student publishes only the chosen sport and position, or keeps them private. */
export function saveSportProfile(scope: Scope, raw: unknown) {
  const input = z.object({ sport: text(60), position: text(100), visible: z.boolean() }).parse(raw);
  return transaction(async client => {
    if (!(await holds(client, scope, "student"))) throw unavailable();
    await client.query(`INSERT INTO sport_player_profile (institution_id,student_id,sport,position,visible) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT(institution_id,student_id) DO UPDATE SET sport=excluded.sport,position=excluded.position,
      visible=excluded.visible,updated_at=clock_timestamp()`, [scope.institution, scope.account, input.sport, input.position, input.visible]);
    await audit(client, scope, scope.institution, input.visible ? "sport.profile_shared" : "sport.profile_private");
  });
}

export type SportProfile = { student_id: string; name: string; sport: string; position: string; visible: boolean };
export async function sportProfiles(scope: Scope) {
  return (await db.query<SportProfile>(`SELECT p.student_id,u.name,p.sport,p.position,p.visible
    FROM sport_player_profile p JOIN "user" u ON u.id=p.student_id
    WHERE p.institution_id=$1 AND (p.visible OR ($2=p.student_id AND $3='student'))
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=p.institution_id AND m.account_id=p.student_id AND m.role='student' AND m.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY u.name,p.student_id`, [scope.institution, scope.account, scope.role])).rows;
}

export function publishSportDate(scope: Scope, raw: unknown) {
  const input = z.object({ tournament: z.uuid(), title: text(120), day: z.iso.date() }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    const { rows } = await client.query<{ id: string }>(`INSERT INTO sport_calendar_date (institution_id,tournament_id,title,day,published_by)
      SELECT institution_id,id,$3,$4,$5 FROM sport_tournament WHERE institution_id=$1 AND id=$2 AND $4::date BETWEEN starts_on AND ends_on
      ON CONFLICT DO NOTHING RETURNING id`, [scope.institution, input.tournament, input.title, input.day, scope.account]);
    if (!rows.length) throw new WorkflowError("Choose a new date within this tournament’s season.");
    await audit(client, scope, rows[0].id, "sport.calendar_published");
    return rows[0].id;
  });
}

export function unpublishSportDate(scope: Scope, raw: unknown) {
  const id = z.uuid().parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    const result = await client.query("DELETE FROM sport_calendar_date WHERE institution_id=$1 AND id=$2", [scope.institution, id]);
    if (!result.rowCount) throw unavailable();
    await audit(client, scope, id, "sport.calendar_unpublished");
  });
}

export async function sportCalendar(scope: Scope) {
  return (await db.query<{ id: string; title: string; day: string; tournament: string }>(`SELECT c.id,c.title,c.day::text,s.name AS tournament
    FROM sport_calendar_date c JOIN sport_tournament s ON (c.institution_id,c.tournament_id)=(s.institution_id,s.id)
    WHERE c.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY c.day,c.title,c.id`, [scope.institution, scope.account, scope.role])).rows;
}

/** SP-017: only the verified player can include or withdraw the result; the existing portfolio's visibility rules still apply. */
export function shareSportResult(scope: Scope, raw: unknown) {
  const input = z.object({ fixture: z.uuid(), include: z.boolean() }).parse(raw);
  return transaction(async client => {
    if (!(await holds(client, scope, "student"))) throw unavailable();
    const verified = await client.query(`SELECT 1 FROM fixture_participant p JOIN sport_fixture f ON (f.institution_id,f.id)=(p.institution_id,p.fixture_id)
      WHERE p.institution_id=$1 AND p.fixture_id=$2 AND p.student_id=$3 AND f.state='completed' FOR SHARE OF f`, [scope.institution, input.fixture, scope.account]);
    if (input.include && !verified.rowCount) throw new WorkflowError("Only a match official can verify that you played.");
    if (input.include) await client.query(`INSERT INTO portfolio_item (institution_id,student_id,source,source_id) VALUES ($1,$2,'participation',$3)
      ON CONFLICT DO NOTHING`, [scope.institution, scope.account, input.fixture]);
    else await client.query(`DELETE FROM portfolio_item WHERE institution_id=$1 AND student_id=$2 AND source='participation' AND source_id=$3`,
      [scope.institution, scope.account, input.fixture]);
    await audit(client, scope, input.fixture, input.include ? "portfolio.added" : "portfolio.removed");
  });
}


export function addSportVenue(scope: Scope, raw: unknown) {
  const input = z.object({ name: text(120), location: text(200), type: z.enum(["field","court","track"]) }).parse(raw);
  return transaction(async client => {
    await requireAdmin(client, scope);
    const { rows: [venue] } = await client.query<{ id: string }>(`INSERT INTO campus_resource(institution_id,name,kind,location)
      VALUES ($1,$2,'room',$3) ON CONFLICT(institution_id,name,location) DO NOTHING RETURNING id`, [scope.institution, input.name, input.location]);
    if (!venue) throw new WorkflowError("A campus space with this name and location is already listed.");
    await client.query("INSERT INTO sport_venue(institution_id,resource_id,venue_type) VALUES ($1,$2,$3)", [scope.institution, venue.id, input.type]);
    await audit(client, scope, venue.id, "sport.venue_registered");
    return venue.id;
  });
}

export async function sportVenueAvailability(scope: Scope, raw: unknown) {
  const input = z.object({ venue: z.uuid(), day: z.iso.date() }).safeParse(raw);
  if (!input.success) return null;
  const { rows: [selected] } = await db.query<{ name: string; location: string; venue_type: string | null; start: Date; end: Date }>(`SELECT r.name,r.location,v.venue_type,
      ($3::date)::timestamp AT TIME ZONE i.timezone AS start,($3::date+1)::timestamp AT TIME ZONE i.timezone AS end
    FROM institution i JOIN campus_resource r ON (r.institution_id,r.id)=(i.id,$2)
    LEFT JOIN sport_venue v ON (v.institution_id,v.resource_id)=(r.institution_id,r.id)
    WHERE i.id=$1 AND r.kind='room' AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$4 AND m.role=$5 AND m.ended_at IS NULL)`,
    [scope.institution,input.data.venue,input.data.day,scope.account,scope.role]);
  if (!selected) return null;
  const { rows: busy } = await db.query<{ start: Date; end: Date }>(`SELECT lower(slot * tstzrange($3,$4)) AS start,upper(slot * tstzrange($3,$4)) AS end FROM (${busySources}) occupancy
    WHERE slot && tstzrange($3,$4) ORDER BY 1`, [scope.institution,input.data.venue,selected.start,selected.end]);
  const free = [];
  let cursor = selected.start;
  for (const interval of busy) {
    if (interval.start > cursor) free.push({ start: cursor, end: interval.start });
    if (interval.end > cursor) cursor = interval.end;
  }
  if (cursor < selected.end) free.push({ start: cursor, end: selected.end });
  return { name: selected.name, location: selected.location, type: selected.venue_type, busy, free };
}

/** SP-022: bounded and read-only fixture drafts. Scheduling still requires the office's explicit action. */
export async function draftSportPlan(scope: Scope, raw: unknown) {
  const parsed = z.object({ tournament:z.uuid(),home:z.uuid(),away:z.uuid(),venue:z.uuid(),official:text(100),day:z.iso.date() }).safeParse(raw);
  if (scope.role !== "admin" || !parsed.success || parsed.data.home===parsed.data.away) return null;
  const p=parsed.data;
  const { rows }=await db.query<{ start:Date; end:Date }>(`WITH valid AS (
    SELECT 1 FROM sport_tournament t JOIN campus_resource r ON r.institution_id=t.institution_id AND r.id=$2 AND r.kind='room'
    WHERE t.institution_id=$1 AND t.id=$3 AND t.format='league' AND $7::date BETWEEN t.starts_on AND t.ends_on
      AND (SELECT count(*) FROM tournament_entry e WHERE (e.institution_id,e.tournament_id)=(t.institution_id,t.id) AND e.team_id IN ($4,$5))=2
      AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$6 AND role IN ('admin','faculty','hod') AND ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$8 AND role='admin' AND ended_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM sport_team x WHERE x.institution_id=$1 AND x.id IN ($4,$5) AND x.external
        AND NOT EXISTS (SELECT 1 FROM sport_external_opponent o WHERE (o.institution_id,o.team_id)=(x.institution_id,x.id)))
  ), choices AS (
    SELECT lower(ts) AS start,upper(ts) AS "end",ts
    FROM generate_series((($7::date)+time '08:00') AT TIME ZONE 'Asia/Kolkata',(($7::date)+time '16:00') AT TIME ZONE 'Asia/Kolkata',interval '1 hour') x
    CROSS JOIN LATERAL (SELECT tstzrange(x,x+interval '1 hour') AS ts) y
    WHERE x>clock_timestamp()
  ), venue_busy AS (${busySources})
  SELECT start,"end" FROM choices c,valid
  WHERE NOT EXISTS (SELECT 1 FROM venue_busy v WHERE v.slot && c.ts)
    AND NOT EXISTS (SELECT 1 FROM sport_fixture f WHERE f.institution_id=$1 AND f.state<>'cancelled' AND f.slot && c.ts
      AND (f.home_team_id IN ($4,$5) OR f.away_team_id IN ($4,$5) OR f.official_id=$6))
    AND NOT EXISTS (SELECT 1 FROM team_training t WHERE t.institution_id=$1 AND t.team_id IN ($4,$5) AND t.slot && c.ts)
    AND NOT EXISTS (SELECT 1 FROM class_session s WHERE s.institution_id=$1 AND s.state IN ('published','conducted') AND s.slot && c.ts
      AND (s.faculty_id=$6 OR EXISTS (SELECT 1 FROM team_player p JOIN roster r ON r.institution_id=p.institution_id
        AND r.account_id=p.student_id AND r.role='student' AND r.ended_at IS NULL AND r.offering_id=s.offering_id
        WHERE p.institution_id=$1 AND p.state='selected' AND p.team_id IN ($4,$5))))
    AND NOT EXISTS (SELECT 1 FROM exam_sitting s WHERE s.institution_id=$1 AND s.state='published' AND s.slot && c.ts
      AND (s.invigilator_id=$6 OR EXISTS (SELECT 1 FROM team_player p JOIN roster r ON r.institution_id=p.institution_id
        AND r.account_id=p.student_id AND r.role='student' AND r.ended_at IS NULL AND r.offering_id=s.offering_id
        WHERE p.institution_id=$1 AND p.state='selected' AND p.team_id IN ($4,$5))))
  ORDER BY start LIMIT 3`,[scope.institution,p.venue,p.tournament,p.home,p.away,p.official,p.day,scope.account]);
  return rows;
}

/**
 * SP-022: a read-only training plan for one team: at most one session a day over the coming days, at a free venue,
 * avoiding the squad's classes and exams, the team's fixtures and training, and the coach's own classes, exam duty
 * and officiating. The coach publishes any session separately; the office may draft for any team.
 */
export async function draftTrainingPlan(scope: Scope, raw: unknown) {
  const parsed = z.object({ team: z.uuid(), venue: z.uuid(), from: z.iso.date(), days: z.coerce.number().int().min(1).max(14).default(7),
    minutes: z.coerce.number().int().min(30).max(240).default(90), sessions: z.coerce.number().int().min(1).max(7).default(3) }).safeParse(raw);
  if (!parsed.success || !["admin", "faculty", "hod"].includes(scope.role)) return null;
  const p = parsed.data;
  const { rows: [team] } = await db.query<{ coach_id: string | null }>(`SELECT t.coach_id FROM sport_team t
    WHERE t.institution_id=$1 AND t.id=$2 AND NOT t.external AND ($4='admin' OR t.coach_id=$3)
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$3 AND m.role=$4 AND m.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM campus_resource r WHERE r.institution_id=$1 AND r.id=$5 AND r.kind='room')`,
  [scope.institution, p.team, scope.account, scope.role, p.venue]);
  if (!team) return null;
  const { rows } = await db.query<{ start: Date; end: Date }>(`WITH choices AS (
      SELECT d::date AS day,x AS start,x+make_interval(mins=>$5::int) AS "end",tstzrange(x,x+make_interval(mins=>$5::int)) AS ts
      FROM generate_series($3::date::timestamp,($3::date+($4::int-1))::timestamp,interval '1 day') d
      CROSS JOIN LATERAL generate_series((d::date+time '06:00') AT TIME ZONE 'Asia/Kolkata',(d::date+time '20:00') AT TIME ZONE 'Asia/Kolkata'-make_interval(mins=>$5::int),interval '1 hour') x
      WHERE x>clock_timestamp()
    ), venue_busy AS (${busySources}), squad AS (
      SELECT r.offering_id FROM team_player p JOIN roster r ON r.institution_id=p.institution_id AND r.account_id=p.student_id AND r.role='student' AND r.ended_at IS NULL
      WHERE p.institution_id=$1 AND p.team_id=$6 AND p.state='selected')
    SELECT DISTINCT ON (day) day,start,"end" FROM choices c
    WHERE NOT EXISTS (SELECT 1 FROM venue_busy v WHERE v.slot && c.ts)
      AND NOT EXISTS (SELECT 1 FROM sport_fixture f WHERE f.institution_id=$1 AND f.state<>'cancelled' AND f.slot && c.ts
        AND ($6 IN (f.home_team_id,f.away_team_id) OR f.official_id=$7))
      AND NOT EXISTS (SELECT 1 FROM team_training t WHERE t.institution_id=$1 AND t.team_id=$6 AND t.slot && c.ts)
      AND NOT EXISTS (SELECT 1 FROM class_session s WHERE s.institution_id=$1 AND s.state IN ('published','conducted') AND s.slot && c.ts
        AND (s.faculty_id=$7 OR s.offering_id IN (SELECT offering_id FROM squad)))
      AND NOT EXISTS (SELECT 1 FROM exam_sitting e WHERE e.institution_id=$1 AND e.state='published' AND e.slot && c.ts
        AND (e.invigilator_id=$7 OR e.offering_id IN (SELECT offering_id FROM squad)))
    ORDER BY day,start LIMIT $8`,
  [scope.institution, p.venue, p.from, p.days, p.minutes, p.team, team.coach_id, p.sessions]);
  return rows.map(r => ({ start: r.start, end: r.end }));
}
