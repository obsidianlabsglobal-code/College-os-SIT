import { batchVisible } from "../lab-batches";
import { attendancePercentage, meetsMinimum } from "../attendance-math";
import { notReplaced } from "../academic-day";
import { teacherInsights } from "../attendance-insights";
import { notices } from "../connected";
import { corrections } from "../corrections";
import { db } from "../db";
import { localeDateFormat } from "../locale-format";
import type { Scope } from "../scope";
import { ownEligibility } from "../see-eligibility";
import { semesterJoin, semesterNotes } from "../semester-dates";
import type { Answer, Setting } from "./answers";
import type { Choice } from "./understand";

// Where a person stands: whether attendance and marks are enough for the exam, who teaches them, when the semester ends, what became of a
// correction, and for a teacher one student of theirs. Read through the page's own readers, or with the page's own rule where a page
// shows the same thing without a reader. Nothing is worked out that the page would not say.

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;
const names = (list: string[]) => list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list.at(-1)}`;
const dayName = () => localeDateFormat({ timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });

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

/** The department head or principal by name, only when this person already sees that name: as one of their teachers, or on a notice sent to them. */
async function headSeen(scope: Scope, who: "hod" | "principal") {
  const seen = (await notices(scope, "published", 100)).map(n => n.id);
  return (await db.query<{ name: string; department: string | null }>(`SELECT DISTINCT u.name,d.name AS department FROM membership h JOIN "user" u ON u.id=h.account_id LEFT JOIN department d ON (d.institution_id,d.id)=(h.institution_id,h.department_id)
    WHERE h.institution_id=$1 AND h.role=$3 AND h.ended_at IS NULL AND ($3='principal' OR h.department_id IN (SELECT c.department_id FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
        JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE r.institution_id=$1 AND r.account_id=$2 AND r.ended_at IS NULL))
      AND (EXISTS (SELECT 1 FROM notice n WHERE n.institution_id=$1 AND n.id=ANY($4::uuid[]) AND n.author_id=h.account_id AND n.author_role=$3)
        OR EXISTS (SELECT 1 FROM roster t JOIN roster me ON (me.institution_id,me.offering_id)=(t.institution_id,t.offering_id) WHERE t.institution_id=$1 AND t.account_id=h.account_id AND t.role='faculty' AND t.ended_at IS NULL
          AND me.account_id=$2 AND me.role=$5 AND me.ended_at IS NULL)) ORDER BY 1`, [scope.institution, scope.account, who, seen, scope.role])).rows;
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
  const date = dayName(), dayText = (day: string) => date.format(new Date(`${day}T12:00:00Z`)), about = <T extends { course: string }>(rows: T[]) => at.subjects.length ? rows.filter(r => at.subjects.includes(r.course)) : rows;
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
      const rows = about(await corrections(scope)), [last] = rows, when = localeDateFormat({ timeZone: at.timezone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
      const state = (r: typeof rows[number]) => ({ submitted: "Your teacher has not decided yet", accepted: "Accepted. You are marked present", declined: "Declined" })[r.status] + (r.decision_reason ? `. ${r.decision_reason.slice(0, 140)}` : "");
      return reply("Your attendance corrections", "The corrections you asked for", "Open Attendance corrections", "/timetable#corrections", last ? `${last.course}, ${when.format(last.start)}: ${state(last).replace(/^./, c => c.toLowerCase())}.` : "You have not asked for a correction yet.", rows.slice(1, 6).map(r => ({ title: `${r.course}, ${when.format(r.start)}`, detail: state(r) })));
    }
    case "answer:teacher": {
      const rows = about(await ownTeachers(scope)), one = rows.length === 1 ? rows[0] : null, nobody = "No teacher is named yet";
      return reply(one ? `Your ${one.course} teacher` : "Your teachers", "Your timetable and class lists", "Open Timetable", "/timetable", !rows.length ? "You are not on any subject yet." : one ? one.teachers.length ? `${names(one.teachers)} ${one.teachers.length === 1 ? "teaches" : "teach"} you ${one.course}.` : `${nobody} for ${one.course}.` : `You have ${plural(rows.length, "subject")}.`,
        one ? [] : rows.slice(0, 12).map(r => ({ title: r.course, detail: names(r.teachers) || nobody })), /\b(phone|number|contact|email|mail|mobile|whatsapp)\b/i.test(at.words) ? ["Phone numbers of teachers are not shown here."] : []);
    }
    case "answer:hod": {
      const who = choice.details.who ?? "hod", of = choice.details.department, letters = (name: string) => name.split(/[^A-Za-z]+/).filter(w => w && !/^(and|of|the|department|dept)$/i.test(w)).map(w => w[0]).join("").toLowerCase(), rows = (await headSeen(scope, who)).filter(r => !of || who === "principal" || r.department && (letters(r.department).includes(of) || r.department.toLowerCase().split(/[^a-z]+/).includes(of))), title = who === "hod" ? "Your department head" : "The principal";
      return rows.length ? reply(title, "The classes and notices you see here", "Open Notices", "/notices", `${names([...new Set(rows.map(r => r.name))])} is ${who === "hod" ? `the head of ${rows[0].department ?? "your department"}` : "the principal"}.`)
        : reply(title, "The classes and notices you see here", "Write a letter", "/letters", `The name of ${who === "hod" ? of ? `the head of ${of.toUpperCase()}` : "your department head" : "the principal"} is not on anything you see here yet. The college office can tell you.`);
    }
    case "answer:term": {
      const [rows, { notes }] = await Promise.all([ownTerms(scope), semesterNotes(scope)]), [term] = rows, start = /\b(start|starts|starting|begin|begins|reopen|next)\b/i.test(at.words) && !/\b(end|ends|ending|finish|over|close)\b/i.test(at.words);
      const next = notes[0]?.first_day ?? rows.find(r => r.next)?.next, source = "The semester dates the college has set", say = (summary: string) => reply("Semester dates", source, "Open Calendar", "/calendar", summary,
        rows.map(r => ({ title: r.name, detail: [r.starts && `Starts ${dayText(r.starts)}`, r.ends ? `Ends ${dayText(r.ends)}` : "Last day not set yet"].filter(Boolean).join(". ") })));
      if (!term && !next) return say("You are not in a semester here yet.");
      if (start) return say(next ? `The next semester starts on ${dayText(next)}.` : "The first day of the next semester is not set here yet.");
      return say(term?.ends ? `${term.name} ${term.ends < at.today ? "ended" : "ends"} on ${dayText(term.ends)}.` : "The last day of this semester is not set here yet.");
    }
  }
  return null;
}
