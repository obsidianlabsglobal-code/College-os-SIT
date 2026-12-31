import { calendar, type CalendarItem } from "../calendar";
import { changedClasses, facultyAttendanceWork, notReplaced, timetable } from "../academic-day";
import { studentAssignmentSummaries } from "../assignments";
import { attendanceExceptions } from "../attendance-exceptions";
import { notices, requestNames, requests } from "../connected";
import { myRecords } from "../degree-records";
import { seeExaminations } from "../exam-room";
import { db } from "../db";
import { exams } from "../exams";
import { feeRecords, feeRupees, paymentStatus } from "../fee-office";
import { ownClass } from "../home-staff";
import { teacherGrid, teachingCourses } from "../internal-marks";
import { mentorships } from "../mentoring";
import { localeDateFormat } from "../locale-format";
import { batchVisible } from "../lab-batches";
import { loans } from "../operations";
import type { Scope } from "../scope";
import { pendingStaffCount } from "../staff-join";
import { pendingStudentCount } from "../student-admission";
import { studyMaterials } from "../study-materials";
import { feesOwed, publishedMarks, sentRequests } from "../student-facts";
import type { Answer, Setting } from "./answers";
import { dayWriter, pastTense, plusDays } from "./dates";
import { givenSaid, progressSaid, testNumbers, wentOn } from "./slots";
import { givenOn } from "./work-answers";
import type { Choice, Details } from "./understand";
import { yesNo } from "./yes-no";

// The second half of what the ask box answers: a day's classes and what changed in them, holidays, notices, marks, exam seat, fees, mentor,
// activity points, own requests, and for staff marks not entered and people or requests that wait. Each one reads through the function behind the page
// it links to. An empty record is said to be empty; nothing is worked out or guessed here.

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;
const squash = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, "");
/** Whether a class name ("FIC EEE A", "EEE A · Batch 1") is the one that was said ("eee a", "section a"). */
export function isSection(name: string, said: string) {
  const words = name.split(" · ")[0].toLowerCase().split(/[^a-z0-9]+/).filter(Boolean), letter = /^section ([a-z])$/.exec(said)?.[1];
  return letter ? words.at(-1) === letter : words.join("").endsWith(squash(said));
}
/** The teacher's classes that have started and have no attendance yet, newest first, of the class that was named when one was. */
export async function waitingRolls(scope: Scope, today: string, section?: string) {
  const all = (await facultyAttendanceWork(scope, today)).filter(c => c.state === "published" && ownClass(scope, c));
  return section ? all.filter(c => isSection(c.section, section)) : all;
}

/** A class held in a lab, or for one lab batch: the timetable has no kind of its own for it. */
const isLab = (c: { course: string; room: string; section: string }) => /\b(lab|labs|laboratory|practical)\b/i.test(`${c.course} ${c.room}`) || c.section.includes(" · ");

/** This person's classes that stood on these days and now stand on another: their old day would otherwise say nothing about them. */
async function movedAway(scope: Scope, days: string[]) {
  return (await db.query<{ course: string; section: string; room: string; start: Date; moved_from: Date }>(`SELECT c.name AS course,sec.name AS section,room.name AS room,lower(s.slot) AS start,s.moved_from
    FROM roster r JOIN membership m USING (institution_id,account_id,role) JOIN institution i ON i.id=r.institution_id JOIN class_session s ON (s.institution_id,s.offering_id)=(r.institution_id,r.offering_id)
      JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
      JOIN campus_resource room ON (room.institution_id,room.id)=(s.institution_id,s.room_id)
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL AND s.state IN ('published','conducted') AND ${notReplaced("s")}
      AND ($3='student' AND ${batchVisible("s", "$2")} OR $3='faculty' AND s.faculty_id=$2) AND (s.moved_from AT TIME ZONE i.timezone)::date=ANY($4::date[]) AND (lower(s.slot) AT TIME ZONE i.timezone)::date<>ALL($4::date[])
    ORDER BY s.moved_from,s.id LIMIT 10`, [scope.institution, scope.account, scope.role, days])).rows;
}
/** What changed in classes already read from the person's own timetable and too far away for "what changed" on home. A change made to every
 * week at once is how the class is now, not news. */
async function changedHow(scope: Scope, ids: string[]) {
  if (!ids.length) return new Map<string, "time" | "room" | "updated">();
  const { rows } = await db.query<{ id: string; how: "time" | "room" | "updated" }>(`SELECT s.id,CASE WHEN s.moved_from IS NOT NULL THEN 'time' WHEN EXISTS (SELECT 1 FROM class_room_change x WHERE (x.institution_id,x.session_id,x.to_room_id)=(s.institution_id,s.id,s.room_id)) THEN 'room' ELSE 'updated' END AS how
    FROM class_session s WHERE s.institution_id=$1 AND s.id=ANY($2::uuid[]) AND s.change_reason IS NOT NULL AND s.state<>'cancelled'
      AND NOT EXISTS (SELECT 1 FROM class_session w WHERE (w.institution_id,w.series_id)=(s.institution_id,s.series_id) AND w.id<>s.id AND w.state=s.state AND w.change_reason=s.change_reason)`, [scope.institution, ids]);
  return new Map(rows.map(r => [r.id, r.how]));
}

const part_ = (d: Details) => Boolean(d.at || d.after || d.before || d.nth);

export async function moreAnswers(scope: Scope, choice: Choice, at: Setting): Promise<Answer | null> {
  const d: Details = choice.details, zone = at.timezone;
  const { day: dayText, dayOf, moment: momentText, localDay } = dayWriter(at.today, zone), moment = { format: momentText }, time = localeDateFormat({ timeZone: zone, hour: "numeric", minute: "2-digit" });
  const onDay = (day: string) => day === at.today ? "today" : day === plusDays(at.today, -1) ? "yesterday" : day === plusDays(at.today, 1) ? "tomorrow" : `on ${dayText(day)}`, gone = (day: string) => day < at.today;
  const about = <T extends { course: string }>(rows: T[]) => at.subjects.length ? rows.filter(r => at.subjects.includes(r.course)) : rows;
  const reply = (title: string, source: string, label: string, path: string, summary: string, items: Answer["items"] = [], notes: string[] = []): Answer => ({ title, source, summary, items, notes, link: { label, path } });
  /** Holidays in the college calendar from this day on, to the end of its month or of a later one. */
  const holidays = async (from: string, ahead = 0) => {
    const months = Array.from({ length: ahead + 1 }, (_, n) => n).map(n => { const [y, m] = from.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); });
    const rows = (await Promise.all(months.map(month => calendar(scope, { month, kind: "institution" })))).flat().filter((e: CalendarItem) => e.state === "holiday");
    return [...new Map(rows.map(e => [e.id, { title: e.title, from: localDay(e.at), to: localDay(new Date(e.finish!.getTime() - 1)) }])).values()].filter(e => e.to >= from).sort((a, b) => a.from.localeCompare(b.from));
  };
  const span = (h: { from: string; to: string }) => h.from === h.to ? dayText(h.from) : `${dayText(h.from)} to ${dayText(h.to)}`;
  /** A day's classes as the timetable shows them; a cancelled one with a live one in its place is left out. */
  const classesOn = async (day: string, days: 1 | 7 = 1) => {
    const rows = about(await timetable(scope, day, days));
    return rows.filter(c => c.state !== "cancelled" || !rows.some(o => o.state !== "cancelled" && o.offering_id === c.offering_id && +o.start === +c.start));
  };
  const daily = (day: string) => `/timetable?day=${day}&view=day#class-schedule`;
  const who = (c: { section: string }) => scope.role === "faculty" ? `, ${c.section}` : "";

  /** "Electronics lab" where the subject itself is no lab: only its classes in a lab are meant, and none is said to be none. */
  const labSaid = /\b(labs?|laboratory|practicals?)\b/i.test(at.words) && !at.subjects.some(s => /\b(lab|laboratory|practical)\b/i.test(s));
  switch (choice.key) {
    case "answer:day_marks": {
      const day = d.date ?? at.today, rows = (await classesOn(day)).filter(c => c.state !== "cancelled"), title = `Your attendance ${onDay(day)}`, words = { present: "Present", absent: "Absent", late: "Late", "bus delay excuse": "Excused, your bus was late" };
      const marked = rows.filter(c => c.attendance), absent = marked.filter(c => c.attendance === "absent"), say = (summary: string) => reply(title, "Your timetable and the attendance your teachers marked", "Open that day", daily(day), summary, rows.slice(0, 10).map(c => ({ title: `${time.format(c.start)}, ${c.course}`, detail: c.attendance ? words[c.attendance] : +c.start > +at.now ? "Not started yet" : "Not marked yet" })));
      const went = wentOn(at.words);
      if ((/\bmiss(?:ed)?\b/i.test(at.words) || went) && rows.length) {
        // "What did I miss": the classes marked absent, and what their teachers put up that day.
        const mine = went ? rows : absent, [files, given] = mine.length ? await Promise.all([studyMaterials(scope).then(all => all.filter(m => localDay(m.uploaded_at) === day && mine.some(c => c.offering_id === m.offering))), givenOn(scope, day).then(all => all.filter(a => mine.some(c => c.course === a.course)))]) : [[], []], left = rows.length - marked.length;
        const more = [...files.slice(0, 5).map(m => ({ title: m.title, detail: `${m.subject}. Notes added that day` })), ...given.slice(0, 5).map(a => ({ title: a.title, detail: `${a.course}. Work given that day, due ${momentText(a.deadline)}` }))];
        if (went) more.push(...rows.slice(0, 8).map(c => ({ title: `${time.format(c.start)}, ${c.course}`, detail: c.attendance ? words[c.attendance] : "Not marked yet" })));
        if (went && !absent.length) return reply(`Your classes ${onDay(day)}`, "Your timetable, the attendance your teachers marked and their files", "Open that day", daily(day), `You had ${plural(rows.length, "class")} ${onDay(day)}: ${rows.map(c => c.course).join(", ")}.${given.length ? ` Work given: ${given.map(a => a.title).join(", ")}.` : ""}`, more, ["What was taught is not kept here. Ask your teacher or a classmate."]);
        return reply(`What you missed ${onDay(day)}`, "Your timetable, the attendance your teachers marked and their files", "Open that day", daily(day), absent.length ? `You were absent in ${plural(absent.length, "class")} ${onDay(day)}: ${absent.map(c => c.course).join(", ")}.`
          : marked.length ? `You are not marked absent in any class ${onDay(day)}.` : `No class of ${onDay(day).replace(/^on /, "")} is marked yet.`, [...absent.map(c => ({ title: `${time.format(c.start)}, ${c.course}`, detail: `${c.teacher}. ${c.room}` })), ...more],
          [...left ? [`${plural(left, "class")} ${left === 1 ? "is" : "are"} not marked yet.`] : [], ...absent.length ? ["What was taught is not kept here. Ask your teacher or a classmate."] : []]);
      }
      if (!rows.length) return say(`No class ${day < at.today ? "was" : "is"} on your timetable ${onDay(day)}.`);
      if (!marked.length) return say(`No class of ${onDay(day).replace(/^on /, "")} is marked yet.`);
      return say(`${marked.length} of ${plural(rows.length, "class")} ${onDay(day)} ${marked.length === 1 ? "is" : "are"} marked. ${absent.length ? `You are marked absent in ${absent.map(c => c.course).join(", ")}.` : "You are not marked absent."}`);
    }
    case "answer:day_classes": {
      const day = d.date ?? at.today, source = "Your published timetable", label = "Open Timetable", title = `Your classes ${onDay(day)}`;
      const [whole, free] = await Promise.all([classesOn(day), holidays(day)]), labOnly = labSaid, every = labOnly ? whole.filter(isLab) : whole, holiday = free.find(h => h.from <= day && h.to >= day), all = every.filter(c => c.state !== "cancelled");
      if (holiday) return reply(title, "Your published timetable and the college calendar", label, daily(day), `No classes ${onDay(day)}: it ${gone(day) ? "was" : "is"} a holiday, ${holiday.title}.`);
      // A part of the day, one time, or one class of the day: only that is answered.
      const wall = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }), from = (c: { start: Date }) => wall.format(c.start), to = (c: { finish: Date }) => wall.format(c.finish);
      const spoken = localeDateFormat({ timeZone: "UTC", hour: "numeric", minute: "2-digit" }), clock = (t: string) => spoken.format(new Date(`2026-01-01T${t}:00Z`)), name = `${at.subjects.length === 1 ? `${at.subjects[0]} ` : ""}${labOnly ? "lab" : "class"}`, be = gone(day) ? "was" : "is";
      const line = (c: typeof all[number]) => `${c.course}${who(c)}, ${time.format(c.start)} to ${time.format(c.finish)}, ${c.room}.`, detail = (c: typeof every[number]) => ({ title: `${time.format(c.start)}, ${c.course}${who(c)}`, detail: c.state === "cancelled" ? "Cancelled" : c.room });
      const said = (summary: string, list: typeof every, over = title) => reply(over, source, label, daily(day), summary, list.slice(0, 10).map(detail));
      // Free and busy are the same fact asked two ways; the question that is answered stands above the answer.
      const busy = /\bbusy\b/i.test(at.words), tellFree = (free: boolean, when: string, fact: string, list: typeof every) => { const v = yesNo(at.words, title, `${gone(day) ? "Were" : "Are"} you ${busy ? "busy" : "free"} ${when}?`, free !== busy, fact); return said(v.summary, list, v.title); };
      // "Who took the class": the teacher of the timetable, or who covers for them.
      if (scope.role === "student" && /\b(?:who|whos|yaru|yaaru|kaun|kon|which (?:sir|mam|madam|teacher))\b|ಯಾರು/i.test(at.words)) {
        const some = d.at ? all.filter(c => from(c) <= d.at! && to(c) > d.at!) : d.nth ? [d.nth === "first" ? all[0] : d.nth === "last" ? all.at(-1) : all[d.nth - 1]].filter(c => c !== undefined) : all, by = (c: typeof all[number]) => c.substitute ? `${c.substitute}, in place of ${c.teacher}` : c.teacher, asked = d.at ? ` at ${clock(d.at)}` : "";
        return reply(`Who takes your classes ${onDay(day)}`, source, label, daily(day), some.length ? `${some[0].course}, ${time.format(some[0].start)}: ${by(some[0])}.${some.length > 1 ? ` ${some.slice(1, 4).map(c => `${c.course}, ${time.format(c.start)}: ${by(c)}.`).join(" ")}` : ""}` : `No ${name}${asked} ${be} on your timetable ${onDay(day)}.`,
          some.length ? some.slice(4, 10).map(c => ({ title: `${time.format(c.start)}, ${c.course}`, detail: by(c) })) : every.slice(0, 8).map(c => ({ title: `${time.format(c.start)}, ${c.course}`, detail: c.state === "cancelled" ? "Cancelled" : by(c) })), some.length ? ["This is who the timetable names. A change the office has not entered does not show."] : []);
      }
      // How far today is: over, running and left, by the clock.
      if (day === at.today && all.length && !part_(d) && progressSaid(at.words)) {
        const over = all.filter(c => +c.finish <= +at.now), runs = all.filter(c => +c.start <= +at.now && +c.finish > +at.now), left = all.filter(c => +c.start > +at.now), one = all.length === 1, state = (c: typeof every[number]) => c.state === "cancelled" ? "Cancelled" : +c.finish <= +at.now ? "Over" : +c.start <= +at.now ? `Now, until ${time.format(c.finish)}, ${c.room}` : `Still to come, ${c.room}`;
        const fact = !runs.length && !left.length ? `${one ? `Your ${name} today is over` : `All ${all.length} of your ${labOnly ? "labs" : "classes"} today are over`}. The last one, ${all.at(-1)!.course}, ended at ${time.format(all.at(-1)!.finish)}.`
          : `${one ? "" : `${over.length} of ${plural(all.length, labOnly ? "lab" : "class")} today ${over.length === 1 ? "is" : "are"} over. `}${runs[0] ? `${runs[0].course} is on now, until ${time.format(runs[0].finish)}. ` : ""}${left.length ? `${left.length} left${runs[0] ? " after it" : ""}. The next is ${line(left[0])}` : runs[0] ? "It is the last one." : ""}`;
        return reply("Your classes today", source, label, daily(day), fact.trim(), every.slice(0, 10).map(c => ({ title: `${time.format(c.start)}, ${c.course}${who(c)}`, detail: state(c) })));
      }
      // "Any free hour": the gaps between the day's classes, not whether the whole day is free.
      if ((/\bfree (?:hours?|periods?|time|slots?|class(?:es)?|gap)\b/i.test(at.words) || /\bfree\b/i.test(at.words) && /\b(when|what time|kab|kitne baje|yavaga)\b/i.test(at.words)) && !d.at && !d.after && !d.before && !d.nth && all.length) {
        const gaps: string[] = []; let end = all[0].finish;
        for (const c of [...all].sort((a, b) => +a.start - +b.start)) { if (+c.start - +end >= 30 * 60_000) gaps.push(`${time.format(end)} to ${time.format(c.start)}`); if (c.finish > end) end = c.finish; }
        const v = gaps.length ? yesNo(at.words, title, `Is there free time between your classes ${onDay(day)}?`, true, `Free between your classes ${onDay(day)}: ${gaps.join(", ")}.`) : null;
        return said(v ? v.summary : all.length === 1 ? `You have one class ${onDay(day)}: ${line(all[0])}` : `No free time between your ${all.length} classes ${onDay(day)}. They ${gone(day) ? "ran" : "run"} from ${time.format(all[0].start)} to ${time.format(end)}.`, every, v?.title);
      }
      const free_ = /\b(free|busy)\b/i.test(at.words), ends = /\b(end|ends|over|finish|finishes|close|closes|leave|get over)\b/i.test(at.words), starts = /\b(kitne baje|what time|subah|shuru|start|starts|begin|begins|open|opens|come|reach|go)\b/i.test(at.words);
      if (d.at) {
        const now = all.filter(c => from(c) <= d.at! && to(c) > d.at!), next = all.find(c => from(c) > d.at!);
        if (free_ && all.length) return tellFree(!now.length, `at ${clock(d.at)} ${onDay(day)}`, now.length ? `At ${clock(d.at)} ${onDay(day)}: ${line(now[0])}` : `No ${name} at ${clock(d.at)} ${onDay(day)}.${next ? ` The next one is ${line(next)}` : ""}`, now.slice(1));
        return now.length ? said(`At ${clock(d.at)} ${onDay(day)}: ${line(now[0])}`, now.slice(1)) : said(`No ${name} at ${clock(d.at)} ${onDay(day)}.${next ? ` The next one is ${line(next)}` : ""}`, []);
      }
      const inside = (c: typeof every[number]) => (!d.after || from(c) >= d.after || to(c) > d.after && free_) && (!d.before || from(c) < d.before), held = all.filter(inside), rows = every.filter(inside);
      const part = [d.after && `after ${clock(d.after)}`, d.before && `before ${clock(d.before)}`].filter(Boolean).join(" and ");
      if (d.nth) { const one = d.nth === "first" ? all[0] : d.nth === "last" ? all.at(-1) : all[d.nth - 1];
        // "Is the last class over": yes or no by the clock, never only its time.
        if (one && day === at.today && ends && !/\b(?:when|what time|kab|kitne baje|yavaga)\b/i.test(at.words)) { const done = +one.finish <= +at.now, v = yesNo(at.words, title, `Is ${one.course} over?`, done, done ? `${one.course} ended at ${time.format(one.finish)}.` : `${one.course} ${+one.start <= +at.now ? "is on now, until" : `starts at ${time.format(one.start)} and ends at`} ${time.format(one.finish)}.`); return said(v.summary, [], v.title); }
        return said(one ? `Your ${d.nth === "first" || d.nth === "last" ? d.nth : ["", "", "second", "third", "fourth", "fifth", "sixth", "seventh"][d.nth]} ${name} ${onDay(day)} ${be} ${line(one)}` : all.length ? `You have only ${plural(all.length, "class")} ${onDay(day)}.` : `No ${name} ${be} on your timetable ${onDay(day)}.`, one ? [] : rows); }
      if (all.length && !part && (ends || starts)) { const c = ends ? [...all].sort((a, b) => +a.finish - +b.finish).at(-1)! : all[0]; return said(ends ? `Your last ${name} ${onDay(day)} ends at ${time.format(c.finish)}: ${c.course}${who(c)}, ${c.room}.` : `Your first ${name} ${onDay(day)} is ${line(c)}`, rows); }
      // Everything of that name was cancelled: that is the answer, not an empty timetable.
      if (!held.length && rows.length) return said(rows.length === 1 ? `Your ${name} ${onDay(day)}, ${time.format(rows[0].start)}, ${be} cancelled.` : `All ${rows.length} of your ${at.subjects.length === 1 ? `${name}es` : "classes"} ${onDay(day)} ${gone(day) ? "were" : "are"} cancelled.`, rows);
      // A day without any class at all may simply not be published, so it is never called free.
      if (free_ && all.length) { const when = `${part ? `${part} ` : ""}${onDay(day)}`; return tellFree(!held.length, when, held.length ? `You ${gone(day) ? "had" : "have"} ${plural(held.length, "class")}. The first ${be} ${line(held[0])}` : `No class ${be} on your timetable ${when}.`, rows); }
      if (free_) return said(`No class ${be} on your timetable ${part ? `${part} ` : ""}${onDay(day)}.`, rows);
      if (part) return said(held.length ? `${plural(held.length, "class")} ${part} ${onDay(day)}. The first is ${line(held[0])}` : `No ${name} ${part} ${onDay(day)}.`, rows);
      return reply(title, source, label, daily(day), held.length ? `${plural(held.length, labOnly ? "lab" : "class")} ${onDay(day)}. The first ${be} ${held[0].course}${who(held[0])}, ${time.format(held[0].start)}, ${held[0].room}.` : `No ${name} ${be} on your timetable ${onDay(day)}.`,
        rows.slice(0, 10).map(c => ({ title: `${time.format(c.start)}, ${c.course}${who(c)}`, detail: c.state === "cancelled" ? "Cancelled" : c.room })));
    }
    case "answer:changes": {
      const week = !d.date && /\bweek\b/i.test(at.words), days = d.date ? [d.date] : Array.from({ length: week ? 7 : 2 }, (_, n) => plusDays(at.today, n)), source = "Your published timetable", asked = d.date ? onDay(d.date) : week ? "in the next 7 days" : "today or tomorrow", past = days.every(gone), be = past ? "was" : "is", are = past ? "were" : "are";
      const [whole, changed, free, away] = await Promise.all([classesOn(days[0], days.length === 7 ? 7 : 1).then(async first => days.length === 2 ? [...first, ...await classesOn(days[1])] : first), changedClasses(scope), holidays(days[0], days.some(day => day.slice(0, 7) !== days[0].slice(0, 7)) ? 1 : 0), movedAway(scope, days)]);
      const rows = labSaid ? whole.filter(isLab) : whole;
      const seen = new Map(changed.map(c => [c.id, c.change])), other = await changedHow(scope, rows.filter(c => !seen.has(c.id)).map(c => c.id)), held = rows.filter(c => c.state !== "cancelled");
      type News = { title: string; at: Date; room: string; kind: "cancelled" | "time" | "room" | "updated"; what: string };
      const title = (c: { course: string; section: string }) => `${c.course}${who(c)}`;
      const news: News[] = [...rows.flatMap((c): News[] => { const kind = c.state === "cancelled" ? "cancelled" as const : seen.get(c.id) ?? other.get(c.id); return kind ? [{ title: title(c), at: c.start, room: c.room, kind, what: { cancelled: "cancelled", time: "moved to a new time", room: `in a new room, ${c.room}`, updated: "changed" }[kind] }] : []; }),
        ...about(away).filter(c => !labSaid || isLab(c)).map((c): News => ({ title: title(c), at: c.moved_from, room: c.room, kind: "time", what: `moved to ${moment.format(c.start)}` }))].sort((a, b) => +a.at - +b.at);
      const off = free.filter(h => days.some(day => h.from <= day && h.to >= day)), name = `${at.subjects.length === 1 ? `${at.subjects[0]} ` : ""}${labSaid ? "lab" : "class"}`, plurals = labSaid ? `${name}s` : `${name}es`;
      // "Is it cancelled", "is it moved" and "is the room changed" are three questions. A yes to one is never given for another; what else changed is said after the no.
      const wanted = /\b(?:cancel\w*|called off|off|no class|not (?:there|happening|held))\b/i.test(at.words) ? "cancelled" as const : /\b(?:room|hall|venue)\b/i.test(at.words) ? "room" as const : /\b(?:moved|shifted|rescheduled|postponed|preponed|time)\b/i.test(at.words) ? "time" as const : null;
      const hit = wanted ? news.filter(n => n.kind === wanted) : news, rest = news.filter(n => !hit.includes(n)), tell = (n: News) => `${n.title}, ${moment.format(n.at)}: ${n.what}.`, word = { cancelled: "cancelled", room: "in a new room", time: "moved" };
      const others = !rest.length ? "" : rest.length === 1 ? ` But one ${{ time: "was moved", room: "has a new room", updated: "was changed", cancelled: `${be} cancelled` }[rest[0].kind]}: ${rest[0].title}, ${moment.format(rest[0].at)}${/^moved to a new time|^cancelled|^changed/.test(rest[0].what) ? "" : `, ${rest[0].what}`}.` : ` But ${rest.length} other changes ${are} there. The first: ${tell(rest[0])}`;
      const none = !held.length && !news.length ? `No ${name} ${be} on your timetable ${asked}, so nothing ${be} cancelled.` : `${held.length === 1 && !rest.length ? `Your ${name} ${asked} ${be}` : at.subjects.length === 1 && rest.length ? `Your ${name} ${asked} ${be}` : `None of your ${plurals} ${asked} ${be}`} ${held.length === 1 && !rest.length || at.subjects.length === 1 && rest.length ? "not " : ""}${wanted ? word[wanted] : "cancelled or changed"}.`;
      const person = /\b(sir|mam|madam|maam|teacher|lecturer|faculty)\b/i.test(at.words) && !wanted;
      // "Is it happening" is the same fact as "is it cancelled" the other way round.
      const happens = !wanted && /\b(?:happening|happens|held|conducted|taking place|there)\b/i.test(at.words) && !/\b(?:any ?thing|something|chang\w*)\b/i.test(at.words), quiet = off.length && !week || person;
      const fact = happens ? held.length ? `${held.length === 1 ? `${title(held[0])}, ${moment.format(held[0].start)}, ${held[0].room}` : `${held.length} of your ${plurals} ${are} on your timetable ${asked}`}.${news.length ? ` But ${tell(news[0])}` : ""}` : news.length ? tell(news[0]) : `No ${name} ${be} on your timetable ${asked}.`
        : hit.length === 1 ? `${tell(hit[0])}${rest.length ? ` ${rest.length === 1 ? "One more change is" : `${rest.length} more changes are`} listed below.` : ""}` : hit.length ? `${hit.length} classes ${asked} ${are} ${wanted ? word[wanted] : "cancelled or changed"}. The first: ${tell(hit[0])}` : `${none}${others}`;
      const which = `your ${at.subjects.length === 1 || held.length + news.length === 1 ? name : plurals}`, verb = which.endsWith(name) ? be : are;
      const v = quiet || !held.length && !news.length ? null : yesNo(at.words, "Changes to your classes", happens ? `${verb} ${which} held ${asked}?` : `${verb} ${which} ${asked} ${wanted ? word[wanted] : "changed or cancelled"}?`, happens ? held.length > 0 : hit.length > 0, fact);
      const summary = off.length && !week ? `${dayText(off[0].from <= days[0] ? days[0] : off[0].from)} ${be} a holiday: ${off[0].title}. No classes ${are} held.`
        // Who is on leave is not a student's to see, so what is known of the class is said, never a yes or no about the person.
        : person ? `College OS does not show who is on leave. ${news.length ? tell(news[0]) : held.length ? `${held.length === 1 ? `Your ${name} ${asked} ${be}` : `Your ${held.length} classes ${asked} ${are}`} as planned on the timetable.` : `No ${name} ${be} on your timetable ${asked}.`}` : v?.summary ?? fact;
      const list = news.length ? [...hit, ...rest].map(n => ({ title: n.title, detail: `${moment.format(n.at)}, ${n.room}. ${n.what[0].toUpperCase()}${n.what.slice(1)}` })) : held.map(c => ({ title: title(c), detail: `${moment.format(c.start)}, ${c.room}. As planned` }));
      return reply(v?.title ?? "Changes to your classes", source, "Open Timetable", daily(days[0]), summary, list.slice(0, 8));
    }
    case "answer:holiday": {
      const from = d.date ?? at.today, all = await holidays(from, 3), source = "The college calendar", label = "Open Calendar", items = (list: typeof all) => list.slice(0, 8).map(h => ({ title: h.title, detail: span(h) }));
      const path = `/calendar?month=${from.slice(0, 7)}`, next = all.find(h => h.to > from || !d.date);
      if (d.festival && !d.date) {
        const stem = d.festival.slice(0, 5), named = (await db.query<{ title: string; from: string; to: string }>(`SELECT e.title,to_char(e.starts_on,'YYYY-MM-DD') AS from,to_char(e.ends_on,'YYYY-MM-DD') AS to FROM calendar_entry e
          WHERE e.institution_id=$1 AND e.kind='holiday' AND e.withdrawn_at IS NULL AND e.ends_on>=$4::date-400 AND e.title ILIKE '%'||$5||'%' AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
          ORDER BY e.starts_on LIMIT 8`, [scope.institution, scope.account, scope.role, at.today, stem])).rows, coming = named.filter(e => e.to >= at.today), last = named.filter(e => e.to < at.today).at(-1), word = d.festival[0].toUpperCase() + d.festival.slice(1);
        // Asked in the past tense, or gone a short while ago with no next one entered: the one that was.
        if (last && (pastTense.test(at.words.toLowerCase()) || !coming.length && last.to >= plusDays(at.today, -60))) return reply(`${word} holiday`, source, label, `/calendar?month=${last.from.slice(0, 7)}`, `${last.title} was ${span(last)}.`, items(coming), coming.length ? [] : ["The next one is not in the college calendar yet."]);
        return { ...coming[0] ? { on: coming[0].from } : {}, ...reply(`${word} holiday`, source, label, coming[0] ? `/calendar?month=${coming[0].from.slice(0, 7)}` : path, coming[0] ? `${coming[0].title}, ${span(coming[0])}.` : `No holiday called ${word} is in the college calendar yet.`, items(coming.slice(1)), coming[0] || !all[0] ? [] : [`The next holiday is ${all[0].title}, ${span(all[0])}.`]) };
      }
      if (!d.date) {
        const [y, m] = at.today.split("-").map(Number), before = /\b(last|previous|past) month\b/i.test(at.words), coming = /\b(next|coming) month\b/i.test(at.words), wanted = coming ? new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7) : at.today.slice(0, 7);
        const spoken = /\b(jan|feb|mar|apr|may|june?|july?|aug|sep|oct|nov|dec)(?:uary|ruary|ch|il|ust|tember|ober|ember)?\b/i.exec(at.words)?.[1].slice(0, 3).toLowerCase();
        if (spoken) {
          const n = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(spoken) + 1, back = (m - n + 12) % 12, named = `${back > 0 && (back <= 2 || pastTense.test(at.words.toLowerCase())) ? n > m ? y - 1 : y : n < m ? y + 1 : y}-${String(n).padStart(2, "0")}`, name = new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", month: "long", year: "numeric" }).format(new Date(`${named}-02T00:00:00Z`));
          // The whole month, also the part that is over: "holidays in december" on the 29th has the ones already had.
          const there = await holidays(`${named}-01`);
          return reply(`Holidays in ${name}`, source, label, `/calendar?month=${named}`, there.length ? `${plural(there.length, "holiday")} in ${name}. ${there[0].title}, ${span(there[0])}.` : `No holiday is recorded for ${name}.`, items(there.slice(1)));
        }
        if (before) { const named = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7), there = await holidays(`${named}-01`); return reply("Holidays last month", source, label, `/calendar?month=${named}`, there.length ? `${plural(there.length, "holiday")} last month.` : "No holiday is recorded for last month.", items(there)); }
        const month = /\bmonth\b/i.test(at.words) ? all.filter(h => h.from.slice(0, 7) <= wanted && h.to.slice(0, 7) >= wanted) : null;
        if (month && coming) return reply("Holidays next month", source, label, `/calendar?month=${wanted}`, month.length ? `${plural(month.length, "holiday")} next month.` : "No holiday is recorded for next month.", items(month));
        if (month) return reply("Holidays this month", source, label, path, month.length ? `${plural(month.length, "holiday")} left this month.` : "No more holidays are recorded for this month.", items(month));
        return { ...reply("Next holiday", source, label, path, all.length ? `${all[0].title}, ${span(all[0])}.` : "No holiday is recorded in the college calendar for the next three months.", items(all.slice(1))), ...all.length ? { on: all[0].from } : {} };
      }
      const holiday = all.find(h => h.from <= from && h.to >= from), held = holiday ? [] : (await classesOn(from)).filter(c => c.state !== "cancelled"), be = gone(from) ? "was" : "is";
      // "Is there college tomorrow" is the same question the other way round, so its yes and no are turned.
      const open = /\b(?:college|class(?:es)?)\b/i.test(at.words) && !/\b(?:holiday|closed|chh?utt?i|leave|raj[ae]\w*|off|no (?:college|class))\b/i.test(at.words), upcoming = next && next !== holiday && next.from > at.today ? [`The next holiday is ${next.title}, ${span(next)}.`] : [];
      const classes = held.length ? `You ${gone(from) ? "had" : "have"} ${plural(held.length, "class")}, the first at ${time.format(held[0].start)}.` : `No class ${be} on your timetable that day either.`;
      // No holiday and no class: whether there is college is not known, so the two facts stand without a yes.
      const v = open ? holiday || held.length ? yesNo("", "", `${be} there college ${onDay(from)}?`, !holiday, holiday ? `${dayText(from)} ${be} a holiday: ${holiday.title}.` : `${classes} No holiday is recorded for ${dayText(from)}.`) : { title: `College ${onDay(from)}`, summary: `No holiday is recorded for ${dayText(from)}. ${classes}` }
        : holiday ? yesNo("", "", `${be} it a holiday ${onDay(from)}?`, true, `${dayText(from)} ${be} a holiday: ${holiday.title}.`) : { title: `${gone(from) ? "Was" : "Is"} it a holiday ${onDay(from)}?`, summary: `No holiday is recorded for ${dayText(from)}. ${classes}` };
      return reply(v.title, "The college calendar and your published timetable", label, path, v.summary, [], upcoming);
    }
    case "answer:notices": {
      const everyone = await notices(scope, "published", d.sender ? 100 : 20), wanted = d.sender && { principal: "principal", hod: "hod", office: "admin", teacher: "faculty" }[d.sender];
      const by = wanted ? new Set((await db.query<{ id: string }>("SELECT id FROM notice WHERE institution_id=$1 AND author_role=$2 AND id=ANY($3::uuid[])", [scope.institution, wanted, everyone.map(n => n.id)])).rows.map(n => n.id)) : null;
      const rows = by ? everyone.filter(n => by.has(n.id) && (d.sender !== "teacher" || !at.subjects.length || at.subjects.some(s => n.audience.startsWith(s)))) : everyone, person = d.sender && { principal: "the principal", hod: "your department head", office: "the office", teacher: at.subjects.length === 1 ? `your ${at.subjects[0]} teacher` : "your teachers" }[d.sender];
      const unread = rows.filter(n => n.unread).length, source = "Notices sent to you", label = "Open Notices", week = /\bweek\b/i.test(at.words), on = d.date ?? (/\btoday/i.test(at.words) ? at.today : null), today = on ? rows.filter(n => localDay(n.published_at!) === on) : null, when = on ? onDay(on) : "";
      if (!rows.length && person) return reply(`Notices from ${person}`, source, label, "/notices", `No notice from ${person} has been sent to you.`);
      if (!rows.length) return reply("Notices", source, label, "/notices", "No notice has been sent to you yet.");
      const newest = rows[0], line = `${newest.title}, ${moment.format(newest.published_at!)}.`;
      return reply(person ? `Notices from ${person}` : "Notices", source, label, "/notices", today ? today.length ? `${plural(today.length, "notice")} ${when}. The newest is ${today[0].title}, ${moment.format(today[0].published_at!)}.` : `No notice${person ? ` from ${person}` : ""} ${when}. The newest of all is ${line}` : `${unread ? `${unread === 20 ? "20 or more" : unread} you have not opened. ` : "Nothing new. "}The newest is ${line}`,
        (today?.length ? today : week ? rows.filter(n => +n.published_at! > +at.now - 7 * 86_400_000) : rows).slice(0, 5).map(n => ({ title: n.title, detail: `${n.unread ? "New. " : ""}${n.audience}, ${moment.format(n.published_at!)}` })));
    }
    case "answer:sent_work": {
      const work = about(await studentAssignmentSummaries(scope)), said = d.about ?? [], source = "Your published assignments", label = "Open Assignments", bits = (title: string) => title.toLowerCase().split(/[^\p{L}\p{N}]+/u);
      const named = said.length ? work.filter(a => said.every(w => bits(a.title).some(b => b === w || w.length >= 4 && b.startsWith(w) || b.length >= 4 && w.startsWith(b)))) : work, where = at.subjects.length ? ` in ${at.subjects.join(" or ")}` : "";
      const line = (a: typeof work[number]) => a.submitted ? "Sent" : a.accepting ? `Not sent. Due ${moment.format(a.deadline)}` : `Not sent. It closed ${moment.format(a.deadline)}`;
      if (!named.length) return reply("What you have sent", source, label, "/assignments", said.length && work.length ? `No assignment with “${said.join(" ")}” in its name is published for you${where}.` : `No assignment is published for you${where} yet.`, work.slice(-6).reverse().map(a => ({ title: a.title, detail: line(a) })));
      const sent = named.filter(a => a.submitted);
      const one = named.length === 1 ? yesNo(at.words, "What you have sent", `Have you sent ${named[0].title}?`, named[0].submitted, `${named[0].title}, ${named[0].course}: ${line(named[0]).replace(/^./, c => c.toLowerCase())}.`) : null;
      return reply(one?.title ?? "What you have sent", source, label, "/assignments", one ? one.summary : `You have sent ${sent.length} of ${plural(named.length, "assignment")}${where}.`,
        named.length === 1 ? [] : [...named].reverse().slice(0, 8).map(a => ({ title: a.title, detail: line(a) })));
    }
    case "answer:marks": {
      const all = about(await publishedMarks(scope));
      // One mark by its name ("lab 1", "quiz 2"): that one, or that none of that name is published. Never the latest one instead.
      if (d.about?.length) {
        const [kind, number] = d.about, named = all.filter(m => { const bits = m.name.toLowerCase().split(/[^\p{L}\p{N}]+|(?<=\p{L})(?=\p{N})/u); return bits.some(b => b.startsWith(kind) || b.length >= 3 && kind.startsWith(b)) && bits.some(b => /^\d+$/.test(b) && Number(b) === Number(number)); }), [one] = named, called = `${kind} ${number}`;
        return reply(`Your marks in ${called}`, "Marks your teachers have published", one && !one.internal ? "Open Assessment history" : "Open Internal marks", one && !one.internal ? "/history" : "/marks", one ? `${one.course}, ${one.name}: ${one.marks}.` : `No mark called “${called}” is published for you${at.subjects.length ? ` in ${at.subjects.join(" or ")}` : ""} yet.`,
          (one ? named.slice(1) : all).slice(0, 8).map(m => ({ title: `${m.course}, ${m.name}`, detail: m.marks })), !one && all.length ? ["The marks that are published are listed below."] : []);
      }
      const onlyInternal = /\b(ia|cie|internals?)\b/i.test(at.words), test = d.test;
      // "Total internal marks": what is published so far, added for each subject. Not a final figure, and it says so.
      if (/\b(total|altogether|overall|sum)\b/i.test(at.words) && !test) {
        const sums = new Map<string, [number, number]>();
        for (const m of all.filter(m => m.internal)) { const n = /^([\d.]+) of ([\d.]+)$/.exec(m.marks); if (n) { const [got, most] = sums.get(m.course) ?? [0, 0]; sums.set(m.course, [got + Number(n[1]), most + Number(n[2])]); } }
        const lines = [...sums].map(([course, [got, most]]) => ({ title: course, detail: `${Math.round(got * 100) / 100} of ${Math.round(most * 100) / 100}` }));
        return reply("Your internal marks so far", "Marks your teachers have published", "Open Internal marks", "/marks", lines.length ? `Published so far: ${lines.slice(0, 2).map(l => `${l.title}, ${l.detail}`).join("; ")}.` : `No internal marks are published for you${at.subjects.length ? ` in ${at.subjects.join(" or ")}` : ""} yet.`, lines.slice(2), lines.length ? ["This only adds the tests that are published. It is not the final internal mark."] : []);
      }
      const rows = (onlyInternal ? all.filter(m => m.internal) : all).filter(m => !test || testNumbers(m.name).includes(test)), [last] = rows;
      // "My highest in internals" is not the latest one: ranked by how much of the maximum it is.
      const edge = /\b(highest|best|most|lowest|least|worst|low)\b/i.exec(at.words)?.[1].toLowerCase(), scored = edge ? rows.flatMap(m => { const n = /^([\d.]+) of ([\d.]+)$/.exec(m.marks); return n ? [{ m, part: Number(n[1]) / Number(n[2]) }] : []; }).sort((a, b) => /highest|best|most/.test(edge) ? b.part - a.part : a.part - b.part) : [];
      if (scored.length) return reply("Your marks", "Marks your teachers have published", "Open Internal marks", "/marks", `${scored.length === 1 ? "Your only published mark" : `${/highest|best|most/.test(edge!) ? "Highest" : "Lowest"} of ${scored.length} published marks`}: ${scored[0].m.course}, ${scored[0].m.name}: ${scored[0].m.marks}.`, scored.slice(1, 9).map(({ m }) => ({ title: `${m.course}, ${m.name}`, detail: m.marks })));
      if (last && /\b(?:when|kab|yavaga|yaavaga)\b/i.test(at.words)) return reply("Your marks", "Marks your teachers have published", "Open Internal marks", "/marks", `When a teacher puts up marks is not known here. The latest ones: ${last.course}, ${last.name}: ${last.marks}.`, rows.slice(1, 9).map(m => ({ title: `${m.course}, ${m.name}`, detail: m.marks })), ["You get an alert when new marks are up."]);
      return reply("Your marks", "Marks your teachers have published", "Open Internal marks", "/marks", last ? `Latest: ${last.course}, ${last.name}: ${last.marks}.` : `No ${onlyInternal ? "internal marks are" : "marks are"} published${test ? ` in test ${test}` : ""} for you${at.subjects.length ? ` in ${at.subjects.join(" or ")}` : ""} yet.`,
        rows.slice(1, 9).map(m => ({ title: `${m.course}, ${m.name}`, detail: m.marks })), last && /\bpass/i.test(at.words) ? ["Whether you pass is decided by your college and VTU. Exam eligibility shows where you stand."] : []);
    }
    case "answer:seat": {
      const every = about((await exams(scope)).filter(e => e.state === "published" && e.finish > at.now)), rows = every.filter(e => !d.date || localDay(e.start) === d.date).slice(0, 4), [first] = rows, source = "Published exam sittings and seating";
      const place = (room: string) => room === seeExaminations ? "Your seat is being changed. Look at Examinations again before the exam" : room;
      if (!first && every[0]) return reply("Your exam seat", source, "Open Examinations", "/exams", `No exam${at.subjects.length ? ` of ${at.subjects.join(" or ")}` : ""} is published for you ${onDay(d.date!)}. The next one: ${every[0].course}, ${moment.format(every[0].start)}: ${place(every[0].room)}.`);
      if (!first) return reply("Your exam seat", source, "Open Examinations", "/exams", `No exam${at.subjects.length ? ` of ${at.subjects.join(" or ")}` : ""} is published for you yet, so there is no seat.`);
      return reply("Your exam seat", source, "Open Examinations", "/exams", `${first.course}, ${moment.format(first.start)}: ${place(first.room)}.`, rows.slice(1).map(e => ({ title: `${e.course}, ${moment.format(e.start)}`, detail: place(e.room) })),
        first.room === seeExaminations || /, seat \d+$/.test(first.room) ? [] : ["No seat number is published for this exam. This is its room."]);
    }
    case "answer:fees": {
      const every = await feesOwed(scope), kind = d.fee, of = <T extends { label: string }>(list: T[]) => kind ? list.filter(f => f.label.toLowerCase().includes(kind.slice(0, 4))) : list, rows = of(every.all), open = of(every.open), owed = kind ? open.reduce((n, f) => n + f.amount_paise - f.reconciled_paise, 0) : every.paise, source = "The college office's fee records", label = "Open Your fees";
      if (kind && !rows.length && every.all.length) return reply("Your fees", source, label, "/finance", `No ${kind} fee is recorded here for you.`, every.open.slice(0, 5).map(f => ({ title: f.label, detail: `${feeRupees(f.amount_paise - f.reconciled_paise)}, due ${dayText(f.due_on)}` })), every.open.length ? ["These are the fees that are recorded and not paid yet."] : []);
      if (!rows.length) return reply("Your fees", source, label, "/finance", "No fee record is kept here for you. Ask the college office what you owe.");
      return { ...open[0] ? { on: open[0].due_on } : {}, ...reply("Your fees", source, label, "/finance", open.length ? `${feeRupees(owed)} is not paid yet. ${open[0].label} is ${open[0].due_on < at.today ? "past its date, " : "due "}${dayText(open[0].due_on)}.` : `Every ${kind ? `${kind} ` : ""}fee recorded here is paid.`,
        rows.slice(0, 8).map(f => ({ title: f.label, detail: `${feeRupees(f.amount_paise)}, due ${dayText(f.due_on)}. ${paymentStatus(f.amount_paise, f.reconciled_paise)}` })), ["Only payments the office has matched are counted, so a payment made today may not show yet.", .../\breceipts?\b/i.test(at.words) ? ["The page lists each matched payment. A receipt comes from the college's fee system or office."] : []]) };
    }
    case "answer:due_work": {
      const only = /\b(assignments?|homework|hw|submit|submission)\b/i.test(at.words), week = /\bweek\b/i.test(at.words), end = d.date ?? (week ? plusDays(at.today, 7) : "9999-12-31"), start = d.date && d.date !== at.today ? d.date : at.today;
      const [work, fees, borrowed] = await Promise.all([studentAssignmentSummaries(scope), only ? [] : feeRecords(scope), only ? [] : loans(scope)]);
      // "C worksheet last date": the work with that word in its name, also when it is sent or closed.
      const where = at.subjects.length ? ` in ${at.subjects.join(" or ")}` : "";
      const said = d.about ?? [], bits = (title: string) => title.toLowerCase().split(/[^\p{L}\p{N}]+/u), named = said.length ? about(work).filter(a => said.every(w => bits(a.title).some(b => b === w || w.length >= 4 && b.startsWith(w) || b.length >= 4 && w.startsWith(b)))) : [];
      if (said.length) return { ...named[0] ? { on: localDay(named[0].deadline) } : {}, ...reply("What is due", "Your published assignments", "Open Assignments", "/assignments", named.length ? `${named[0].title}, ${named[0].course}: ${named[0].submitted ? "you have sent it. It" : named[0].accepting ? "it" : "it closed. It"} ${named[0].accepting ? "is" : "was"} due ${moment.format(named[0].deadline)}.` : `No assignment with “${said.join(" ")}” in its name is published for you${where}.`,
        named.slice(1, 6).map(a => ({ title: a.title, detail: `${a.course}. Due ${moment.format(a.deadline)}` }))) };
      // "What homework did sir give today": what was put up that day, not what is due on it.
      if (d.date && d.date <= at.today && givenSaid(at.words)) {
        const given = about(await givenOn(scope, d.date));
        return reply(`Work given ${onDay(d.date)}`, "Your published assignments", "Open Assignments", "/assignments", given.length ? `${given[0].title}, ${given[0].course}, due ${moment.format(given[0].deadline)}.` : `No assignment${where} was put up here ${onDay(d.date)}. Homework that was only told in class is not kept here.`, given.slice(1, 6).map(a => ({ title: a.title, detail: `${a.course}. Due ${moment.format(a.deadline)}` })));
      }
      // "Last date for signals lab", where the lab is no subject of its own: only the work with a lab's name on it.
      const mine = about(work).filter(a => !labSaid || /\b(?:labs?|laboratory|practicals?|experiments?|records?|observations?|journals?)\b/i.test(a.title));
      if (labSaid && !mine.some(a => !a.submitted && a.accepting)) return reply("What is due", "Your published assignments", "Open Assignments", "/assignments", `No lab work${where} is open.`, mine.slice(-4).reverse().map(a => ({ title: a.title, detail: `${a.submitted ? "Sent" : "Not sent"}. It was due ${moment.format(a.deadline)}` })));
      const rows = [...mine.filter(a => !a.submitted && a.accepting).map(a => ({ title: a.title, day: localDay(a.deadline), detail: `${a.course}. Due ${moment.format(a.deadline)}` })),
        ...at.subjects.length ? [] : [...fees.filter(f => f.reconciled_paise < f.amount_paise).map(f => ({ title: `Fee: ${f.label}`, day: f.due_on, detail: `${feeRupees(f.amount_paise - f.reconciled_paise)}. Due ${dayText(f.due_on)}` })),
          ...borrowed.filter(l => !l.returned_at).map(l => ({ title: `Return ${l.item}`, day: l.due_on, detail: `${l.overdue ? "Was due" : "Due"} ${dayText(l.due_on)}` }))]].sort((a, b) => a.day.localeCompare(b.day));
      const due = rows.filter(r => r.day <= end && (r.day >= start || !d.date)), late = rows.filter(r => r.day < at.today).length, when = d.date ? ` ${onDay(d.date)}` : week ? " in the next 7 days" : "";
      return { ...due[0] ? { on: due[0].day } : {}, ...reply("What is due", only ? "Your published assignments" : "Your published assignments, the office's fee records and your library loans", "Open Assignments", "/assignments",
        due.length ? `${due[0].title} is first. ${due[0].detail.replace(/^.*?((?:Was d|D)ue )/, "$1")}.` : `Nothing is due${where}${when}.`, due.slice(0, 8).map(({ title, detail }) => ({ title, detail })), late && d.date ? [`${plural(late, "thing")} from before today ${late === 1 ? "is" : "are"} still open.`] : []) };
    }
    case "answer:mentor": {
      const [mine] = await mentorships(scope), source = "The college's mentor list";
      return reply("Your mentor", source, "Open Mentoring", "/mentoring", mine ? `${mine.mentor} is your mentor.` : "No mentor is recorded for you here. Ask your HOD or the college office who it is.", [], mine ? ["Goals and notes from your meetings are on the Mentoring page."] : []);
    }
    case "answer:activity_points": {
      const mine = await myRecords(scope, "activity"), sum = (state: string, points: "points_awarded" | "points_claimed") => (mine?.entries ?? []).filter(e => e.state === state).reduce((n, e) => n + (e[points] ?? 0), 0);
      if (!mine) return null;
      const done = sum("approved", "points_awarded"), waiting = sum("submitted", "points_claimed");
      return reply("Your activity points", "Your activity record, checked by your teachers", "Open Activity points", "/activity-points", `${done} of ${mine.target} points approved. ${done >= mine.target ? "You have what VTU needs." : `${mine.target - done} still needed.`}${waiting ? ` ${waiting} more are waiting to be checked.` : ""}`,
        mine.entries.slice(0, 6).map(e => ({ title: e.title, detail: e.state === "approved" ? `${e.points_awarded} points approved` : e.state === "returned" ? "Sent back to you. Open it to see why" : "Waiting to be checked" })), mine.targetSet ? [] : ["The target is 100 for a student who joined in the first year. Change it on the page if you joined later."]);
    }
    case "answer:requests": {
      // The kind that was named, or that none was sent: how another request stands is no answer about this one.
      const every = await sentRequests(scope), [kind] = d.about ?? [], names: Record<string, [string, (r: typeof every[number]) => boolean]> = { BONAFIDE: ["bonafide certificate", r => r.title === requestNames.enrollment_letter], CERTIFICATE: ["certificate", r => r.title === requestNames.enrollment_letter],
        LEAVE: ["leave letter", r => /^leave\b/i.test(r.title)], PERMISSION: ["permission letter", r => /^permission\b/i.test(r.title)], LETTER: ["letter", r => r.href !== "/requests" || r.title === requestNames.enrollment_letter] };
      const word = { BONAFIDE: /bonafide|enrol/i, CERTIFICATE: /certificate|bonafide|enrol/i, LEAVE: /leave/i, PERMISSION: /permission/i, LETTER: /letter/i } as Record<string, RegExp>;
      const rows = kind ? every.filter(r => names[kind][1](r) || r.said !== undefined && word[kind].test(r.said)) : every, [last] = rows, tell = (r: typeof every[number]) => `${r.title === "Request" && r.said ? `“${r.said.slice(0, 60)}”` : r.title}, sent ${dayOf(r.at)}: ${r.state[0].toLowerCase()}${r.state.slice(1)}.`;
      // "Was my leave approved" may mean days the department head was asked to excuse: the newest of the two answers it.
      if (kind === "LEAVE") {
        const [asked] = (await attendanceExceptions(scope)).sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
        if (asked && !(last && new Date(last.at).getTime() > asked.created_at.getTime())) {
          const days = asked.starts_on === asked.ends_on ? dayText(asked.starts_on) : `${dayText(asked.starts_on)} to ${dayText(asked.ends_on)}`;
          return reply("Your absence request", "What you asked your department head to excuse", "Open Attendance exceptions", "/attendance-exceptions",
            `${{ requested: "Not answered yet", approved: "Approved", declined: "Not approved" }[asked.state as string] ?? "Taken back"}: ${days}.${asked.state !== "approved" && asked.decision_reason ? ` ${asked.decision_reason.slice(0, 140)}` : ""}`, last ? [{ title: last.title, detail: last.state }] : []);
        }
      }
      return reply("Your requests", "What you sent to the office", "Open Service requests", "/requests", last ? `${tell(last)}${last.note ? ` ${last.note.slice(0, 140)}` : ""}` : `You have not sent the office a request${kind ? ` for a ${names[kind][0]}` : ""} yet.`, rows.slice(1, 6).map(r => ({ title: r.title, detail: r.state })), !last && every[0] ? [`Your last request: ${tell(every[0])}`] : []);
    }
    case "answer:marks_missing": {
      const courses = (await teachingCourses(scope)).filter(c => c.phase === "current" && !c.retired).slice(0, 12), grids = await Promise.all(courses.map(c => teacherGrid(scope, c.offering_id)));
      const rows = grids.flatMap(g => g ? g.assessments.filter(a => !a.published_at || g.students.some(s => !s.entries[a.id])).map(a => { const left = g.students.filter(s => !s.entries[a.id]).length;
        return { title: `${a.name}, ${g.course.course}, ${g.course.section}`, left, detail: left ? `${left} of ${plural(g.students.length, "student")} not entered` : "All entered, not published yet" }; }) : []).sort((a, b) => b.left - a.left);
      const missing = rows.filter(r => r.left), none = grids.filter(g => g && !g.assessments.length).length;
      return reply("Marks not entered", "The marks sheets of the classes you teach", "Open Internal marks", "/marks", missing.length ? `${plural(missing.length, "test")} with marks to enter. ${missing[0].title}: ${missing[0].detail}.` : rows.length ? `Every mark is entered. ${plural(rows.length, "test")} not published yet.` : grids.length && none < grids.length ? "Every mark of the tests you set up is entered and published." : "You have not set up a test yet, so no marks are missing.",
        rows.slice(0, 8).map(({ title, detail }) => ({ title, detail })), none && none < grids.length ? [`${plural(none, "class")} of yours ${none === 1 ? "has" : "have"} no test set up yet.`] : []);
    }
    case "answer:join_waiting": {
      const [students, people] = await Promise.all([pendingStudentCount(scope), pendingStaffCount(scope)]), office = scope.role === "admin", staffFirst = office && /\b(staff|teachers?|faculty)\b/i.test(at.words);
      const parts = [...students ? [plural(students, "student")] : [], ...people ? [`${people} staff`] : []];
      return reply("Waiting to join", office ? "Students and staff who asked to join" : "Students who asked to join your classes", staffFirst || !students && people ? "Open Staff approvals" : "Open Student approvals", staffFirst || !students && people ? "/approvals/staff" : "/approvals/students",
        parts.length ? `${parts.join(" and ")} ${students + people === 1 ? "is" : "are"} waiting for a yes or no.` : "Nobody is waiting to join.", office && students && people ? [{ title: "Students", detail: `${students} waiting` }, { title: "Staff", detail: `${people} waiting` }] : []);
    }
    case "answer:requests_waiting": {
      const rows = (await requests(scope, "all", { open: true })).sort((a, b) => +a.created_at - +b.created_at), free = rows.filter(r => !r.assigned_to).length, mine = rows.filter(r => r.assigned_to === scope.account).length;
      return reply("Requests waiting", "Service requests to the office", "Open Service requests", "/requests", rows.length ? `${plural(rows.length, "request")} waiting. ${free ? `${free} ${free === 1 ? "has" : "have"} no owner. ` : ""}${mine ? `${mine} ${mine === 1 ? "is" : "are"} yours. ` : ""}The oldest is from ${dayOf(rows[0].created_at)}.` : "No request is waiting.",
        rows.slice(0, 5).map(r => ({ title: r.description.slice(0, 80), detail: `${dayOf(r.created_at)}. ${r.assignee ?? "No owner yet"}` })));
    }
  }
  return null;
}
