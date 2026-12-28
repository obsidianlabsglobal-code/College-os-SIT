import { holidayOn, notReplaced, changedClasses } from "./academic-day";
import { studentFollowUps } from "./academic-snapshot";
import { studentAssignmentSummaries } from "./assignments";
import { studentAttendancePlans } from "./attendance-insights";
import { db } from "./db";
import { mySeats } from "./exam-seating";
import { exams } from "./exams";
import { daysAway, EXAM_SOON_DAYS, heldClasses, studentHomeList, type BusToday, type ComingClass, type HomeItem } from "./home-prompts";
import { plural, type HomeMain, type HomeView } from "./home-view";
import { batchVisible } from "./lab-batches";
import { workspaceQuery, type Scope } from "./scope";
import { clockTime, dateFormat } from "./time-format";
import { orMissing } from "./part-failure";
import { mergeLive } from "./transport/bus-list-sheet";
import { myBus, type MyBus } from "./transport/bus-list";

// The student's home. Attendance, exams, seats, work and the bus are read through the functions behind the pages that own them; the only
// query written here is the timetable, once, for today, tomorrow and the next class of each subject.

export type HomeDay = { classes: ComingClass[]; /** The holiday today falls on. */ holiday: string | null; /** Their subjects that are still taught. */ subjects: string[]; /** The college has published a weekly timetable. */ scheduled: boolean;
  /** Joined in the last two weeks at a college with a published bus route: the line that asks for their stop only makes sense then. */ pickStop: boolean };

/**
 * The student's own classes: every one today (over or not) and tomorrow, and the next one of each subject, however far. By the same rule as
 * the timetable page: their current subjects, their own lab batch, published or already marked, and not a week that was replaced.
 * A class on a published holiday comes back with the holiday's name, because it is not held.
 */
export async function studentDay(scope: Scope): Promise<HomeDay> {
  const none = { classes: [], holiday: null, subjects: [], scheduled: false, pickStop: false };
  if (scope.role !== "student") return none;
  const { rows: [row] } = await db.query<Omit<HomeDay, "classes"> & { classes: (Omit<ComingClass, "start" | "finish"> & { start: string; finish: string })[] | null }>(`
    WITH me AS (SELECT (clock_timestamp() AT TIME ZONE i.timezone)::date AS today,i.timezone FROM institution i
      WHERE i.id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ), mine AS (SELECT o.id,o.course_id,o.section_id,o.retired_at FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
      WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL
    ), held AS (SELECT s.id,s.offering_id,s.room_id,s.faculty_id,s.batch_id,s.teacher_pending,s.state,lower(s.slot) AS start,upper(s.slot) AS finish,d.day,${holidayOn("d.day")} AS holiday
      FROM me CROSS JOIN mine JOIN class_session s ON s.institution_id=$1 AND s.offering_id=mine.id AND s.state IN ('published','conducted') AND ${notReplaced("s")} AND ${batchVisible("s", "$2")}
      CROSS JOIN LATERAL (SELECT (lower(s.slot) AT TIME ZONE me.timezone)::date AS day) d
      WHERE upper(s.slot)>(me.today::timestamp AT TIME ZONE me.timezone)
    ), ranked AS (SELECT h.*,h.state='published' AND h.start>clock_timestamp() AND h.holiday IS NULL AS ahead,
        row_number() OVER (PARTITION BY h.offering_id,h.state='published' AND h.start>clock_timestamp() AND h.holiday IS NULL ORDER BY h.start,h.id) AS n FROM held h)
    SELECT ${holidayOn("me.today")} AS holiday,ARRAY(SELECT id FROM mine WHERE retired_at IS NULL) AS subjects,
      EXISTS (SELECT 1 FROM class_session x WHERE x.institution_id=$1 AND x.state IN ('published','conducted') AND NOT x.recorded_after) AS scheduled,
      EXISTS (SELECT 1 FROM signup_request q WHERE q.institution_id=$1 AND q.account_id=$2 AND q.state='approved' AND q.decided_at>clock_timestamp()-interval '14 days')
        AND EXISTS (SELECT 1 FROM transport_route t WHERE t.institution_id=$1 AND t.active AND t.published_revision IS NOT NULL) AS "pickStop",
      (SELECT json_agg(json_build_object('id',k.id,'offering_id',k.offering_id,'course',c.name,'section',sec.name||coalesce(' · '||lb.name,''),'room',room.name,
          'teacher',coalesce(k.teacher_pending,u.name),'substitute',cover.name,'start',k.start,'finish',k.finish,'holiday',k.holiday) ORDER BY k.start,k.id)
        FROM ranked k JOIN mine o ON o.id=k.offering_id JOIN course c ON (c.institution_id,c.id)=($1,o.course_id) JOIN section sec ON (sec.institution_id,sec.id)=($1,o.section_id)
        LEFT JOIN lab_batch lb ON (lb.institution_id,lb.id)=($1,k.batch_id) JOIN campus_resource room ON (room.institution_id,room.id)=($1,k.room_id) JOIN "user" u ON u.id=k.faculty_id
        LEFT JOIN LATERAL (SELECT cu.name FROM class_substitution cs JOIN "user" cu ON cu.id=cs.substitute_id
          JOIN staff_leave cl ON (cl.institution_id,cl.id)=(cs.institution_id,cs.leave_id) AND cl.state='approved'
          WHERE cs.institution_id=$1 AND cs.session_id=k.id AND cs.ended_at IS NULL LIMIT 1) cover ON true
        WHERE k.day<=me.today+1 OR (k.ahead AND k.n=1)) AS classes
    FROM me`, [scope.institution, scope.account]);
  if (!row) return none;
  return { ...row, classes: (row.classes ?? []).map(c => ({ ...c, start: new Date(c.start), finish: new Date(c.finish) })) };
}

/** The student's own stop, with the live time when the bus is running (the same merge as the bus page). */
export function busToday(bus: MyBus | null): BusToday | null {
  const own = bus?.stop ? bus.bus.stops.find(s => s.id === bus.stop) : undefined;
  if (!bus || !own) return null;
  const rail = bus.bus.stops.map(s => ({ id: s.id, label: s.label, planned: s.time, expected: null, passed: false, routeStop: s.routeStop }));
  const mine = (bus.live?.stops.length ? mergeLive(rail, bus.live.stops) : rail).find(s => s.id === own.id)!;
  return { code: bus.bus.code, stop: own.label, planned: own.time, expected: mine.expected, passed: mine.passed, evening: bus.evening };
}

type Sitting = Awaited<ReturnType<typeof exams>>[number];
/** The one main thing: the class or exam that is on now or comes next, and what follows it the same day. */
export function studentMain({ day, sittings, now, timezone, query }: { day: HomeDay; sittings: readonly Sitting[]; now: Date; timezone: string; query: string }): HomeMain {
  const next = heldClasses(day.classes, now)[0], timetable = { label: "My timetable", href: `/timetable?${query}` };
  const exam = sittings.filter(e => e.state === "published" && e.finish > now).sort((a, b) => a.start.getTime() - b.start.getTime())[0];
  const hours = (e: { start: Date; finish: Date }) => `${dayWord(e.start, now, timezone)}, ${clockTime(e.start, timezone)} to ${clockTime(e.finish, timezone)}`;
  const holiday = day.holiday ? `Today is a holiday: ${day.holiday}` : undefined;
  if (exam && (!next || exam.start <= next.start || exam.start <= now)) return { eyebrow: exam.start <= now ? "Exam now" : "Next: your exam", live: exam.start <= now, title: `${exam.course} exam`, detail: `${hours(exam)} · ${exam.room}`,
    note: holiday, action: { label: "See exam details", href: `/exams?${query}#exam-${exam.id}` }, second: timetable };
  if (next) {
    const live = next.start <= now, today = daysAway(next.start, now, timezone) === 0;
    const later = heldClasses(day.classes, now).filter(c => c.id !== next.id && daysAway(c.start, now, timezone) === daysAway(next.start, now, timezone) && c.start >= next.start);
    return { eyebrow: live ? "Class now" : "Next class", live, title: next.course, detail: `${hours(next)} · ${next.room} · ${next.substitute ?? next.teacher}`,
      note: holiday ?? (today ? later.length ? `Then ${later[0].course} at ${clockTime(later[0].start, timezone)}${later.length > 1 ? `, and ${later.length - 1} more today` : ""}` : "This is your last class today"
        : day.classes.some(c => daysAway(c.start, now, timezone) === 0 && !c.holiday) ? "Classes are over for today" : "No classes today"),
      action: { label: "Open this class", href: `/timetable?${query}&day=${localDate(next.start, timezone)}&view=day&session=${next.id}#class-details` }, second: timetable };
  }
  if (!day.subjects.length) return { eyebrow: "Welcome", title: "You are in", detail: "Your HOD or the college office adds your subjects and publishes the timetable. Your classes then show here.",
    action: { label: "Read notices", href: `/notices?${query}` }, second: { label: "Turn on phone alerts", href: `/settings?${query}#phone-alerts` } };
  if (!day.scheduled) return { eyebrow: "Next class", title: "Timetable not published yet", detail: "Your classes show here once your HOD or the office publishes them.", note: holiday,
    action: { label: "See my subjects", href: `/academics?${query}` } };
  return { eyebrow: "Next class", title: "No classes coming up", detail: "Your published timetable has no more classes for your subjects.", note: holiday, action: timetable };
}

const localDate = (at: Date, timeZone: string) => dateFormat("sv-SE", { dateStyle: "short", timeZone }).format(at);
/** "Today", "Tomorrow", or "Friday 2 Jan". */
export function dayWord(at: Date, now: Date, timeZone: string) {
  const days = daysAway(at, now, timeZone);
  return days === 0 ? "Today" : days === 1 ? "Tomorrow" : dateFormat("en-IN", { weekday: "long", day: "numeric", month: "short", timeZone }).format(at);
}

/** Everything the student's home shows, or null for anyone who is not a student. `now` is the moment the page is drawn. */
export async function studentHome(scope: Scope, timezone: string, { unread = 0, now = new Date() }: { unread?: number | Promise<number>; now?: Date } = {}): Promise<HomeView & { prompts: HomeItem[] } | null> {
  if (scope.role !== "student") return null;
  const query = workspaceQuery(scope);
  // The day itself has to be there, or this is not a home. Anything else that cannot be read is named on the page.
  const missing: string[] = [];
  const [day, assignments, sittings, plans, changes, followUps, bus, news] = await Promise.all([studentDay(scope),
    orMissing("home.assignments", studentAssignmentSummaries(scope), [], missing, "your assignments"), orMissing("home.exams", exams(scope), [], missing, "your exams"),
    orMissing("home.attendance", studentAttendancePlans(scope), [], missing, "your attendance"), orMissing("home.changes", changedClasses(scope), [], missing, "changed classes"),
    orMissing("home.replies", studentFollowUps(scope), [], missing, "replies to your requests"), orMissing("home.bus", myBus(scope), null, missing, "your bus"), unread]);
  // The seat is read only when an exam is close enough to be a prompt.
  const soon = sittings.some(e => e.state === "published" && e.finish > now && daysAway(e.start, now, timezone) <= EXAM_SOON_DAYS);
  const seats = soon ? await orMissing("home.seats", mySeats(scope), [], missing, "your exam seat") : [];
  const extra: HomeItem[] = [
    ...day.pickStop && !bus && !missing.includes("your bus") ? [{ key: "stop", what: "Pick your bus stop", why: "You then see your bus and get its alert before it reaches you", when: "", tone: "info" as const, at: null, href: `/transport?${query}` }] : [],
    ...bus?.removed ? [{ key: "stop", what: "Choose your bus stop again", why: "Your old stop is no longer on the bus list", when: "", tone: "attention" as const, at: null, href: `/transport?${query}` }] : [],
    ...news ? [{ key: "notices", what: plural(news, "new notice"), why: "From your teachers and the college", when: "", tone: "info" as const, at: null, href: `/notices?${query}` }] : [],
  ];
  const list = studentHomeList({ now, timezone, query, changes, assignments, exams: sittings, plans: plans.filter(p => day.subjects.includes(p.offering_id)), followUps, classes: day.classes, seats, bus: busToday(bus) }, extra);
  return { main: studentMain({ day, sittings, now, timezone, query }), prompts: list.prompts, items: list.items, more: list.more ? { count: list.more, href: `/academics?${query}#needs-you` } : null,
    missing, calm: "Nothing needs you right now. New work, changes and notices show here." };
}
