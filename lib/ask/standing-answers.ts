import { batchVisible } from "../lab-batches";
import { attendancePercentage, meetsMinimum } from "../attendance-math";
import { notReplaced, timetable } from "../academic-day";
import { teacherInsights } from "../attendance-insights";
import { corrections } from "../corrections";
import { db } from "../db";
import { localeDateFormat } from "../locale-format";
import { mentorships } from "../mentoring";
import { officeDirectory } from "../office-directory";
import type { Scope } from "../scope";
import { ownEligibility } from "../see-eligibility";
import { myLeave } from "../staff-leave";
import { semesterJoin, semesterNotes } from "../semester-dates";
import type { Answer, Setting } from "./answers";
import { dayWriter, plusDays } from "./dates";
import { notHeld } from "./not-held";
import type { Choice } from "./understand";

// Where a person stands: whether attendance and marks are enough for the exam, who teaches them, when the semester ends, what became of a
// correction, and for a teacher one student of theirs. Read through the page's own readers, or with the page's own rule where a page
// shows the same thing without a reader. Nothing is worked out that the page would not say.

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;
const names = (list: string[]) => list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;

export type Absence = { id: string; course: string; start: Date };
/** The classes where this student is marked absent now and may ask for a correction, newest first: the same rule as requestCorrection (lib/corrections.ts). */
export async function openAbsences(scope: Scope, subjects: string[], day?: string): Promise<Absence[]> {
  if (scope.role !== "student") return [];
  return (await db.query<Absence>(`SELECT s.id,c.name AS course,lower(s.slot) AS start FROM roster r JOIN membership mm USING (institution_id,account_id,role)
      JOIN class_session s ON (s.institution_id,s.offering_id)=(r.institution_id,r.offering_id) JOIN institution i ON i.id=s.institution_id
      JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN class_attendance_mark m ON (m.institution_id,m.session_id)=(s.institution_id,s.id) AND m.student_id=$2 AND m.status='absent'
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL AND mm.ended_at IS NULL AND s.state='conducted'
      AND m.revision=(SELECT max(v.revision) FROM class_attendance_revision v WHERE (v.institution_id,v.session_id)=(s.institution_id,s.id))
      AND NOT EXISTS (SELECT 1 FROM attendance_correction k WHERE (k.institution_id,k.session_id,k.student_id)=(s.institution_id,s.id,$2) AND k.status='submitted')
      AND (cardinality($3::text[])=0 OR c.name=ANY($3)) AND ($4::date IS NULL OR (lower(s.slot) AT TIME ZONE i.timezone)::date=$4)
    ORDER BY lower(s.slot) DESC,s.id LIMIT 8`, [scope.institution, scope.account, subjects, day ?? null])).rows;
}

/** Who teaches each of the student's subjects now, as their timetable names them; a subject without a class nearby shows who is on its roll. */
async function ownTeachers(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<{ course: string; teachers: string[] }>(`SELECT c.name AS course,coalesce(nullif(ARRAY(SELECT DISTINCT coalesce(s.teacher_pending,u.name) FROM class_session s JOIN "user" u ON u.id=s.faculty_id
        WHERE (s.institution_id,s.offering_id)=(r.institution_id,r.offering_id) AND s.state IN ('published','conducted') AND lower(s.slot) BETWEEN now()-interval '30 days' AND now()+interval '30 days' AND ${notReplaced("s")} AND ${batchVisible("s", "$2")} ORDER BY 1),'{}'),
      ARRAY(SELECT u.name FROM roster t JOIN membership tm USING (institution_id,account_id,role) JOIN "user" u ON u.id=t.account_id
        WHERE (t.institution_id,t.offering_id)=(r.institution_id,r.offering_id) AND t.role='faculty' AND t.ended_at IS NULL AND tm.ended_at IS NULL ORDER BY 1)) AS teachers
    FROM roster r JOIN membership m USING (institution_id,account_id,role) JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) ${semesterJoin("o")}
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL AND m.ended_at IS NULL AND o.retired_at IS NULL AND w.phase='current' ORDER BY c.name`, [scope.institution, scope.account])).rows;
}

/** Who holds the post of department head or principal now, by name, for a member of the same college. The post is public in a college; nothing
 * else about the person is read. `own`: a department this person's subjects or own post belong to. */
async function heads(scope: Scope, who: "hod" | "principal") {
  return (await db.query<{ name: string | null; department: string | null; own: boolean }>(`SELECT DISTINCT u.name,d.name AS department,d.id IS NOT NULL AND (EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND c.department_id=d.id)
        OR EXISTS (SELECT 1 FROM membership own WHERE own.institution_id=$1 AND own.account_id=$2 AND own.role=$3 AND own.ended_at IS NULL AND own.department_id=d.id)) AS own
    FROM (SELECT id,institution_id,name FROM department WHERE institution_id=$1 AND active AND $4='hod' UNION ALL SELECT NULL,$1::uuid,NULL WHERE $4='principal') d
      LEFT JOIN membership h ON h.institution_id=$1 AND h.role=$4 AND h.ended_at IS NULL AND ($4='principal' OR h.department_id=d.id) LEFT JOIN "user" u ON u.id=h.account_id
    WHERE EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL) ORDER BY 2,1`, [scope.institution, scope.account, scope.role, who])).rows;
}

async function ownTerms(scope: Scope) {
  return (await db.query<{ name: string; starts: string | null; ends: string | null; next: string | null }>(`SELECT DISTINCT t.name,to_char(coalesce(w.first_day,t.starts_on),'YYYY-MM-DD') AS starts,to_char(least(t.ends_on,w.last_day),'YYYY-MM-DD') AS ends,to_char(w.next_first_day,'YYYY-MM-DD') AS next
    FROM roster r JOIN membership m USING (institution_id,account_id,role) JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id) JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) ${semesterJoin("o")}
    WHERE r.institution_id=$1 AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL AND o.retired_at IS NULL AND w.phase='current' ORDER BY 3 NULLS LAST,1 LIMIT 5`, [scope.institution, scope.account, scope.role])).rows;
}

/** One student of the teacher's own classes by name or USN words. Nobody outside their classes is looked at, so none can be named. */
export async function ownStudent(scope: Scope, said: string[]): Promise<{ answer: Answer | null; many: string[] }> {
  if (scope.role !== "faculty" || !said.length) return { answer: null, many: [] };
  const classes = await teacherInsights(scope), fits = (name: string) => { const parts = name.toLowerCase().split(/[^\p{L}\p{N}]+/u); return said.every(w => parts.some(p => p === w || w.length >= 3 && p.startsWith(w))); };
  const rows = classes.flatMap(c => c.students.filter(s => fits(s.name)).map(s => ({ ...s, label: c.label }))), people = [...new Map(rows.map(r => [r.student, r.name])).values()];
  if (new Set(rows.map(r => r.student)).size !== 1) return { answer: null, many: people };
  const present = rows.reduce((n, r) => n + r.present, 0), counted = rows.reduce((n, r) => n + r.recorded, 0);
  return { many: [], answer: { title: `Attendance of ${people[0]}`, source: "The classes you teach", notes: ["Only your own classes are shown."], link: { label: "Open class attendance", path: "/overview#class-attendance" },
    summary: counted ? `${present} of ${plural(counted, "class")} with you, ${attendancePercentage(present, counted)}%.` : "No attendance is recorded with you yet.", items: rows.slice(0, 6).map(r => ({ title: r.label, detail: r.recorded ? `${r.present} of ${r.recorded}, ${attendancePercentage(r.present, r.recorded)}%` : "No class recorded yet" })) } };
}

export async function standingAnswers(scope: Scope, choice: Choice, at: Setting): Promise<Answer | null> {
  const write = dayWriter(at.today, at.timezone), date = localeDateFormat({ timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" }), dayText = (day: string) => date.format(new Date(`${day}T12:00:00Z`)).replace(/(\p{L}), (?=20\d\d)/u, "$1 "), about = <T extends { course: string }>(rows: T[]) => at.subjects.length ? rows.filter(r => at.subjects.includes(r.course)) : rows;
  const reply = (title: string, source: string, label: string, path: string, summary: string, items: Answer["items"] = [], notes: string[] = []): Answer => ({ title, source, summary, items, notes, link: { label, path } });
  switch (choice.key) {
    case "answer:can_write": case "answer:pass": {
      const rows = about((await ownEligibility(scope)).filter(c => c.phase === "current").flatMap(c => c.rows.map(r => ({ course: c.course, rule: c.rule, frozen: c.frozen, ...r }))));
      const pass = choice.key === "answer:pass", title = pass ? "Your marks and attendance so far" : "Can you write the exam", source = "Your recorded attendance, published internal marks and the college's exam rule", decides = "Your college decides who may write the exam. This only compares your records with its rule.";
      const line = (r: typeof rows[number]) => ({ title: r.course, detail: `Attendance ${r.attendance_percent !== null ? `${r.attendance_percent.toFixed(1)}%${r.rule ? `, ${r.rule.attendance_min_percent}% needed` : ""}` : "not recorded yet"}. Internal marks ${r.cie_percent === null ? "not published yet" : `${r.cie_percent}%${r.rule ? `, ${r.rule.cie_min_percent}% needed` : ""}`}` });
      const say = (summary: string, notes = [decides]) => reply(title, source, "Open Exam eligibility", "/eligibility", summary, rows.slice(0, 10).map(line), notes);
      if (!rows.length) return say("You are not on any subject yet, so there is nothing to compare.", []);
      const marked = rows.filter(r => r.cie_percent !== null), low = marked.filter(r => r.rule && r.cie_percent! < r.rule.cie_min_percent), counted = rows.filter(r => r.counted), ruled = counted.filter(r => r.rule);
      const short = ruled.filter(r => r.condonation?.state !== "approved" && !meetsMinimum(r.present, r.counted, r.rule!.attendance_min_percent)), need = [...new Set(ruled.map(r => r.rule!.attendance_min_percent))];
      if (pass) return say(!marked.length ? `No internal marks are published${at.subjects.length ? ` in ${names(at.subjects)}` : ""} yet, so nobody can say.`
        : low.length ? `Internal marks are below what is needed in ${names(low.map(r => r.course))}.` : marked.some(r => !r.rule) ? `Internal marks so far: ${names(marked.map(r => `${r.course} ${r.cie_percent}%`).slice(0, 3))}. The college has not set the pass rule here yet.` : `Your published internal marks are enough so far in ${marked.length === rows.length && rows.length > 1 ? "every subject" : names(marked.map(r => r.course))}.`, ["Internal marks and attendance are only part of it. The exam result decides."]);
      const final = rows.filter(r => r.frozen && r.status);
      if (final.length) { const no = final.filter(r => r.status !== "eligible"); return say(`The department head has made the list final. ${no.length ? `You are not eligible in ${names(no.map(r => r.course))}.` : `You are eligible in ${names(final.map(r => r.course))}.`}`, ["Talk to your department head if you think the list is wrong."]); }
      if (!counted.length) return say("No attendance is recorded yet, so nobody can say.");
      if (!ruled.length) return say("The college has not set the exam rule for your subjects here yet.");
      const waits = marked.length < rows.length ? " Internal marks count too, and some are not published yet." : low.length ? ` Internal marks are low in ${names(low.map(r => r.course))}.` : "";
      return say(`${short.length ? `Not yet by attendance in ${names(short.map(r => `${r.course} (${attendancePercentage(r.present, r.counted)}%)`))}. ${need.map(n => `${n}%`).join(" or ")} is needed.` : `Your attendance is enough${ruled.length === 1 ? ` in ${ruled[0].course}` : ` in all ${ruled.length} subjects with attendance`} today.`}${waits}`);
    }
    case "answer:corrections": {
      const rows = about(await corrections(scope)), [last] = rows, when = { format: write.moment };
      const state = (r: typeof rows[number]) => ({ submitted: "Your teacher has not decided yet", accepted: "Accepted. You are marked present", declined: "Declined" })[r.status] + (r.decision_reason ? `. ${r.decision_reason.slice(0, 140)}` : "");
      return reply("Your attendance corrections", "The corrections you asked for", "Open Attendance corrections", "/timetable#corrections", last ? `${last.course}, ${when.format(last.start)}: ${state(last).replace(/^./, c => c.toLowerCase())}.` : "You have not asked for a correction yet.", rows.slice(1, 6).map(r => ({ title: `${r.course}, ${when.format(r.start)}`, detail: state(r) })));
    }
    case "answer:teacher": {
      const rows = about(await ownTeachers(scope)), one = rows.length === 1 ? rows[0] : null, nobody = "No teacher is named yet";
      return reply(one ? `Your ${one.course} teacher` : "Your teachers", "Your timetable and class lists", "Open Timetable", "/timetable", !rows.length ? "You are not on any subject yet." : one ? one.teachers.length ? `${names(one.teachers)} ${one.teachers.length === 1 ? "teaches" : "teach"} you ${one.course}.` : `${nobody} for ${one.course}.` : `You have ${plural(rows.length, "subject")}.`,
        one ? [] : rows.slice(0, 12).map(r => ({ title: r.course, detail: names(r.teachers) || nobody })), /\b(phone|number|contact|email|mail|mobile|whatsapp)\b/i.test(at.words) ? ["Phone numbers of teachers are not shown here."] : []);
    }
    case "answer:hod": {
      const who = choice.details.who ?? "hod";
      if (who === "classteacher") { const [mine] = scope.role === "student" ? await mentorships(scope) : [];
        return reply("Your class teacher", mine ? "The college's mentor list" : "College OS", mine ? "Open Mentoring" : "See the college offices", mine ? "/mentoring" : "/policies#offices-title", `College OS does not keep who the class teacher is. ${mine ? `Your mentor is ${mine.mentor}.` : "Your department head or the college office can tell you."}`); }
      const strange = choice.details.about ?? [], of = choice.details.department ?? strange[0], words = [...strange, ...at.subjects.flatMap(s => s.toLowerCase().split(/[^a-z]+/).filter(w => w.length > 3 && at.words.toLowerCase().includes(w)))].filter(w => w.length > 3), letters = (name: string) => name.split(/[^A-Za-z]+/).filter(w => w && !/^(and|of|the|department|dept)$/i.test(w)).map(w => w[0]).join("").toLowerCase();
      const all = await heads(scope, who), named = who === "hod" ? all.filter(r => r.department && (of && (letters(r.department).includes(of) || r.department.toLowerCase().split(/[^a-z]+/).includes(of)) || words.some(w => r.department!.toLowerCase().includes(w)))) : [], rows = who === "principal" ? all : of || named.length ? named : all.filter(r => r.own), known = rows.filter(r => r.name), title = who === "principal" ? "The principal" : of || named.length ? "Department head" : "Your department head", source = "The posts the college has entered";
      const phone = /\b(phone|number|contact|email|mail|mobile|whatsapp)\b/i.test(at.words) ? ["Phone numbers of staff are not shown here."] : [], ask = (summary: string) => reply(title, source, "See the college offices", "/policies#offices-title", summary, [], phone);
      if (!rows.length) return ask(of ? `No department called ${of.length < 5 ? of.toUpperCase() : of} is entered here.` : "It is not entered here which department you belong to. The college office can tell you.");
      if (!known.length) return ask(who === "principal" ? "The college has not entered who the principal is yet." : `The college has not entered who heads ${names(rows.map(r => r.department!))} yet.`);
      return known.length === 1 || who === "principal" ? ask(`${names([...new Set(known.map(r => r.name!))])} is ${who === "hod" ? `the head of ${known[0].department}` : "the principal"}.`)
        : reply(title, source, "See the college offices", "/policies#offices-title", `Your subjects belong to ${plural(rows.length, "department")}.`, rows.slice(0, 8).map(r => ({ title: r.department!, detail: r.name ?? "Not entered yet" })), phone);
    }
    case "answer:office": {
      const words = at.words.toLowerCase().replace(/\bhod\b/g, "hod head").split(/[^a-z]+/).filter(w => w.length > 2 && !/^(the|where|what|when|which|office|offices|section|desk|cell|counter|cabin|room|college|number|phone|contact|timings?|time|hours|open|opens|close|closes|location|located|address|sir|mam|madam|for|and|elli|kaha|kahan|hai|ide|floor|block|department|hall|milega|milta|download|collect|get|give|given|how|does|they|can|pay|kab|who|name|names|now|today|free)$/.test(w));
      const list = await officeDirectory(scope), parts = (name: string) => name.toLowerCase().split(/[^a-z]+/).filter(w => w.length > 2), fits = (w: string, p: string) => w === p || w.length >= 4 && p.startsWith(w.slice(0, 5)) || p.length >= 4 && w.startsWith(p);
      const kin: Record<string, string[]> = { driver: ["transport", "bus"], fees: ["accounts", "fee", "finance"], bus: ["transport"], hod: ["hod"], exam: ["examination", "examinations", "exam"], ticket: ["examination", "examinations", "exam"] };
      const scored = list.map(o => ({ o, n: words.filter(w => [w, ...(kin[w] ?? [])].some(x => parts(o.name).some(p => fits(x, p)))).length })), most = Math.max(0, ...scored.map(x => x.n)), hits = words.length ? scored.filter(x => x.n && x.n === most).map(x => x.o) : list.length === 1 ? list : list.filter(o => /\b(college|general|main|admin\w*|academic)\b/i.test(o.name)), [one] = hits, driver = /\bdrivers?\b/i.test(at.words), ticket = /\b(hall ?ticket|admit card)/i.test(at.words);
      const say = (summary: string, items: Answer["items"] = [], notes: string[] = []) => reply(one ? one.name : "College offices", "The list of offices the college has entered", "See the college offices", "/policies#offices-title", `${driver ? "Drivers' names and numbers are not shown here. " : ticket ? "Hall tickets are not kept in College OS. " : ""}${summary}`, items, notes);
      const line = (o: typeof list[number]) => `${o.location}. Open ${o.hours}. ${o.contact}`;
      return one ? say(`${one.name}: ${one.location}. Open: ${one.hours}.`, [{ title: "How to reach them", detail: one.contact }, { title: "What to bring", detail: one.requirements }, ...hits.slice(1, 5).map(o => ({ title: o.name, detail: line(o) }))])
        : say(list.length ? `${words.length ? `No office for “${words.filter(w => w !== "head").slice(0, 3).join(" ")}”` : "That office"} is ${words.length ? "" : "not "}in the college's list of offices.` : "The college has not entered where its offices are yet.", list.slice(0, 6).map(o => ({ title: o.name, detail: line(o) })));
    }
    case "answer:late": {
      const day = choice.details.date, week = (await timetable(scope, day ?? plusDays(at.today, -6), day ? 1 : 7)).filter(c => c.state !== "cancelled"), late = about(week).filter(c => c.attendance === "late").reverse(), missed = about(week).filter(c => c.attendance === "absent").reverse();
      const seen = late[0] ? ` You are marked late in ${late[0].course}, ${write.moment(late[0].start)}.` : ` No late mark of yours is recorded ${day ? "that day" : "in the last 7 days"}.${missed[0] ? ` But you are marked absent in ${missed[0].course}, ${write.moment(missed[0].start)}, and that you can ask to correct.` : ""}`;
      return reply("Marked late", "The attendance your teachers marked", "Open Attendance corrections", "/timetable#corrections", `Late counts as present, so it takes nothing off your attendance.${seen}`, late.slice(1, 5).map(c => ({ title: c.course, detail: `Late, ${write.moment(c.start)}` })), ["Only a class marked absent can be corrected from here. For a wrong late mark, ask the teacher of that class."]);
    }
    // What College OS does not hold (./not-held.ts). It says so and names the office from the college's own list, when there is one that fits.
    case "answer:ask_office": {
      const topic = choice.details.topic ?? "lost", student = scope.role === "student", held = notHeld.find(n => n.id === topic), offices: [string, string] = ["See the college offices", "/policies#offices-title"];
      const fits = held ? held.office : /\b(?:lost|security|general|college office|main office|reception)\b/i, desk = fits === "none" ? undefined : (await officeDirectory(scope)).find(o => fits.test(o.name)), whom = fits === "none" ? "" : desk ? ` Ask ${desk.name}: ${desk.location}. Open: ${desk.hours}.` : " Ask the college office.", from = desk ? "The list of offices the college has entered" : "College OS";
      if (topic === "leavebalance") { const year = plusDays(at.today, -365), rows = (await myLeave(scope)).filter(r => r.state === "approved" && r.starts_on >= year); return reply(held!.title, "The leave you asked for here", held!.link.label, held!.link.path, `College OS does not keep how many days of leave you have left. ${rows.length ? `${rows.length} ${rows.length === 1 ? "request of yours was" : "requests of yours were"} approved here in the last 12 months.` : "No leave of yours was approved here in the last 12 months."} The college office keeps the balance.`); }
      if (held) return reply(held.title, from, ...(held.link.path.startsWith("/requests") && !student ? offices : [held.link.label, held.link.path] as [string, string]), `${held.summary}${whom}`, [], held.notes ?? []);
      return reply("Lost something on campus", from, ...(student ? ["Write to the office", "/requests?fill=request&f_title=other#ask-title"] as [string, string] : offices), `College OS has a lost and found only for the college buses.${whom}`, [], ["Lost it on a bus? Report it to the transport office with the form below."]);
    }
    case "answer:term": {
      const [rows, { notes }] = await Promise.all([ownTerms(scope), semesterNotes(scope)]), [term] = rows, start = /\b(start|starts|starting|begin|begins|reopen|next)\b/i.test(at.words) && !/\b(end|ends|ending|finish|over|close)\b/i.test(at.words);
      const next = notes[0]?.first_day ?? rows.find(r => r.next)?.next, source = "The semester dates the college has set", say = (summary: string, on?: string | null) => ({ ...on ? { on } : {}, ...reply("Semester dates", source, "Open Calendar", "/calendar", summary,
        rows.map(r => ({ title: r.name, detail: [r.starts && `Starts ${dayText(r.starts)}`, r.ends ? `Ends ${dayText(r.ends)}` : "Last day not set yet"].filter(Boolean).join(". ") }))) });
      if (!term && !next) return say("You are not in a semester here yet.");
      if (start) return say(next ? `The next semester starts on ${dayText(next)}.` : "The first day of the next semester is not set here yet.", next);
      return say(term?.ends ? `${term.name} ${term.ends < at.today ? "ended" : "ends"} on ${dayText(term.ends)}.` : "The last day of this semester is not set here yet.", term?.ends);
    }
  }
  return null;
}
