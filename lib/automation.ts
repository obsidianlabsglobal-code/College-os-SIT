import type { PoolClient } from "pg";
import { WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { batchVisible } from "./lab-batches";
import { noticeAudience } from "./connected";
import { handedOverSince } from "./class-revision";
import { decidesCorrection } from "./corrections";
import { currentPushStatus, nightHeldKinds } from "./push";
import { heldCase, quickWindow } from "./quick-alerts-sql";
import { stillWaiting, waitingKinds } from "./waiting";
import { notSuspendedSql } from "./suspension-sql";

type Job = { id: string; institution_id: string; event_id: string; rule_key: string; attempt: number; lease_token: string;
  entity_id: string; revision: number | null; occurred_at: Date };
/** A handler re-reads current state and either acts (idempotently), skips with a reason, or defers to a later time. */
type Result = { notified: number } | { skip: string } | { defer: Date };
const MAX_ATTEMPTS = 5;
const DAY = 86_400_000;
const when = (column: string) => `to_char(${column} AT TIME ZONE i.timezone,'DD Mon YYYY, FMHH12:MI AM')`;
const notify = async (client: PoolClient, sql: string, params: unknown[]) => ({ notified: (await client.query(sql, params)).rowCount ?? 0 });
// Active students of an offering (roster and institutional membership both current).
const students = `JOIN roster r ON r.institution_id=o.institution_id AND r.offering_id=o.id AND r.role='student' AND r.ended_at IS NULL
  JOIN membership m ON m.institution_id=r.institution_id AND m.account_id=r.account_id AND m.role='student' AND m.ended_at IS NULL`;

// A phone alert names the subject, the time and the room, nothing else: it shows on a locked phone.
const phoneWhen = (column: string) => `to_char(${column} AT TIME ZONE i.timezone,'FMDy FMDD Mon, FMHH12:MI am')`;
const hasPhone = `EXISTS (SELECT 1 FROM push_subscription ps WHERE ps.institution_id=r.institution_id AND ps.account_id=r.account_id) AND ${notSuspendedSql("m.institution_id", "m.account_id")}`;
/** The same change on the phones of students who switched phone alerts on. Never for a class that has started. A cancelled class or a new room rings only
 * within a week of the class: a subject taken off the timetable cancels every week of the term at once, and one ring is enough. */
const classChangePhone = (client: PoolClient, job: Job, phone: { title: string; anyDay?: boolean }) => client.query(
  `INSERT INTO push_message (institution_id,account_id,title,body,url,kind,session_id,session_revision)
   SELECT s.institution_id,r.account_id,$3,left(c.name,200)||', '||${phoneWhen("lower(s.slot)")}||', '||left(room.name,60),
     '/timetable?institution='||s.institution_id||'&role=student&session='||s.id||'#class-details','class',s.id,coalesce($4::int,s.revision)
   FROM class_session s JOIN institution i ON i.id=s.institution_id JOIN offering o ON o.institution_id=s.institution_id AND o.id=s.offering_id
   JOIN course c ON c.institution_id=o.institution_id AND c.id=o.course_id
   JOIN campus_resource room ON room.institution_id=s.institution_id AND room.id=s.room_id ${students}
   WHERE s.institution_id=$1 AND s.id=$2 AND lower(s.slot)>clock_timestamp()${phone.anyDay ? "" : " AND lower(s.slot)<=clock_timestamp()+interval '7 days'"}
     AND ${batchVisible("s", "r.account_id")} AND ${hasPhone}
   ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, phone.title, job.revision]);
const pushIsLive = async (client: PoolClient) => (await currentPushStatus({ pool: client })).state === "live";

async function classChange(client: PoolClient, job: Job, state: string, title: string, phone: { title: string; anyDay?: boolean }): Promise<Result> {
  const { rows: [session] } = await client.query<{ state: string; current: boolean; long_over: boolean }>(
    `SELECT s.state,$3::int IS NULL OR s.revision=$3::int+${handedOverSince("s", "$3::int")} AS current,upper(s.slot)<clock_timestamp()-interval '24 hours' AS long_over
     FROM class_session s WHERE s.institution_id=$1 AND s.id=$2`, [job.institution_id, job.entity_id, job.revision]);
  if (!session || session.state !== state) return { skip: "state_changed" };
  if (!session.current) return { skip: "superseded" };  // a later change has its own job; a new teacher is not one
  if (session.long_over) return { skip: "class_over" };  // a job that waited days must not announce a class long past
  if (await pushIsLive(client)) await classChangePhone(client, job, phone);
  return notify(client,
    `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
     SELECT s.institution_id,r.account_id,$3,'class',s.id,left(${title},300)
     FROM class_session s JOIN institution i ON i.id=s.institution_id JOIN offering o ON o.institution_id=s.institution_id AND o.id=s.offering_id
     JOIN course c ON c.institution_id=o.institution_id AND c.id=o.course_id
     JOIN campus_resource room ON room.institution_id=s.institution_id AND room.id=s.room_id ${students}
     WHERE s.institution_id=$1 AND s.id=$2 AND ${batchVisible("s","r.account_id")} ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
}

/** SP-004: the event's subject is the student; the decision must still stand when the job runs. */
async function sportDecision(client: PoolClient, job: Job, state: string, title: string): Promise<Result> {
  return notify(client,
    `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
     SELECT t.institution_id,p.student_id,$3,'sport',t.id,left($4||t.name,300)
     FROM audit_event e JOIN sport_team t ON t.institution_id=e.institution_id AND t.id=e.entity_id
     JOIN team_player p ON (p.institution_id,p.team_id)=(t.institution_id,t.id) AND p.student_id=e.subject_id AND p.state=$5
     WHERE e.id=$3 AND t.institution_id=$1 AND t.id=$2 ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id, title, state]);
}
/** The kind of request in an alert, with a space after it; a general one is just a "request". The office's names (app/requests). */
const requestKind = (q: string) => `coalesce(CASE ${q}.category WHEN 'enrollment_letter' THEN 'bonafide certificate ' WHEN 'examinations' THEN 'examinations '
  WHEN 'fees' THEN 'fees ' WHEN 'library' THEN 'library ' WHEN 'transport' THEN 'transport ' END,'')`;
/** The student who asked is told in the app that their request is resolved or declined. The title names the kind of request,
 * never the outcome text; they read that on their request. No e-mail, text or phone alert. */
async function requestClosed(client: PoolClient, job: Job, status: "resolved" | "declined"): Promise<Result> {
  const live = await client.query("SELECT 1 FROM service_request WHERE institution_id=$1 AND id=$2 AND status=$3", [job.institution_id, job.entity_id, status]);
  if (!live.rowCount) return { skip: "state_changed" };
  return notify(client,
    `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
     SELECT q.institution_id,q.student_id,$3::bigint,'request',q.id,'Your '||${requestKind("q")}||'request has been '||q.status
     FROM service_request q JOIN membership m ON m.institution_id=q.institution_id AND m.account_id=q.student_id AND m.role='student' AND m.ended_at IS NULL
     WHERE q.institution_id=$1 AND q.id=$2 AND ${notSuspendedSql("m.institution_id", "m.account_id")} ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
}
// Everyone a published notice is addressed to (current, unsuspended members; never its author), one row per membership.
const noticeMembers = `FROM notice n JOIN membership m ON m.institution_id=n.institution_id AND m.ended_at IS NULL AND m.account_id<>n.author_id
  WHERE n.institution_id=$1 AND n.id=$2 AND n.published_at IS NOT NULL AND ${notSuspendedSql("m.institution_id", "m.account_id")}
    AND ${noticeAudience("n", "m.account_id", "m.role", false)}`;
// A job that waited longer than this (the hosted pass runs once a day and used to do ten) is dropped, not announced late: the news is on
// its own page, and nobody should get weeks of it in one morning. Alerts about work still waiting for someone (a request to review, a
// correction to decide, a case to handle) have no limit: each checks that it is still open, and an old one matters more. Nor has a moved meeting: however long ago it was
// moved, people need the new time while it is still ahead, and the handler drops it once it is over.
export const freshDays: Record<string, number> = { "attendance-summary-prepare": 3, "notice-published-notify": 7, "grade-published-notify": 7, "request-resolved-notify": 7,
  "request-declined-notify": 7, "attendance-correction-decided": 7, "case-closed-notify": 7, "sport-selected-notify": 7, "sport-declined-notify": 7,
  "sport-announcement-notify": 7 };
const tooOld = (job: Job) => Date.now() - job.occurred_at.getTime() > (freshDays[job.rule_key] ?? Infinity) * 86_400_000;
const handlers: Record<string, (client: PoolClient, job: Job) => Promise<Result>> = {
  /** One inbox item per member of the audience, and, when this server has phone alert keys, a phone wake-up for members who
   * turned phone alerts on. Never e-mail. Both inserts are idempotent, so a retried job tells nobody twice. */
  async "notice-published-notify"(client, job) {
    const { rows: [live] } = await client.query<{ over: boolean }>(`SELECT coalesce(n.expires_on<(clock_timestamp() AT TIME ZONE i.timezone)::date,false) AS over
      FROM notice n JOIN institution i ON i.id=n.institution_id WHERE n.institution_id=$1 AND n.id=$2 AND n.published_at IS NOT NULL`, [job.institution_id, job.entity_id]);
    if (!live) return { skip: "state_changed" };
    if (live.over) return { skip: "notice_ended" };  // past its last day readers no longer see it, so the alert would open nothing
    const result = await notify(client, `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
      SELECT DISTINCT n.institution_id,m.account_id,$3::bigint,'notice',n.id,left('New notice: '||n.title,300) ${noticeMembers}
      ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
    if (await pushIsLive(client)) await client.query(`INSERT INTO push_message (institution_id,account_id,title,body,url,kind)
      SELECT DISTINCT ON (m.account_id) n.institution_id,m.account_id,left('New notice: '||n.title,120),left(n.body,300),
        '/notices?institution='||n.institution_id||'&role='||m.role||'#notice-'||n.id,'notice' ${noticeMembers}
        AND EXISTS (SELECT 1 FROM push_subscription ps WHERE ps.institution_id=n.institution_id AND ps.account_id=m.account_id)
        AND NOT EXISTS (SELECT 1 FROM push_message pm WHERE pm.institution_id=n.institution_id AND pm.account_id=m.account_id AND pm.kind='notice'
          AND pm.url LIKE '%#notice-'||n.id)
      ORDER BY m.account_id,m.role`, [job.institution_id, job.entity_id]);
    return result;
  },
  async "assignment-published-notify"(client, job) {
    const { rows: [live] } = await client.query<{ closed: boolean }>(
      "SELECT deadline<=clock_timestamp() AS closed FROM assignment WHERE institution_id=$1 AND id=$2 AND published_at IS NOT NULL", [job.institution_id, job.entity_id]);
    if (!live) return { skip: "state_changed" };
    if (live.closed) return { skip: "deadline_passed" };  // a job that waited must not announce work that can no longer be handed in
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT a.institution_id,r.account_id,$3,'assignment',a.id,left('New assignment: '||a.title||' · due '||${when("a.deadline")},300)
       FROM assignment a JOIN institution i ON i.id=a.institution_id JOIN offering o ON o.institution_id=a.institution_id AND o.id=a.offering_id ${students}
       WHERE a.institution_id=$1 AND a.id=$2
         -- One alert, not two: whoever was just reminded of the deadline already knows about the work and when it is due.
         AND NOT EXISTS (SELECT 1 FROM notification n WHERE n.institution_id=a.institution_id AND n.recipient_id=r.account_id AND n.entity_id=a.id AND n.kind='reminder')
       ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
  },
  async "assignment-deadline-reminder"(client, job) {
    const { rows: [a] } = await client.query<{ deadline: Date; published: boolean; now: Date }>(
      "SELECT deadline,published_at IS NOT NULL AS published,clock_timestamp() AS now FROM assignment WHERE institution_id=$1 AND id=$2",
      [job.institution_id, job.entity_id]);
    if (!a?.published) return { skip: "state_changed" };
    if (a.deadline <= a.now) return { skip: "deadline_passed" };
    const due = new Date(a.deadline.getTime() - DAY);
    if (a.now < due) return { defer: due };  // re-read on every run, so a moved deadline moves the reminder
    // On phones "work due soon" is the only alert about this work, so it does not matter whether the app has just named the deadline.
    if (await pushIsLive(client)) await client.query(`INSERT INTO push_message (institution_id,account_id,title,body,url,kind,assignment_id)
      SELECT a.institution_id,r.account_id,'Work due soon',left(c.name,200)||', due '||${phoneWhen("a.deadline")},
        '/assignments/'||a.id||'?institution='||a.institution_id||'&role=student','reminder',a.id
      FROM assignment a JOIN institution i ON i.id=a.institution_id JOIN offering o ON o.institution_id=a.institution_id AND o.id=a.offering_id
      JOIN course c ON c.institution_id=o.institution_id AND c.id=o.course_id ${students}
      WHERE a.institution_id=$1 AND a.id=$2 AND ${hasPhone}
        AND NOT EXISTS (SELECT 1 FROM submission s WHERE s.institution_id=a.institution_id AND s.assignment_id=a.id AND s.student_id=r.account_id)
      ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id]);
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT a.institution_id,r.account_id,$3,'reminder',a.id,left('Due within 24 hours: '||a.title||' · '||${when("a.deadline")},300)
       FROM assignment a JOIN institution i ON i.id=a.institution_id JOIN offering o ON o.institution_id=a.institution_id AND o.id=a.offering_id ${students}
       WHERE a.institution_id=$1 AND a.id=$2
         AND NOT EXISTS (SELECT 1 FROM submission s WHERE s.institution_id=a.institution_id AND s.assignment_id=a.id AND s.student_id=r.account_id)
         -- "New assignment" names the deadline too. Told in the last 6 hours, a second alert about the same work says nothing new.
         AND NOT EXISTS (SELECT 1 FROM notification n WHERE n.institution_id=a.institution_id AND n.recipient_id=r.account_id AND n.entity_id=a.id AND n.kind='assignment'
           AND n.created_at>clock_timestamp()-interval '6 hours')
       ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
  },
  async "grade-published-notify"(client, job) {
    const live = await client.query("SELECT 1 FROM grade WHERE institution_id=$1 AND submission_id=$2 AND published_at IS NOT NULL", [job.institution_id, job.entity_id]);
    if (!live.rowCount) return { skip: "state_changed" };
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT s.institution_id,s.student_id,$3,'result',a.id,left('Result published: '||a.title,300)
       FROM submission s JOIN assignment a ON a.institution_id=s.institution_id AND a.id=s.assignment_id
       WHERE s.institution_id=$1 AND s.id=$2 ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
  },
  "class-change-notify": (client, job) => classChange(client, job, "published", `'Class moved: '||c.name||' · now '||${when("lower(s.slot)")}||' · '||room.name`, { title: "Class moved to a new time", anyDay: true }),
  "class-cancel-notify": (client, job) => classChange(client, job, "cancelled", `'Class cancelled: '||c.name||' · '||${when("lower(s.slot)")}`, { title: "Class cancelled" }),
  "class-room-notify": (client, job) => classChange(client, job, "published", `'Room changed: '||c.name||' · '||${when("lower(s.slot)")}||' · now in '||room.name`, { title: "Class in a new room" }),
  async "attendance-summary-prepare"(client, job) {
    const { rows: [s] } = await client.query<{ revision: number }>(
      "SELECT max(revision) AS revision FROM class_attendance_revision WHERE institution_id=$1 AND session_id=$2", [job.institution_id, job.entity_id]);
    if (!s?.revision) return { skip: "state_changed" };
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT s.institution_id,s.faculty_id,$3,'attendance',s.id,left('Attendance summary ready to share: '||c.name||' · '||${when("lower(s.slot)")}
         ||' · '||count(*) FILTER (WHERE k.status='present')||' of '||count(*)||' present',300)
       FROM class_session s JOIN institution i ON i.id=s.institution_id JOIN offering o ON o.institution_id=s.institution_id AND o.id=s.offering_id
       JOIN course c ON c.institution_id=o.institution_id AND c.id=o.course_id
       JOIN class_attendance_mark k ON k.institution_id=s.institution_id AND k.session_id=s.id AND k.revision=$4
       WHERE s.institution_id=$1 AND s.id=$2
         AND EXISTS (SELECT 1 FROM roster f WHERE f.institution_id=s.institution_id AND f.offering_id=s.offering_id AND f.account_id=s.faculty_id AND f.role='faculty' AND f.ended_at IS NULL)
       GROUP BY s.institution_id,s.faculty_id,s.id,c.name,s.slot,i.timezone ON CONFLICT DO NOTHING`,
      [job.institution_id, job.entity_id, job.event_id, s.revision]);
  },
  async "request-submitted-route"(client, job) {
    const live = await client.query("SELECT 1 FROM service_request WHERE institution_id=$1 AND id=$2 AND status='submitted'", [job.institution_id, job.entity_id]);
    if (!live.rowCount) return { skip: "state_changed" };
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT m.institution_id,m.account_id,$3::bigint,'request',$2::uuid,'New bonafide certificate request awaiting review'
       FROM membership m JOIN service_request q ON q.institution_id=m.institution_id AND q.id=$2::uuid
       WHERE m.institution_id=$1 AND m.role='admin' AND m.ended_at IS NULL AND q.category='enrollment_letter'
         -- OP-012: a request routed to a desk pages that desk's members; the general office pages the whole office.
         AND (q.desk='general' OR EXISTS (SELECT 1 FROM service_desk_member k WHERE k.institution_id=m.institution_id AND k.desk=q.desk
           AND k.account_id=m.account_id AND k.removed_at IS NULL))
       UNION ALL
       SELECT m.institution_id,m.account_id,$3::bigint,'request',$2::uuid,'New service request awaiting review'
       FROM membership m JOIN service_request q ON q.institution_id=m.institution_id AND q.id=$2::uuid
       WHERE m.institution_id=$1 AND m.role='admin' AND m.ended_at IS NULL AND q.category<>'enrollment_letter'
         AND (q.desk='general' OR EXISTS (SELECT 1 FROM service_desk_member k WHERE k.institution_id=m.institution_id AND k.desk=q.desk
           AND k.account_id=m.account_id AND k.removed_at IS NULL))
       ON CONFLICT DO NOTHING`,
      [job.institution_id, job.entity_id, job.event_id]);
  },
  async "request-assigned-notify"(client, job) {
    // Only the latest assignment notifies: a later reassignment supersedes this event.
    const { rows: [r] } = await client.query<{ open: boolean; current: boolean }>(
      `SELECT q.status IN ('submitted','in_progress') AS open, q.assigned_at <= e.occurred_at AS current
       FROM service_request q JOIN audit_event e ON e.institution_id=q.institution_id AND e.id=$3
       WHERE q.institution_id=$1 AND q.id=$2 AND q.assigned_to IS NOT NULL`, [job.institution_id, job.entity_id, job.event_id]);
    if (!r?.open) return { skip: "handled" };
    if (!r.current) return { skip: "superseded" };
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT q.institution_id,q.assigned_to,$3::bigint,'request',q.id,upper(left(k.words,1))||substr(k.words,2)||' assigned to you'
       FROM service_request q JOIN membership m ON m.institution_id=q.institution_id AND m.account_id=q.assigned_to AND m.role='admin' AND m.ended_at IS NULL
       CROSS JOIN LATERAL (SELECT ${requestKind("q")}||'request' AS words) k
       WHERE q.institution_id=$1 AND q.id=$2 ON CONFLICT DO NOTHING`,
      [job.institution_id, job.entity_id, job.event_id]);
  },
  "request-resolved-notify": (client, job) => requestClosed(client, job, "resolved"),
  "request-declined-notify": (client, job) => requestClosed(client, job, "declined"),
  async "attendance-correction-route"(client, job) {
    const live = await client.query("SELECT 1 FROM attendance_correction WHERE institution_id=$1 AND id=$2 AND status='submitted'", [job.institution_id, job.entity_id]);
    if (!live.rowCount) return { skip: "handled" };
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT k.institution_id,r.account_id,$3::bigint,'correction',k.id,left('Attendance correction requested: '||c.name||' · '||${when("lower(s.slot)")},300)
       FROM attendance_correction k JOIN class_session s ON s.institution_id=k.institution_id AND s.id=k.session_id
       JOIN institution i ON i.id=k.institution_id JOIN offering o ON o.institution_id=s.institution_id AND o.id=s.offering_id
       JOIN course c ON c.institution_id=o.institution_id AND c.id=o.course_id
       JOIN roster r ON (r.institution_id,r.offering_id)=(s.institution_id,s.offering_id) AND r.role='faculty' AND r.ended_at IS NULL
       JOIN membership m ON (m.institution_id,m.account_id,m.role)=(r.institution_id,r.account_id,r.role) AND m.ended_at IS NULL
       WHERE k.institution_id=$1 AND k.id=$2 AND ${decidesCorrection("r.account_id")} ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
  },
  async "attendance-correction-decided"(client, job) {
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT k.institution_id,k.student_id,$3::bigint,'correction',k.id,left('Attendance correction '||k.status||': '||c.name||' · '||${when("lower(s.slot)")},300)
       FROM attendance_correction k JOIN class_session s ON s.institution_id=k.institution_id AND s.id=k.session_id
       JOIN institution i ON i.id=k.institution_id JOIN offering o ON o.institution_id=s.institution_id AND o.id=s.offering_id
       JOIN course c ON c.institution_id=o.institution_id AND c.id=o.course_id
       WHERE k.institution_id=$1 AND k.id=$2 AND k.status<>'submitted' ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
  },
  async "case-assigned-notify"(client, job) {
    const { rows: [k] } = await client.query<{ open: boolean; current: boolean }>(
      `SELECT k.state IN ('open','in_progress') AS open, k.assigned_at <= e.occurred_at AS current
       FROM case_record k JOIN audit_event e ON e.institution_id=k.institution_id AND e.id=$3
       WHERE k.institution_id=$1 AND k.id=$2 AND k.assigned_to IS NOT NULL`, [job.institution_id, job.entity_id, job.event_id]);
    if (!k?.open) return { skip: "handled" };
    if (!k.current) return { skip: "superseded" };
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT k.institution_id,k.assigned_to,$3::bigint,'case',k.id,CASE k.kind WHEN 'grievance' THEN 'Student grievance assigned to you'
         WHEN 'facility' THEN 'Repair report assigned to you' WHEN 'integrity' THEN 'Integrity appeal assigned to you'
         WHEN 'department' THEN 'Department request assigned to you' WHEN 'representation' THEN 'Representation issue assigned to you'
         ELSE 'Student support case assigned to you' END
       FROM case_record k WHERE k.institution_id=$1 AND k.id=$2 ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
  },
  async "sport-selected-notify"(client, job) { return sportDecision(client, job, "selected", "You were selected for "); },
  async "sport-declined-notify"(client, job) { return sportDecision(client, job, "declined", "Trial decision: not selected for "); },
  /** SP-019: the team's currently selected players, except the author; the entity is the team so the inbox re-check applies. */
  async "sport-announcement-notify"(client, job) {
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT t.institution_id,p.student_id,$3,'sport',t.id,left('New announcement for '||t.name,300)
       FROM team_announcement a JOIN sport_team t ON (t.institution_id,t.id)=(a.institution_id,a.team_id)
       JOIN team_player p ON (p.institution_id,p.team_id)=(t.institution_id,t.id) AND p.state='selected' AND p.student_id<>a.author_id
       JOIN membership m ON m.institution_id=p.institution_id AND m.account_id=p.student_id AND m.role='student' AND m.ended_at IS NULL
       WHERE a.institution_id=$1 AND a.id=$2 ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
  },
  async "case-closed-notify"(client, job) {
    // Titles carry no case contents; the reader opens the case under its own access rules.
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT k.institution_id,k.opened_by,$3::bigint,'case',k.id,
         CASE k.kind WHEN 'grievance' THEN 'Your grievance has been ' WHEN 'facility' THEN 'Your repair report has been '
           WHEN 'integrity' THEN 'Your integrity appeal has been ' WHEN 'department' THEN 'Your department request has been '
           WHEN 'representation' THEN 'Your representation issue has been ' WHEN 'letter' THEN 'Your letter has been '
           WHEN 'transport_incident' THEN 'Your transport report has been ' WHEN 'lost_and_found' THEN 'Your lost-and-found report has been '
           WHEN 'safety' THEN 'Your safety report has been '
           ELSE 'Support case ' END || k.state
       FROM case_record k WHERE k.institution_id=$1 AND k.id=$2 AND k.state IN ('resolved','declined') AND k.opened_by<>
         (SELECT actor_id FROM audit_event WHERE institution_id=$1 AND id=$3) ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
  },
  async "safety-escalate"(client, job) {
    // OP-011: re-read the report and the approved window each run, so a later assignment or a changed window wins.
    const { rows: [k] } = await client.query<{ kind: string; open: boolean; due: Date; now: Date }>(`SELECT k.kind,(k.state='open' AND k.assigned_to IS NULL) AS open,
        k.created_at+make_interval(hours=>coalesce((SELECT p.escalate_hours FROM incident_response_policy p WHERE p.institution_id=k.institution_id),24)) AS due,
        clock_timestamp() AS now FROM case_record k WHERE k.institution_id=$1 AND k.id=$2`, [job.institution_id, job.entity_id]);
    if (!k || k.kind !== "safety") return { skip: "not_safety" };
    if (!k.open) return { skip: "handled" };
    if (k.now < k.due) return { defer: k.due };
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT m.institution_id,m.account_id,$3::bigint,'case',$2::uuid,'A safety report has no owner past the response window'
       FROM membership m WHERE m.institution_id=$1 AND m.role IN ('admin','principal') AND m.ended_at IS NULL ON CONFLICT DO NOTHING`,
      [job.institution_id, job.entity_id, job.event_id]);
  },
  async "request-sla-escalate"(client, job) {
    const { rows: [r] } = await client.query<{ status: string; created_at: Date; now: Date }>(
      "SELECT status,created_at,clock_timestamp() AS now FROM service_request WHERE institution_id=$1 AND id=$2", [job.institution_id, job.entity_id]);
    if (!r || r.status !== "submitted") return { skip: "handled" };
    const due = new Date(r.created_at.getTime() + 2 * DAY);
    if (r.now < due) return { defer: due };
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT m.institution_id,m.account_id,$3::bigint,CASE m.role WHEN 'admin' THEN 'followup' ELSE 'escalation' END,$2::uuid,
         upper(left(k.words,1))||substr(k.words,2)||' waiting more than 48 hours without review'
       FROM membership m JOIN service_request q ON q.institution_id=m.institution_id AND q.id=$2::uuid
       CROSS JOIN LATERAL (SELECT ${requestKind("q")}||'request' AS words) k WHERE m.institution_id=$1 AND m.role IN ('admin','principal') AND m.ended_at IS NULL ON CONFLICT DO NOTHING`,
      [job.institution_id, job.entity_id, job.event_id]);
  },
  async "partnership-renewal-remind"(client, job) {
    // LE-013: re-read the agreement and its notice period every run, so a changed notice period moves the reminder and a
    // returned or ended agreement sends nothing. One alert per agreement and recipient, whichever job gets there first.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`partnership-renewal:${job.entity_id}`]);
    const { rows: [a] } = await client.query<{ state: string; due: Date; ends: Date; now: Date }>(`SELECT a.state,
        ((a.ends_on-a.remind_days)::timestamp+interval '9 hours') AT TIME ZONE i.timezone AS due,
        (a.ends_on+1)::timestamp AT TIME ZONE i.timezone AS ends,clock_timestamp() AS now
      FROM partnership_agreement a JOIN institution i ON i.id=a.institution_id WHERE a.institution_id=$1 AND a.id=$2`, [job.institution_id, job.entity_id]);
    if (!a || a.state !== "approved") return { skip: "state_changed" };
    if (a.now >= a.ends) return { skip: "ended" };
    if (a.now < a.due) return { defer: a.due };
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT m.institution_id,m.account_id,$3::bigint,'partnership',a.id,
         left('Agreement with '||a.partner||' ends on '||to_char(a.ends_on,'DD Mon YYYY')||': decide on renewal',300)
       FROM partnership_agreement a JOIN membership m ON m.institution_id=a.institution_id AND m.role IN ('admin','principal') AND m.ended_at IS NULL
       WHERE a.institution_id=$1 AND a.id=$2 AND a.state='approved'
         AND NOT EXISTS (SELECT 1 FROM notification n WHERE n.institution_id=a.institution_id AND n.recipient_id=m.account_id AND n.kind='partnership' AND n.entity_id=a.id)
       ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
  },
  async "meeting-moved-notify"(client, job) {
    // AGFT-007: tell each current staff participant other than the organizer the meeting's current time and length. A later
    // move has its own job, so an earlier one is skipped.
    const { rows: [m] } = await client.query<{ later: boolean; over: boolean }>(`SELECT mt.starts_at+make_interval(mins=>mt.duration_minutes)<=clock_timestamp() AS over,EXISTS (SELECT 1 FROM audit_event e WHERE e.institution_id=mt.institution_id
        AND e.entity_id=mt.id AND e.action='meeting.moved' AND e.id>$3) AS later FROM meeting mt WHERE mt.institution_id=$1 AND mt.id=$2`,
    [job.institution_id, job.entity_id, job.event_id]);
    if (!m) return { skip: "state_changed" };
    if (m.later) return { skip: "superseded" };
    if (m.over) return { skip: "meeting_over" };
    return notify(client,
      `INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
       SELECT mt.institution_id,mp.account_id,$3,'meeting',mt.id,left('Meeting moved: '||mt.title||' · now '||${when("mt.starts_at")}||' for '||mt.duration_minutes||' minutes',300)
       FROM meeting mt JOIN institution i ON i.id=mt.institution_id
       JOIN meeting_participant mp ON (mp.institution_id,mp.meeting_id)=(mt.institution_id,mt.id) AND mp.account_id<>mt.organizer_id
       WHERE mt.institution_id=$1 AND mt.id=$2 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=mt.institution_id AND m.account_id=mp.account_id
         AND m.role IN ('faculty','hod','admin','principal') AND m.ended_at IS NULL) ON CONFLICT DO NOTHING`, [job.institution_id, job.entity_id, job.event_id]);
  },
};

// Stored errors are categories, never raw messages (which can carry record contents).
const category = (error: unknown) => {
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return `db_${code}`;
  return (error as Error)?.message === "unknown_handler" ? "unknown_handler" : "handler_error";
};
const held = `EXISTS (SELECT 1 FROM automation_setting s WHERE s.institution_id=j.institution_id AND s.rule_key=j.rule_key AND s.state<>'active')`;

/** A job somebody may claim now: due, or claimed by a worker that died, and its rule not paused. */
export const runnableJob = `((j.status='queued' AND j.run_after<=clock_timestamp()) OR (j.status='running' AND j.lease_until<clock_timestamp())) AND NOT ${held}`;
/** The part of that a quick pass takes (lib/quick-alerts.ts): recent, and nothing about a safety or transport report. */
export const quickJob = `${runnableJob} AND ${quickWindow("j.institution_id", "j.run_after")} AND j.rule_key<>'safety-escalate' AND NOT (j.rule_key LIKE 'case-%'
  AND EXISTS (SELECT 1 FROM audit_event qe WHERE qe.institution_id=j.institution_id AND qe.id=j.event_id AND ${heldCase("qe.institution_id", "qe.entity_id")}))`;

/** AD-024: once per institution-local week, after Monday 08:00, record the previous full week's operations digest.
 * Idempotent: the period is the key, so every worker run after the boundary is a no-op until next week. */
export async function deliverDigests() {
  return (await db.query(`INSERT INTO operations_digest (institution_id,period_start,metrics)
    SELECT i.id,w.this_week-7,jsonb_build_object(
      'submitted',(SELECT count(*) FROM service_request r WHERE r.institution_id=i.id AND r.created_at>=w.from_at AND r.created_at<w.to_at),
      'resolved',(SELECT count(*) FROM service_request r WHERE r.institution_id=i.id AND r.status='resolved' AND r.closed_at>=w.from_at AND r.closed_at<w.to_at),
      'declined',(SELECT count(*) FROM service_request r WHERE r.institution_id=i.id AND r.status='declined' AND r.withdrawn_at IS NULL AND r.closed_at>=w.from_at AND r.closed_at<w.to_at),
      'open_at_end',(SELECT count(*) FROM service_request r WHERE r.institution_id=i.id AND r.created_at<w.to_at AND (r.closed_at IS NULL OR r.closed_at>=w.to_at)),
      'median_resolution_hours',(SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM r.closed_at-r.created_at)/3600))::numeric,1)
        FROM service_request r WHERE r.institution_id=i.id AND r.withdrawn_at IS NULL AND r.closed_at>=w.from_at AND r.closed_at<w.to_at),
      'attendance_corrections',(SELECT count(*) FROM class_attendance_revision v WHERE v.institution_id=i.id AND v.revision>1 AND v.recorded_at>=w.from_at AND v.recorded_at<w.to_at),
      'result_corrections',(SELECT count(*) FROM grade g WHERE g.institution_id=i.id AND g.revision>1 AND g.published_at>=w.from_at AND g.published_at<w.to_at))
    FROM institution i
    CROSS JOIN LATERAL (SELECT date_trunc('week',clock_timestamp() AT TIME ZONE i.timezone)::date AS this_week) d
    CROSS JOIN LATERAL (SELECT d.this_week,(d.this_week-7)::timestamp AT TIME ZONE i.timezone AS from_at,
      d.this_week::timestamp AT TIME ZONE i.timezone AS to_at) w
    WHERE clock_timestamp() AT TIME ZONE i.timezone >= d.this_week + interval '8 hours'
    ON CONFLICT DO NOTHING`)).rowCount ?? 0;
}

/** Claim a bounded batch with a lease, then run each job in its own fenced transaction. A `quick` batch takes recent work only, writes no
 * heartbeat (it is not a worker that keeps running) and hands back untouched what it has not started by `until`. */
export async function runJobs({ worker = "local", limit = 20, leaseSeconds = 60, quick = false, until = Infinity } = {}) {
  if (!quick) {
    await db.query("INSERT INTO worker_heartbeat (worker,seen_at) VALUES ($1,clock_timestamp()) ON CONFLICT (worker) DO UPDATE SET seen_at=EXCLUDED.seen_at", [worker]);
    await deliverDigests();
  }
  const { rows: claimed } = await db.query<Job>(
    `WITH next AS (SELECT j.id FROM job j WHERE ${quick ? quickJob : runnableJob} ORDER BY j.run_after,j.id LIMIT $1 FOR UPDATE SKIP LOCKED)
     UPDATE job j SET status='running',attempt=j.attempt+1,lease_token=gen_random_uuid(),lease_until=clock_timestamp()+make_interval(secs=>$2)
     FROM next, audit_event e WHERE j.id=next.id AND e.institution_id=j.institution_id AND e.id=j.event_id
     RETURNING j.id::text,j.institution_id,j.event_id::text,j.rule_key,j.attempt,j.lease_token,e.entity_id,e.revision,e.occurred_at`, [limit, leaseSeconds]);
  const summary = { succeeded: 0, skipped: 0, deferred: 0, held: 0, retried: 0, dead: 0, fenced: 0 };
  // News first, reminders after: for work due soon the student gets "New assignment", which names the deadline, and not also the reminder.
  claimed.sort((a, b) => Number(a.rule_key === "assignment-deadline-reminder") - Number(b.rule_key === "assignment-deadline-reminder") || Number(a.id) - Number(b.id));
  for (const job of claimed) {
    if (Date.now() >= until) {
      summary.held += (await db.query("UPDATE job SET status='queued',attempt=attempt-1,lease_until=NULL WHERE id=$1 AND lease_token=$2 AND status='running'", [job.id, job.lease_token])).rowCount ?? 0;
      continue;
    }
    try {
      const status = await transaction(async client => {
        const fence = await client.query(`SELECT ${held} AS held FROM job j WHERE id=$1 AND lease_token=$2 AND status='running' FOR UPDATE`, [job.id, job.lease_token]);
        if (!fence.rowCount) return "fenced" as const;  // the lease expired and another worker owns the job now
        if (fence.rows[0].held) {  // paused or disabled after the claim: hand back without spending an attempt
          await client.query("UPDATE job SET status='queued',attempt=attempt-1,lease_until=NULL WHERE id=$1", [job.id]);
          return "held" as const;
        }
        const handler = handlers[job.rule_key];
        if (!handler) throw new Error("unknown_handler");
        const result = tooOld(job) ? { skip: "too_old" } : await handler(client, job);
        if ("defer" in result) {
          await client.query("UPDATE job SET status='queued',attempt=attempt-1,run_after=$2,lease_until=NULL WHERE id=$1", [job.id, result.defer]);
          return "deferred" as const;
        }
        const done = "skip" in result ? "skipped" : "succeeded";
        await client.query("UPDATE job SET status=$2,outcome=$3,finished_at=clock_timestamp(),lease_until=NULL,last_error=NULL WHERE id=$1",
          [job.id, done, "skip" in result ? { reason: result.skip } : result]);
        return done;
      });
      summary[status]++;
    } catch (error) {
      const dead = job.attempt >= MAX_ATTEMPTS;
      const { rowCount } = await db.query(
        `UPDATE job SET status=$3,last_error=$4,lease_until=NULL,run_after=clock_timestamp()+make_interval(secs=>$5),finished_at=CASE WHEN $3='dead' THEN clock_timestamp() END
         WHERE id=$1 AND lease_token=$2 AND status='running'`,
        [job.id, job.lease_token, dead ? "dead" : "queued", category(error), Math.round(2 ** job.attempt * (1 + Math.random()))]);
      summary[rowCount ? (dead ? "dead" : "retried") : "fenced"]++;
    }
  }
  return summary;
}

// OP-003 / OP-004: anyone may borrow, so every role hears about a book kept for them and a loan coming due.
const borrowing = ["library_hold", "loan_due"];
export const roleKinds: Record<Scope["role"], string[]> = {
  student: ["assignment", "reminder", "result", "class", "correction", "case", "sport", "attendance_shortage", "fee", "request", "feedback", ...borrowing],
  faculty: ["attendance", "correction", "case", "meeting", "attendance_digest", ...borrowing],
  admin: ["request", "followup", "case", "partnership", "meeting", ...borrowing], principal: ["escalation", "case", "partnership", "meeting", ...borrowing],
  hod: ["case", "meeting", ...borrowing], transport: ["case", ...borrowing], driver: ["case", ...borrowing],
};

/** Inbox read model. Access is re-checked at read time, so a revoked roster, grant or withdrawn record hides the item. */
export async function notifications(current: Scope) {
  return (await notificationRows(current, false, 20)).map(row => ({ id: row.id, kind: row.kind, entity_id: row.entity_id, title: row.title, created_at: row.created_at, read_at: row.read_at, place: row.place }));
}

/** SL-011: the member's own in-app delivery history under the same access checks, muted kinds included and marked. */
export const inAppHistory = (current: Scope, limit = 50) => notificationRows(current, true, limit);

/** What was decided since is taken out after the read, so when that leaves the page short, more is read. */
async function notificationRows(current: Scope, includeMuted: boolean, limit: number) {
  for (let read = limit; ; read *= 10) {
    const rows = await newestRows(current, includeMuted, read), kept = await stillWaiting(current, rows);
    if (kept.length >= limit || rows.length < read || read >= limit * 100) return kept.slice(0, limit);
  }
}
async function newestRows(current: Scope, includeMuted: boolean, limit: number) {
  return (await db.query<{ id: string; kind: string; entity_id: string; title: string; created_at: Date; read_at: Date | null; muted: boolean; place: string | null }>(
    `SELECT CASE WHEN n.kind='exam_seat' THEN CASE $3 WHEN 'student' THEN (SELECT ps.sitting_id::text FROM exam_seat ps WHERE ps.institution_id=n.institution_id AND ps.plan_id=n.entity_id AND ps.student_id=n.recipient_id LIMIT 1)
         ELSE (SELECT pv.room_id::text FROM exam_seating_invigilator pv WHERE pv.institution_id=n.institution_id AND pv.plan_id=n.entity_id AND pv.account_id=n.recipient_id AND pv.live ORDER BY pv.room_id LIMIT 1) END END AS place,n.id,n.kind,n.entity_id,n.title,n.created_at,n.read_at,
       EXISTS (SELECT 1 FROM account_preference p WHERE p.institution_id=n.institution_id AND p.account_id=n.recipient_id AND n.kind = ANY(p.muted_kinds)) AS muted
     FROM notification n
     WHERE n.institution_id=$1 AND n.recipient_id=$2 AND (n.kind = ANY($4) OR n.kind='notice' OR (n.kind='mail_limit' AND $3='admin') OR (n.kind='record_watch' AND $3 IN ('admin','principal')) OR (n.kind IN ('cover','appraisal') AND $3='faculty')
         OR (n.kind='exam_seat' AND $3 IN ('student','faculty')) OR n.kind='account'
         OR (n.kind IN ('bus','bus_eta') AND $3 IN ('student','faculty')))
       AND ($5 OR NOT EXISTS (SELECT 1 FROM account_preference p WHERE p.institution_id=n.institution_id AND p.account_id=n.recipient_id AND n.kind = ANY(p.muted_kinds)))
       AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=n.institution_id AND m.account_id=n.recipient_id AND m.role=$3 AND m.ended_at IS NULL)
       AND CASE
         WHEN n.kind IN ('assignment','reminder','result') THEN EXISTS (
           SELECT 1 FROM assignment a JOIN roster r ON r.institution_id=a.institution_id AND r.offering_id=a.offering_id
           WHERE a.institution_id=n.institution_id AND a.id=n.entity_id AND a.published_at IS NOT NULL
             AND r.account_id=n.recipient_id AND r.role='student' AND r.ended_at IS NULL)
         WHEN n.kind='class' THEN EXISTS (
           SELECT 1 FROM class_session s JOIN roster r ON r.institution_id=s.institution_id AND r.offering_id=s.offering_id
           WHERE s.institution_id=n.institution_id AND s.id=n.entity_id AND s.state<>'draft'
             AND r.account_id=n.recipient_id AND r.role='student' AND r.ended_at IS NULL)
         WHEN n.kind='attendance' THEN EXISTS (
           SELECT 1 FROM class_session s JOIN roster r ON r.institution_id=s.institution_id AND r.offering_id=s.offering_id
           WHERE s.institution_id=n.institution_id AND s.id=n.entity_id AND s.faculty_id=n.recipient_id
             AND r.account_id=n.recipient_id AND r.role='faculty' AND r.ended_at IS NULL)
         WHEN n.kind='correction' THEN EXISTS (
           SELECT 1 FROM attendance_correction k JOIN class_session s ON s.institution_id=k.institution_id AND s.id=k.session_id
           JOIN roster r ON r.institution_id=s.institution_id AND r.offering_id=s.offering_id AND r.account_id=n.recipient_id AND r.ended_at IS NULL
           WHERE k.institution_id=n.institution_id AND k.id=n.entity_id
             AND ((r.role='student' AND k.student_id=n.recipient_id) OR (r.role='faculty' AND ${decidesCorrection("n.recipient_id")})))
         WHEN n.kind='sport' THEN EXISTS (
           SELECT 1 FROM team_player p WHERE p.institution_id=n.institution_id AND p.team_id=n.entity_id AND p.student_id=n.recipient_id AND p.state<>'requested')
         WHEN n.kind='case' THEN EXISTS (
           SELECT 1 FROM case_record k WHERE k.institution_id=n.institution_id AND k.id=n.entity_id
             AND (k.assigned_to=n.recipient_id OR k.opened_by=n.recipient_id OR (k.kind='safety' AND $3 IN ('admin','principal'))))
         -- College notices reach every role and cannot be turned off (like the mail-limit notice below).
         WHEN n.kind='notice' THEN EXISTS (SELECT 1 FROM notice nt WHERE nt.institution_id=n.institution_id AND nt.id=n.entity_id
           AND nt.published_at IS NOT NULL AND ${noticeAudience("nt", "n.recipient_id", "$3", false)})
         WHEN n.kind='meeting' THEN EXISTS (
           SELECT 1 FROM meeting_participant mp WHERE mp.institution_id=n.institution_id AND mp.meeting_id=n.entity_id AND mp.account_id=n.recipient_id)
         -- Attendance insights (db/930): a student's shortage alert while still on that subject's roll; a mentor's digest while still a class mentor.
         WHEN n.kind='attendance_shortage' THEN EXISTS (SELECT 1 FROM roster r JOIN offering_semester w ON (w.institution_id,w.offering_id)=(r.institution_id,r.offering_id)
           WHERE r.institution_id=n.institution_id AND r.offering_id=n.entity_id AND r.account_id=n.recipient_id AND r.role='student' AND r.ended_at IS NULL
             AND w.phase<>'earlier')
         WHEN n.kind='attendance_digest' THEN EXISTS (SELECT 1 FROM section_mentor sm WHERE sm.institution_id=n.institution_id
           AND sm.account_id=n.recipient_id AND sm.ended_at IS NULL)
         -- A class the HOD gave this teacher to cover (db/977), while that cover stands. Not mutable: it is their teaching duty.
         WHEN n.kind='cover' THEN EXISTS (SELECT 1 FROM class_substitution cs JOIN staff_leave cl ON (cl.institution_id,cl.id)=(cs.institution_id,cs.leave_id)
           WHERE cs.institution_id=n.institution_id AND cs.session_id=n.entity_id AND cs.substitute_id=n.recipient_id AND cs.ended_at IS NULL AND cl.state='approved')
         -- A step of the teacher's own appraisal (lib/appraisal.ts), while the college uses it. Not mutable.
         WHEN n.kind='appraisal' THEN EXISTS (SELECT 1 FROM teacher_year ty JOIN teacher_year_setting tys ON tys.institution_id=ty.institution_id AND tys.is_on
           WHERE ty.institution_id=n.institution_id AND ty.id=n.entity_id AND ty.teacher_id=n.recipient_id)
         -- Exam seating (lib/exam-seating.ts): the person's own seat or room, while that plan is the published one. Not mutable.
         WHEN n.kind='exam_seat' THEN ($3='student' AND EXISTS (SELECT 1 FROM exam_seat es WHERE es.institution_id=n.institution_id AND es.plan_id=n.entity_id AND es.student_id=n.recipient_id AND (es.live
             -- Told once that a published plan was withdrawn; the seat of the next plan takes this message's place.
             OR (EXISTS (SELECT 1 FROM audit_event ex WHERE ex.institution_id=n.institution_id AND ex.id=n.event_id AND ex.action='exam_seating.withdrawn')
               AND NOT EXISTS (SELECT 1 FROM exam_seat nx WHERE nx.institution_id=es.institution_id AND nx.sitting_id=es.sitting_id AND nx.student_id=es.student_id AND nx.live)))))
           OR ($3='faculty' AND EXISTS (SELECT 1 FROM exam_seating_invigilator ev WHERE ev.institution_id=n.institution_id AND ev.plan_id=n.entity_id AND ev.account_id=n.recipient_id AND ev.live))
         -- AD-013 (db/971): a fee due reminder while the fee is still the student's approved fee.
         WHEN n.kind='fee' THEN EXISTS (SELECT 1 FROM fee_record f WHERE f.institution_id=n.institution_id AND f.id=n.entity_id
           AND f.student_id=n.recipient_id AND f.state='approved')
         -- A round of course feedback (db/231) while it is open.
         WHEN n.kind='feedback' THEN EXISTS (SELECT 1 FROM course_feedback_round fr JOIN institution fi ON fi.id=fr.institution_id WHERE fr.institution_id=n.institution_id AND fr.id=n.entity_id
           AND fr.cancelled_by IS NULL AND fr.closes_on>=(clock_timestamp() AT TIME ZONE fi.timezone)::date)
         -- OP-004: a copy kept for the member, until they collect it or leave the queue.
         WHEN n.kind='library_hold' THEN EXISTS (SELECT 1 FROM library_hold h WHERE h.institution_id=n.institution_id AND h.id=n.entity_id
           AND h.member_id=n.recipient_id AND (h.ended_at IS NULL AND h.ready_at IS NOT NULL
             OR h.release_reason IS NOT NULL AND EXISTS (SELECT 1 FROM audit_event e WHERE e.institution_id=n.institution_id AND e.id=n.event_id AND e.action='library.hold_released')))
         -- OP-003 / OP-004: a due reminder while the loan is still out and has not been renewed since.
         WHEN n.kind='loan_due' THEN EXISTS (SELECT 1 FROM custody_loan l WHERE l.institution_id=n.institution_id AND l.id=n.entity_id
           AND l.borrower_id=n.recipient_id AND l.returned_at IS NULL)
           AND NOT EXISTS (SELECT 1 FROM audit_event e WHERE e.institution_id=n.institution_id AND e.entity_id=n.entity_id AND e.action='loan.renewed' AND e.id>n.event_id)
         -- Bus alerts (lib/transport/bus-alerts.ts): a bus notice for a week, a countdown heads-up only while it can still matter.
         -- The person's own password was set or changed (lib/account-password.ts), in every role they have. Not mutable.
         WHEN n.kind='account' THEN n.created_at>clock_timestamp()-interval '30 days'
         WHEN n.kind='bus' THEN n.created_at>clock_timestamp()-interval '7 days'
         WHEN n.kind='bus_eta' THEN n.created_at>clock_timestamp()-interval '3 hours'
         -- AD-023: the office's notice that email reached its limit (db/820). Policy, like the safety page: not mutable.
         WHEN n.kind='mail_limit' THEN $3='admin' AND n.entity_id=n.institution_id
         -- Something this person decides (lib/waiting.ts): the caller leaves out what no longer waits for them. Not mutable, like a class to cover.
         WHEN n.kind LIKE 'decide\\_%' THEN true
         -- Many private records opened (lib/record-access.ts): policy, so not mutable.
         WHEN n.kind='record_watch' THEN EXISTS (SELECT 1 FROM record_watch rw WHERE rw.institution_id=n.institution_id AND rw.id=n.entity_id AND rw.reader_id<>n.recipient_id)
         WHEN n.kind='partnership' THEN $3 IN ('admin','principal') AND EXISTS (
           SELECT 1 FROM partnership_agreement a WHERE a.institution_id=n.institution_id AND a.id=n.entity_id AND a.state='approved')
         -- Request items: the office's queue alerts, and a student's own request closing.
         ELSE EXISTS (SELECT 1 FROM service_request q WHERE q.institution_id=n.institution_id AND q.id=n.entity_id AND ($3<>'student' OR q.student_id=n.recipient_id))
       END
     ORDER BY n.created_at DESC LIMIT $6`,
    [current.institution, current.account, current.role, [...roleKinds[current.role], ...waitingKinds(current.role)], includeMuted, limit],
  )).rows;
}

export async function markNotificationRead(current: Scope, id: string) {
  const visible = (await notifications(current)).some(n => n.id === id);
  const { rowCount } = visible ? await db.query(
    "UPDATE notification SET read_at=coalesce(read_at,clock_timestamp()) WHERE institution_id=$1 AND recipient_id=$2 AND id=$3",
    [current.institution, current.account, id]) : { rowCount: 0 };
  if (!rowCount) throw new WorkflowError("This notification is unavailable.");
}

async function requireAdmin(client: PoolClient, current: Scope) {
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE", [current.institution, current.account]);
  if (current.role !== "admin" || !rowCount) throw new WorkflowError("This action is unavailable.");
}
const operatorAudit = (client: PoolClient, current: Scope, action: string, ref: string) => client.query(
  "INSERT INTO audit_event (institution_id,actor_id,entity_id,action,ref) VALUES ($1,$2,$1,$3,$4)", [current.institution, current.account, action, ref]);

/** True when a notice, a moved class and the like really are announced right after the change: switched on for the server and this college, this
 * server has done it before, and nothing recent has been waiting for a quarter of an hour. Pages promise "within a minute" only then. */
export async function alertsRightAway(institution: string) {
  const { rows: [state] } = await db.query<{ quick: boolean }>(`SELECT q.enabled AND coalesce(c.quick_alerts,true) AND q.last_run_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM job j WHERE j.institution_id=$1 AND j.run_after<clock_timestamp()-interval '15 minutes' AND ${quickJob}) AS quick
    FROM quick_alert_pass q LEFT JOIN channel_setting c ON c.institution_id=$1`, [institution]);
  return state?.quick ?? false;
}

/** The office's switch for its own college. Off: alerts wait for the nightly run, as before. On again: only what comes due from now on is sent
 * right away; what waited meanwhile still goes out at night. */
export async function setQuickAlerts(current: Scope, on: boolean) {
  await transaction(async client => {
    await requireAdmin(client, current);
    const { rowCount } = await client.query(`INSERT INTO channel_setting (institution_id,quick_alerts,quick_alerts_since,changed_by) VALUES ($1,$2,CASE WHEN $2 THEN clock_timestamp() END,$3)
      ON CONFLICT (institution_id) DO UPDATE SET quick_alerts=EXCLUDED.quick_alerts,quick_alerts_since=EXCLUDED.quick_alerts_since,changed_by=EXCLUDED.changed_by,changed_at=clock_timestamp()
      WHERE channel_setting.quick_alerts<>EXCLUDED.quick_alerts`, [current.institution, on, current.account]);
    // The same choice twice, or from an old page, changes nothing and is not recorded twice.
    if (rowCount) await operatorAudit(client, current, "channels.changed", `quick_alerts=${on ? "on" : "off"}`);
  });
}

/** Automation Centre read model: rules, institution job health, global worker liveness and effort evidence. Admin and principal only. */
export async function automationOverview(current: Scope) {
  if (current.role !== "admin" && current.role !== "principal") return null;
  const member = await db.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL", [current.institution, current.account, current.role]);
  if (!member.rowCount) return null;
  const [rules, failures, health, workers, effort, active, schedules, quick, alerts] = await Promise.all([
    db.query<{ key: string; title: string; event_type: string; authority: string; workflow: string; state: string;
      succeeded: number; skipped: number; waiting: number; scheduled: number; dead: number; cancelled: number; notified: number; last_run: Date | null }>(
      `SELECT r.key,r.title,r.event_type,r.authority,r.workflow,coalesce(s.state,'active') AS state,
         count(j.id) FILTER (WHERE j.status='succeeded')::int AS succeeded, count(j.id) FILTER (WHERE j.status='skipped')::int AS skipped,
         count(j.id) FILTER (WHERE j.status IN ('queued','running') AND j.run_after<=clock_timestamp())::int AS waiting,
         count(j.id) FILTER (WHERE j.status='queued' AND j.run_after>clock_timestamp())::int AS scheduled,
         count(j.id) FILTER (WHERE j.status='dead')::int AS dead, count(j.id) FILTER (WHERE j.status='cancelled')::int AS cancelled,
         coalesce(sum((j.outcome->>'notified')::int),0)::int AS notified, max(j.finished_at) AS last_run
       FROM automation_rule r LEFT JOIN automation_setting s ON s.institution_id=$1 AND s.rule_key=r.key
       LEFT JOIN job j ON j.rule_key=r.key AND j.institution_id=$1 GROUP BY r.key,s.state ORDER BY r.workflow,r.key`, [current.institution]),
    db.query<{ id: string; rule_key: string; attempt: number; last_error: string | null; created_at: Date }>(
      "SELECT id::text,rule_key,attempt,last_error,created_at FROM job WHERE institution_id=$1 AND status='dead' ORDER BY id DESC LIMIT 10", [current.institution]),
    db.query<{ oldest_wait_seconds: number | null; failed_24h: number; succeeded_24h: number }>(
      `SELECT extract(epoch FROM clock_timestamp()-min(run_after) FILTER (WHERE status='queued' AND run_after<=clock_timestamp()))::int AS oldest_wait_seconds,
         count(*) FILTER (WHERE status='dead' AND finished_at>clock_timestamp()-interval '24 hours')::int AS failed_24h,
         count(*) FILTER (WHERE status='succeeded' AND finished_at>clock_timestamp()-interval '24 hours')::int AS succeeded_24h
       FROM job WHERE institution_id=$1`, [current.institution]),
    db.query<{ live: number; seen_at: Date | null; nightly: boolean }>(
      `SELECT count(*) FILTER (WHERE seen_at>clock_timestamp()-interval '30 seconds')::int AS live, max(seen_at) AS seen_at,
         -- The last worker was the hosted pass (lib/cron-worker.ts), which runs, answers and stops, and it ran within about a day.
         coalesce((array_agg(worker ORDER BY seen_at DESC))[1]='hosted-cron' AND max(seen_at)>clock_timestamp()-interval '26 hours',false) AS nightly
       FROM worker_heartbeat`),
    effortSummary(current),
    db.query<{ id: string; rule_key: string; status: string; run_after: Date }>(
      "SELECT id::text,rule_key,status,run_after FROM job WHERE institution_id=$1 AND status IN ('queued','running') ORDER BY (status='running') DESC,run_after,id LIMIT 10", [current.institution]),
    db.query<{ key: string; title: string; every_minutes: number; next_run_at: Date; last_finished_at: Date | null; last_outcome: string | null; last_count: number | null }>(
      "SELECT key,title,(extract(epoch FROM every)/60)::int AS every_minutes,next_run_at,last_finished_at,last_outcome,last_count FROM worker_schedule ORDER BY key"),
    alertsRightAway(current.institution),
    // When people were last told something, and what is still to come: in the next minutes, with the nightly run, or on phones after 7 AM.
    db.query<{ server_on: boolean; college_on: boolean; last_sent: Date | null; now_waiting: number; night_waiting: number; phones_waiting: number }>(
      `SELECT q.enabled AS server_on,coalesce(c.quick_alerts,true) AS college_on,
         (SELECT max(j.finished_at) FROM job j WHERE j.institution_id=$1 AND j.status='succeeded' AND (j.outcome->>'notified')::int>0) AS last_sent,
         w.quick AS now_waiting,w.waiting-w.quick AS night_waiting,
         (SELECT count(*) FROM push_message p WHERE p.institution_id=$1 AND p.phone_state IN ('waiting','failed') AND p.next_attempt_at IS NOT NULL
           AND p.kind=ANY($2) AND p.created_at>clock_timestamp()-interval '18 hours')::int AS phones_waiting
       FROM quick_alert_pass q LEFT JOIN channel_setting c ON c.institution_id=$1
       CROSS JOIN LATERAL (SELECT count(*)::int AS waiting,(count(*) FILTER (WHERE ${quickJob}))::int AS quick FROM job j WHERE j.institution_id=$1 AND ${runnableJob}) w`,
      [current.institution, [...nightHeldKinds, "class", "reminder"]]),
  ]);
  return { rules: rules.rows, failures: failures.rows, active: active.rows, schedules: schedules.rows, health: health.rows[0], workersLive: workers.rows[0].live,
    workerSeenAt: workers.rows[0].seen_at, workerOnTimer: workers.rows[0].nightly, workerLive: workers.rows[0].live > 0, effort,
    alerts: { ...alerts.rows[0], quick } };
}

/** Reduction = 100 × (baseline − post) / baseline, per case, kept separate by evidence quality. Never mixes synthetic and measured. */
export async function effortSummary(current: Scope) {
  const { rows } = await db.query<{ workflow: string; quality: string; baseline: string | null; post: string | null; baseline_cases: number; post_cases: number }>(
    `SELECT workflow,quality,
       sum(human_minutes) FILTER (WHERE phase='baseline')/nullif(sum(cases) FILTER (WHERE phase='baseline'),0) AS baseline,
       sum(human_minutes) FILTER (WHERE phase='post')/nullif(sum(cases) FILTER (WHERE phase='post'),0) AS post,
       coalesce(sum(cases) FILTER (WHERE phase='baseline'),0)::int AS baseline_cases, coalesce(sum(cases) FILTER (WHERE phase='post'),0)::int AS post_cases
     FROM automation_effort_sample WHERE institution_id=$1 GROUP BY workflow,quality ORDER BY workflow,quality`, [current.institution]);
  return rows.map(row => {
    const baseline = row.baseline === null ? null : Number(row.baseline), post = row.post === null ? null : Number(row.post);
    return { ...row, baseline, post, reduction: baseline && post !== null ? Math.round(1000 * (baseline - post) / baseline) / 10 : null };
  });
}

export async function setRuleState(current: Scope, rule: string, state: "active" | "paused" | "disabled") {
  await transaction(async client => {
    await requireAdmin(client, current);
    const known = await client.query("SELECT 1 FROM automation_rule WHERE key=$1", [rule]);
    if (!known.rowCount) throw new WorkflowError("This rule is unavailable.");
    await client.query(
      `INSERT INTO automation_setting (institution_id,rule_key,state,changed_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (institution_id,rule_key) DO UPDATE SET state=EXCLUDED.state,changed_by=EXCLUDED.changed_by,changed_at=clock_timestamp()`,
      [current.institution, rule, state, current.account]);
    // Disabling stops future events and cancels waiting work; running work finishes or is fenced.
    if (state === "disabled") await client.query(
      "UPDATE job SET status='cancelled',finished_at=clock_timestamp() WHERE institution_id=$1 AND rule_key=$2 AND status='queued'", [current.institution, rule]);
    await operatorAudit(client, current, `automation.rule.${state}`, rule);
  });
}

async function changeJob(current: Scope, id: string, action: "retried" | "cancelled") {
  await transaction(async client => {
    await requireAdmin(client, current);
    const { rowCount } = await client.query(action === "retried"
      ? "UPDATE job SET status='queued',attempt=0,run_after=clock_timestamp(),finished_at=NULL,last_error=NULL WHERE institution_id=$1 AND id=$2 AND status='dead'"
      : "UPDATE job SET status='cancelled',finished_at=clock_timestamp() WHERE institution_id=$1 AND id=$2 AND status IN ('queued','running','dead')",
      [current.institution, id]);
    if (!rowCount) throw new WorkflowError("This job is unavailable.");
    await operatorAudit(client, current, `automation.job.${action}`, `job:${id}`);
  });
}
export const retryJob = (current: Scope, id: string) => changeJob(current, id, "retried");
export const cancelJob = (current: Scope, id: string) => changeJob(current, id, "cancelled");
