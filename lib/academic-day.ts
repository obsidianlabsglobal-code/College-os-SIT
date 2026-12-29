import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";
import { batchVisible } from "./lab-batches";
import { handedOverSince } from "./class-revision";
import { semesterJoin } from "./semester-dates";
import { applyBusDelayExcuses, hasBusExcuse } from "./bus-delay-excuse";

const id = z.uuid();
const wallTime = z.iso.datetime({ local:true, precision:-1 }).refine(value=>!value.endsWith("Z"),"Use institutional local time.");
const revision = z.number().int().min(0).max(2147483646);
const reason = z.string().trim().min(1,"Enter a reason.").max(500);
const status = z.enum(["present","absent","late","late-manual"]);
const command = z.discriminatedUnion("operation",[
  z.object({operation:z.literal("draft"),offering:id,faculty:z.string().min(1).max(100),room:id,start:wallTime,end:wallTime,weeks:z.number().int().min(1).max(16),batch:id.optional()}),
  z.object({operation:z.literal("publish"),session:id,revision}),
  z.object({operation:z.literal("cancel"),session:id,revision,reason}),
  z.object({operation:z.literal("move"),session:id,revision,reason,start:wallTime,end:wallTime,proposal:id.optional()}),
  z.object({operation:z.literal("move-room"),session:id,revision,reason,room:id}),
  z.object({operation:z.literal("attendance"),session:id,revision,reason:z.string().trim().max(500),
    marks:z.array(z.object({student:z.string().min(1).max(100),status})).min(1).max(500)}),
]);

const membership = (alias: string) => `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=${alias}.institution_id
  AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)`;
const roster = `EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(s.institution_id,s.offering_id)
  AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL)`;
/** An active cover: the HOD gave `account` this class during an approved leave or absence, and has not replaced them. */
export const activeCover = (institution:string,session:string,account:string) => `EXISTS (SELECT 1 FROM class_substitution cs
  JOIN staff_leave cl ON (cl.institution_id,cl.id)=(cs.institution_id,cs.leave_id) AND cl.state='approved'
  WHERE cs.institution_id=${institution} AND cs.session_id=${session} AND cs.ended_at IS NULL AND cs.substitute_id=${account})`;
// A class replaced by an uploaded week (lib/timetable-upload.ts) was never cancelled for anyone: it is hidden, not shown as "Cancelled".
export const notReplaced = (s:string) => `NOT (${s}.state='cancelled' AND ${s}.change_reason IN ('Replaced by an uploaded timetable','Timetable upload undone'))`;
const readable = `${membership("s")} AND ${notReplaced("s")} AND ($3='admin' OR (s.state<>'draft' AND (
  ($3='hod' AND EXISTS (SELECT 1 FROM membership h WHERE h.institution_id=s.institution_id
    AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL AND h.department_id=c.department_id))
  OR (${roster} AND (($3='student' AND ${batchVisible("s","$2")}) OR ($3='faculty' AND s.faculty_id=$2)))
  OR ($3='faculty' AND ${activeCover("s.institution_id","s.id","$2")}))))`;

/** SQL: a student's current subjects, as a list: `readable` for a student begins here instead of at every class of the college. */
const ownSubjects = `ARRAY(SELECT mr.offering_id FROM roster mr JOIN membership mm USING (institution_id,account_id,role)
  WHERE mr.institution_id=$1 AND mr.account_id=$2 AND mr.role='student' AND mr.ended_at IS NULL AND mm.ended_at IS NULL)`;

type Session = {
  id:string; offering_id:string; section_id:string; room_id:string; faculty_id:string;
  state:"draft"|"published"|"cancelled"|"conducted"; revision:number; series_id:string; change_reason:string|null;
  start:Date; finish:Date; course:string; /** The code or short name the college entered. */ code:string|null; section:string; room:string; teacher:string; substitute:string|null; substitute_id:string|null; attendance:"present"|"absent"|"late"|"bus delay excuse"|null;
};

const sessionSelect = `SELECT s.id,s.offering_id,s.section_id,s.room_id,s.faculty_id,s.state,s.revision,s.series_id,s.change_reason,
  lower(s.slot) AS start,upper(s.slot) AS finish,c.name AS course,c.code,sec.name||coalesce(' · '||lb.name,'') AS section,room.name AS room,coalesce(s.teacher_pending,u.name) AS teacher,
  mark.effective AS attendance,cover.name AS substitute,cover.id AS substitute_id
  FROM class_session s JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id)
  JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
  JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
  LEFT JOIN lab_batch lb ON (lb.institution_id,lb.id)=(s.institution_id,s.batch_id)
  JOIN campus_resource room ON (room.institution_id,room.id)=(s.institution_id,s.room_id)
  JOIN "user" u ON u.id=s.faculty_id
  LEFT JOIN LATERAL (SELECT cu.id,cu.name FROM class_substitution cs JOIN "user" cu ON cu.id=cs.substitute_id
    JOIN staff_leave cl ON (cl.institution_id,cl.id)=(cs.institution_id,cs.leave_id) AND cl.state='approved'
    WHERE (cs.institution_id,cs.session_id)=(s.institution_id,s.id) AND cs.ended_at IS NULL OFFSET 0) cover ON true
  LEFT JOIN LATERAL (
    SELECT CASE WHEN m.observed_late THEN CASE WHEN NOT m.teacher_counts_late AND ${hasBusExcuse("m")}
          THEN 'bus delay excuse' ELSE 'late' END ELSE m.status END AS effective
    FROM class_attendance_mark m WHERE (m.institution_id,m.session_id)=(s.institution_id,s.id)
      AND m.student_id=$2 AND $3='student' ORDER BY m.revision DESC LIMIT 1
  ) mark ON true`;

export async function timetable(scope:Scope, day:string, days:1|7) {
  return (await db.query<Session>(`${sessionSelect}
    JOIN institution i ON i.id=s.institution_id
    WHERE s.institution_id=$1 AND ${readable}
      AND s.slot && tstzrange($4::date::timestamp AT TIME ZONE i.timezone,
        ($4::date+$5::integer)::timestamp AT TIME ZONE i.timezone,'[)')
    ORDER BY lower(s.slot),s.id`,[scope.institution,scope.account,scope.role,day,days])).rows;
}

/** SQL: where a teacher's own classes are looked for: their subjects' classes that are theirs, and the ones they cover. `readable` still decides;
 * this only keeps the database from checking every class of the college against it. */
const teachersOwn = (when:string,first="") => `s.id=ANY(ARRAY((SELECT x.id FROM roster mr JOIN class_session x ON x.institution_id=$1 AND x.offering_id=mr.offering_id AND x.faculty_id=$2 AND ${when}
      WHERE mr.institution_id=$1 AND mr.account_id=$2 AND mr.role='faculty' AND mr.ended_at IS NULL ${first})
    UNION ALL SELECT cs.session_id FROM class_substitution cs WHERE cs.institution_id=$1 AND cs.substitute_id=$2 AND cs.ended_at IS NULL)) AND`;

/** SQL: another teacher takes this class during an approved leave, so it is not this teacher's own next class. */
const takenOver = (s:string) => `EXISTS (SELECT 1 FROM class_substitution ts JOIN staff_leave tl ON (tl.institution_id,tl.id)=(ts.institution_id,ts.leave_id) AND tl.state='approved'
  WHERE (ts.institution_id,ts.session_id)=(${s}.institution_id,${s}.id) AND ts.ended_at IS NULL AND ts.substitute_id<>$2)`;

export async function nextClass(scope:Scope) {
  return (await db.query<Session>(`${sessionSelect}
    WHERE s.institution_id=$1 AND ${scope.role==="faculty" ? teachersOwn(`x.state='published' AND upper(x.slot)>now() AND NOT ${takenOver("x")}`,"ORDER BY lower(x.slot) LIMIT 20") : ""} ${readable} AND s.state='published' AND upper(s.slot)>now()
      AND NOT ($3='faculty' AND ${takenOver("s")})
    -- Same start time across classes: the caller's own (or covered) class first, then by class name, so it reads EEE A before EEE B.
    ORDER BY lower(s.slot),(s.faculty_id=$2 OR cover.id=$2) DESC,sec.name,lb.name NULLS FIRST,s.id LIMIT 1`,[scope.institution,scope.account,scope.role])).rows[0];
}

/** A teacher's own classes, and those they cover, for the week from `today`: what their home draws as the line of the day. */
export async function teacherDays(scope:Scope, today:string) {
  if (scope.role!=="faculty") return [];
  return (await db.query<{id:string;course:string;code:string|null;section:string;start:Date;finish:Date}>(`SELECT s.id,c.name AS course,c.code,sec.name||coalesce(' · '||lb.name,'') AS section,lower(s.slot) AS start,upper(s.slot) AS finish
    FROM class_session s JOIN institution i ON i.id=s.institution_id JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
    LEFT JOIN lab_batch lb ON (lb.institution_id,lb.id)=(s.institution_id,s.batch_id)
    WHERE s.institution_id=$1 AND ${teachersOwn(`x.state IN ('published','conducted') AND x.slot && tstzrange($3::date::timestamp AT TIME ZONE 'UTC'-interval '1 day',($3::date+8)::timestamp AT TIME ZONE 'UTC')`)}
      s.state IN ('published','conducted') AND NOT ${takenOver("s")} AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='faculty' AND m.ended_at IS NULL)
      AND (lower(s.slot) AT TIME ZONE i.timezone)::date BETWEEN $3::date AND $3::date+7 AND ${holidayOn("(lower(s.slot) AT TIME ZONE i.timezone)::date")} IS NULL
    ORDER BY lower(s.slot),s.id`,[scope.institution,scope.account,today])).rows;
}

/** A student's next class in every subject, earliest first, by the same rule as `nextClass` (so the first one is that class). One query. */
export async function nextClasses(scope:Scope) {
  if (scope.role!=="student") return [];
  return (await db.query<Session>(`${sessionSelect}
    WHERE s.institution_id=$1 AND s.id=ANY(ARRAY(SELECT DISTINCT ON (s.offering_id) s.id FROM class_session s
      WHERE s.institution_id=$1 AND s.offering_id=ANY(${ownSubjects}) AND ${notReplaced("s")} AND ${batchVisible("s","$2")}
        AND s.state='published' AND upper(s.slot)>now() ORDER BY s.offering_id,lower(s.slot),s.id))
    ORDER BY lower(s.slot),sec.name,lb.name NULLS FIRST,s.id`,[scope.institution,scope.account,scope.role])).rows;
}

export type ClassChange = Pick<Session,"id"|"course"|"start"|"finish"|"room"|"change_reason"> & { change:"cancelled"|"time"|"room"|"updated"; from_room:string|null };
/**
 * A student's classes today and tomorrow (college dates) that were cancelled, moved to another time or room, or otherwise changed, and have
 * not ended. A change to a whole weekly series is news for a week, not a warning every week for the rest of the term; a change to one class
 * always shows. A cancelled class with a live one for the same subject and time (removed and added again) is not a change.
 */
export async function changedClasses(scope:Scope) {
  if (scope.role!=="student") return [];
  // `readable` for a student, starting from their own subjects instead of every class of the college.
  return (await db.query<ClassChange>(`SELECT s.id,(SELECT c.name FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        WHERE (o.institution_id,o.id)=(s.institution_id,s.offering_id)) AS course,lower(s.slot) AS start,upper(s.slot) AS finish,
      (SELECT room.name FROM campus_resource room WHERE (room.institution_id,room.id)=(s.institution_id,s.room_id)) AS room,s.change_reason,
      CASE WHEN s.state='cancelled' THEN 'cancelled' WHEN x.revision IS NOT NULL THEN 'room' WHEN last.action='class.moved' THEN 'time' ELSE 'updated' END AS change,
      CASE WHEN s.state<>'cancelled' THEN x.from_room_name END AS from_room
    FROM class_session s JOIN institution i ON i.id=s.institution_id
    LEFT JOIN class_room_change x ON (x.institution_id,x.session_id,x.to_room_id)=(s.institution_id,s.id,s.room_id) AND x.revision+${handedOverSince("s","x.revision")}=s.revision
    LEFT JOIN LATERAL (SELECT e.action,e.occurred_at FROM audit_event e WHERE e.institution_id=s.institution_id AND e.entity_id=s.id AND e.action LIKE 'class.%'
      AND e.action<>'class.teacher_handed_over'
      ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1) last ON true
    WHERE s.institution_id=$1 AND s.offering_id=ANY(${ownSubjects})
      AND ${notReplaced("s")} AND ${batchVisible("s","$2")} AND s.change_reason IS NOT NULL AND s.state IN ('published','cancelled') AND upper(s.slot)>now()
      AND lower(s.slot) < ((now() AT TIME ZONE i.timezone)::date+2)::timestamp AT TIME ZONE i.timezone
      AND (last.occurred_at > now()-interval '7 days' OR NOT EXISTS (SELECT 1 FROM class_session w WHERE (w.institution_id,w.series_id)=(s.institution_id,s.series_id)
        AND w.id<>s.id AND w.state=s.state AND w.change_reason=s.change_reason))
      AND NOT (s.state='cancelled' AND EXISTS (SELECT 1 FROM class_session t WHERE (t.institution_id,t.offering_id,t.slot)=(s.institution_id,s.offering_id,s.slot)
        AND t.state IN ('published','conducted') AND t.batch_id IS NOT DISTINCT FROM s.batch_id))
    ORDER BY lower(s.slot),s.id`,[scope.institution,scope.account])).rows;
}

// Sessions that have started (attendance opens at the start of class) for the caller’s still-authorized teaching assignment. The window
// starts at local midnight six dates ago; cancelled and empty unpublished rosters are not tasks.
export async function facultyAttendanceWork(scope:Scope, today:string) {
  if (scope.role!=="faculty") return [];
  const {rows} = await db.query<Session>(`${sessionSelect}
    JOIN institution i ON i.id=s.institution_id
    WHERE s.institution_id=$1 AND ${teachersOwn("lower(x.slot)<=now() AND upper(x.slot)>=($4::date-8)::timestamp AT TIME ZONE 'UTC'")} ${readable} AND lower(s.slot)<=now()
      AND upper(s.slot)>=(($4::date-6)::timestamp AT TIME ZONE i.timezone)
      AND (s.state='conducted' OR (s.state='published' AND EXISTS (
        SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
        WHERE (r.institution_id,r.offering_id)=(s.institution_id,s.offering_id)
          AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL
      )))
    ORDER BY upper(s.slot) DESC,s.id`,[scope.institution,scope.account,scope.role,today]);
  return rows;
}

/** A student's marks in each subject they are on. Only their own marks are read, class by class at the newest saved roll; the names and the planning
 * target are looked up once for each subject. */
export async function attendanceSummary(scope:Scope) {
  if (scope.role!=="student") return [];
  return (await db.query<{offering_id:string;course:string;term:string;present:number;recorded:number;target:number;source:string|null}>(`
    WITH counted AS (SELECT s.offering_id,count(*) FILTER (WHERE m.status='present')::int AS present,count(*)::int AS recorded
      FROM class_session s CROSS JOIN LATERAL (SELECT max(v.revision) AS revision FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id)) latest
      JOIN class_attendance_mark m ON (m.institution_id,m.session_id,m.revision,m.student_id)=(s.institution_id,s.id,latest.revision,$2)
      WHERE s.institution_id=$1 AND s.state='conducted' AND s.offering_id=ANY(${ownSubjects}) GROUP BY s.offering_id)
    SELECT n.offering_id,c.name AS course,t.name AS term,n.present,n.recorded,ot.target,CASE WHEN ot.college_minimum THEN 'College attendance minimum' ELSE p.source END AS source
    FROM counted n JOIN offering o ON (o.institution_id,o.id)=($1,n.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
    LEFT JOIN LATERAL (SELECT percent,source FROM attendance_planning_target
      WHERE (institution_id,offering_id)=($1,n.offering_id) ORDER BY revision DESC LIMIT 1) p ON true
    CROSS JOIN LATERAL (SELECT x.target,x.college_minimum FROM attendance_offering_target x WHERE (x.institution_id,x.offering_id)=($1,n.offering_id) OFFSET 0) ot
    ORDER BY c.name,t.name,n.offering_id`,[scope.institution,scope.account])).rows;
}

export async function sessionDetail(scope:Scope, session:string) {
  const {rows:[row]} = await db.query<Session>(`${sessionSelect}
    WHERE s.institution_id=$1 AND s.id=$4 AND ${readable}`,[scope.institution,scope.account,scope.role,session]);
  if (!row) return null;
  const learners = scope.role==="faculty" && row.state!=="cancelled"
    ? await roll(db,scope,row.id,row.offering_id)
    : [];
  return {row, learners};
}

type RoomChange={id:string;course:string;current_room:string;from_room_name:string;to_room_name:string;reason:string;published_at:Date;start:Date;revision:number};
export async function upcomingRoomChanges(scope:Scope,session?:string){
  const {rows}=await db.query<RoomChange>(`SELECT s.id,c.name AS course,room.name AS current_room,x.from_room_name,x.to_room_name,
    x.reason,x.published_at,lower(s.slot) AS start,x.revision FROM class_room_change x
    JOIN class_session s ON (s.institution_id,s.id,s.room_id)=(x.institution_id,x.session_id,x.to_room_id)
    JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN campus_resource room ON (room.institution_id,room.id)=(s.institution_id,s.room_id)
    WHERE s.institution_id=$1 AND ${readable} AND s.state='published' AND upper(s.slot)>now()
      AND x.revision+${handedOverSince("s","x.revision")}=s.revision AND ($4::uuid IS NULL OR s.id=$4)
    ORDER BY lower(s.slot),s.id LIMIT 5`,[scope.institution,scope.account,scope.role,session??null]);
  return rows;
}

type RoomAlternative={id:string;name:string;location:string;capacity:number;affected:number};
/** OP-001: a room is in confirmed use when a confirmed event booking or an approved room or lab booking overlaps the slot. */
const confirmedUse=(room:string,slot:string)=>`(EXISTS (SELECT 1 FROM resource_booking cb WHERE cb.institution_id=s.institution_id AND cb.resource_id=${room}
      AND cb.state='confirmed' AND cb.slot && ${slot})
    OR EXISTS (SELECT 1 FROM facility_booking fb WHERE fb.institution_id=s.institution_id AND fb.resource_id=${room}
      AND fb.state='approved' AND fb.slot && ${slot}))`;
const roomAlternativesQuery=`
  WITH active_roster AS (
    SELECT count(DISTINCT r.account_id)::int AS affected
    FROM class_session s JOIN roster r ON (s.institution_id,s.offering_id)=(r.institution_id,r.offering_id)
    JOIN membership m ON (m.institution_id,m.account_id,m.role)=(r.institution_id,r.account_id,r.role)
    WHERE s.institution_id=$1 AND s.id=$4 AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL
  )
  SELECT room.id,room.name,room.location,room.capacity,active_roster.affected
  FROM class_session s
  JOIN teaching_room_alternative alt ON (alt.institution_id,alt.source_room_id)=(s.institution_id,s.room_id)
  JOIN campus_resource room ON (room.institution_id,room.id)=(alt.institution_id,alt.replacement_room_id)
  CROSS JOIN active_roster
  WHERE s.institution_id=$1 AND s.id=$4 AND $3='admin' AND ${membership("s")} AND s.state='published'
    AND lower(s.slot)>now() AND room.kind='room' AND room.capacity>=greatest(active_roster.affected,1)
    AND ($5::uuid IS NULL OR room.id=$5)
    AND NOT EXISTS (SELECT 1 FROM class_session other WHERE other.institution_id=s.institution_id AND other.room_id=room.id
      AND other.state IN ('published','conducted') AND other.slot && s.slot)
    AND NOT ${confirmedUse("room.id","s.slot")}
  ORDER BY room.capacity,room.name,room.id LIMIT 3`;

export async function campusChangeAlternatives(scope:Scope,session:string){
  if(scope.role!=="admin")return [];
  return (await db.query<RoomAlternative>(roomAlternativesQuery,[scope.institution,scope.account,scope.role,session,null])).rows;
}

type Learner = {student:string;name:string;usn:string|null;status:z.infer<typeof status>|null;bus_excused:boolean|null};
async function roll(client:Pick<PoolClient,"query">,scope:Scope,session:string,offering:string,lock=false) {
  // Current grant must also hold when reading names after resolving the session.
  const faculty = `EXISTS (SELECT 1 FROM roster f JOIN membership fm USING (institution_id,account_id,role)
    WHERE f.institution_id=$1 AND f.offering_id=$4 AND f.account_id=$3 AND f.role='faculty'
      AND f.ended_at IS NULL AND fm.ended_at IS NULL) OR ${activeCover("$1","$2","$3")}`;
  const {rows} = await client.query<Learner>(`
    SELECT u.id AS student,${studentName("$1","u.id")} AS name,pd.usn,mark.status,mark.bus_excused
    FROM roster r JOIN membership m USING (institution_id,account_id,role)
    JOIN "user" u ON u.id=r.account_id
    LEFT JOIN person_detail pd ON pd.institution_id=r.institution_id AND pd.account_id=r.account_id
    LEFT JOIN LATERAL (SELECT CASE WHEN m.observed_late THEN CASE WHEN m.teacher_counts_late THEN 'late-manual' ELSE 'late' END ELSE m.status END AS status,
        m.observed_late AND NOT m.teacher_counts_late AND ${hasBusExcuse("m")} AS bus_excused
      FROM class_attendance_mark m WHERE m.institution_id=$1 AND m.session_id=$2 AND m.student_id=u.id ORDER BY m.revision DESC LIMIT 1) mark ON true
    WHERE r.institution_id=$1 AND r.offering_id=$4 AND r.role='student' AND (${faculty})
      AND ((r.ended_at IS NULL AND m.ended_at IS NULL) OR mark.status IS NOT NULL)
      AND (mark.status IS NOT NULL OR NOT EXISTS (SELECT 1 FROM class_attendance_revision WHERE institution_id=$1 AND session_id=$2))
      AND (mark.status IS NOT NULL OR EXISTS (SELECT 1 FROM class_session bs WHERE bs.institution_id=$1 AND bs.id=$2 AND ${batchVisible("bs","r.account_id")}))
    ORDER BY name,u.id ${lock ? "FOR SHARE OF r,m" : ""}`,[scope.institution,session,scope.account,offering]);
  return rows;
}

const unavailable = () => new WorkflowError("This class action is unavailable.");

export async function lockFaculty(client:PoolClient,institution:string,offering:string,faculty:string) {
  if (!(await client.query(`SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
    WHERE r.institution_id=$1 AND r.offering_id=$2 AND r.account_id=$3 AND r.role='faculty'
      AND r.ended_at IS NULL AND m.ended_at IS NULL FOR SHARE OF r,m`,[institution,offering,faculty])).rowCount) throw unavailable();
}

export async function timetableOptions(scope:Scope) {
  if (scope.role!=="admin") return {staff:[],rooms:[]};
  const args = [scope.institution,scope.account,scope.role];
  const [staff,rooms] = await Promise.all([
    db.query<{offering:string;faculty:string;label:string}>(`SELECT o.id AS offering,u.id AS faculty,
      c.name || ' · ' || sec.name || ' · ' || t.name || ' · ' || u.name AS label
      FROM offering o JOIN roster r ON (r.institution_id,r.offering_id)=(o.institution_id,o.id)
      JOIN membership fm ON (fm.institution_id,fm.account_id,fm.role)=(r.institution_id,r.account_id,r.role)
      JOIN "user" u ON u.id=r.account_id
      JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN section sec ON (sec.institution_id,sec.id)=(o.institution_id,o.section_id)
      JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
      WHERE o.institution_id=$1 AND ${membership("o")} AND r.role='faculty'
        AND r.ended_at IS NULL AND fm.ended_at IS NULL ORDER BY 3,1,2`,args),
    db.query<{id:string;label:string}>(`SELECT room.id,room.name || ' · ' || room.location AS label
      FROM campus_resource room WHERE room.institution_id=$1 AND room.kind='room' AND ${membership("room")} ORDER BY 2,1`,args),
  ]);
  return {staff:staff.rows,rooms:rooms.rows};
}

// Each occurrence is converted from institutional wall time independently.
// Reject skipped and repeated wall times so DST transitions cannot silently move a class.
const slots = `WITH local AS (
  SELECT $2::timestamp + n * interval '7 days' AS starts,$3::timestamp + n * interval '7 days' AS ends,i.timezone
  FROM institution i CROSS JOIN generate_series(0,$4::integer-1) n WHERE i.id=$1
), converted AS (
  SELECT *, starts AT TIME ZONE timezone AS a, ends AT TIME ZONE timezone AS b FROM local
)
SELECT CASE WHEN a<b AND starts::date=ends::date AND starts=a AT TIME ZONE timezone AND ends=b AT TIME ZONE timezone
 AND NOT EXISTS (SELECT 1 FROM (VALUES(a,starts),(b,ends)) v(instant,wall)
   CROSS JOIN (VALUES(interval '-1 day'),(interval '1 day')) d(delta)
   CROSS JOIN LATERAL (SELECT (v.wall+d.delta) - (((v.wall+d.delta) AT TIME ZONE timezone) AT TIME ZONE 'UTC') AS alternate,
     v.wall - (v.instant AT TIME ZONE 'UTC') AS chosen) offsets
   WHERE alternate<>chosen AND (v.instant + chosen - alternate) AT TIME ZONE timezone = v.wall)
 THEN tstzrange(a,b,'[)') END::text AS slot FROM converted ORDER BY starts`;

export async function scheduleSlots(client:PoolClient,institution:string,start:string,end:string,weeks:number) {
  const {rows} = await client.query<{slot:string|null}>(slots,[institution,start,end,weeks]);
  if (rows.some(row=>!row.slot)) throw new WorkflowError("Use a valid start and later end on the same institutional day. Repeated or skipped clock times are unavailable.");
  return rows.map(row=>row.slot!);
}

/** A college day with no classes: inside a published holiday (calendar_entry). `day` is a local date expression; $1 is the institution. */
export const holidayOn = (day:string) => `(SELECT e.title FROM calendar_entry e WHERE e.institution_id=$1 AND e.kind='holiday' AND e.withdrawn_at IS NULL
  AND ${day} BETWEEN e.starts_on AND e.ends_on ORDER BY e.starts_on,e.id LIMIT 1)`;

/** The occurrences of a weekly series that are on teaching days: on or before the offering's term end (when set), not on a holiday and, for a
 * class that moved semester, within that semester's own first and last day. */
export async function usableSlots(client:Pick<PoolClient,"query">,institution:string,offering:string,ranges:string[]) {
  const {rows} = await client.query<{slot:string}>(`SELECT x.r::text AS slot FROM unnest($3::tstzrange[]) WITH ORDINALITY AS x(r,n)
    JOIN institution i ON i.id=$1 JOIN offering o ON o.institution_id=$1 AND o.id=$2
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) ${semesterJoin("o")}
    WHERE coalesce((lower(x.r) AT TIME ZONE i.timezone)::date<=least(t.ends_on,w.last_day),true)
      AND coalesce((lower(x.r) AT TIME ZONE i.timezone)::date>=w.first_day,true)
      AND ${holidayOn("(lower(x.r) AT TIME ZONE i.timezone)::date")} IS NULL ORDER BY x.n`,[institution,offering,ranges]);
  return rows.map(row=>row.slot);
}

/** Weeks a new weekly series needs to reach the offering's term end from `start` (a local date); 16 while no term end is recorded. */
export async function seriesWeeks(client:Pick<PoolClient,"query">,institution:string,offering:string,start:string) {
  const {rows:[row]} = await client.query<{weeks:number}>(`SELECT CASE WHEN t.ends_on IS NULL THEN 16
      ELSE least(30,greatest(1,(t.ends_on-$3::date)/7+1)) END AS weeks
    FROM offering o JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) WHERE o.institution_id=$1 AND o.id=$2`,
  [institution,offering,start]);
  return row?.weeks ?? 16;
}

type DraftInput = {offering:string;faculty:string;room:string;start:string;end:string;weeks:number;batch?:string};
/** Inserts one draft weekly series. The caller holds the actor's membership lock and the schedule lock (lockSchedule). */
export async function insertDraftSeries(client:PoolClient,scope:Scope,input:DraftInput) {
  const institution = scope.institution;
  await lockFaculty(client,institution,input.offering,input.faculty);
  const ranges = await usableSlots(client,institution,input.offering,await scheduleSlots(client,institution,input.start,input.end,input.weeks));
  if (!ranges.length) throw new WorkflowError("Every one of these classes falls on a holiday or after the term ends. Check the term end date and the holidays.");
  if (input.batch && !(await client.query(`SELECT 1 FROM lab_batch b JOIN offering o ON (o.institution_id,o.section_id)=(b.institution_id,b.section_id)
    WHERE b.institution_id=$1 AND b.id=$2 AND o.id=$3`,[institution,input.batch,input.offering])).rowCount) {
    throw new WorkflowError("Choose a lab batch of this course’s section.");
  }
  const {rows} = await client.query<{id:string}>(`
    WITH series AS (SELECT gen_random_uuid() AS id)
    INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,created_by,batch_id,batch_number)
    SELECT o.institution_id,series.id,o.id,o.section_id,$3,room.id,slot,$5,lb.id,lb.number
    FROM offering o JOIN campus_resource room ON room.institution_id=o.institution_id
    LEFT JOIN lab_batch lb ON lb.institution_id=o.institution_id AND lb.section_id=o.section_id AND lb.id=$7
    CROSS JOIN series CROSS JOIN unnest($6::tstzrange[]) AS slots(slot)
    WHERE o.institution_id=$1 AND o.id=$2 AND room.id=$4 AND room.kind='room' AND ($7::uuid IS NULL OR lb.id IS NOT NULL)
    RETURNING id`,[institution,input.offering,input.faculty,input.room,scope.account,ranges,input.batch ?? null]);
  if (rows.length!==ranges.length) throw unavailable();
  for (const row of rows) await audit(client,scope,row.id,"class.drafted",0);
  return rows.map(row=>row.id);
}

/** Serializes schedule mutations in this institution, including series publication. */
export async function lockSchedule(client:PoolClient,institution:string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`class-schedule:${institution}`]);
}

/** Publishes every draft occurrence of a series. The caller holds the actor's membership lock and the schedule lock. */
export async function publishSeries(client:PoolClient,scope:Scope,session:Pick<Session,"series_id"|"offering_id"|"faculty_id"|"room_id">) {
  const institution = scope.institution;
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`booking:${institution}:${session.room_id}`]);
  await lockFaculty(client,institution,session.offering_id,session.faculty_id);
  // OP-001: confirmed use is a confirmed event booking or an approved room or lab booking.
  const booking = await client.query(`SELECT 1 FROM class_session s WHERE s.institution_id=$1 AND s.series_id=$2 AND s.state='draft'
    AND ${confirmedUse("s.room_id","s.slot")} LIMIT 1`,[institution,session.series_id]);
  if (booking.rowCount) throw new WorkflowError("A confirmed booking overlaps the proposed class time.");
  const {rows} = await client.query<{id:string}>(`UPDATE class_session SET state='published',published_at=now(),revision=revision+1
    WHERE institution_id=$1 AND series_id=$2 AND state='draft' RETURNING id`,[institution,session.series_id]);
  for (const row of rows) await audit(client,scope,row.id,"class.published",1);
  return rows.length;
}

/** Turns an overlap refused by the class_session exclusion constraints into a plain message; rethrows anything else. */
export function scheduleConflict(error:unknown):never {
  const conflict = error as {code?:string;constraint?:string};
  if (conflict.code==="23P01") {
    const subject = {class_room_overlap:"room",class_faculty_overlap:"faculty member",class_section_overlap:"section or lab batch"}[conflict.constraint ?? ""];
    throw new WorkflowError(subject ? `This ${subject} already has a class during part of the proposed time.` : "A published class conflicts with this time.");
  }
  throw error;
}

type LockedSession = Pick<Session,"id"|"series_id"|"offering_id"|"faculty_id"|"room_id"|"state"|"revision"> & {ended:boolean;future:boolean};

export async function changeClass(scope:Scope,raw:unknown) {
  const input = command.parse(raw);
  if (scope.role !== (input.operation==="attendance" ? "faculty" : "admin")) throw unavailable();
  try {
    return await transaction(async client=>{
      const institution = scope.institution;
      const actor = await client.query(`SELECT 1 FROM membership
        WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE`,
        [institution,scope.account,scope.role]);
      if (!actor.rowCount) throw unavailable();
      if (input.operation!=="attendance") await lockSchedule(client,institution);
      if (input.operation==="draft") return (await insertDraftSeries(client,scope,input))[0];

      const {rows:[session]} = await client.query<LockedSession>(`
        SELECT id,series_id,offering_id,faculty_id,room_id,state,revision,upper(slot)<=now() AS ended,lower(slot)>now() AS future
        FROM class_session WHERE institution_id=$1 AND id=$2 FOR UPDATE`,[institution,input.session]);
      // A substitute may only record attendance, only for this class, and only while the HOD's cover stands (locked here).
      const covering = !!session && scope.role==="faculty" && session.faculty_id!==scope.account && input.operation==="attendance" &&
        !!(await client.query(`SELECT 1 FROM class_substitution cs JOIN staff_leave cl ON (cl.institution_id,cl.id)=(cs.institution_id,cs.leave_id)
          WHERE cs.institution_id=$1 AND cs.session_id=$2 AND cs.substitute_id=$3 AND cs.ended_at IS NULL AND cl.state='approved'
          FOR SHARE OF cs,cl`,[institution,session.id,scope.account])).rowCount;
      if (!session || (scope.role==="faculty" && session.faculty_id!==scope.account && !covering)) throw unavailable();
      if (session.revision!==input.revision) throw new WorkflowError("This class changed. Refresh before saving.");

      if (input.operation==="attendance") {
        // Teachers mark attendance from the moment the class starts (9 Dec: most take the roll at the start of class).
        if (session.future || (session.state!=="published" && session.state!=="conducted")) throw unavailable();
        if (!covering) await lockFaculty(client,institution,session.offering_id,scope.account);
        // While a cover stands, the substitute records this class, not the absent teacher.
        if (!covering && (await client.query(`SELECT 1 FROM class_substitution cs JOIN staff_leave cl ON (cl.institution_id,cl.id)=(cs.institution_id,cs.leave_id)
          WHERE cs.institution_id=$1 AND cs.session_id=$2 AND cs.ended_at IS NULL AND cl.state='approved' FOR SHARE OF cs,cl`,[institution,session.id])).rowCount) {
          throw new WorkflowError("Another teacher is covering this class, so they record its attendance.");
        }
        const learners = await roll(client,scope,session.id,session.offering_id,true);
        const marks = new Map(input.marks.map(mark=>[mark.student,mark.status]));
        if (input.marks.length!==learners.length || marks.size!==learners.length || learners.some(learner=>!marks.has(learner.student))) {
          throw new WorkflowError("Mark every learner once. Refresh if the roster changed.");
        }
        if (session.state==="conducted" && !input.reason) throw new WorkflowError("Enter a correction reason.");
        const {rows:[saved]} = await client.query<{revision:number}>(`
          INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id,reason)
          SELECT $1,$2,coalesce(max(revision),0)+1,$3,$4 FROM class_attendance_revision
          WHERE institution_id=$1 AND session_id=$2 RETURNING revision`,
          [institution,session.id,scope.account,input.reason || null]);
        await client.query(`INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status,observed_late,teacher_counts_late)
          SELECT $1,$2,$3,m.student,CASE WHEN m.status IN ('late','late-manual') THEN 'present' ELSE m.status END,
            m.status IN ('late','late-manual'),m.status='late-manual' FROM jsonb_to_recordset($4::jsonb) AS m(student text,status text)`,
          [institution,session.id,saved.revision,JSON.stringify(input.marks)]);
        await client.query("UPDATE class_session SET state='conducted',revision=revision+1 WHERE institution_id=$1 AND id=$2",[institution,session.id]);
        await applyBusDelayExcuses(client, scope, { session: session.id });
        await audit(client,scope,session.id,saved.revision===1 ? "attendance.recorded" : "attendance.corrected",saved.revision);
        return session.id;
      }

      if (input.operation==="move") {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`booking:${institution}:${session.room_id}`]);
      }
      if (input.operation==="publish") {
        if (session.state!=="draft") throw unavailable();
        await publishSeries(client,scope,session);
        return session.id;
      }

      if (session.state!=="published" || !session.future) throw unavailable();
      if (input.operation==="move-room") {
        await lockFaculty(client,institution,session.offering_id,session.faculty_id);
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`booking:${institution}:${input.room}`]);
        const {rows:[room]}=await client.query<RoomAlternative>(roomAlternativesQuery,[institution,scope.account,scope.role,session.id,input.room]);
        if(!room)throw new WorkflowError("That room is no longer an approved, available alternative with sufficient recorded capacity. Refresh to review again.");
        const saved=await client.query(`INSERT INTO class_room_change (institution_id,session_id,revision,from_room_id,to_room_id,
          from_room_name,to_room_name,reason,actor_id)
          SELECT $1,$2,$3,old.id,new.id,old.name,new.name,$6,$7 FROM campus_resource old JOIN campus_resource new ON old.institution_id=new.institution_id
          WHERE old.institution_id=$1 AND old.id=$4 AND new.id=$5`,[institution,session.id,session.revision+1,session.room_id,input.room,input.reason,scope.account]);
        if(saved.rowCount!==1)throw unavailable();
        const updated=await client.query(`UPDATE class_session SET room_id=$3,change_reason=$4,revision=revision+1
          WHERE institution_id=$1 AND id=$2 AND lower(slot)>clock_timestamp()`,[institution,session.id,input.room,input.reason]);
        if(updated.rowCount!==1)throw unavailable();
        await audit(client,scope,session.id,"class.room_changed",session.revision+1);
        return session.id;
      }

      if (input.operation==="move") {
        await lockFaculty(client,institution,session.offering_id,session.faculty_id);
        if (input.proposal) {
          // FC-004 service path onto the single queue (class_change_request); the office page decides through decideClassChange.
          const approved = await client.query(`UPDATE class_change_request p SET state='approved',decided_at=clock_timestamp(),decided_by=$3,decision_reason=$6
            WHERE p.institution_id=$1 AND p.id=$2 AND p.session_id=$4 AND p.session_revision=$5 AND p.requested_by=$7 AND p.room_id IS NULL
              AND p.state='pending' AND p.starts_local=$8::timestamp AND p.ends_local=$9::timestamp
              AND EXISTS (SELECT 1 FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
                JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
                WHERE o.institution_id=$1 AND o.id=$10) RETURNING p.id`,
            [institution,input.proposal,scope.account,session.id,session.revision,input.reason,session.faculty_id,input.start,input.end,session.offering_id]);
          if (!approved.rowCount) throw new WorkflowError("This proposal changed or is unavailable. Refresh before approving.");
          await audit(client,scope,input.proposal,"class.change_approved",session.revision+1);
        }
        const [slot] = await scheduleSlots(client,institution,input.start,input.end,1);
        // The rule of a new class: on a holiday or after the term end it would be on the timetable and, to the student's home and the calendar, not held.
        if (!(await usableSlots(client,institution,session.offering_id,[slot])).length) throw new WorkflowError("That day is a holiday or after the term ends. Choose another day.");
        const booking = await client.query(`SELECT 1 FROM class_session s WHERE s.institution_id=$1 AND s.id=$4
          AND ${confirmedUse("$2::uuid","$3::tstzrange")}`,[institution,session.room_id,slot,session.id]);
        if (booking.rowCount) throw new WorkflowError("A confirmed booking overlaps the proposed class time.");
        const moved = await client.query(`UPDATE class_session SET slot=$3,change_reason=$4,revision=revision+1
          WHERE institution_id=$1 AND id=$2 AND lower($3::tstzrange)>now()`,[institution,session.id,slot,input.reason]);
        if (!moved.rowCount) throw new WorkflowError("Choose a future class time.");
      } else {
        await client.query("UPDATE class_session SET state='cancelled',change_reason=$3,revision=revision+1 WHERE institution_id=$1 AND id=$2",
          [institution,session.id,input.reason]);
      }
      await audit(client,scope,session.id,input.operation==="move" ? "class.moved" : "class.cancelled",session.revision+1);
      return session.id;
    });
  } catch (error) {
    scheduleConflict(error);
  }
}
