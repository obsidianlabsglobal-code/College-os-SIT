import type { PoolClient } from "pg";
import { z } from "zod";
import { db } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// Who opened whose private record. One row per opening: the same person opening the same thing again within ten minutes (a refresh, the
// next step of the same work) counts once. One statement for a page, however many people it shows. What a teacher sees of a whole class at
// a glance is not an opening. It is written together with the read and waited for, so nobody sees a record without the line about it.
//
// Not here on purpose: an anti-ragging report, because a line naming its reporter would reveal them (its own reveal step is in the audit
// log), and a support case is not shown to the student it is about, exactly as the case itself is not. A teacher's appraisal is written here for the
// teacher, who reads it on /appraisal; the office has no part in it, so it is left out of the office's log and never counted for its alert.

export const KEEP_DAYS = 365;
const AGAIN = "10 minutes";
export type Opened = "details" | "list" | "marks" | "attendance" | "fees" | "case" | "support" | "mentoring" | "file" | "application" | "appraisal";
/** What was opened, in the student's words. */
export const openedWords: Record<Opened, string> = { details: "Your name, USN, phone and email", list: "The student list with your USN and email", marks: "Your marks", attendance: "Your attendance and the reasons you gave",
  fees: "Your fees", case: "A case or letter of yours", support: "A support case", mentoring: "Your mentoring notes", file: "A file you added", application: "An application of yours", appraisal: "Your yearly appraisal" };

/** The same for the office's log: "Personal details of Asha Sen". */
export const officeWords: Record<Opened, string> = { details: "Personal details", list: "The downloaded student list with the USN and email", marks: "Marks", attendance: "Attendance and reasons given", fees: "Fees", case: "A case or letter",
  support: "A support case", mentoring: "Mentoring notes", file: "An added file", application: "An application", appraisal: "A yearly appraisal" };
export type Opened = "details" | "list" | "marks" | "attendance" | "fees" | "case" | "support" | "mentoring" | "file" | "application" | "record";
  fees: "Your fees", case: "A case or letter of yours", support: "A support case", mentoring: "Your mentoring notes", file: "A file you added", application: "An application of yours", record: "Your one-page record" };
  support: "A support case", mentoring: "Mentoring notes", file: "An added file", application: "An application", record: "One-page record" };

/** SQL: this person is one the reader answers for: their mentee, a student of a class they teach or are class mentor of, or for a head a student of their
 * department. Opening those one by one is the work itself, so the watch below does not count them. The line in the log is written all the same. */
const answersFor = (institution: string, reader: string, role: string, subject: string) => `(${role}='faculty' AND (
      EXISTS (SELECT 1 FROM mentor_assignment ma WHERE ma.institution_id=${institution} AND ma.mentor_id=${reader} AND ma.student_id=${subject} AND ma.ended_at IS NULL)
      OR EXISTS (SELECT 1 FROM roster sr JOIN offering so ON (so.institution_id,so.id)=(sr.institution_id,sr.offering_id) WHERE sr.institution_id=${institution} AND sr.account_id=${subject} AND sr.role='student' AND sr.ended_at IS NULL
        AND (EXISTS (SELECT 1 FROM roster tr WHERE (tr.institution_id,tr.offering_id)=(sr.institution_id,sr.offering_id) AND tr.account_id=${reader} AND tr.role='faculty' AND tr.ended_at IS NULL)
          OR EXISTS (SELECT 1 FROM section_mentor sm WHERE (sm.institution_id,sm.section_id)=(so.institution_id,so.section_id) AND sm.account_id=${reader} AND sm.ended_at IS NULL))))
    OR ${role}='hod' AND EXISTS (SELECT 1 FROM membership h JOIN course hc ON (hc.institution_id,hc.department_id)=(h.institution_id,h.department_id) JOIN offering ho ON (ho.institution_id,ho.course_id)=(hc.institution_id,hc.id)
      JOIN roster hr ON (hr.institution_id,hr.offering_id)=(ho.institution_id,ho.id) WHERE h.institution_id=${institution} AND h.account_id=${reader} AND h.role='hod' AND h.ended_at IS NULL AND hr.account_id=${subject} AND hr.role='student' AND hr.ended_at IS NULL))`;

export type Reader = { institution: string; account: string; role: Scope["role"] | "guardian" };
/** Notes that `reader` opened this about these people. Their own records are left out. */
export async function recordOpened(reader: Reader, what: Opened, subjects: readonly (string | null | undefined)[], on: Pick<PoolClient, "query"> = db) {
  const others = [...new Set(subjects.filter((s): s is string => !!s && s !== reader.account))];
  if (!others.length) return;
  const [hour, day] = usual[reader.role] ?? usual.other;
  const { rows: [many] } = await on.query<{ id: string; hour: number; day: number }>(`WITH added AS (INSERT INTO record_access (institution_id,subject_id,reader_id,reader_role,what,alone)
      SELECT $1,s.id,$2,$3,$4,$6 FROM unnest($5::text[]) AS s(id) WHERE NOT EXISTS (SELECT 1 FROM record_access a WHERE a.institution_id=$1 AND a.subject_id=s.id AND a.reader_id=$2
        AND a.reader_role=$3 AND a.what=$4 AND a.opened_at>clock_timestamp()-interval '${AGAIN}') RETURNING subject_id,alone),
    seen AS (SELECT count(DISTINCT x.subject_id) FILTER (WHERE x.at>clock_timestamp()-interval '1 hour')::int AS hour,count(DISTINCT x.subject_id)::int AS day FROM (
      SELECT a.subject_id,a.opened_at AS at FROM record_access a WHERE a.institution_id=$1 AND a.reader_id=$2 AND a.alone AND a.opened_at>clock_timestamp()-interval '24 hours'
      UNION ALL SELECT subject_id,clock_timestamp() FROM added WHERE alone) x WHERE EXISTS (SELECT 1 FROM added WHERE alone AND NOT ${answersFor("$1", "$2", "$3", "added.subject_id")})
        AND NOT ${answersFor("$1", "$2", "$3", "x.subject_id")}),
    -- The busiest day anybody in this role had in the last 30 days, looked up only when the count is already high. A day that was itself unusual is no measure.
    room AS (SELECT s.hour,s.day,CASE WHEN s.hour>$7 OR s.day>$8 THEN least(4,greatest(1,2.0/$8*coalesce((SELECT max(b.n) FROM (SELECT count(DISTINCT a.subject_id) AS n FROM record_access a
      JOIN institution i ON i.id=a.institution_id WHERE a.institution_id=$1 AND a.reader_role=$3 AND a.alone AND a.opened_at BETWEEN clock_timestamp()-interval '30 days' AND clock_timestamp()-interval '24 hours'
        AND NOT EXISTS (SELECT 1 FROM record_watch w WHERE w.institution_id=a.institution_id AND w.reader_id=a.reader_id AND w.day=(a.opened_at AT TIME ZONE i.timezone)::date)
        AND NOT ${answersFor("a.institution_id", "a.reader_id", "a.reader_role", "a.subject_id")}
      GROUP BY a.reader_id,(a.opened_at AT TIME ZONE i.timezone)::date) b),0))) END AS times FROM seen s)
    INSERT INTO record_watch (institution_id,reader_id,reader_role,day,hour_people,day_people)
      SELECT $1,$2,$3,(clock_timestamp() AT TIME ZONE i.timezone)::date,r.hour,r.day FROM room r JOIN institution i ON i.id=$1 WHERE r.hour>$7*r.times OR r.day>$8*r.times
    ON CONFLICT DO NOTHING RETURNING id,hour_people AS hour,day_people AS day`, [reader.institution, reader.account, reader.role, what, others, others.length === 1 && what !== "appraisal", hour, day]);
  if (many) await tellOffice(reader, many, hour, on);
}

// ---- Far more records than usual ----

/** How many different people somebody of a role may open one by one, in an hour and in a day, before the office is told. The office's own work
 * is looking people up. A role whose busiest day in the last month was higher gets room for twice that day, never more than four times these.
 * A page or a file that lists many people at once is not counted: it is one press, and it is in the log. Nor are the reader's own mentees and
 * students, or for a head the students of the department (answersFor). */
export const usual: Partial<Record<Reader["role"], readonly [hour: number, day: number]>> & { other: readonly [number, number] } = { admin: [80, 200], other: [40, 80] };

/** One line for the college's office, with no student in it. What somebody of the office opened is told to their colleagues and the principal. */
async function tellOffice(reader: Reader, many: { id: string; hour: number; day: number }, hour: number, on: Pick<PoolClient, "query">) {
  await on.query(`WITH told AS (INSERT INTO audit_event (institution_id,actor_id,entity_id,action) VALUES ($1,$2,$3,'privacy.many_records_opened') RETURNING id)
    INSERT INTO notification (institution_id,recipient_id,event_id,kind,entity_id,title)
    SELECT DISTINCT ON (m.account_id) $1::uuid,m.account_id,told.id,'record_watch',$3::uuid,left((SELECT u.name FROM "user" u WHERE u.id=$2)||$4,300) FROM told JOIN membership m ON m.institution_id=$1
      AND m.ended_at IS NULL AND (m.role='admin' OR m.role='principal' AND $5) WHERE m.account_id<>$2 ON CONFLICT DO NOTHING`,
  [reader.institution, reader.account, many.id, many.hour > hour ? ` opened the private records of ${many.hour} different people within an hour. See what was opened.`
    : ` opened the private records of ${many.day} different people in a day. See what was opened.`, reader.role === "admin"]);
}

export type Watch = { id: string; reader: string; role: Reader["role"]; hour_people: number; day_people: number; noticed_at: Date; opened: { subject: string; what: Opened; opened_at: Date }[] };
/** What was opened in the 24 hours before the alert and since, on that day: for the office and the principal, never the person it is about. */
export async function recordWatch(scope: Scope, id: string): Promise<Watch | null> {
  if (!["admin", "principal"].includes(scope.role) || !z.uuid().safeParse(id).success) return null;
  const { rows: [watch] } = await db.query<Omit<Watch, "opened"> & { reader_id: string }>(`SELECT w.id,w.reader_id,u.name AS reader,w.reader_role AS role,w.hour_people,w.day_people,w.noticed_at FROM record_watch w JOIN "user" u ON u.id=w.reader_id
    WHERE w.institution_id=$1 AND w.id=$2 AND w.reader_id<>$3 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$3 AND m.role=$4 AND m.ended_at IS NULL)`,
  [scope.institution, id, scope.account, scope.role]);
  if (!watch) return null;
  const { rows: opened } = await db.query<Watch["opened"][number]>(`SELECT ${studentName("$1", "a.subject_id", "s.name")} AS subject,a.what,a.opened_at FROM record_access a JOIN "user" s ON s.id=a.subject_id
    WHERE a.institution_id=$1 AND a.reader_id=$2 AND a.alone AND a.opened_at BETWEEN $3::timestamptz-interval '24 hours' AND $3::timestamptz+interval '24 hours' ORDER BY a.opened_at DESC,a.id DESC LIMIT 1000`,
  [scope.institution, watch.reader_id, watch.noticed_at]);
  const { id: watchId, reader, role, hour_people, day_people, noticed_at } = watch;
  return { id: watchId, reader, role, hour_people, day_people, noticed_at, opened };
}

export type OpenedLine = { id: string; reader: string; role: Reader["role"]; what: Opened; opened_at: Date };
/** The person's own: who opened their records here, newest first. A support case about them stays with staff. */
export async function whoOpenedMine(scope: Scope): Promise<OpenedLine[]> {
  return (await db.query<OpenedLine>(`SELECT a.id::text,u.name AS reader,a.reader_role AS role,a.what,a.opened_at FROM record_access a JOIN "user" u ON u.id=a.reader_id
    WHERE a.institution_id=$1 AND a.subject_id=$2 AND a.what<>'support'
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY a.opened_at DESC,a.id DESC LIMIT 50`, [scope.institution, scope.account, scope.role])).rows;
}

const day = z.string().optional().transform(v => v && z.iso.date().safeParse(v).success ? v : null);
const filterInput = z.object({ name: z.string().trim().max(120).catch("").default(""), from: day, to: day, page: z.coerce.number().int().min(1).max(1000).catch(1).default(1) });
export type AccessFilter = z.output<typeof filterInput>;
export const accessFilter = (raw: unknown): AccessFilter => filterInput.parse(raw);
export type AccessRow = OpenedLine & { subject: string; subject_id: string };
/** The office: every opening at this college, by reader or student name and date. */
export async function accessLog(scope: Scope, filter: AccessFilter): Promise<{ rows: AccessRow[]; more: boolean } | null> {
  if (scope.role !== "admin") return null;
  const named = (account: string, user: string) => `strpos(lower(coalesce((SELECT rn.name FROM record_name rn WHERE rn.institution_id=$1 AND rn.account_id=${account}),${user}.name)),lower($3))>0`;
  const { rows } = await db.query<AccessRow>(`SELECT a.id::text,r.name AS reader,a.reader_role AS role,a.what,a.opened_at,a.subject_id,${studentName("$1", "a.subject_id", "s.name")} AS subject
    FROM record_access a JOIN "user" r ON r.id=a.reader_id JOIN "user" s ON s.id=a.subject_id JOIN institution i ON i.id=a.institution_id
    WHERE a.institution_id=$1 AND a.what<>'appraisal' AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
      AND ($3='' OR ${named("a.reader_id", "r")} OR ${named("a.subject_id", "s")})
      AND ($4::date IS NULL OR a.opened_at>=$4::date::timestamp AT TIME ZONE i.timezone) AND ($5::date IS NULL OR a.opened_at<($5::date+1)::timestamp AT TIME ZONE i.timezone)
    ORDER BY a.opened_at DESC,a.id DESC LIMIT 51 OFFSET $6`, [scope.institution, scope.account, filter.name, filter.from, filter.to, (filter.page - 1) * 50]);
  return { rows: rows.slice(0, 50), more: rows.length > 50 };
}
