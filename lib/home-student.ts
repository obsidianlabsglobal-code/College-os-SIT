import { holidayOn, notReplaced, changedClasses } from "./academic-day";
import { studentFollowUps } from "./academic-snapshot";
import { studentAssignmentSummaries } from "./assignments";
import { studentAttendancePlans, type AttendancePlan } from "./attendance-insights";
import { db } from "./db";
import { mySeats, type MySeat } from "./exam-seating";
import { exams } from "./exams";
import { riderStop, type RiderStop } from "./home-bus";
import { dayLine, dayWord } from "./home-day";
import { daysAway, EXAM_SOON_DAYS, heldClasses, missWords, studentHomeList, type ComingClass, type HomeItem } from "./home-prompts";
import { plural, type HomeMain, type HomeView } from "./home-view";
import { batchVisible } from "./lab-batches";
import { workspaceQuery, type Scope } from "./scope";
import { subjectClosed } from "./semester-dates";
import { clockTime, dateFormat } from "./time-format";
import { orMissing } from "./part-failure";
import { mergeLive } from "./transport/bus-list-sheet";
import { myBus, type MyBus } from "./transport/bus-list";

// The student's home. Attendance, exams, seats, work and the bus are read through the functions behind the pages that own them; the only
// query written here is the timetable, once, for today, tomorrow, the next day with classes and the next class of each subject.

export type HomeDay = { classes: ComingClass[]; /** The holiday today falls on. */ holiday: string | null; /** Their subjects that are still taught. */ subjects: string[]; /** The college has published a weekly timetable. */ scheduled: boolean;
  /** Joined in the last two weeks at a college with a published bus route: the line that asks for their stop only makes sense then. */ pickStop: boolean };

/**
 * The student's own classes: every one today (over or not), tomorrow and on the next day that has any, and the next one of each subject, however far. By the same rule as
 * the timetable page: their current subjects, their own lab batch, published or already marked, and not a week that was replaced.
 * A class on a published holiday comes back with the holiday's name, because it is not held.
 */
export async function studentDay(scope: Scope): Promise<HomeDay> {
  const none = { classes: [], holiday: null, subjects: [], scheduled: false, pickStop: false };
  if (scope.role !== "student") return none;
  const { rows: [row] } = await db.query<Omit<HomeDay, "classes"> & { classes: (Omit<ComingClass, "start" | "finish"> & { start: string; finish: string })[] | null }>(`
    WITH me AS (SELECT (clock_timestamp() AT TIME ZONE i.timezone)::date AS today,i.timezone FROM institution i
      WHERE i.id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ), mine AS (SELECT o.id,o.course_id,o.section_id,${subjectClosed("o")} AS closed FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
      WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL
    ), held AS (SELECT s.id,s.offering_id,s.room_id,s.faculty_id,s.batch_id,s.teacher_pending,s.state,lower(s.slot) AS start,upper(s.slot) AS finish,d.day,${holidayOn("d.day")} AS holiday
      FROM me CROSS JOIN mine JOIN class_session s ON s.institution_id=$1 AND s.offering_id=mine.id AND s.state IN ('published','conducted') AND ${notReplaced("s")} AND ${batchVisible("s", "$2")}
      CROSS JOIN LATERAL (SELECT (lower(s.slot) AT TIME ZONE me.timezone)::date AS day) d
      WHERE upper(s.slot)>(me.today::timestamp AT TIME ZONE me.timezone)
    ), ranked AS (SELECT h.*,h.state='published' AND h.start>clock_timestamp() AND h.holiday IS NULL AS ahead,
        row_number() OVER (PARTITION BY h.offering_id,h.state='published' AND h.start>clock_timestamp() AND h.holiday IS NULL ORDER BY h.start,h.id) AS n FROM held h)
    SELECT ${holidayOn("me.today")} AS holiday,ARRAY(SELECT id FROM mine WHERE NOT closed) AS subjects,
      EXISTS (SELECT 1 FROM class_session x WHERE x.institution_id=$1 AND x.state IN ('published','conducted') AND NOT x.recorded_after) AS scheduled,
      EXISTS (SELECT 1 FROM signup_request q WHERE q.institution_id=$1 AND q.account_id=$2 AND q.state='approved' AND q.decided_at>clock_timestamp()-interval '14 days')
        AND EXISTS (SELECT 1 FROM transport_route t WHERE t.institution_id=$1 AND t.active AND t.published_revision IS NOT NULL) AS "pickStop",
      (SELECT json_agg(json_build_object('id',k.id,'offering_id',k.offering_id,'course',c.name,'section',sec.name||coalesce(' · '||lb.name,''),'room',room.name,
          'teacher',coalesce(k.teacher_pending,u.name),'substitute',cover.name,'start',k.start,'finish',k.finish,'holiday',k.holiday,'marked',k.state='conducted') ORDER BY k.start,k.id)
        FROM ranked k JOIN mine o ON o.id=k.offering_id JOIN course c ON (c.institution_id,c.id)=($1,o.course_id) JOIN section sec ON (sec.institution_id,sec.id)=($1,o.section_id)
        LEFT JOIN lab_batch lb ON (lb.institution_id,lb.id)=($1,k.batch_id) JOIN campus_resource room ON (room.institution_id,room.id)=($1,k.room_id) JOIN "user" u ON u.id=k.faculty_id
        LEFT JOIN LATERAL (SELECT cu.name FROM class_substitution cs JOIN "user" cu ON cu.id=cs.substitute_id
          JOIN staff_leave cl ON (cl.institution_id,cl.id)=(cs.institution_id,cs.leave_id) AND cl.state='approved'
          WHERE cs.institution_id=$1 AND cs.session_id=k.id AND cs.ended_at IS NULL LIMIT 1) cover ON true
        WHERE k.day<=me.today+1 OR (k.ahead AND k.n=1) OR (k.ahead AND k.day=(SELECT min(a.day) FROM ranked a WHERE a.ahead))) AS classes
    FROM me`, [scope.institution, scope.account]);
  if (!row) return none;
  return { ...row, classes: (row.classes ?? []).map(c => ({ ...c, start: new Date(c.start), finish: new Date(c.finish) })) };
}

/** The bus line: the next bus from the student's own record, with the live time while the bus is on its way to them (the same merge as My bus). */
export function busLine(rider: RiderStop | null, bus: MyBus | null, { now, timezone, query }: { now: Date; timezone: string; query: string }): HomeView["bus"] {
  if (!rider) return null;
  const href = `/transport?${query}`, own = bus?.live?.stops.length && !bus.evening && bus.stop ? mergeLive(bus.bus.stops.map(s => ({ id: s.id, label: s.label, planned: s.time, expected: null, passed: false,
    routeStop: s.routeStop })), bus.live.stops).find(s => s.id === bus.stop) : undefined;
  if (own?.expected && !own.passed && new Date(own.expected) > now) return { what: `Bus from ${rider.stop}`, when: `${clockTime(own.expected)}, on its way`, href };
  const { next } = rider;
  return next ? { what: next.home ? "Bus home from college" : `Bus from ${rider.stop}`, when: `${dayWord(next.at, now, timezone)}, ${clockTime(next.at)}`, href }
    : { what: `Bus from ${rider.stop}`, when: "No time set yet", href };
}

type Sitting = Awaited<ReturnType<typeof exams>>[number];
/** "9:00 to 9:55 AM", "11:30 AM to 12:25 PM". */
const span = (start: Date, finish: Date, timezone: string) => { const [a, b] = [clockTime(start, timezone), clockTime(finish, timezone)]; return `${a.slice(-2) === b.slice(-2) ? a.slice(0, -3) : a} to ${b}`; };
type MainInput = { day: HomeDay; sittings: readonly Sitting[]; now: Date; timezone: string; query: string; plans?: readonly AttendancePlan[]; seats?: readonly MySeat[] };
/** What the main card is about: the class or exam that is on now or comes next. */
export function studentNext({ day, sittings, now }: Pick<MainInput, "day" | "sittings" | "now">) {
  const next = heldClasses(day.classes, now)[0], exam = sittings.filter(e => e.state === "published" && e.finish > now).sort((a, b) => a.start.getTime() - b.start.getTime())[0];
  return exam && (!next || exam.start <= next.start || exam.start <= now) ? { exam } : { next };
}
/** The one main thing, whether that class can be missed, and what follows it the same day. */
export function studentMain({ day, sittings, now, timezone, query, plans = [], seats = [] }: MainInput): HomeMain {
  const { exam, next } = studentNext({ day, sittings, now }), timetable = { label: "My timetable", href: `/timetable?${query}` };
  const hours = (e: { start: Date; finish: Date }) => `${e.start <= now ? "" : `${dayWord(e.start, now, timezone)}, `}${span(e.start, e.finish, timezone)}`;
  const holiday = day.holiday ? `Today is a holiday: ${day.holiday}` : undefined;
  if (exam) {
    const seat = seats.find(s => s.sitting_id === exam.id && s.ready);
    return { eyebrow: exam.start <= now ? "Exam now" : "Next: your exam", live: exam.start <= now, title: `${exam.course} exam`, detail: `${hours(exam)} · ${seat ? `${seat.room}, row ${seat.row}, seat ${seat.seat}` : exam.room}`,
      note: holiday, action: { label: "See exam details", href: `/exams?${query}#exam-${exam.id}` }, second: timetable };
  }
  if (next) {
    const live = next.start <= now, later = heldClasses(day.classes, now).filter(c => c.id !== next.id && daysAway(c.start, now, timezone) === daysAway(next.start, now, timezone) && c.start >= next.start)[0];
    return { eyebrow: live ? "Class now" : "Next class", live, title: next.course, subject: next.course, detail: `${hours(next)} · ${next.room} · ${next.substitute ?? next.teacher}`,
      verdict: missWords(plans.find(p => p.offering_id === next.offering_id), { live, marked: next.marked }) ?? undefined,
      note: holiday ?? (later ? `Then ${later.course}, ${clockTime(later.start, timezone)}` : daysAway(next.start, now, timezone) === 0 ? "Last class today" : undefined),
      action: { label: "Open this class", href: `/timetable?${query}&day=${localDate(next.start, timezone)}&view=day&session=${next.id}#class-details` }, second: timetable };
  }
  if (!day.subjects.length) return { eyebrow: "Welcome", title: "You are in", detail: "Your HOD or the college office adds your subjects and publishes the timetable. Your classes then show here.",
    action: { label: "Read notices", href: `/notices?${query}` }, second: { label: "Turn on phone alerts", href: `/settings?${query}#phone-alerts` } };
  if (!day.scheduled) return { eyebrow: "Next class", title: "Timetable not published yet", detail: "Your classes show here once your HOD or the office publishes them.", note: holiday,
    action: { label: "See my subjects", href: `/academics?${query}` } };
  return { eyebrow: "Next class", title: "No classes coming up", detail: "Your published timetable has no more classes for your subjects.", note: holiday, action: timetable };
}

const localDate = (at: Date, timeZone: string) => dateFormat("sv-SE", { dateStyle: "short", timeZone }).format(at);
/** Everything the student's home shows, or null for anyone who is not a student. `now` is the moment the page is drawn. */
export async function studentHome(scope: Scope, timezone: string, { unread = 0, now = new Date() }: { unread?: number | Promise<number>; now?: Date } = {}): Promise<HomeView & { prompts: HomeItem[] } | null> {
  if (scope.role !== "student") return null;
  const query = workspaceQuery(scope);
  // The day itself has to be there, or this is not a home. Anything else that cannot be read is named on the page.
  const missing: string[] = [];
  const [day, assignments, sittings, plans, changes, followUps, bus, rider, news] = await Promise.all([studentDay(scope),
    orMissing("home.assignments", studentAssignmentSummaries(scope), [], missing, "your assignments"), orMissing("home.exams", exams(scope), [], missing, "your exams"),
    orMissing("home.attendance", studentAttendancePlans(scope), [], missing, "your attendance"), orMissing("home.changes", changedClasses(scope), [], missing, "changed classes"),
    orMissing("home.replies", studentFollowUps(scope), [], missing, "replies to your requests"), orMissing("home.bus", myBus(scope), null, missing, "your bus"),
    orMissing("home.bus-line", riderStop(scope), null, missing, "your bus"), unread]);
  // The seat is read only when an exam is close enough to be a prompt.
  const soon = sittings.some(e => e.state === "published" && e.finish > now && daysAway(e.start, now, timezone) <= EXAM_SOON_DAYS);
  const seats = soon ? await orMissing("home.seats", mySeats(scope), [], missing, "your exam seat") : [];
  const lost = [...new Set(missing)], open = `/transport?${query}`;
  const extra: HomeItem[] = [
    ...day.pickStop && !bus && !rider && !lost.includes("your bus") ? [{ key: "stop", what: "Pick your bus stop", why: "You then see your bus here", when: "", tone: "info" as const, at: null, href: open }] : [],
    ...bus?.removed ? [{ key: "stop", what: "Choose your bus stop again", why: "Your old stop is no longer on the bus list", when: "", tone: "attention" as const, at: null, href: open }] : [],
    ...news ? [{ key: "notices", what: plural(news, "new notice"), why: "From your teachers and the college", when: "", tone: "info" as const, at: null, href: `/notices?${query}` }] : [],
  ];
  const mine = plans.filter(p => day.subjects.includes(p.offering_id)), on = studentNext({ day, sittings, now }), main = studentMain({ day, sittings, now, timezone, query, plans: mine, seats });
  const list = studentHomeList({ now, timezone, query, changes, assignments, exams: sittings, plans: mine, followUps, classes: day.classes, seats,
    said: main.verdict ? on.next?.offering_id : null, saidExam: on.exam?.id }, extra);
  // The rest is on My academics, except what only another page has (notices, the bus stop).
  const elsewhere = list.rest.length > 0 && list.rest.every(item => extra.includes(item));
  return { main, prompts: list.prompts, items: list.items, more: list.rest.length ? { count: list.rest.length, href: elsewhere ? list.rest[0].href : `/academics?${query}#needs-you` } : null,
    day: dayLine(day.classes.flatMap(({ id, course, start, finish, holiday }) => holiday ? [] : [{ id, course, start, finish }]), now, timezone), bus: bus?.removed ? null : busLine(rider, bus, { now, timezone, query }), missing: lost, calm: "Nothing needs you right now." };
}
