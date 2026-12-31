import { assessmentHistory, studentAssignmentSummaries } from "../assignments";
import { teacherInsights } from "../attendance-insights";
import { attendancePercentage } from "../attendance-math";
import { corrections } from "../corrections";
import { db } from "../db";
import { evaluationQueue, evaluationTotals } from "../faculty";
import type { Scope } from "../scope";
import { myLeave } from "../staff-leave";
import type { Answer, Setting } from "./answers";
import { dayWriter, plusDays } from "./dates";
import type { Choice } from "./understand";
import { yesNo } from "./yes-no";

// Work that was handed in and what became of it, and what a teacher asks of their own classes: work waiting, students below a line, who asked for a
// correction, their own leave. Each reads through the reader of the page it links to.

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : word.endsWith("s") ? "es" : "s"}`;
const bits = (title: string) => title.toLowerCase().split(/[^\p{L}\p{N}]+/u);
/** Work whose name holds every one of these words. */
export const namedWork = <T extends { title: string }>(work: T[], said: string[]) => work.filter(a => said.every(w => bits(a.title).some(b => b === w || w.length >= 4 && b.startsWith(w) || b.length >= 4 && w.startsWith(b))));

/** The assignments of these that were put up on one day of the college. */
export async function givenOn(scope: Scope, day: string): Promise<{ title: string; course: string; deadline: Date }[]> {
  const mine = await studentAssignmentSummaries(scope); if (!mine.length) return [];
  const ids = new Set((await db.query<{ id: string }>(`SELECT a.id FROM assignment a JOIN institution i ON i.id=a.institution_id WHERE a.institution_id=$1 AND a.id=ANY($2::uuid[]) AND (a.published_at AT TIME ZONE i.timezone)::date=$3::date`, [scope.institution, mine.map(a => a.id), day])).rows.map(r => r.id));
  return mine.filter(a => ids.has(a.id));
}

/** One thing of the student's own by its name ("waves problems marks", "did sir correct my loops worksheet"): every word that College OS does not know must be
 * in its title. Null when none fits, so a person's name never becomes an answer. */
export async function workByName(scope: Scope, strange: string[], words: string, at: Pick<Setting, "today" | "timezone">): Promise<Answer | null> {
  if (scope.role !== "student" || !strange.length || strange.every(w => w.length < 4)) return null;
  const [work, history] = await Promise.all([studentAssignmentSummaries(scope), assessmentHistory(scope)]), { moment } = dayWriter(at.today, at.timezone), said = new Set(bits(words)), hits = namedWork(work, strange).sort((a, b) => bits(b.title).filter(w => said.has(w)).length - bits(a.title).filter(w => said.has(w)).length || +b.deadline - +a.deadline);
  if (!hits.length) return null;
  const tell = (a: typeof work[number]) => { const m = history.find(h => h.id === a.id); return m?.published_at && m.marks !== null ? `checked, ${m.marks} of ${m.max_marks}` : a.submitted ? "sent, not checked yet" : a.accepting ? `not sent yet, due ${moment(a.deadline)}` : `not sent, it closed ${moment(a.deadline)}`; };
  return { title: hits[0].title, summary: `${hits[0].title}, ${hits[0].course}: ${tell(hits[0])}.`, source: "Your assignments and the marks your teachers gave", notes: [], items: hits.slice(1, 5).map(a => ({ title: `${a.title}, ${a.course}`, detail: tell(a).replace(/^./, c => c.toUpperCase()) })), link: { label: "Open Assignments", path: "/assignments" } };
}

export async function workAnswers(scope: Scope, choice: Choice, at: Setting): Promise<Answer | null> {
  const d = choice.details, { day: dayText, moment } = dayWriter(at.today, at.timezone);
  const about = <T extends { course: string }>(rows: T[]) => at.subjects.length ? rows.filter(r => at.subjects.includes(r.course)) : rows, where = at.subjects.length ? ` in ${at.subjects.join(" or ")}` : "";
  const reply = (title: string, source: string, label: string, path: string, summary: string, items: Answer["items"] = [], notes: string[] = []): Answer => ({ title, source, summary, items, notes, link: { label, path } });
  switch (choice.key) {
    case "answer:checked": {
      const [history, work] = await Promise.all([assessmentHistory(scope), studentAssignmentSummaries(scope)]), marks = new Map(history.map(h => [h.id, h])), said = d.about ?? [], all = about(work);
      const lab = /\b(?:labs?|records?|observation|journal|reports?)\b/i.test(at.words) ? all.filter(a => /\b(?:labs?|records?|observations?|journals?|reports?|experiments?)\b/i.test(a.title)) : [];
      const named = said.length ? namedWork(all, said) : lab.length ? lab : all, sent = named.filter(a => a.submitted).sort((a, b) => +(marks.get(b.id)?.submitted_at ?? 0) - +(marks.get(a.id)?.submitted_at ?? 0));
      const mark = (a: typeof sent[number]) => { const m = marks.get(a.id); return m?.published_at && m.marks !== null ? { at: m.published_at, words: `${m.marks} of ${m.max_marks}` } : null; };
      const say = (summary: string, items: Answer["items"] = [], title = "Has your work been checked") => reply(title, "Your assignments and the marks your teachers gave", "Open Assessment history", "/history", summary, items);
      if (!named.length) return say(said.length && all.length ? `No assignment with “${said.join(" ")}” in its name is published for you${where}.` : `No assignment is published for you${where} yet.`);
      if (!sent.length) return say(`You have not sent any ${said.length || lab.length ? "work like that" : "assignment"}${where} yet, so there is nothing to check.`);
      const checked = sent.filter(mark).sort((a, b) => +mark(b)!.at - +mark(a)!.at), waits = sent.filter(a => !mark(a)), line = (a: typeof sent[number]) => ({ title: `${a.title}, ${a.course}`, detail: mark(a) ? `Checked: ${mark(a)!.words}` : "Sent. Not checked yet" });
      if (sent.length === 1) { const [one] = sent, m = mark(one), v = yesNo(at.words, "Has your work been checked", `Has ${one.title} been checked?`, Boolean(m), m ? `${one.title}, ${one.course}: ${m.words}, given ${dayText(new Date(m.at.getTime() + 19_800_000).toISOString().slice(0, 10))}.` : `${one.title}, ${one.course}, is sent and not checked yet.`); return say(v.summary, [], v.title); }
      return say(`${checked.length} of the ${sent.length} you sent${where} ${checked.length === 1 ? "is" : "are"} checked.${checked[0] ? ` The last one: ${checked[0].title}, ${mark(checked[0])!.words}.` : ""}${waits[0] ? ` Not checked yet: ${waits.slice(0, 3).map(a => a.title).join(", ")}.` : ""}`, sent.slice(0, 8).map(line));
    }
    case "answer:to_check": {
      const totals = await evaluationTotals(scope), next = totals.pending ? (await evaluationQueue(scope, { status: "pending", sort: "oldest", pageSize: 100 })).items : [], byWork = new Map<string, { title: string; n: number }>();
      for (const x of about(next)) { const seen = byWork.get(x.assignment); byWork.set(x.assignment, { title: `${x.title}, ${x.course}, ${x.section}`, n: (seen?.n ?? 0) + 1 }); }
      const n = at.subjects.length ? [...byWork.values()].reduce((m, w) => m + w.n, 0) : totals.pending;
      return reply("Work waiting to be checked", "What students handed in to the classes you teach", "Open Check work", "/grading", n ? `${n} ${n === 1 ? "piece of work waits" : "pieces of work wait"} to be checked${where}.` : `Nothing waits to be checked${where}.`,
        [...byWork.values()].slice(0, 8).map(w => ({ title: w.title, detail: `${w.n} waiting` })), totals.awaiting && !at.subjects.length ? [`${plural(totals.awaiting, "mark")} saved and not published yet.`] : []);
    }
    case "answer:below": {
      const classes = (await teacherInsights(scope)).filter(c => !at.subjects.length || at.subjects.some(s => c.label.startsWith(`${s} · `))), said = /\b(\d{2})\b/.exec(at.words)?.[1], line = said ? Number(said) : null;
      const low = classes.flatMap(c => c.students.filter(s => s.recorded && s.present * 100 < (line ?? c.target) * s.recorded).map(s => ({ who: s.student, name: s.name, label: c.label, part: s.present / s.recorded, detail: `${attendancePercentage(s.present, s.recorded)}%, ${s.present} of ${s.recorded} in ${c.label}` }))).sort((a, b) => a.part - b.part), people = new Set(low.map(x => x.who)).size, counted = classes.some(c => c.students.some(s => s.recorded));
      const targets = [...new Set(classes.map(c => c.target))], under = line !== null ? `below ${line}%` : `below the minimum${targets.length === 1 ? ` of ${targets[0]}%` : ""}`;
      return reply(`Students ${under}`, "The attendance of the classes you teach", "Open class attendance", "/overview#class-attendance", !counted ? "No attendance is recorded in your classes yet." : people ? `${plural(people, "student")} ${under}${where}. The lowest is ${low[0].name}, ${low[0].detail}.` : `No student of yours is ${under}${where}.`,
        low.slice(1, 10).map(x => ({ title: x.name, detail: x.detail })), low.length > 10 ? [`The page shows all ${low.length}.`] : []);
    }
    case "answer:corrections": {
      if (scope.role !== "faculty") return null;
      const rows = about(await corrections(scope));
      return reply("Correction requests", "What students of your classes asked for", "Open Attendance corrections", "/timetable#corrections", rows.length ? `${plural(rows.length, "request")} ${rows.length === 1 ? "waits" : "wait"} for you. The oldest: ${rows[0].student}, ${rows[0].course}, ${moment(rows[0].start)}.` : `No student has a correction waiting for you${where}.`, rows.slice(1, 8).map(r => ({ title: r.student, detail: `${r.course}, ${moment(r.start)}` })));
    }
    case "answer:my_leave": {
      const rows = (await myLeave(scope)), [last] = [...rows].sort((a, b) => +b.created_at - +a.created_at), year = plusDays(at.today, -365), span = (r: typeof rows[number]) => r.starts_on === r.ends_on ? dayText(r.starts_on) : `${dayText(r.starts_on)} to ${dayText(r.ends_on)}`;
      const state = { pending: "your department head has not decided yet", with_principal: "it is with the principal now", approved: "approved", declined: "declined", withdrawn: "you took it back" } as const, many = rows.filter(r => r.state === "approved" && r.starts_on >= year).length, count = /\b(?:how many|how much|kitn\w+|eshtu)\b/i.test(at.words);
      const say = (r: typeof rows[number]) => `${r.kind}, ${span(r)}: ${state[r.state]}.`;
      return reply("Your leave requests", "The leave you asked for here", "Open Leave", "/leave", !last ? "You have not asked for leave here yet." : count ? `${plural(many, "leave request")} of yours ${many === 1 ? "was" : "were"} approved in the last 12 months. The last request: ${say(last)}` : say(last), rows.filter(r => r !== last).slice(0, 5).map(r => ({ title: `${r.kind}, ${span(r)}`, detail: state[r.state].replace(/^./, c => c.toUpperCase()) })));
    }
  }
  return null;
}
