import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { holidayOn, notReplaced } from "./academic-day";
import { audit, WorkflowError } from "./assignments";
import { draftNotice } from "./connected";
import { db, joinTransaction, transaction } from "./db";
import type { Scope } from "./scope";
import { semesterPhase, subjectClosed } from "./semester-dates";
import { notSuspendedSql } from "./suspension-sql";
import { onlyFor, stale } from "./workflow-error";

// The way in for other software of a college: app/api/college/[college]/[what], described for people on /help/software. A key belongs to one
// college, is made and taken back by the office, and is off until then. It reads the class timetable, the notices for everyone and counts per class,
// and, only when the office allows it, leaves a notice as a draft that a person must still post. Never a name, a mark, one student's
// attendance or anything else about a person. The key is the only proof: 32 random bytes, kept as a fingerprint, shown once.

export const outsideLimits = { callsPerHour: 120, keys: 5, days: 7, notices: 50, /** A class with fewer students shows no counts: they could be read as one person's. */ fewest: 5 } as const;
const keyPattern = /^cos_[A-Za-z0-9_-]{43}$/;
const fingerprint = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");
/** The key works while the person who made it is still in the college office. */
const stillOffice = (k: string) => `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=${k}.institution_id AND m.account_id=${k}.created_by AND m.role='admin' AND m.ended_at IS NULL) AND ${notSuspendedSql(`${k}.institution_id`, `${k}.created_by`)}`;

export type OutsideKey = { id: string; name: string; may_draft: boolean; made_by: string; created_at: Date; last_used_at: Date | null; ended_at: Date | null; works: boolean };
/** The office's list, live keys first. The key itself is in none of it. */
export async function outsideKeys(scope: Scope): Promise<OutsideKey[]> {
  if (scope.role !== "admin") return [];
  return (await db.query<OutsideKey>(`SELECT k.id,k.name,k.may_draft,u.name AS made_by,k.created_at,k.last_used_at,k.ended_at,k.ended_at IS NULL AND ${stillOffice("k")} AS works FROM outside_key k JOIN "user" u ON u.id=k.created_by
    WHERE k.institution_id=$1 AND EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role='admin' AND a.ended_at IS NULL) ORDER BY k.ended_at DESC NULLS FIRST,k.created_at DESC LIMIT 30`, [scope.institution, scope.account])).rows;
}

const input = z.object({ name: z.string().trim().min(2, "Say which software it is for.").max(80, "Use at most 80 letters."), draft: z.boolean() });
const office = "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE";
/** Makes a key and returns it. Nobody can read it again. */
export function makeOutsideKey(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`outside-key:${scope.institution}`]);
    if (!(await client.query(office, [scope.institution, scope.account])).rowCount) throw stale();
    if ((await client.query("SELECT 1 FROM outside_key WHERE institution_id=$1 AND ended_at IS NULL", [scope.institution])).rowCount! >= outsideLimits.keys) throw new WorkflowError(`There are already ${outsideLimits.keys} keys. Take one back first.`);
    const key = `cos_${randomBytes(32).toString("base64url")}`;
    const { rows: [row] } = await client.query<{ id: string }>("INSERT INTO outside_key (institution_id,name,key_hash,may_draft,created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id", [scope.institution, x.name, fingerprint(key), x.draft, scope.account]);
    await audit(client, scope, row.id, "outside_key.made");
    return key;
  });
}
/** Takes a key back: it stops at once and never works again. */
export function endOutsideKey(scope: Scope, id: unknown) {
  if (scope.role !== "admin") throw onlyFor("admin");
  return transaction(async client => {
    if (!(await client.query(office, [scope.institution, scope.account])).rowCount) throw stale();
    const { rows: [row] } = await client.query<{ id: string }>("UPDATE outside_key SET ended_at=clock_timestamp(),ended_by=$3 WHERE institution_id=$1 AND id=$2 AND ended_at IS NULL RETURNING id", [scope.institution, z.uuid().parse(id), scope.account]);
    if (!row) throw new WorkflowError("This key was already taken back.");
    await audit(client, scope, row.id, "outside_key.taken_back");
  });
}

export type Reply = { status: 200 | 201 | 400 | 401 | 403 | 404 | 429; body: Record<string, unknown> };
const no = (status: Reply["status"], error: string): Reply => ({ status, body: { error } });
type Holder = { id: string; institution_id: string; created_by: string; may_draft: boolean; calls: number; first_today: boolean };

/** One statement finds the key, checks that it still works, and counts the call. */
async function holder(key: string | null) {
  if (!key || !keyPattern.test(key)) return null;
  const { rows: [found] } = await db.query<Holder>(`WITH before AS (SELECT o.id,o.last_used_at FROM outside_key o WHERE o.key_hash=$1)
    UPDATE outside_key k SET hour_calls=least(CASE WHEN k.hour_start>clock_timestamp()-interval '1 hour' THEN k.hour_calls+1 ELSE 1 END,100000),
      hour_start=CASE WHEN k.hour_start>clock_timestamp()-interval '1 hour' THEN k.hour_start ELSE clock_timestamp() END,last_used_at=clock_timestamp()
    FROM before,institution i WHERE k.key_hash=$1 AND before.id=k.id AND i.id=k.institution_id AND k.ended_at IS NULL AND ${stillOffice("k")}
    RETURNING k.id,k.institution_id,k.created_by,k.may_draft,k.hour_calls AS calls,(before.last_used_at IS NULL OR (before.last_used_at AT TIME ZONE i.timezone)::date<(clock_timestamp() AT TIME ZONE i.timezone)::date) AS first_today`, [fingerprint(key)]);
  return found ?? null;
}

/** Answers one call. `key` is what came after "Bearer"; `college` and `what` are from the address. */
export async function outsideCall(key: string | null, college: string, what: string, method: "GET" | "POST", ask: { query?: URLSearchParams; body?: unknown; sendKey?: string } = {}): Promise<Reply> {
  const k = await holder(key);
  if (!k) return no(401, "This key does not work. Ask the college office for one.");
  if (k.institution_id !== college.toLowerCase()) return no(403, "This key is for another college.");
  if (k.calls > outsideLimits.callsPerHour) return no(429, `At most ${outsideLimits.callsPerHour} calls an hour. Try again later.`);
  const by: Scope = { institution: k.institution_id, account: k.created_by, role: "admin" };
  // The record of changes has the first use of each day, and every draft.
  if (k.first_today) await transaction(client => audit(client, by, k.id, "outside_key.used_today"));
  if (method === "POST") return what === "notices" ? draft(k, by, ask.body, ask.sendKey) : no(404, "Only notices can be sent.");
  if (what === "timetable") return timetable(k.institution_id, ask.query ?? new URLSearchParams());
  if (what === "notices") return notices(k.institution_id);
  if (what === "attendance") return attendance(k.institution_id);
  return no(404, "There is timetable, notices and attendance.");
}

const range = z.object({ from: z.iso.date().optional(), days: z.coerce.number().int().min(1).max(outsideLimits.days).default(1), class: z.string().trim().min(1).max(120).optional() });
async function timetable(institution: string, query: URLSearchParams): Promise<Reply> {
  const asked = range.safeParse(Object.fromEntries(query));
  if (!asked.success) return no(400, `Use from=2027-01-04, days=1 to ${outsideLimits.days}, and class=the name of a class.`);
  const { from, days, class: named } = asked.data;
  const { rows } = await db.query(`SELECT sec.name AS class,c.name AS subject,s.batch_number AS batch,room.name AS room,lower(s.slot) AS starts,upper(s.slot) AS ends,(s.state='cancelled' OR ${holidayOn("(lower(s.slot) AT TIME ZONE i.timezone)::date")} IS NOT NULL) AS cancelled
    FROM institution i JOIN class_session s ON s.institution_id=i.id JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id) JOIN campus_resource room ON (room.institution_id,room.id)=(s.institution_id,s.room_id)
      CROSS JOIN LATERAL (SELECT coalesce($2::date,(now() AT TIME ZONE i.timezone)::date) AS day) f
    WHERE i.id=$1 AND s.state<>'draft' AND ${notReplaced("s")} AND s.slot && tstzrange(f.day::timestamp AT TIME ZONE i.timezone,(f.day+$3::int)::timestamp AT TIME ZONE i.timezone,'[)') AND ($4::text IS NULL OR lower(sec.name)=lower($4))
    ORDER BY lower(s.slot),sec.name,c.name,s.id LIMIT 3000`, [institution, from ?? null, days, named ?? null]);
  return { status: 200, body: { classes: rows } };
}

/** What every member of the college reads: never a notice to one class, one department or one building. */
async function notices(institution: string): Promise<Reply> {
  const { rows } = await db.query(`SELECT n.id,n.title,n.body AS text,n.published_at AS posted,to_char(n.expires_on,'YYYY-MM-DD') AS last_day FROM notice n JOIN institution i ON i.id=n.institution_id
    WHERE n.institution_id=$1 AND n.published_at IS NOT NULL AND n.withdrawn_at IS NULL AND num_nonnulls(n.department_id,n.offering_id,n.section_id,n.building)=0
      AND (n.expires_on IS NULL OR n.expires_on>=(clock_timestamp() AT TIME ZONE i.timezone)::date) ORDER BY n.published_at DESC,n.id LIMIT ${outsideLimits.notices}`, [institution]);
  return { status: 200, body: { notices: rows } };
}

/** For each class and subject of this semester: how many classes were marked, and how many times students were present or absent, all together. */
async function attendance(institution: string): Promise<Reply> {
  const { rows } = await db.query<{ class: string; subject: string; students: number; classes_held: number; present: number; absent: number }>(`SELECT sec.name AS class,c.name AS subject,r.students,coalesce(t.held,0)::int AS classes_held,coalesce(t.present,0)::int AS present,coalesce(t.absent,0)::int AS absent
    FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section sec ON (sec.institution_id,sec.id)=(o.institution_id,o.section_id)
      CROSS JOIN LATERAL (SELECT count(*)::int AS students FROM roster x WHERE (x.institution_id,x.offering_id)=(o.institution_id,o.id) AND x.role='student' AND x.ended_at IS NULL) r
      CROSS JOIN LATERAL (SELECT count(DISTINCT s.id) AS held,count(*) FILTER (WHERE m.status='present') AS present,count(*) FILTER (WHERE m.status='absent') AS absent FROM class_session s
        JOIN class_attendance_mark m ON (m.institution_id,m.session_id)=(s.institution_id,s.id) AND m.revision=(SELECT max(v.revision) FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id))
        WHERE (s.institution_id,s.offering_id)=(o.institution_id,o.id) AND s.state='conducted') t
    WHERE o.institution_id=$1 AND NOT ${subjectClosed("o")} AND ${semesterPhase("o")}='current' ORDER BY sec.name,c.name,o.id LIMIT 1000`, [institution]);
  return { status: 200, body: { classes: rows.map(({ class: name, subject, students, ...counts }) => students < outsideLimits.fewest ? { class: name, subject, too_few_students: true } : { class: name, subject, students, ...counts }) } };
}

const notice = z.object({ title: z.string().trim().min(1).max(160), text: z.string().trim().min(1).max(8000) }).strict();
/** A draft to the whole college, under Notices of the person who made the key. Nobody else sees it until that person posts it. */
async function draft(k: Holder, by: Scope, raw: unknown, sendKey?: string): Promise<Reply> {
  if (!k.may_draft) return no(403, "This key may only read. The office can make one that may leave a draft.");
  const x = notice.safeParse(raw);
  if (!x.success) return no(400, "Send a title of at most 160 letters and a text of at most 8,000, and nothing else.");
  try {
    // One step with the draft: the same send again finds the draft and its line, and writes neither a second time.
    const id = await transaction(async client => {
      const draft = await joinTransaction(client, () => draftNotice(by, x.data.title, x.data.text, undefined, {}, { key: z.uuid().safeParse(sendKey).data }));
      if (!(await client.query("SELECT 1 FROM audit_event WHERE institution_id=$1 AND entity_id=$2 AND action='outside_key.notice_drafted'", [by.institution, draft])).rowCount) await audit(client, by, draft, "outside_key.notice_drafted");
      return draft;
    });
    return { status: 201, body: { id, state: "draft" } };
  } catch (error) { if (error instanceof WorkflowError) return no(400, error.message); throw error; }
}
