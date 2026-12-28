import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { clubAccess, eligible, lockClubActor } from "./clubverse";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// SL-003: cultural productions (db/570). A current lead or officer of an active "Cultural and creative" club (club grant,
// read through clubAccess) records a production, its rehearsals and the parts it needs. Current students eligible for the
// club's audience find upcoming productions and ask for a part; another officer of the club accepts while places are left,
// or declines with a reason. Writes lock the club row first (clubAccess), then the request. Audit events carry ids only.
const unavailable = () => new WorkflowError("This production action is unavailable.");
const text = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => z.preprocess(v => typeof v === "string" && v.trim() === "" ? undefined : v, z.string().trim().max(max).optional());
const localTime = z.iso.datetime({ local: true });
const performed = () => new WorkflowError("This production has already been performed.");

async function officerOf(client: PoolClient, scope: Scope, club: string) {
  if (scope.role !== "student" && scope.role !== "faculty") throw unavailable();
  await lockClubActor(client, scope);
  const access = await clubAccess(client, scope, club);
  if (access.state !== "active" || !access.officer || access.category_id !== "creative") throw unavailable();
  return access;
}

/** The production's club and whether it is still ahead, read before the club lock is taken. */
async function production(client: PoolClient, scope: Scope, id: string) {
  const { rows: [row] } = await client.query<{ club_id: string; performs_at: Date }>(
    "SELECT club_id,performs_at FROM cultural_production WHERE institution_id=$1 AND id=$2", [scope.institution, id]);
  if (!row) throw unavailable();
  return row;
}

/** Converts a local date and time to an instant in the institution's time zone, with whether it is still ahead. */
async function instant(client: PoolClient, scope: Scope, local: string) {
  const { rows: [row] } = await client.query<{ at: Date; future: boolean }>(
    "SELECT $2::timestamp AT TIME ZONE timezone AS at,($2::timestamp AT TIME ZONE timezone) > clock_timestamp() AS future FROM institution WHERE id=$1",
    [scope.institution, local]);
  return row;
}

const productionInput = z.object({ club: z.uuid(), title: text(140), summary: text(1500), venue: text(200), performs: localTime });
/** A club officer records an upcoming production for their cultural club. */
export async function recordProduction(scope: Scope, raw: unknown) {
  const input = productionInput.parse(raw);
  return transaction(async client => {
    await officerOf(client, scope, input.club);
    const when = await instant(client, scope, input.performs);
    if (!when.future) throw new WorkflowError("Choose a performance time in the future.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO cultural_production (institution_id,club_id,title,summary,venue,performs_at,recorded_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [scope.institution, input.club, input.title, input.summary, input.venue, when.at, scope.account]);
      await audit(client, scope, row.id, "culture.production_recorded");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("Your club already recorded this production at that time.");
      throw error;
    }
  });
}

const rehearsalInput = z.object({ production: z.uuid(), starts: localTime, ends: localTime, location: text(200) });
/** Adds a rehearsal that starts in the future and ends before the performance. */
export async function addRehearsal(scope: Scope, raw: unknown) {
  const input = rehearsalInput.parse(raw);
  return transaction(async client => {
    const show = await production(client, scope, input.production);
    await officerOf(client, scope, show.club_id);
    const [starts, ends] = [await instant(client, scope, input.starts), await instant(client, scope, input.ends)];
    if (show.performs_at <= new Date()) throw performed();
    if (!starts.future) throw new WorkflowError("Choose a rehearsal start in the future.");
    if (ends.at <= starts.at) throw new WorkflowError("The rehearsal must end after it starts.");
    if (ends.at > show.performs_at) throw new WorkflowError("Rehearsals must end before the performance.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO cultural_rehearsal (institution_id,production_id,starts_at,ends_at,location,added_by)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, input.production, starts.at, ends.at, input.location, scope.account]);
      await audit(client, scope, row.id, "culture.rehearsal_added");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23514") throw new WorkflowError("A rehearsal can last at most 12 hours.");
      throw error;
    }
  });
}

const roleInput = z.object({ production: z.uuid(), kind: z.enum(["cast", "crew"]), name: text(100), places: z.coerce.number().int().min(1).max(200) });
/** Adds a part (cast or crew) with the number of places it needs. */
export async function addRole(scope: Scope, raw: unknown) {
  const input = roleInput.parse(raw);
  return transaction(async client => {
    const show = await production(client, scope, input.production);
    await officerOf(client, scope, show.club_id);
    if (show.performs_at <= new Date()) throw performed();
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO cultural_role (institution_id,production_id,kind,name,places,added_by)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, input.production, input.kind, input.name, input.places, scope.account]);
      await audit(client, scope, row.id, "culture.role_added");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("This production already has a part with this name.");
      throw error;
    }
  });
}

/** The club of a part. Place counts are read after clubAccess locks the club row, so requests and decisions serialize per club. */
async function roleClub(client: PoolClient, scope: Scope, role: string) {
  const { rows: [row] } = await client.query<{ club_id: string }>(`SELECT p.club_id FROM cultural_role r
    JOIN cultural_production p ON (p.institution_id,p.id)=(r.institution_id,r.production_id) WHERE r.institution_id=$1 AND r.id=$2`, [scope.institution, role]);
  if (!row) throw unavailable();
  return row.club_id;
}
const roleCount = async (client: PoolClient, scope: Scope, role: string) => (await client.query<{ places: number; taken: number; upcoming: boolean }>(
  `SELECT r.places,(SELECT count(*)::int FROM cultural_role_request q WHERE (q.institution_id,q.role_id)=(r.institution_id,r.id) AND q.state='accepted') AS taken,
     p.performs_at > clock_timestamp() AS upcoming
   FROM cultural_role r JOIN cultural_production p ON (p.institution_id,p.id)=(r.institution_id,r.production_id)
   WHERE r.institution_id=$1 AND r.id=$2`, [scope.institution, role])).rows[0];

const requestInput = z.object({ role: z.uuid(), note: optional(500) });
/** A current student eligible for the club's audience asks for a part of an upcoming production while places are left. */
export async function requestRole(scope: Scope, raw: unknown) {
  const input = requestInput.parse(raw);
  if (scope.role !== "student") throw unavailable();
  return transaction(async client => {
    await lockClubActor(client, scope);
    const club = await roleClub(client, scope, input.role);
    const access = await clubAccess(client, scope, club);
    if (access.state !== "active" || access.category_id !== "creative" || !eligible(access.audience, scope.role)) throw unavailable();
    const role = await roleCount(client, scope, input.role);
    if (!role.upcoming) throw performed();
    if (role.taken >= role.places) throw new WorkflowError("All places for this part are taken.");
    const added = await client.query(`INSERT INTO cultural_role_request (institution_id,role_id,student_id,note) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
      [scope.institution, input.role, scope.account, input.note ?? null]);
    if (!added.rowCount) throw new WorkflowError("You already asked for this part.");
    await audit(client, scope, input.role, "culture.role_requested", undefined, scope.account);
  });
}

const decisionInput = z.object({ role: z.uuid(), student: z.string().trim().min(1).max(200), decision: z.enum(["accepted", "declined"]), reason: optional(500) })
  .refine(v => v.decision === "accepted" || !!v.reason, { message: "Give a reason for declining." });
/** Another officer of the club accepts a waiting request while places are left, or declines it with a reason. */
export async function decideRequest(scope: Scope, raw: unknown) {
  const input = decisionInput.parse(raw);
  return transaction(async client => {
    const club = await roleClub(client, scope, input.role);
    await officerOf(client, scope, club);
    if (input.student === scope.account) throw new WorkflowError("Another officer must decide your own request.");
    const role = await roleCount(client, scope, input.role);
    if (!role.upcoming) throw performed();
    const { rows: [request] } = await client.query<{ current: boolean }>(`SELECT EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=q.institution_id
        AND m.account_id=q.student_id AND m.role='student' AND m.ended_at IS NULL) AS current
      FROM cultural_role_request q WHERE q.institution_id=$1 AND q.role_id=$2 AND q.student_id=$3 AND q.state='requested' FOR UPDATE`,
    [scope.institution, input.role, input.student]);
    if (!request) throw new WorkflowError("This request is not waiting for a decision.");
    if (input.decision === "accepted" && !request.current) throw new WorkflowError("This student is no longer a current student.");
    if (input.decision === "accepted" && role.taken >= role.places) throw new WorkflowError("All places for this part are taken.");
    await client.query(`UPDATE cultural_role_request SET state=$4,decided_by=$5,decided_at=clock_timestamp(),reason=$6
      WHERE institution_id=$1 AND role_id=$2 AND student_id=$3`, [scope.institution, input.role, input.student, input.decision, scope.account, input.reason ?? null]);
    await audit(client, scope, input.role, `culture.request_${input.decision}`, undefined, input.student);
  });
}

export type Rehearsal = { id: string; starts_at: string; ends_at: string; location: string };
export type Request = { student_id: string; student: string; note: string | null; state: "requested" | "accepted" | "declined"; reason: string | null };
export type Part = { id: string; kind: "cast" | "crew"; name: string; places: number; taken: number; my_state: Request["state"] | null; my_reason: string | null; requests: Request[] };
export type Production = { id: string; club_id: string; club: string; title: string; summary: string; venue: string; performs_at: Date; rehearsals: Rehearsal[]; parts: Part[] };

/** A current officer ($2, role $3) of active cultural club `club`: lead or officer grant, eligible by the club's audience. */
const officerSql = (club: string) => `EXISTS (SELECT 1 FROM club oc JOIN club_proposal op USING (institution_id,id)
  JOIN club_member om ON (om.institution_id,om.club_id,om.account_id)=(oc.institution_id,oc.id,$2) AND om.state='active'
  JOIN club_grant og ON (og.institution_id,og.club_id,og.account_id)=(oc.institution_id,oc.id,$2) AND og.ended_at IS NULL AND og.kind IN ('lead','officer')
    AND og.valid_from<=clock_timestamp() AND (og.valid_until IS NULL OR og.valid_until>clock_timestamp())
  WHERE oc.institution_id=$1 AND oc.id=${club} AND oc.state='active' AND op.category_id='creative'
    AND (($3='student' AND op.audience<>'faculty') OR ($3='faculty' AND op.audience<>'students')))`;
const member = `EXISTS (SELECT 1 FROM membership mm WHERE mm.institution_id=$1 AND mm.account_id=$2 AND mm.role=$3 AND mm.ended_at IS NULL)`;
const columns = (requests: string) => `p.id,p.club_id,cp.name AS club,p.title,p.summary,p.venue,p.performs_at,
  coalesce((SELECT json_agg(json_build_object('id',h.id,'starts_at',h.starts_at,'ends_at',h.ends_at,'location',h.location) ORDER BY h.starts_at,h.id)
    FROM cultural_rehearsal h WHERE (h.institution_id,h.production_id)=(p.institution_id,p.id) AND h.ends_at > clock_timestamp()),'[]') AS rehearsals,
  coalesce((SELECT json_agg(json_build_object('id',r.id,'kind',r.kind,'name',r.name,'places',r.places,
      'taken',(SELECT count(*) FROM cultural_role_request q WHERE (q.institution_id,q.role_id)=(r.institution_id,r.id) AND q.state='accepted'),
      'my_state',mine.state,'my_reason',mine.reason,'requests',${requests}) ORDER BY r.kind,r.name,r.id)
    FROM cultural_role r LEFT JOIN cultural_role_request mine ON (mine.institution_id,mine.role_id,mine.student_id)=(r.institution_id,r.id,$2)
    WHERE (r.institution_id,r.production_id)=(p.institution_id,p.id)),'[]') AS parts`;
const from = `FROM cultural_production p JOIN club c ON (c.institution_id,c.id)=(p.institution_id,p.club_id)
  JOIN club_proposal cp ON (cp.institution_id,cp.id)=(p.institution_id,p.club_id)
  WHERE p.institution_id=$1 AND c.state='active' AND cp.category_id='creative' AND p.performs_at > clock_timestamp() AND ${member}`;

/** Upcoming productions the caller may see (students and teachers by the club's audience, the office all), the productions
 * of clubs the caller is an officer of with every request, and the clubs they can record a production for. */
export async function productionsView(scope: Scope) {
  const values = [scope.institution, scope.account, scope.role];
  if (!["student", "faculty", "admin"].includes(scope.role)) return { upcoming: [] as Production[], managing: [] as Production[], clubs: [] as { id: string; name: string }[] };
  const audience = `($3='admin' OR ($3='student' AND cp.audience<>'faculty') OR ($3='faculty' AND cp.audience<>'students'))`;
  const requests = `coalesce((SELECT json_agg(json_build_object('student_id',q.student_id,'student',${studentName("$1", "u.id", "u.name")},'note',q.note,'state',q.state,'reason',q.reason)
    ORDER BY q.state<>'requested',q.requested_at,q.student_id) FROM cultural_role_request q JOIN "user" u ON u.id=q.student_id
    WHERE (q.institution_id,q.role_id)=(r.institution_id,r.id)),'[]')`;
  const [upcoming, managing, clubs] = await Promise.all([
    db.query<Production>(`SELECT ${columns("'[]'::json")} ${from} AND ${audience} ORDER BY p.performs_at,p.title,p.id LIMIT 50`, values),
    scope.role === "admin" ? { rows: [] } : db.query<Production>(`SELECT ${columns(requests)} ${from} AND ${officerSql("p.club_id")} ORDER BY p.performs_at,p.title,p.id LIMIT 50`, values),
    scope.role === "admin" ? { rows: [] } : db.query<{ id: string; name: string }>(`SELECT c.id,p.name FROM club c JOIN club_proposal p USING (institution_id,id)
      WHERE c.institution_id=$1 AND ${member} AND ${officerSql("c.id")} ORDER BY p.name,c.id LIMIT 100`, values),
  ]);
  return { upcoming: upcoming.rows, managing: managing.rows, clubs: clubs.rows };
}
