import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { readProfile } from "./student-life";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// SL-005: volunteering (db/290). The office publishes a service activity and names a current teacher as coordinator, or a
// current lead or officer (a student) or a lead, officer or advisor (a teacher) of an active club publishes one for that club
// and coordinates it. Current students log hours they served; the coordinator verifies or declines each entry with a reason,
// never their own (the office verifies a coordinator's own entries). Students read only their own entries; verified entries
// appear on the student's profile under its visibility (readProfile). Every query binds $1 institution and $2 the caller.
const unavailable = () => new WorkflowError("This volunteering action is unavailable.");
const today = `(clock_timestamp() AT TIME ZONE i.timezone)::date`;
const active = (who: string, role: string) => `EXISTS (SELECT 1 FROM membership vm WHERE vm.institution_id=$1 AND vm.account_id=${who}
  AND vm.role=${role} AND vm.ended_at IS NULL)`;
/** A current officer of active club `club`: student lead or officer, or teacher lead, officer or advisor, eligible by audience. */
const clubOfficer = (club: string, who: string, role: string) => `EXISTS (SELECT 1 FROM club vc JOIN club_proposal vp USING (institution_id,id)
  JOIN club_member vcm ON (vcm.institution_id,vcm.club_id,vcm.account_id)=(vc.institution_id,vc.id,${who}) AND vcm.state='active'
  JOIN club_grant vg ON (vg.institution_id,vg.club_id,vg.account_id)=(vc.institution_id,vc.id,${who}) AND vg.ended_at IS NULL
  WHERE vc.institution_id=$1 AND vc.id=${club} AND vc.state='active' AND ${active(who, role)}
    AND ((${role}='student' AND vp.audience<>'faculty' AND vg.kind IN ('lead','officer'))
      OR (${role}='faculty' AND vp.audience<>'students' AND vg.kind IN ('lead','officer','advisor'))))`;
/** The caller ($2 with role $3) currently coordinates activity a. */
const coordinates = `(a.coordinator_id=$2 AND a.coordinator_role=$3 AND CASE WHEN a.published_by=a.coordinator_id
  THEN ${clubOfficer("a.club_id", "$2", "$3")} ELSE ${active("$2", "$3")} END)`;
const listed = `a.state='open' AND a.ends_on >= ${today} AND (a.club_id IS NULL OR EXISTS (SELECT 1 FROM club lc WHERE lc.institution_id=a.institution_id
  AND lc.id=a.club_id AND lc.state='active'))`;
const dates = `to_char(a.starts_on,'DD Mon YYYY') AS starts_on,to_char(a.ends_on,'DD Mon YYYY') AS ends_on,
  to_char(a.starts_on,'YYYY-MM-DD') AS first_day,to_char(least(a.ends_on,${today}),'YYYY-MM-DD') AS last_day`;
const people = `JOIN institution i ON i.id=a.institution_id JOIN "user" co ON co.id=a.coordinator_id
  LEFT JOIN club_proposal cp ON (cp.institution_id,cp.id)=(a.institution_id,a.club_id)`;

export type Activity = { id: string; title: string; description: string; location: string; club: string | null; coordinator: string;
  starts_on: string; ends_on: string; first_day: string; last_day: string; state: "open" | "closed"; started: boolean };
export type Entry = { id: string; activity_id: string; activity: string; student: string; mine: boolean; served_on: string; hours: number;
  summary: string; state: "submitted" | "verified" | "declined"; review_note: string | null; reviewer: string | null };
export type ManagedActivity = Activity & { pending: number; verified_hours: number; entries: Entry[] };

// Its own short name for the activity (ea), so that a query around it can say which activity it means (a).
const entryColumns = `c.id,c.activity_id,ea.title AS activity,${studentName("c.institution_id", "s.id", "s.name")} AS student,c.student_id=$2 AS mine,to_char(c.served_on,'DD Mon YYYY') AS served_on,
  c.hours::float8 AS hours,c.summary,c.state,c.review_note,r.name AS reviewer`;
const entryJoins = `FROM service_contribution c JOIN service_activity ea ON (ea.institution_id,ea.id)=(c.institution_id,c.activity_id)
  JOIN "user" s ON s.id=c.student_id LEFT JOIN "user" r ON r.id=c.reviewed_by`;

/** What the caller sees on the volunteering page. Students: current activities and their own entries. Coordinators: their
 * activities with every entry. The office: every activity with totals, and coordinators' own entries to verify. */
export async function volunteeringView(scope: Scope) {
  const values = [scope.institution, scope.account, scope.role];
  const member = (await db.query(`SELECT ${active("$2", "$3")} AS ok`, values)).rows[0].ok as boolean;
  const empty = { activities: [] as Activity[], mine: [] as Entry[], coordinating: [] as ManagedActivity[], office: [] as ManagedActivity[], ownQueue: [] as Entry[] };
  if (!member || !["student", "faculty", "admin"].includes(scope.role)) return empty;
  const managed = (where: string, entries: string) => db.query<ManagedActivity>(`SELECT a.id,a.title,a.description,a.location,cp.name AS club,co.name AS coordinator,
      ${dates},a.state,a.starts_on <= ${today} AS started,
      (SELECT count(*)::int FROM service_contribution x WHERE (x.institution_id,x.activity_id)=(a.institution_id,a.id) AND x.state='submitted') AS pending,
      (SELECT coalesce(sum(x.hours),0)::float8 FROM service_contribution x WHERE (x.institution_id,x.activity_id)=(a.institution_id,a.id) AND x.state='verified') AS verified_hours,
      ${entries} AS entries
    FROM service_activity a ${people} WHERE a.institution_id=$1 AND ${active("$2", "$3")} AND ${where}
    ORDER BY a.state<>'open',a.ends_on DESC,a.title,a.id LIMIT 100`, values);
  const [activities, mine, coordinating, office, ownQueue] = await Promise.all([
    scope.role === "student" ? db.query<Activity>(`SELECT a.id,a.title,a.description,a.location,cp.name AS club,co.name AS coordinator,${dates},a.state,
        a.starts_on <= ${today} AS started
      FROM service_activity a ${people} WHERE a.institution_id=$1 AND ${active("$2", "$3")} AND ${listed} ORDER BY a.starts_on,a.title,a.id LIMIT 100`, values) : { rows: [] },
    scope.role === "student" ? db.query<Entry>(`SELECT ${entryColumns} ${entryJoins}
      WHERE c.institution_id=$1 AND c.student_id=$2 AND ${active("$2", "$3")} ORDER BY c.served_on DESC,c.logged_at DESC,c.id LIMIT 200`, values) : { rows: [] },
    scope.role !== "admin" ? managed(coordinates, `coalesce((SELECT json_agg(e ORDER BY e.state<>'submitted',e.logged_at DESC) FROM (SELECT ${entryColumns},c.logged_at ${entryJoins}
        WHERE (c.institution_id,c.activity_id)=(a.institution_id,a.id)) e),'[]')`) : { rows: [] },
    scope.role === "admin" ? managed("true", "'[]'::json") : { rows: [] },
    scope.role === "admin" ? db.query<Entry>(`SELECT ${entryColumns} ${entryJoins}
      WHERE c.institution_id=$1 AND c.state='submitted' AND c.student_id=ea.coordinator_id AND ${active("$2", "$3")} ORDER BY c.logged_at,c.id LIMIT 100`, values) : { rows: [] },
  ]);
  return { activities: activities.rows, mine: mine.rows, coordinating: coordinating.rows, office: office.rows, ownQueue: ownQueue.rows };
}

/** Publishing choices: current teachers and active clubs for the office; the clubs the caller is an officer of otherwise. */
export async function volunteeringChoices(scope: Scope) {
  const values = [scope.institution, scope.account, scope.role];
  if (scope.role === "admin") {
    const [teachers, clubs] = await Promise.all([
      db.query<{ id: string; name: string }>(`SELECT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
        WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL AND m.account_id<>$2 AND ${active("$2", "$3")} ORDER BY u.name,u.id LIMIT 500`, values),
      db.query<{ id: string; name: string }>(`SELECT c.id,p.name FROM club c JOIN club_proposal p USING (institution_id,id)
        WHERE c.institution_id=$1 AND c.state='active' AND ${active("$2", "$3")} ORDER BY p.name,c.id LIMIT 500`, values),
    ]);
    return { teachers: teachers.rows, clubs: clubs.rows };
  }
  if (scope.role !== "student" && scope.role !== "faculty") return { teachers: [], clubs: [] };
  const clubs = await db.query<{ id: string; name: string }>(`SELECT c.id,p.name FROM club c JOIN club_proposal p USING (institution_id,id)
    WHERE c.institution_id=$1 AND ${clubOfficer("c.id", "$2", "$3")} ORDER BY p.name,c.id LIMIT 100`, values);
  return { teachers: [], clubs: clubs.rows };
}

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalId = z.preprocess(value => value === "" || value == null ? undefined : value, z.uuid().optional());
const publishInput = z.object({ title: text(140), description: text(1500), location: text(200), starts: z.iso.date(), ends: z.iso.date(),
  club: optionalId, coordinator: z.preprocess(value => value === "" || value == null ? undefined : value, z.string().trim().min(1).max(200).optional()) })
  .refine(value => value.ends >= value.starts, { message: "The last day must be on or after the first day." });

/** Publishes a service activity: the office names a current teacher (optionally linking an active club); a club officer
 * publishes for their own active club and coordinates it. */
export async function publishActivity(scope: Scope, raw: unknown) {
  const input = publishInput.parse(raw);
  if (!["admin", "student", "faculty"].includes(scope.role)) throw unavailable();
  const office = scope.role === "admin";
  if (office && !input.coordinator) throw new WorkflowError("Choose the teacher who will verify hours.");
  if (!office && (!input.club || input.coordinator)) throw new WorkflowError("Choose one of your clubs. You coordinate activities you publish.");
  if (office && input.coordinator === scope.account) throw new WorkflowError("Choose a teacher other than yourself.");
  return transaction(async client => {
    const coordinator = office ? input.coordinator! : scope.account;
    const allowed = office
      ? `${active("$2", "'admin'")} AND ${active("$5", "'faculty'")} AND ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM club c WHERE c.institution_id=$1 AND c.id=$4::uuid AND c.state='active'))`
      : `$5=$2 AND ${clubOfficer("$4::uuid", "$2", "$6")}`;
    const { rows: [row] } = await client.query<{ id: string; late: boolean }>(`SELECT gen_random_uuid() AS id,$3::date < ${today} AS late FROM institution i
      WHERE i.id=$1 AND ${allowed}`, [scope.institution, scope.account, input.ends, input.club ?? null, coordinator, ...(office ? [] : [scope.role])]);
    if (!row) throw new WorkflowError(office ? "Choose a current teacher and, if linked, an active club." : "Only a current officer of an active club can publish for it.");
    if (row.late) throw new WorkflowError("The last day has already passed.");
    try {
      await client.query(`INSERT INTO service_activity (institution_id,id,club_id,title,description,location,starts_on,ends_on,coordinator_id,coordinator_role,published_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [scope.institution, row.id, input.club ?? null, input.title, input.description, input.location,
        input.starts, input.ends, coordinator, office ? "faculty" : scope.role, scope.account]);
    } catch (error) {
      if ((error as { code?: string }).code === "23514") throw new WorkflowError("An activity can run for at most a year.");
      throw error;
    }
    await audit(client, scope, row.id, "volunteering.activity_published");
    return row.id;
  });
}

/** Closes an open activity to new entries; entries already logged can still be reviewed. The office or its coordinator. */
export async function closeActivity(scope: Scope, raw: unknown) {
  const { activity } = z.object({ activity: z.uuid() }).parse(raw);
  if (!["admin", "student", "faculty"].includes(scope.role)) throw unavailable();
  return transaction(async client => {
    const allowed = scope.role === "admin" ? active("$2", "$3") : coordinates;
    const result = await client.query(`UPDATE service_activity a SET state='closed',closed_by=$2,closed_at=clock_timestamp()
      WHERE a.institution_id=$1 AND a.id=$4 AND a.state='open' AND ${allowed}`, [scope.institution, scope.account, scope.role, activity]);
    if (!result.rowCount) throw new WorkflowError("This activity is not open or is not yours to close.");
    await audit(client, scope, activity, "volunteering.activity_closed");
  });
}

const hours = z.coerce.number().min(0.5).max(12).refine(value => Number.isInteger(value * 2), { message: "Enter hours in half-hour steps." });
const logInput = z.object({ activity: z.uuid(), served: z.iso.date(), hours, summary: text(500) });
/** A current student logs hours served on one day of an open activity, up to today. */
export async function logHours(scope: Scope, raw: unknown) {
  const input = logInput.parse(raw);
  if (scope.role !== "student") throw unavailable();
  return transaction(async client => {
    const { rows: [a] } = await client.query<{ in_window: boolean; future: boolean }>(`SELECT $4::date BETWEEN a.starts_on AND a.ends_on AS in_window,
        $4::date > ${today} AS future
      FROM service_activity a JOIN institution i ON i.id=a.institution_id
      WHERE a.institution_id=$1 AND a.id=$3 AND ${listed} AND ${active("$2", "'student'")} FOR SHARE OF a`,
    [scope.institution, scope.account, input.activity, input.served]);
    if (!a) throw unavailable();
    if (a.future) throw new WorkflowError("You can log hours only for a day that has passed or is today.");
    if (!a.in_window) throw new WorkflowError("Choose a day when the activity was running.");
    try {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO service_contribution (institution_id,activity_id,student_id,served_on,hours,summary)
        VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [scope.institution, input.activity, scope.account, input.served, input.hours, input.summary]);
      await audit(client, scope, row.id, "volunteering.hours_logged");
      return row.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw new WorkflowError("You already logged hours for this day.");
      throw error;
    }
  });
}

const reviewInput = z.object({ entry: z.uuid(), decision: z.enum(["verify", "decline"]), note: z.string().trim().max(500) })
  .refine(value => value.decision === "verify" || value.note.length > 0, { message: "Give a reason for declining." });
/** The activity's coordinator verifies or declines a waiting entry, never their own; the office reviews only a coordinator's own. */
export async function reviewHours(scope: Scope, raw: unknown) {
  const input = reviewInput.parse(raw);
  if (!["admin", "student", "faculty"].includes(scope.role)) throw unavailable();
  return transaction(async client => {
    const { rows: [own] } = await client.query<{ student_id: string }>("SELECT student_id FROM service_contribution WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.entry]);
    if (own?.student_id === scope.account) throw new WorkflowError("Someone else must verify your own hours.");
    const allowed = scope.role === "admin" ? `c.student_id=a.coordinator_id AND ${active("$2", "$3")}` : `c.student_id<>a.coordinator_id AND ${coordinates}`;
    const { rows: [row] } = await client.query<{ student_id: string }>(`UPDATE service_contribution c SET state=$5,reviewed_by=$2,reviewed_at=clock_timestamp(),review_note=$6
      FROM service_activity a WHERE c.institution_id=$1 AND c.id=$4 AND (a.institution_id,a.id)=(c.institution_id,c.activity_id)
        AND c.state='submitted' AND c.student_id<>$2 AND ${allowed} RETURNING c.student_id`,
    [scope.institution, scope.account, scope.role, input.entry, input.decision === "verify" ? "verified" : "declined", input.note || null]);
    if (!row) throw new WorkflowError("These hours are not waiting for your review.");
    await audit(client, scope, input.entry, `volunteering.hours_${input.decision === "verify" ? "verified" : "declined"}`, undefined, row.student_id);
  });
}

export type ServiceRecord = { source: "service"; source_id: string; title: string; detail: string; hours: number };
/** Verified service entries for the student's own profile, or for a reader the profile is visible to (readProfile); null otherwise. */
export async function verifiedService(scope: Scope, student: string): Promise<{ entries: ServiceRecord[]; hours: number } | null> {
  if (student === scope.account ? scope.role !== "student" : !(await readProfile(scope, student))) return null;
  const { rows } = await db.query<ServiceRecord>(`SELECT 'service' AS source,c.id AS source_id,'Volunteering: '||ea.title AS title,
      c.hours::float8||' hours on '||to_char(c.served_on,'DD Mon YYYY')||' · verified by '||r.name AS detail,c.hours::float8 AS hours
    ${entryJoins.replace("LEFT JOIN", "JOIN")}
    WHERE c.institution_id=$1 AND c.student_id=$2 AND c.state='verified' AND ${active("$2", "'student'")}
    ORDER BY c.served_on DESC,c.id LIMIT 200`, [scope.institution, student]);
  return { entries: rows, hours: rows.reduce((sum, row) => sum + row.hours, 0) };
}
