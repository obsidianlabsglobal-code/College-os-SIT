import { createHash, randomBytes } from "node:crypto";
import { activeCover, holidayOn, notReplaced } from "./academic-day";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { seeExaminations } from "./exam-room";
import { exams } from "./exams";
import { icsFile, icsMoment, icsText } from "./ics";
import { batchVisible } from "./lab-batches";
import type { Scope } from "./scope";
import { notSuspendedSql } from "./suspension-sql";

// A private calendar address (/calendar/feed/<token>.ics) for the calendar app on a phone. The address is the only key: a phone's calendar cannot
// sign in. So the token is 32 random bytes, only its fingerprint is stored, the address is shown once, one person has one at a time, and it
// holds only what is this person's own: subject and room, times, holidays. Never a name of a teacher, student or class mate, a mark or attendance.
// Access is looked at on every read, so the address stops when the person's access ends or is suspended.

export const feedLimits = { readsPerHour: 60, daysBack: 14, daysAhead: 120, classes: 1000 } as const;
const roles = ["student", "faculty"];
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const fingerprint = (token: string) => createHash("sha256").update(token, "utf8").digest("hex");
const member = `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL) AND ${notSuspendedSql("$1", "$2")}`;
const unavailable = () => new WorkflowError("A calendar address is unavailable in this workspace.");

/** The person's live address, without the address itself: it was shown once and is not kept. */
export async function calendarFeed(scope: Scope) {
  if (!roles.includes(scope.role)) return null;
  return (await db.query<{ created_at: Date; last_read_at: Date | null }>(`SELECT created_at,last_read_at FROM calendar_feed
    WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND cancelled_at IS NULL`, [scope.institution, scope.account, scope.role])).rows[0] ?? null;
}

const cancelLive = "UPDATE calendar_feed SET cancelled_at=clock_timestamp() WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND cancelled_at IS NULL";
/** Makes a new address and stops the old one. Returns the token, which nobody can read again. */
export function createCalendarFeed(scope: Scope) {
  return transaction(async client => {
    if (!roles.includes(scope.role)) throw unavailable();
    const args = [scope.institution, scope.account, scope.role];
    // Two presses at once wait for each other, so one address is live at the end and never two.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`calendar-feed:${args.join(":")}`]);
    await client.query(cancelLive, args);
    const token = randomBytes(32).toString("base64url");
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO calendar_feed (institution_id,account_id,role,token_hash) SELECT $1,$2,$3,$4 WHERE ${member} RETURNING id`,
      [...args, fingerprint(token)]);
    if (!row) throw unavailable();
    await audit(client, scope, row.id, "calendar_feed.created");
    return token;
  });
}

export function cancelCalendarFeed(scope: Scope) {
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ id: string }>(`${cancelLive} RETURNING id`, [scope.institution, scope.account, scope.role]);
    if (!row) throw new WorkflowError("This calendar address was already stopped.");
    await audit(client, scope, row.id, "calendar_feed.cancelled");
  });
}

type Event = { uid: string; revision?: number; title: string; room?: string | null; cancelled?: boolean } & ({ start: Date; finish: Date } | { from: string; until: string });

/** What a calendar app gets for this address. "gone": wrong, stopped, or its person has no access any more. */
export async function readCalendarFeed(raw: string, now = new Date()): Promise<{ state: "gone" } | { state: "busy" } | { state: "ok"; body: string }> {
  const token = raw.replace(/\.ics$/, "");
  if (!tokenPattern.test(token)) return { state: "gone" };
  // One statement finds the address, checks its person's access and counts the read.
  const { rows: [feed] } = await db.query<{ institution_id: string; account_id: string; role: Scope["role"]; reads: number }>(`UPDATE calendar_feed f SET
      hour_reads=least(CASE WHEN f.hour_start>clock_timestamp()-interval '1 hour' THEN f.hour_reads+1 ELSE 1 END,100000),
      hour_start=CASE WHEN f.hour_start>clock_timestamp()-interval '1 hour' THEN f.hour_start ELSE clock_timestamp() END,last_read_at=clock_timestamp()
    WHERE f.token_hash=$1 AND f.cancelled_at IS NULL AND ${notSuspendedSql("f.institution_id", "f.account_id")}
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=f.institution_id AND m.account_id=f.account_id AND m.role=f.role AND m.ended_at IS NULL)
    RETURNING f.institution_id,f.account_id,f.role,f.hour_reads AS reads`, [fingerprint(token)]);
  if (!feed) return { state: "gone" };
  if (feed.reads > feedLimits.readsPerHour) return { state: "busy" };
  return { state: "ok", body: calendarFile(await events({ institution: feed.institution_id, account: feed.account_id, role: feed.role }), now) };
}

async function events(scope: Scope): Promise<Event[]> {
  const args = [scope.institution, scope.account, scope.role], around = `i.today-${feedLimits.daysBack} AND i.today+${feedLimits.daysAhead}`;
  const here = "WITH i AS (SELECT id,timezone,(now() AT TIME ZONE timezone)::date AS today FROM institution WHERE id=$1)";
  const onRoll = (o: string) => `EXISTS (SELECT 1 FROM roster r WHERE (r.institution_id,r.offering_id)=(${o}) AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL)`;
  const [classes, sittings, taught, work, days] = await Promise.all([
    // The same classes as on the person's timetable. A class a colleague covers is on that colleague's calendar.
    db.query<{ id: string; revision: number; course: string; room: string; start: Date; finish: Date; cancelled: boolean }>(`${here}
      SELECT s.id,s.revision,c.name AS course,room.name AS room,lower(s.slot) AS start,upper(s.slot) AS finish,s.state='cancelled' OR ${holidayOn("(lower(s.slot) AT TIME ZONE i.timezone)::date")} IS NOT NULL AS cancelled
      FROM i JOIN class_session s ON s.institution_id=i.id JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN campus_resource room ON (room.institution_id,room.id)=(s.institution_id,s.room_id)
      WHERE s.institution_id=$1 AND s.state<>'draft' AND ${notReplaced("s")} AND (lower(s.slot) AT TIME ZONE i.timezone)::date BETWEEN ${around}
        AND lower(s.slot) BETWEEN now()-interval '${feedLimits.daysBack + 2} days' AND now()+interval '${feedLimits.daysAhead + 2} days'
        AND (${onRoll("s.institution_id,s.offering_id")} AND ($3='student' AND ${batchVisible("s", "$2")} OR $3='faculty' AND s.faculty_id=$2
            AND NOT EXISTS (SELECT 1 FROM class_substitution cs JOIN staff_leave cl ON (cl.institution_id,cl.id)=(cs.institution_id,cs.leave_id) AND cl.state='approved'
              WHERE (cs.institution_id,cs.session_id)=(s.institution_id,s.id) AND cs.ended_at IS NULL AND cs.substitute_id<>$2))
          OR $3='faculty' AND ${activeCover("s.institution_id", "s.id", "$2")})
      ORDER BY lower(s.slot),s.id LIMIT ${feedLimits.classes}`, args),
    exams(scope),
    // A teacher with the exam cell duty may read every sitting; their calendar still holds only their own.
    db.query<{ id: string }>("SELECT offering_id AS id FROM roster WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL", args),
    db.query<{ id: string; course: string; at: Date }>(`${here} SELECT a.id,c.name AS course,a.deadline AS at
      FROM i JOIN assignment a ON a.institution_id=i.id JOIN offering o ON (o.institution_id,o.id)=(a.institution_id,a.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE a.institution_id=$1 AND a.published_at IS NOT NULL AND (a.deadline AT TIME ZONE i.timezone)::date BETWEEN ${around} AND ${onRoll("a.institution_id,a.offering_id")}
      ORDER BY a.deadline,a.id LIMIT 300`, args),
    db.query<{ id: string; title: string; from: string; until: string }>(`${here} SELECT e.id,e.title,to_char(e.starts_on,'YYYYMMDD') AS from,to_char(e.ends_on+1,'YYYYMMDD') AS until
      FROM i JOIN calendar_entry e ON e.institution_id=i.id WHERE e.withdrawn_at IS NULL AND e.kind IN ('holiday','deadline') AND e.ends_on>=i.today-${feedLimits.daysBack} AND e.starts_on<=i.today+${feedLimits.daysAhead}
      ORDER BY e.starts_on,e.id LIMIT 200`, [scope.institution]),
  ]);
  const own = new Set(taught.rows.map(o => o.id));
  return [
    ...days.rows.map(d => ({ uid: `day-${d.id}`, title: d.title, from: d.from, until: d.until })),
    ...classes.rows.map(c => ({ uid: `class-${c.id}`, revision: c.revision, title: c.course, room: c.room, start: c.start, finish: c.finish, cancelled: c.cancelled })),
    ...sittings.filter(e => e.state !== "draft" && (e.invigilator_id === scope.account || own.has(e.offering_id))).map(e => ({ uid: `exam-${e.id}`, revision: e.revision, title: e.invigilator_id === scope.account ? `Exam duty: ${e.course}` : `${e.course} exam`, room: e.room === seeExaminations ? "See Examinations in College OS" : e.room,
      start: e.start, finish: e.finish, cancelled: e.state === "cancelled" })),
    ...work.rows.map(a => ({ uid: `work-${a.id}`, title: `${a.course}: work due`, start: a.at, finish: a.at })),
  ];
}

function calendarFile(rows: readonly Event[], now: Date) {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//NEXUS//My college calendar//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:My college", "NAME:My college",
    "REFRESH-INTERVAL;VALUE=DURATION:PT4H", "X-PUBLISHED-TTL:PT4H"];
  for (const e of rows) lines.push("BEGIN:VEVENT", `UID:${e.uid}@calendar.nexus`, `DTSTAMP:${icsMoment(now)}`, `SEQUENCE:${e.revision ?? 0}`,
    ..."from" in e ? [`DTSTART;VALUE=DATE:${e.from}`, `DTEND;VALUE=DATE:${e.until}`] : [`DTSTART:${icsMoment(e.start)}`, `DTEND:${icsMoment(e.finish)}`],
    // Some calendars hide a cancelled entry and some keep it, so the words say it too.
    `SUMMARY:${icsText(`${e.cancelled ? "Cancelled: " : ""}${e.title}`)}`, ...(e.room ? [`LOCATION:${icsText(e.room)}`] : []),
    `STATUS:${e.cancelled ? "CANCELLED" : "CONFIRMED"}`, `TRANSP:${e.cancelled || "from" in e ? "TRANSPARENT" : "OPAQUE"}`, "END:VEVENT");
  return icsFile([...lines, "END:VCALENDAR"]);
}
