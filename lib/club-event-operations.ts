import { z } from "zod";
import type { PoolClient } from "pg";
import { audit, WorkflowError } from "./assignments";
import { clubAccess, lockClubActor } from "./clubverse";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

const unavailable = () => new WorkflowError("This CLUBVERSE action is unavailable.");
const text = (limit: number) => z.string().trim().min(1).max(limit);
const stamp = z.iso.datetime({ local:true, precision:-1 }).refine(value => !value.endsWith("Z"));
const ids = { club:z.uuid(), event:z.uuid() };
const inputSchema = z.discriminatedUnion("operation",[
  z.object({ operation:z.literal("volunteer-shift"), ...ids, volunteer:text(128), duty:text(160), starts:stamp, ends:stamp }),
  z.object({ operation:z.literal("cancel-shift"), ...ids, id:z.uuid() }),
  z.object({ operation:z.literal("outcome"), ...ids, summary:text(2000) }),
  z.object({ operation:z.literal("event-material"), ...ids, title:text(120), order:text(2000), promotion:text(1200) }),
  z.object({ operation:z.literal("review-material"), ...ids, id:z.uuid(), decision:z.enum(["approved","declined"]), reason:text(1000) }),
]);

async function lockEvent(client: PoolClient, scope: Scope, club: string, event: string) {
  await lockClubActor(client, scope);
  const access = await clubAccess(client, scope, club);
  const { rows:[record] } = await client.query<{ state:string; starts_at:Date; ends_at:Date }>(
    "SELECT state,starts_at,ends_at FROM club_event WHERE (institution_id,club_id,id)=($1,$2,$3) FOR UPDATE",
    [scope.institution,club,event],
  );
  if (!record || access.state !== "active") throw unavailable();
  return { ...record, officer:access.officer };
}
export function updateEventOperations(scope: Scope, raw: unknown) {
  const input=inputSchema.parse(raw);
  return transaction(async client => {
    const event=await lockEvent(client,scope,input.club,input.event);
    const key=[scope.institution,input.event];
    if (input.operation === "review-material" ? scope.role !== "admin" : !event.officer) throw unavailable();
    const unfinished = !["completed","cancelled"].includes(event.state);
    if (input.operation === "outcome") {
      if (event.state !== "completed") throw new WorkflowError("Complete the event before publishing an outcome.");
      const created = await client.query(`
        INSERT INTO club_event_outcome (institution_id,event_id,published_by,summary,registered,verified,feedback_count,feedback_average)
        SELECT $1,$2,$3,$4,r.registrations,r.verified,f.responses,f.average
        FROM (SELECT count(*)::int AS registrations,count(verified_at)::int AS verified FROM club_registration WHERE (institution_id,event_id)=($1,$2)) r
        CROSS JOIN (SELECT count(*)::int AS responses,CASE WHEN count(*)>=5 THEN round(avg(rating),2) END AS average
                    FROM club_event_feedback WHERE (institution_id,event_id)=($1,$2)) f
        ON CONFLICT DO NOTHING`, [...key,scope.account,input.summary]);
      if (!created.rowCount) throw new WorkflowError("An outcome was already published for this event.");
    } else {
      if (!unfinished) throw new WorkflowError("This event has already ended or been cancelled.");
      if (input.operation === "volunteer-shift") {
        const { rows:[times] } = await client.query<{ starts:Date; ends:Date }>(`
          SELECT $2::timestamp AT TIME ZONE timezone AS starts,$3::timestamp AT TIME ZONE timezone AS ends FROM institution WHERE id=$1`,
          [scope.institution,input.starts,input.ends]);
        if (!times || times.ends <= times.starts || times.starts < event.starts_at || times.ends > event.ends_at || times.starts <= new Date())
          throw new WorkflowError("Put the volunteer shift in the future and within the event's scheduled time.");
        const candidate=await client.query(`
          SELECT cm.account_id FROM club_member cm
          JOIN club_proposal p ON (p.institution_id,p.id)=(cm.institution_id,cm.club_id)
          WHERE (cm.institution_id,cm.club_id,cm.account_id)=($1,$2,$3) AND cm.state='active' AND EXISTS (
            SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id)=(cm.institution_id,cm.account_id)
             AND m.ended_at IS NULL AND ((m.role='student' AND p.audience<>'faculty') OR (m.role='faculty' AND p.audience<>'students'))
          ) FOR SHARE OF cm`,[scope.institution,input.club,input.volunteer]);
        if (!candidate.rowCount) throw new WorkflowError("Choose an active club member for the shift.");
        if ((await client.query(`
          SELECT 1 FROM club_volunteer_shift WHERE (institution_id,event_id,volunteer_id)=($1,$2,$3)
            AND starts_at<$5 AND ends_at>$4 AND cancelled_at IS NULL`,
          [...key,input.volunteer,times.starts,times.ends])).rowCount)
          throw new WorkflowError("That volunteer already has an overlapping shift for this event.");
        await client.query(`
          INSERT INTO club_volunteer_shift (institution_id,event_id,volunteer_id,duty,starts_at,ends_at,assigned_by)
          VALUES ($1,$2,$3,$4,$5,$6,$7)`,[...key,input.volunteer,input.duty,times.starts,times.ends,scope.account]);
      } else if (input.operation === "cancel-shift") {
        const changed=await client.query(`
          UPDATE club_volunteer_shift SET cancelled_at=clock_timestamp() WHERE (institution_id,event_id,id)=($1,$2,$3)
          AND cancelled_at IS NULL AND ends_at>clock_timestamp()`,[...key,input.id]);
        if (!changed.rowCount) throw unavailable();
      } else if (input.operation === "event-material") {
        const added=await client.query(`
          INSERT INTO club_event_material (institution_id,event_id,created_by,title,running_order,promotion)
          VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[...key,scope.account,input.title,input.order,input.promotion]);
        if (!added.rowCount) throw new WorkflowError("Wait for the office to finish reviewing the pending version.");
      } else {
        const changed=await client.query(`
          UPDATE club_event_material SET reviewed_by=$4,reviewed_at=clock_timestamp(),decision=$5,decision_note=$6
          WHERE (institution_id,event_id,id)=($1,$2,$3) AND decision IS NULL AND created_by<>$4`,
          [...key,input.id,scope.account,input.decision,input.reason]);
        if (!changed.rowCount) throw unavailable();
      }
    }
    const verbs={ "volunteer-shift":"shift_assigned", "cancel-shift":"shift_cancelled", outcome:"outcome_published",
      "event-material":"materials_submitted","review-material":"materials_reviewed" };
    await audit(client,scope,input.event,`club.event_${verbs[input.operation]}`);
  });
}

type Shift={id:string; volunteer:string; duty:string; starts_at:Date; ends_at:Date};
type Outcome={summary:string; registered:number; verified:number; feedback_count:number; feedback_average:string|null};
type Material={id:string; title:string; running_order:string; promotion:string; decision:string|null; decision_note:string|null};
export async function eventOperations(scope: Scope, club: string, events: string[]) {
  if (!events.length) return { shifts:new Map<string,Shift[]>(),outcomes:new Map<string,Outcome>(),materials:new Map<string,Material[]>() };
  const access = `
    WITH grants AS (
      SELECT p.audience,c.id,c.institution_id,
        COALESCE(cm.state='active',false) AND $3 IN ('student','faculty') AS member,
        $3='admin' AS office,
        COALESCE(cm.state='active',false) AND $3 IN ('faculty','student') AND EXISTS (
          SELECT 1 FROM club_grant g WHERE (g.institution_id,g.club_id,g.account_id)=(c.institution_id,c.id,$2)
            AND g.ended_at IS NULL AND g.kind IN ('lead','officer') AND g.valid_from<=clock_timestamp() AND (g.valid_until IS NULL OR g.valid_until>clock_timestamp())
        ) AS officer
      FROM club c JOIN club_proposal p USING (institution_id,id)
      LEFT JOIN club_member cm ON (cm.institution_id,cm.club_id,cm.account_id)=(c.institution_id,c.id,$2)
      WHERE c.institution_id=$1 AND c.id=$4 AND c.state='active'
        AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
        AND ($3='admin' OR ($3='student' AND p.audience<>'faculty') OR ($3='faculty' AND p.audience<>'students'))
    ),
    access AS (
      SELECT e.institution_id,e.id,e.state,g.office,g.officer,
        e.published_at IS NOT NULL AND (e.audience='eligible' OR g.member) AS published
      FROM club_event e JOIN grants g ON (g.institution_id,g.id)=(e.institution_id,e.club_id)
      WHERE e.id=ANY($5::uuid[])
    )`;
  const key=[scope.institution,scope.account,scope.role,club,events];
  const [shifts,outcomes,materials]=await Promise.all([
    db.query<Shift&{event_id:string}>(`${access} SELECT s.event_id,s.id,s.duty,s.starts_at,s.ends_at,${studentName("$1", "u.id", "u.name")} AS volunteer
      FROM access a JOIN club_volunteer_shift s ON (s.institution_id,s.event_id)=(a.institution_id,a.id) JOIN "user" u ON u.id=s.volunteer_id
      WHERE s.cancelled_at IS NULL AND a.state<>'cancelled' AND (a.office OR a.officer OR (a.published AND s.volunteer_id=$2))
      ORDER BY s.starts_at,s.id LIMIT 500`,key),
    db.query<Outcome&{event_id:string}>(`${access} SELECT o.event_id,o.summary,o.registered,o.verified,o.feedback_count,o.feedback_average
      FROM access a JOIN club_event_outcome o ON (o.institution_id,o.event_id)=(a.institution_id,a.id)
      WHERE a.office OR a.officer OR a.published`,key),
    db.query<Material&{event_id:string}>(`${access} SELECT m.event_id,m.id,m.title,m.running_order,m.promotion,m.decision,
        CASE WHEN a.officer OR a.office THEN m.decision_note END AS decision_note
      FROM access a JOIN LATERAL (
        SELECT x.* FROM club_event_material x WHERE (x.institution_id,x.event_id)=(a.institution_id,a.id)
        AND ((x.decision='approved' AND a.published AND a.state<>'cancelled') OR a.officer OR a.office)
        ORDER BY (x.decision IS NULL) DESC,x.reviewed_at DESC NULLS LAST,x.id LIMIT CASE WHEN a.officer OR a.office THEN 5 ELSE 1 END
      ) m ON TRUE`,key),
  ]);
  const group=<T extends {event_id:string}>(data:T[]) => {
    const result=new Map<string,T[]>();
    for (const row of data) { const rows=result.get(row.event_id)??[]; rows.push(row); result.set(row.event_id,rows); }
    return result;
  };
  return { shifts:group(shifts.rows),outcomes:new Map(outcomes.rows.map(row=>[row.event_id,row])),materials:group(materials.rows) };
}

export async function clubEventAnalytics(scope: Scope, club: string) {
  if (!["student","faculty","admin"].includes(scope.role)) return null;
  // attended: registrations that checked in with the event's QR code or were verified by an officer (a verified person attended).
  const {rows:[summary]}=await db.query<{ completed:number; registered:number; attended:number; verified:number; service:number; reports:number; attendance:{ events:number; members:number }[] }>(`
    SELECT count(e.id)::int AS completed,
      (SELECT COALESCE(json_agg(json_build_object('events',h.events,'members',h.members) ORDER BY h.events),'[]') FROM (
        SELECT LEAST(x.n,5) AS events,count(*)::int AS members FROM (SELECT r.account_id,count(*)::int AS n FROM club_event e2
          JOIN club_registration r ON (r.institution_id,r.event_id)=(e2.institution_id,e2.id) AND r.verified_at IS NOT NULL
          WHERE (e2.institution_id,e2.club_id)=($1,$4) AND e2.state='completed' GROUP BY r.account_id) x GROUP BY 1) h) AS attendance,
      COALESCE(sum(stats.registrations),0)::int AS registered,COALESCE(sum(stats.attended),0)::int AS attended,COALESCE(sum(stats.verified),0)::int AS verified,
      count(e.id) FILTER (WHERE e.activity_kind='service')::int AS service,
      count(outcome.event_id)::int AS reports
    FROM club c JOIN club_proposal p USING (institution_id,id)
    LEFT JOIN club_event e ON (e.institution_id,e.club_id)=(c.institution_id,c.id) AND e.state='completed'
    LEFT JOIN club_event_outcome outcome ON (outcome.institution_id,outcome.event_id)=(e.institution_id,e.id)
    LEFT JOIN LATERAL (SELECT count(*) AS registrations,count(verified_at) AS verified,
      count(*) FILTER (WHERE checked_in_at IS NOT NULL OR verified_at IS NOT NULL) AS attended FROM club_registration
      WHERE (institution_id,event_id)=(e.institution_id,e.id)) stats ON TRUE
    WHERE c.institution_id=$1 AND c.id=$4 AND c.state='active'
    AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    AND ($3='admin' OR ((($3='student' AND p.audience<>'faculty') OR ($3='faculty' AND p.audience<>'students'))
      AND EXISTS (SELECT 1 FROM club_grant g JOIN club_member cm USING (institution_id,club_id,account_id)
        WHERE (g.institution_id,g.club_id,g.account_id)=($1,$4,$2) AND cm.state='active'
          AND g.ended_at IS NULL AND g.kind IN ('lead','officer') AND g.valid_from<=clock_timestamp() AND (g.valid_until IS NULL OR g.valid_until>clock_timestamp()))))
    GROUP BY c.id`,[scope.institution,scope.account,scope.role,club]);
  return summary ?? null;
}
