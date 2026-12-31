import { cache } from "react";
import { facultyAttendanceWork, holidayOn, nextClass, notReplaced, teacherDays } from "./academic-day";
import { db } from "./db";
import { escalatedRequests } from "./department";
import { myRooms } from "./exam-seating";
import { evaluationTotals } from "./faculty";
import { dayPhrase, daysAway, LIST, shortItem, type HomeItem, type HomeTone } from "./home-prompts";
import { dayLine, dayWord } from "./home-day";
import { rollSheetHref } from "./roll-entry";
import { plural, type HomeFigure, type HomeMain, type HomeView } from "./home-view";
import { orMissing } from "./part-failure";
import { workspaceQuery, type Scope } from "./scope";
import { shortWords } from "./short-subject";
import { pendingStaffCount } from "./staff-join";
import { pendingStudentCount } from "./student-admission";
import { clockTime, dateFormat } from "./time-format";
import { transportMemberSql } from "./transport/catalog";
import { transportCommandCentre } from "./transport/command-centre";
import { officeDriverQueue } from "./transport/driver-office";
import { busSosDesk } from "./transport/sos";
import { waiting } from "./waiting";
import { caseWork, myWork, type WorkItem } from "./work";

// The homes of everyone who works for the college. What waits comes from the functions behind the pages that own it (lib/work.ts, the
// grading queue, the transport office), so a line here can never show something its page would not. Several of one kind are one line.
export type HomeOptions = { /** Unread notices, or the read that is on its way. */ unread?: number | Promise<number>; alsoTeaches?: boolean; now?: Date; /** Every line, not only the first few: what a teacher's "See the rest" opens. */ all?: boolean };

const localDate = (at: Date, timeZone: string) => dateFormat("sv-SE", { dateStyle: "short", timeZone }).format(at);
const item = (key: string, what: string, why: string, href: string, tone: HomeTone = "attention", when = ""): HomeItem => ({ key, what, why, when, tone, at: null, href });
const notices = (unread: number, query: string) => unread ? [item("notices", plural(unread, "new notice"), "From the college", `/notices?${query}`, "info")] : [];
const cut = (items: HomeItem[], href: string, lines = LIST) => ({ items: items.slice(0, lines), more: items.length > lines ? { count: items.length - lines, href } : null });

// ---- One line for each kind of work ----

type Words = { one: (w: WorkItem) => [what: string, why: string]; many: (n: number) => [what: string, why: string] };
const named = (w: WorkItem): [string, string] => [w.title, w.detail];
/** In the order a leader meets them: people first, then what a student is waiting for, then the college's own papers. */
const kinds: [source: string, words: Words][] = [
  ["Leave", { one: w => [`Leave: ${w.title}`, w.detail], many: n => [`${n} leave requests to decide`, "Teachers are waiting for your answer"] }],
  ["Attendance correction", { one: w => [`Attendance correction: ${w.title}`, `${w.detail} says the mark is wrong`], many: n => [`${n} attendance corrections to decide`, "Students say a mark is wrong"] }],
  ["Attendance condonation", { one: w => [`Condonation: ${w.title}`, w.detail], many: n => [`${n} condonation requests to decide`, "Students below the attendance minimum are waiting"] }],
  ["Service request", { one: w => [`Request: ${w.title}`, w.detail], many: n => [`${n} student requests to answer`, "Letters and other things students asked for"] }],
  ["Case", { one: w => [`Case: ${w.title}`, w.detail], many: n => [`${n} cases to look at`, "Yours, or with no owner yet"] }],
  ["Name correction", { one: w => [`Name correction: ${w.title}`, w.detail], many: n => [`${n} name corrections to decide`, "Students asked for their name to be fixed"] }],
  ["Appraisals", { one: w => [`Appraisal to read: ${w.title}`, `Academic year ${w.detail}`], many: n => [`${n} appraisals to read`, "Teachers are waiting for your answer"] }],
  ["Policy", { one: w => [`Policy: ${w.title}`, w.detail], many: n => [`${n} policies to approve`, "Drafts waiting for your approval"] }],
  ["Course plan", { one: w => [`Course plan: ${w.title}`, w.detail], many: n => [`${n} course plans to approve`, "Teachers sent them to you"] }],
  ["Teaching allocation", { one: w => [`Teaching: ${w.title}`, w.detail], many: n => [`${n} teaching proposals to decide`, "Which teacher takes which subject"] }],
  ["Development record", { one: named, many: n => [`${n} development records to check`, "Courses and training teachers completed"] }],
  ["Research proposal", { one: named, many: n => [`${n} research proposals to decide`, "Sent by teachers of your department"] }],
];
/** Every other kind of request (lib/waiting.ts), in its own words. Joiners are left out: the home counts them itself. */
const others: typeof kinds = waiting.filter(w => !["Student approvals", "Staff approvals"].includes(w.source) && !kinds.some(([source]) => source === w.source))
  .map(w => [w.source, { one: i => i.detail ? [`${w.source}: ${i.title}`, i.detail] : [i.title, "Waiting for your answer"], many: n => [`${n} ${w.many}`, "Waiting for your answer"] }]);
export function workLines(work: readonly WorkItem[]): HomeItem[] {
  return [...kinds, ...others].flatMap(([source, words]) => {
    const same = work.filter(w => w.source === source);
    if (!same.length) return [];
    const [what, why] = same.length === 1 ? words.one(same[0]) : words.many(same.length);
    // A course plan's own link opens that plan; several open the first.
    return [item(`work:${source}`, what, why, same[0].href)];
  });
}

// ---- Teachers ----

/** A class another teacher covers is theirs to record. */
export const ownClass = (scope: Scope, c: { substitute_id: string | null }) => !c.substitute_id || c.substitute_id === scope.account;

/** Every class of this teacher that started in the last seven days, marked or not; the home and its attendance section read it once. */
export const teacherWeek = cache((scope: Scope, today: string) => facultyAttendanceWork(scope, today));

/** Between two classes there is time for three; "See the rest" opens this page with all of them. New notices are the badge on Notices, which stands at the same thumb. */
const TEACHER_LINES = 3;
export async function teacherHome(scope: Scope, timezone: string, { now = new Date(), all = false }: HomeOptions = {}): Promise<HomeView | null> {
  if (scope.role !== "faculty") return null;
  const query = workspaceQuery(scope), today = localDate(now, timezone);
  const missing: string[] = [];
  const [week, next, days, totals, work, joining, rooms] = await Promise.all([teacherWeek(scope, today), nextClass(scope), orMissing("home.day", teacherDays(scope, today), [], missing, "your classes today"),
    orMissing<{ pending: number; awaiting: number }>("home.marking", evaluationTotals(scope), { pending: 0, awaiting: 0 }, missing, "work to mark"), myWork(scope, query, missing),
    orMissing("home.joining", pendingStudentCount(scope), 0, missing, "students waiting to join"), orMissing("home.exam-duty", myRooms(scope), [], missing, "your exam duty")]);
  const waiting = week.filter(c => c.state === "published" && ownClass(scope, c)), sheet = (c: { id: string }) => rollSheetHref(scope, c.id),
    page = (c: { id: string; start: Date }) => `/timetable?${query}&day=${localDate(c.start, timezone)}&view=day&session=${c.id}#class-details`;
  // A class waiting from today is the main thing (the one on now first); an older one only when no class is coming up today.
  const on = waiting.find(c => c.start <= now && c.finish > now), fresh = on ?? waiting.find(c => daysAway(c.start, now, timezone) === 0);
  const later = next && next.start > now ? next : undefined, soon = later && daysAway(later.start, now, timezone) === 0;
  const mark = fresh ?? (soon ? undefined : waiting[0]);
  const hours = (c: { start: Date; finish: Date }) => `${dayWord(c.start, now, timezone)}, ${clockTime(c.start, timezone)} to ${clockTime(c.finish, timezone)}`;
  // The classes of today stand below with their names; one on another day is said here.
  const after = later && !(soon && days.length) ? `Next: ${later.course}, ${later.section}, ${dayPhrase(later.start, now, timezone)} at ${clockTime(later.start, timezone)}` : undefined;
  const courses = [...week, ...days].map(c => c.course), note = after && shortWords(after, [...courses, later!.course]);
  const main: HomeMain = mark ? { eyebrow: mark === on ? "Class now" : "Attendance not taken", live: mark === on, title: `${mark.course}, ${mark.section}`, subject: mark.course, detail: `${hours(mark)} · ${mark.room}`, note, fullNote: note === after ? undefined : after,
      action: { label: "Take attendance", href: sheet(mark) } }
    : next ? { eyebrow: next.start <= now ? "Class now" : "Next class", live: next.start <= now, title: `${next.course}, ${next.section}`, subject: next.course, detail: `${hours(next)} · ${next.room}`,
      note: soon || next.start <= now ? undefined : "No more classes today", action: { label: "Open this class", href: page(next) } }
    : { eyebrow: "Next class", title: "No classes coming up", detail: "Your classes show here once the weekly timetable is published. Taught a class that is not listed? Record it below.", action: { label: "My timetable", href: `/timetable?${query}` } };
  const left = waiting.filter(c => c !== mark), room = rooms.find(r => r.finish > now && daysAway(r.start, now, timezone) <= 3);
  const items = [
    ...room ? [item("exam", `You look after ${room.room} ${room.start <= now ? "now" : dayPhrase(room.start, now, timezone)}`, `Exam at ${clockTime(room.start, timezone)}, ${plural(room.students, "student")}`,
      `/exams/seating?${query}`)] : [],
    ...left.length ? [item("attendance", left.length === 1 ? `${left[0].course}, ${left[0].section} has no attendance` : `${left.length} more classes have no attendance`,
      left.length === 1 ? hours(left[0]) : `Oldest: ${dayWord(left.at(-1)!.start, now, timezone)}`, left.length === 1 ? sheet(left[0]) : `${rollSheetHref(scope)}&view=all`)] : [],
    ...joining ? [item("students", `${plural(joining, "student")} waiting to join`, "Check each name and USN", `/approvals/students?${query}`)] : [],
    ...workLines(work),
    ...totals.pending ? [item("grading", `${plural(totals.pending, "submission")} to check`, "Not marked yet", `/grading?${query}&status=pending`)] : [],
    ...totals.awaiting ? [item("feedback", `${plural(totals.awaiting, "result")} not sent yet`, "Students see marks after you publish", `/grading?${query}&status=awaiting`)] : [],
  ];
  return { main, missing, day: dayLine(days, now, timezone), ...cut(items.map(line => shortItem(line, courses)), `/?${query}&all=1#home-needs`, all ? items.length : TEACHER_LINES), calm: "Nothing else needs you." };
}

// ---- Department head, college office, principal ----

export type DayPulse = { classes: number; held: number; /** Classes with attendance; `done` are those of them that are over (a teacher may record while the class runs). */ marked: number; done: number; unmarked: number; scheduled: boolean; holiday: string | null };
/** Today's classes in what this leader looks after (a department head: their departments). `unmarked` is the department page's own count:
 * classes that are over, have students on the roll and no attendance. */
export async function dayPulse(scope: Scope): Promise<DayPulse | null> {
  if (!["hod", "admin", "principal"].includes(scope.role)) return null;
  return (await db.query<DayPulse>(`SELECT count(s.id)::int AS classes,count(s.id) FILTER (WHERE upper(s.slot)<=clock_timestamp())::int AS held,
      count(s.id) FILTER (WHERE s.state='conducted')::int AS marked,count(s.id) FILTER (WHERE s.state='conducted' AND upper(s.slot)<=clock_timestamp())::int AS done,
      count(s.id) FILTER (WHERE s.state='published' AND upper(s.slot)<=clock_timestamp() AND EXISTS (SELECT 1 FROM roster sr
        JOIN membership sm ON (sm.institution_id,sm.account_id,sm.role)=(sr.institution_id,sr.account_id,'student') AND sm.ended_at IS NULL
        WHERE (sr.institution_id,sr.offering_id)=(s.institution_id,s.offering_id) AND sr.role='student' AND sr.ended_at IS NULL))::int AS unmarked,
      EXISTS (SELECT 1 FROM class_session w WHERE w.institution_id=$1 AND w.state IN ('published','conducted') AND NOT w.recorded_after) AS scheduled,
      ${holidayOn("me.today")} AS holiday
    FROM (SELECT i.timezone,(clock_timestamp() AT TIME ZONE i.timezone)::date AS today FROM institution i
      WHERE i.id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)) me
    LEFT JOIN class_session s ON s.institution_id=$1 AND s.state IN ('published','conducted') AND ${notReplaced("s")}
      AND lower(s.slot)>=(me.today::timestamp AT TIME ZONE me.timezone) AND lower(s.slot)<((me.today+1)::timestamp AT TIME ZONE me.timezone)
      AND ($3<>'hod' OR EXISTS (SELECT 1 FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        JOIN membership h ON h.institution_id=c.institution_id AND h.department_id=c.department_id AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL
        WHERE (o.institution_id,o.id)=(s.institution_id,s.offering_id)))
    GROUP BY me.today`, [scope.institution, scope.account, scope.role])).rows[0] ?? null;
}

/** "14 classes today. 9 are over, 8 with attendance taken." */
export function pulseWords(p: DayPulse | null) {
  if (!p) return "";
  if (p.holiday) return `Today is a holiday: ${p.holiday}.`;
  if (!p.scheduled) return "The weekly timetable is not published yet.";
  if (!p.classes) return "No classes today.";
  const today = `${plural(p.classes, "class", "classes")} today`;
  return p.held ? `${today}. ${p.held} ${p.held === 1 ? "is" : "are"} over, ${p.done} with attendance taken.` : p.marked ? `${today}. Attendance is taken for ${p.marked}.` : `${today}, ${p.classes === 1 ? "not over" : "none over"} yet.`;
}

/** The same day as parts that add up to it: what has attendance, what lacks it, what is still to come. */
export function pulseFigures(p: DayPulse | null): HomeFigure[] {
  if (!p || p.holiday || !p.classes) return [];
  // Over, with nobody on the class list: no attendance can be missing, so it is in none of the three.
  const empty = p.held - p.done - p.unmarked, ahead = p.classes - p.marked - p.unmarked - empty;
  return [{ label: "Attendance taken", value: p.marked, tone: "done" }, { label: "Not marked", value: p.unmarked, tone: "open" }, { label: "Still to come", value: ahead, tone: "ahead" },
    ...empty > 0 ? [{ label: "No students yet", value: empty, tone: "off" as const }] : []];
}

export async function leaderHome(scope: Scope, { unread = 0, alsoTeaches = false }: HomeOptions = {}): Promise<HomeView | null> {
  if (!["hod", "admin", "principal"].includes(scope.role)) return null;
  const query = workspaceQuery(scope);
  const missing: string[] = [];
  const [pulse, work, joining, staff, escalated, news] = await Promise.all([dayPulse(scope), myWork(scope, query, missing), orMissing("home.joining", pendingStudentCount(scope), 0, missing, "students waiting to join"),
    orMissing("home.staff-joining", pendingStaffCount(scope), 0, missing, "staff requests"), orMissing("home.late-requests", escalatedRequests(scope), [], missing, "requests that waited too long"), unread]);
  const late = escalated.filter(r => r.status === "submitted" || r.status === "in_progress").length;
  const items = [
    ...late ? [item("late", `${late === 1 ? "1 request has" : `${late} requests have`} waited too long`, "The office has not looked at it for 48 hours", `/overview?${query}#decisions-title`, "danger")] : [],
    ...scope.role === "hod" && pulse?.unmarked && !pulse.holiday ? [item("unmarked", `${plural(pulse.unmarked, "class", "classes")} not marked today`, "Over, with no attendance taken", `/overview?${query}#department-attendance`)] : [],
    ...joining ? [item("students", `${plural(joining, "student")} waiting to join`, "Check each name and USN against the class list", `/approvals/students?${query}`)] : [],
    ...staff ? [item("staff", `${plural(staff, "staff request")} waiting`, "Teachers and department heads who asked to join", `/approvals/staff?${query}`)] : [],
    ...workLines(work),
    ...pulse && !pulse.scheduled && scope.role !== "principal" ? [item("timetable", "Publish the weekly timetable", "Until then nobody sees their classes, and missed attendance cannot be found", `/timetable/grid?${query}`)] : [],
    ...notices(news, query),
  ];
  const figures = pulseFigures(pulse), [first, ...rest] = items, second = alsoTeaches ? { label: "Your own classes", href: `/?institution=${scope.institution}&role=faculty` } : { label: "Full overview", href: `/overview?${query}` };
  const main: HomeMain = first && first.key !== "notices" ? { eyebrow: "First today", title: first.what, detail: first.why, note: figures.length ? undefined : pulseWords(pulse), action: { label: act[first.key] ?? "Open", href: first.href }, second }
    : missing.length ? { eyebrow: "Not everything loaded", title: "Part of your list is missing", detail: pulseWords(pulse), action: { label: "Full overview", href: `/overview?${query}` }, ...alsoTeaches ? { second } : {} }
    : { eyebrow: "All clear", title: "Nothing is waiting for you", detail: pulseWords(pulse), action: { label: "Full overview", href: `/overview?${query}` }, ...alsoTeaches ? { second } : {} };
  return { main, missing, figures, figuresTitle: "Classes today", ...cut(first && first.key !== "notices" ? rest : items, `/work?${query}`), calm: first ? "Nothing else needs you. Approvals, requests and missed attendance show here when they do." : "" };
}
/** The main button says what the press does. */
const act: Record<string, string> = { late: "See the requests", unmarked: "See the classes", students: "Review students", staff: "Review staff", timetable: "Open weekly timetable", "work:Leave": "Decide leave",
  "work:Service request": "Open the requests", "work:Case": "Open cases", "work:Attendance condonation": "Decide condonation", "work:Data to delete": "See the deletion", "work:Policy": "Read the policy", "work:Name correction": "Decide the names", "work:Course plan": "Read the plan" };

// ---- Transport office and drivers ----

const live = () => process.env.NEXUS_TRANSPORT_LIVE_ENABLED === "true", practice = () => process.env.NEXUS_TRANSPORT_SIMULATION_ENABLED === "true";
/** An SOS stays the first thing on the home for an hour after its last signal; the full list is in the transport office. */
export const SOS_MINUTES = 60;

export async function transportHome(scope: Scope, { unread = 0, now = new Date() }: HomeOptions = {}): Promise<HomeView | null> {
  if (scope.role !== "transport") return null;
  const query = workspaceQuery(scope), office = `/transport?${query}`;
  const missing: string[] = [];
  // Today's trips and the SOS desk have to be there; the rest is named when it cannot be read.
  const [centre, sos, drivers, cases, news, changes] = await Promise.all([transportCommandCentre(scope), busSosDesk(scope),
    orMissing("home.driver-requests", officeDriverQueue(scope), { requests: [], messages: [] }, missing, "driver requests"), orMissing("home.cases", caseWork(scope, query), [], missing, "cases"), unread,
    db.query<{ n: number }>(`SELECT count(*)::int AS n FROM transport_bus_change WHERE institution_id=$1 AND seen_at IS NULL AND EXISTS (${transportMemberSql("$2", "'transport'")})`, [scope.institution, scope.account])]);
  const modes = centre?.counts ?? [], total = (m: (typeof modes)[number]) => m.scheduled + m.active + m.completed + m.cancelled;
  const day = modes.find(m => m.mode === "live" && total(m)) ?? modes.find(m => total(m)), problems = modes.reduce((n, m) => n + m.disruptions, 0), overdue = modes.reduce((n, m) => n + m.overdue, 0);
  const alarm = sos.filter(a => now.getTime() - a.signal.getTime() < SOS_MINUTES * 60_000), asks = drivers.requests.filter(r => r.state === "pending").length, unseen = changes.rows[0].n;
  const items = [
    ...overdue ? [item("overdue", `${plural(overdue, "promised update")} overdue`, "Riders were told to expect news by now", office, "danger")] : [],
    ...problems ? [item("problems", `${plural(problems, "bus problem")} open`, "Reported on a trip and not closed", office)] : [],
    ...asks ? [item("leave", `${plural(asks, "driver request")} to decide`, "Leave, or a swap with the backup driver", office)] : [],
    ...workLines(cases),
    ...unseen ? [item("riders", unseen === 1 ? "1 rider changed bus or stop" : `${unseen} riders changed bus or stop`, "Check that the bus still has room", `/transport/buses?${query}`)] : [],
    ...notices(news, query),
  ];
  const second = { label: "Bus list", href: `/transport/buses?${query}` };
  const figures: HomeFigure[] = day && !alarm.length ? [{ label: "On the road", value: day.active, tone: "done" }, { label: "Still to start", value: day.scheduled, tone: "ahead" }, { label: "Finished", value: day.completed, tone: "off" },
    { label: "Cancelled", value: day.cancelled, tone: "open" }] : [];
  const main: HomeMain = alarm.length ? { eyebrow: "SOS now", live: true, title: `SOS from ${alarm[0].vehicle}`, detail: `Last signal at ${clockTime(alarm[0].signal)}${alarm[0].position ? `, near ${alarm[0].position}` : ""}`,
      note: alarm.length > 1 ? `${alarm.length - 1} more in the last hour` : undefined, action: { label: "Open the SOS desk", href: office } }
    : day ? { eyebrow: day.mode === "live" ? "Today's buses" : "Today's practice trips", title: day.active ? `${plural(day.active, "bus", "buses")} on the road` : day.scheduled ? `${plural(day.scheduled, "trip")} still to start` : "Today's trips are done",
      detail: [day.scheduled && day.active && `${day.scheduled} still to start`, day.completed && `${day.completed} finished`, day.cancelled && `${day.cancelled} cancelled`, day.delayed + day.paused > 0 && `${day.delayed + day.paused} late or stopped`].filter(Boolean).join(", ") || "None has started yet",
      action: { label: "Open the transport office", href: office }, second }
    : { eyebrow: "Today's buses", title: "No trips today", detail: "Trips show here on the days buses run.", action: { label: "Open the transport office", href: office }, second };
  return { main, missing, figures, figuresTitle: day?.mode === "live" ? "Trips today" : "Practice trips today", ...cut(items, office), calm: "Nothing else needs you. Bus problems, driver requests and rider changes show here when they do." };
}

type Trip = { id: string; route: string; vehicle: string; departure: Date; state: "scheduled" | "active" | "completed"; today: boolean; mode: "live" | "simulated" };
export async function driverHome(scope: Scope, timezone: string, { unread = 0, now = new Date() }: HomeOptions = {}): Promise<HomeView | null> {
  if (scope.role !== "driver") return null;
  const query = workspaceQuery(scope);
  // The driver's own trips from today on (today's finished ones only for the count), in the modes the college has switched on (the same rule as the bus phone's list).
  const missing: string[] = [];
  const [{ rows }, news, cases] = await Promise.all([db.query<Trip>(`SELECT t.id,r.label AS route,v.label AS vehicle,t.scheduled_departure_at AS departure,t.state,t.mode,t.service_on=(statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AS today FROM transport_trip t
      JOIN transport_route r ON (r.institution_id,r.id)=(t.institution_id,t.route_id) JOIN transport_vehicle v ON (v.institution_id,v.id)=(t.institution_id,t.vehicle_id)
      WHERE t.institution_id=$1 AND t.driver_id=$2 AND t.service_on>=(statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date
        AND (t.state IN ('scheduled','active') OR (t.state='completed' AND t.service_on=(statement_timestamp() AT TIME ZONE 'Asia/Kolkata')::date))
        AND t.mode=ANY($3) AND EXISTS (${transportMemberSql("$2", "'driver'")})
      -- A trip nobody started, two hours after it should have left, no longer stands before the next one.
      ORDER BY t.state='completed' DESC,t.state='active' DESC,t.scheduled_departure_at<clock_timestamp()-interval '2 hours',t.scheduled_departure_at,t.id LIMIT 24`, [scope.institution, scope.account, [...live() ? ["live"] : [], ...practice() ? ["simulated"] : []]]), unread, orMissing("home.cases", caseWork(scope, query), [], missing, "cases")]);
  const open = rows.filter(t => t.state !== "completed"), count = (state: Trip["state"]) => rows.filter(t => t.today && t.state === state).length;
  const figures: HomeFigure[] = [{ label: "On the road", value: count("active"), tone: "done" }, { label: "Still to start", value: count("scheduled"), tone: "ahead" }, { label: "Finished", value: count("completed"), tone: "off" }];
  const [trip, after] = open, second = { label: "In an emergency", href: `/transport/safety?${query}` };
  const main: HomeMain = trip ? { eyebrow: trip.state === "active" ? "Your trip now" : daysAway(trip.departure, now, timezone) === 0 ? "Next trip today" : "Next trip", live: trip.state === "active", title: trip.route,
      detail: `${trip.vehicle} · ${trip.state === "active" ? "started for" : "leaves"} ${dayWord(trip.departure, now, timezone)}, ${clockTime(trip.departure)}${trip.mode === "simulated" ? " · practice trip" : ""}`,
      note: after ? `Then ${after.route}, ${dayWord(after.departure, now, timezone)} at ${clockTime(after.departure)}` : "Start and end the trip on the bus phone", action: { label: trip.state === "active" ? "Open the trip" : "Go to start the trip", href: "/driver" }, second }
    : { eyebrow: "Your trips", title: count("completed") ? "Your trips today are done" : "No trip for you", detail: count("completed") ? "Your next ones show here and on the bus phone." : "The transport office gives you trips. They show here and on the bus phone.", action: { label: "Open the driver screen", href: "/driver" }, second };
  return { main, missing, figures, figuresTitle: "Your trips today", ...cut([...workLines(cases), ...notices(news, query)], `/cases?${query}`), calm: "Nothing else needs you. Messages from the college show here." };
}
