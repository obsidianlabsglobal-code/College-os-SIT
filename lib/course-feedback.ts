import { createHmac } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { semesterPhase, subjectClosed } from "./semester-dates";
import { notSuspendedSql } from "./suspension-sql";
import { onlyFor, stale } from "./workflow-error";

// Students tell a teacher how a course is going (/feedback). A head of department opens a round for some classes; until then there is nothing.
//
// Anonymous for real. db/…_231 says how the answers are kept; the rules for this file:
//  - An answer is stored under answerCode(), which only this server can work out. The account is never written beside it, nowhere.
//  - Saving an answer writes no audit event, no alert, no log line and no "sent once" row (lib/send-once.ts keeps the account and a
//    fingerprint of the words), and locks no row of the student's.
//  - Nobody reads an answer while the round is open, whatever their role; the app's own database login cannot. Afterwards there are only totals and
//    shuffled lines, and none at all below MIN_ANSWERS.
//  - It is about a course: no score for a person, no ranking, no average over questions on a page.

export const MIN_ANSWERS = 8;
export const WORDS_MAX = 200, CHANGE_MAX = 280;
const often = ["Always", "Mostly", "Sometimes", "Rarely", "Never"];
/** `good`: the choices that count as going well. Changing the order of questions or choices would change what older rounds say. */
export const questions = [
  { key: "clear", ask: "Are the explanations clear?", short: "Explanations are clear", choices: often, good: [1, 2] },
  { key: "pace", ask: "How is the pace of the class?", short: "The pace is about right", choices: ["Much too slow", "A little slow", "About right", "A little fast", "Much too fast"], good: [3] },
  { key: "doubts", ask: "Do your doubts get answered?", short: "Doubts get answered", choices: often, good: [1, 2] },
  { key: "returned", ask: "Do marks and comments on your work come back in time?", short: "Marks and comments come back in time", choices: often, good: [1, 2] },
  { key: "time", ask: "Is the class time used well?", short: "Class time is used well", choices: often, good: [1, 2] },
] as const;

/** Said on every page about it, in full. tests/course-feedback.test.ts checks the claims against the database. */
export const PRIVACY_LINE = "Your name is not kept with your answers: your teacher, the head of department, the principal and the office can never see who wrote what, and only someone who runs the server and holds both its database and its secret key could work it out, until the round closes and the link is deleted.";
export const PRIVACY_POINTS = [
  `Nobody sees any answer while the round is open. After it closes, your teacher, the head and the principal see totals and the lines, if at least ${MIN_ANSWERS} students answered. With fewer, the answers are deleted unread.`,
  "The lines are shown word for word, in a mixed order. The way you write, or something only you know, can still tell people it was you.",
  "If everyone in the class gives the same answer, everyone knows what each person said.",
  "The head of department sees how many have answered, never who. The reminder goes only to students who have not answered.",
  "The database alone does not say whose answer is whose. Someone who watches it at the very moment you save could still guess.",
  "Copies of the database made while the round is open keep the coded answers until those copies are deleted.",
];

function serverKey() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) return null;
  return createHmac("sha256", secret).update("nexus-course-feedback-key-v1").digest();
}
const code = (key: Buffer, institution: string, course: string, account: string) => createHmac("sha256", key).update(`answer.${institution}.${course}.${account}`).digest("hex");
const keyCheck = (key: Buffer, institution: string, course: string) => createHmac("sha256", key).update(`check.${institution}.${course}`).digest("hex");

const today = "(clock_timestamp() AT TIME ZONE i.timezone)::date";
/** The courses of a round `k` with everything around them. */
const from = `FROM course_feedback_course k JOIN course_feedback_round r ON (r.institution_id,r.id)=(k.institution_id,k.round_id) JOIN institution i ON i.id=k.institution_id
  JOIN offering o ON (o.institution_id,o.id)=(k.institution_id,k.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)`;
const isOpen = `NOT k.cancelled AND k.answers IS NULL AND ${today} BETWEEN r.opens_on AND r.closes_on`;
const teachers = `coalesce((SELECT string_agg(u.name,', ' ORDER BY u.name) FROM course_feedback_teacher t JOIN "user" u ON u.id=t.teacher_id WHERE (t.institution_id,t.course_id)=(k.institution_id,k.id)),'')`;
const names = `c.name AS course,s.name AS section,${teachers} AS teachers,to_char(r.opens_on,'YYYY-MM-DD') AS opens,to_char(r.closes_on,'YYYY-MM-DD') AS closes`;
/** $1 college, $2 person, $3 role: who may read course `k`: its teachers of that time, the head of its department, the principal. Never the office. */
const mayRead = `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=k.institution_id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL AND (
    ($3='faculty' AND EXISTS (SELECT 1 FROM course_feedback_teacher t WHERE (t.institution_id,t.course_id,t.teacher_id)=(k.institution_id,k.id,$2)))
    OR ($3='hod' AND m.department_id=r.department_id) OR $3='principal'))`;
/** $2 is a student of offering `o` now. */
const inClass = `EXISTS (SELECT 1 FROM roster x JOIN membership m ON (m.institution_id,m.account_id,m.role)=(x.institution_id,x.account_id,x.role) AND m.ended_at IS NULL
    WHERE x.institution_id=o.institution_id AND x.offering_id=o.id AND x.account_id=$2 AND x.role='student' AND x.ended_at IS NULL)`;

/** Counts what has closed before anything about a result is read, so a result is there on the first morning. A plain look first: mostly nothing is due. */
async function countClosed(institution: string) {
  const { rowCount } = await db.query(`SELECT 1 FROM course_feedback_course k JOIN course_feedback_round r ON (r.institution_id,r.id)=(k.institution_id,k.round_id) JOIN institution i ON i.id=k.institution_id
    WHERE k.institution_id=$1 AND k.answers IS NULL AND NOT k.cancelled AND r.closes_on<${today} LIMIT 1`, [institution]);
  if (rowCount) await transaction(client => client.query("SELECT public.course_feedback_close()"));
}

// ---- Students ----
export type OwnCourse = { id: string; round: string; course: string; section: string; teachers: string; opens: string; closes: string; left: number; answered: boolean };
export type Change = { id: string; course: string; teacher: string; words: string };

/** The student's own courses that ask for feedback now, and what their teachers said they will change. */
export async function myFeedback(scope: Scope): Promise<{ courses: OwnCourse[]; changes: Change[] }> {
  if (scope.role !== "student") return { courses: [], changes: [] };
  const [{ rows }, { rows: changes }] = await Promise.all([
    db.query<Omit<OwnCourse, "answered">>(`SELECT k.id,r.id AS round,${names},r.closes_on-${today} AS left ${from} WHERE k.institution_id=$1 AND ${isOpen} AND ${inClass} ORDER BY c.name,k.id`, [scope.institution, scope.account]),
    db.query<Change>(`SELECT k.id,c.name AS course,u.name AS teacher,k.change_words AS words ${from} JOIN "user" u ON u.id=k.change_by
      WHERE k.institution_id=$1 AND k.change_words IS NOT NULL AND r.closes_on>${today}-200 AND EXISTS (SELECT 1 FROM roster x WHERE x.institution_id=o.institution_id AND x.offering_id=o.id AND x.account_id=$2 AND x.role='student')
        AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
      ORDER BY r.closes_on DESC,c.name LIMIT 12`, [scope.institution, scope.account]),
  ]);
  const key = serverKey();
  if (!key || !rows.length) return { courses: rows.map(row => ({ ...row, answered: false })), changes };
  const codes = rows.map(row => code(key, scope.institution, row.id, scope.account));
  const done = new Set((await db.query<{ code: string }>("SELECT x AS code FROM public.course_feedback_answered($1,$2) x", [scope.institution, codes])).rows.map(row => row.code));
  return { courses: rows.map((row, n) => ({ ...row, answered: done.has(codes[n]) })), changes };
}

export type OwnForm = OwnCourse & { answers: number[] | null; words: string };
/** One course's form with the student's own answers so far, or null: not in the class, not open, or another college. */
export async function feedbackForm(scope: Scope, id: string): Promise<OwnForm | null> {
  if (scope.role !== "student" || !z.uuid().safeParse(id).success) return null;
  const row = (await myFeedback(scope)).courses.find(c => c.id === id), key = serverKey();
  if (!row) return null;
  const mine = key ? (await db.query<{ answers: number[]; words: string | null }>("SELECT answers,words FROM public.course_feedback_mine($1,$2,$3)", [scope.institution, id, code(key, scope.institution, id, scope.account)])).rows[0] : undefined;
  return { ...row, answers: mine?.answers ?? null, words: mine?.words ?? "" };
}

export const CLOSED = "This round is closed. What you saved before counts.";
const choice = z.coerce.number({ error: "Choose one answer for each question." }).int().min(1, "Choose one answer for each question.").max(5, "Choose one answer for each question.");
const answerInput = z.object({ course: z.uuid(), answers: z.array(choice).length(questions.length, "Choose one answer for each question."),
  words: z.string().trim().max(WORDS_MAX, `Use at most ${WORDS_MAX} letters.`).transform(text => text.replace(/\s+/g, " ")) });

/** The one place an answer is saved. Read what must not be added here at the top of this file. True when the line was left out. */
async function store(scope: Scope, course: string, answers: number[] | null, words: string): Promise<boolean> {
  if (scope.role !== "student") throw onlyFor("student");
  const key = serverKey();
  if (!key) throw new WorkflowError("Answers cannot be kept without your name on this server yet, so nothing was saved.");
  return transaction(async client => {
    // A plain read on purpose: FOR SHARE would leave this step's number on the student's own row.
    const { rows: [row] } = await client.query<{ open: boolean; same: boolean; own: boolean }>(`SELECT ${isOpen} AS open,k.key_check=$4 AS same,
        EXISTS (SELECT 1 FROM "user" u LEFT JOIN person_detail p ON p.institution_id=$1 AND p.account_id=u.id WHERE u.id=$2 AND (strpos(lower($5),lower(u.email))>0 OR strpos(lower($5),lower(p.usn))>0)) AS own
      ${from} WHERE k.institution_id=$1 AND k.id=$3 AND ${inClass}`, [scope.institution, scope.account, course, keyCheck(key, scope.institution, course), words]);
    if (!row) throw stale();
    if (!row.open) throw new WorkflowError(CLOSED);
    if (!row.same) throw new WorkflowError("This round cannot take answers any more. Ask your department to open a new one.");
    const { rows: [saved] } = await client.query<{ ok: boolean }>("SELECT public.course_feedback_save($1,$2,$3,$4,$5) AS ok", [scope.institution, course, code(key, scope.institution, course, scope.account), answers, row.own ? "" : words]);
    if (!saved.ok) throw new WorkflowError(CLOSED);
    return row.own;
  });
}
/** Saves the student's five answers and optional line, or changes them: the second time counts instead of the first. A line that holds the student's
 * own USN or email is left out, and `lineLeftOut` says so. */
export async function answerFeedback(scope: Scope, raw: unknown) {
  const x = answerInput.parse(raw);
  return { lineLeftOut: await store(scope, x.course, x.answers, x.words) };
}
/** Takes the student's own answers out again while the round is open. */
export async function takeBackFeedback(scope: Scope, course: unknown) { await store(scope, z.uuid().parse(course), null, ""); }

// ---- Heads of department ----
export type RoundChoice = { id: string; course: string; section: string; section_id: string; teachers: string; students: number; busy: boolean; last: string | null };
/** Why a course cannot be asked about now, or null. */
export const notNow = (c: Pick<RoundChoice, "busy" | "teachers" | "students">) => c.busy ? "a round is open" : !c.teachers.length ? "no teacher yet" : c.students < MIN_ANSWERS ? `${c.students} ${c.students === 1 ? "student" : "students"}, too few to stay unnamed` : null;
/** This semester's courses of the head's own department, and whether each can be asked about. */
export async function roundChoices(scope: Scope): Promise<{ today: string; choices: RoundChoice[] }> {
  if (scope.role !== "hod") return { today: "", choices: [] };
  await countClosed(scope.institution);
  const [{ rows }, { rows: [now] }] = await Promise.all([db.query<RoundChoice>(`SELECT o.id,c.name AS course,s.name AS section,s.id AS section_id,a.students,a.teachers,
      EXISTS (SELECT 1 FROM course_feedback_course k WHERE k.institution_id=o.institution_id AND k.offering_id=o.id AND k.answers IS NULL AND NOT k.cancelled) AS busy,
      (SELECT to_char(max(r.closes_on),'YYYY-MM-DD') FROM course_feedback_course k JOIN course_feedback_round r ON (r.institution_id,r.id)=(k.institution_id,k.round_id) WHERE k.institution_id=o.institution_id AND k.offering_id=o.id AND k.answers IS NOT NULL) AS last
    FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
      CROSS JOIN LATERAL (SELECT count(*) FILTER (WHERE x.role='student')::int AS students,coalesce(string_agg(u.name,', ' ORDER BY u.name) FILTER (WHERE x.role='faculty'),'') AS teachers FROM roster x
        JOIN membership m ON (m.institution_id,m.account_id,m.role)=(x.institution_id,x.account_id,x.role) AND m.ended_at IS NULL JOIN "user" u ON u.id=x.account_id WHERE x.institution_id=o.institution_id AND x.offering_id=o.id AND x.ended_at IS NULL) a
    WHERE o.institution_id=$1 AND NOT ${subjectClosed("o")} AND ${semesterPhase("o")}='current'
      AND EXISTS (SELECT 1 FROM membership h WHERE h.institution_id=$1 AND h.account_id=$2 AND h.role='hod' AND h.department_id=c.department_id AND h.ended_at IS NULL)
    ORDER BY s.name,c.name,o.id`, [scope.institution, scope.account]),
  db.query<{ day: string }>(`SELECT to_char(${today},'YYYY-MM-DD') AS day FROM institution i WHERE i.id=$1`, [scope.institution])]);
  return { today: now.day, choices: rows };
}

const day = z.iso.date("Choose the first and the last day.");
const openInput = z.object({ courses: z.array(z.uuid()).max(80), classes: z.array(z.uuid()).max(40).default([]), opens: day, closes: day });
/** Opens a round for courses of the head's own department (`classes`: every course of a class that can be asked about now), tells the students when it starts today, and says how many courses it has. */
export async function openRound(scope: Scope, raw: unknown): Promise<number> {
  const x = openInput.parse(raw);
  if (scope.role !== "hod") throw onlyFor("hod");
  const key = serverKey();
  if (!key) throw new WorkflowError("This server has no secret key, so answers could not be kept without names. Nothing was opened.");
  const whole = x.classes.length ? (await roundChoices(scope)).choices.filter(c => x.classes.includes(c.section_id) && !notNow(c)).map(c => c.id) : [], wanted = [...new Set([...x.courses, ...whole])];
  if (!wanted.length) throw new WorkflowError("Choose at least one course.");
  if (wanted.length > 80) throw new WorkflowError("Choose at most 80 courses at a time.");
  await countClosed(scope.institution);
  return transaction(async client => {
    const { rows: mine } = await client.query<{ department_id: string }>("SELECT department_id FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='hod' AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account]);
    const { rows: [when] } = await client.query<{ starts: number; days: number }>(`SELECT $2::date-${today} AS starts,$3::date-$2::date AS days FROM institution i WHERE i.id=$1`, [scope.institution, x.opens, x.closes]);
    if (!when || when.starts < 0) throw new WorkflowError("The first day is over. Choose today or a later day.");
    if (when.starts > 60) throw new WorkflowError("Choose a first day within the next 60 days.");
    if (when.days < 2) throw new WorkflowError("Give students at least three days.");
    if (when.days > 30) throw new WorkflowError("Choose a last day within 30 days of the first.");
    // The offerings are held, so two heads or two presses cannot open the same course twice; the index in db/…_231 has the last word.
    const { rows } = await client.query<{ id: string; department_id: string; course: string; section: string; students: number; teachers: string[]; busy: boolean }>(`SELECT o.id,c.department_id,c.name AS course,s.name AS section,
        (SELECT count(*)::int FROM roster x JOIN membership m ON (m.institution_id,m.account_id,m.role)=(x.institution_id,x.account_id,x.role) AND m.ended_at IS NULL WHERE x.institution_id=o.institution_id AND x.offering_id=o.id AND x.role='student' AND x.ended_at IS NULL) AS students,
        ARRAY(SELECT x.account_id FROM roster x JOIN membership m ON (m.institution_id,m.account_id,m.role)=(x.institution_id,x.account_id,x.role) AND m.ended_at IS NULL WHERE x.institution_id=o.institution_id AND x.offering_id=o.id AND x.role='faculty' AND x.ended_at IS NULL) AS teachers,
        EXISTS (SELECT 1 FROM course_feedback_course k WHERE k.institution_id=o.institution_id AND k.offering_id=o.id AND k.answers IS NULL AND NOT k.cancelled) AS busy
      FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
      WHERE o.institution_id=$1 AND o.id=ANY($2) AND NOT ${subjectClosed("o")} AND ${semesterPhase("o")}='current' ORDER BY o.id FOR SHARE OF o`, [scope.institution, wanted]);
    if (rows.length !== wanted.length || rows.some(row => !mine.some(m => m.department_id === row.department_id))) throw stale();
    for (const row of rows) {
      const name = `${row.course}, ${row.section}`;
      if (row.busy) throw new WorkflowError(`${name} already has a round. One at a time.`);
      if (!row.teachers.length) throw new WorkflowError(`${name} has no teacher yet.`);
      if (row.students < MIN_ANSWERS) throw new WorkflowError(`${name} has ${row.students} students. With fewer than ${MIN_ANSWERS}, answers could be traced to a person.`);
    }
    for (const department of new Set(rows.map(row => row.department_id))) {
      const { rows: [round] } = await client.query<{ id: string }>("INSERT INTO course_feedback_round (institution_id,department_id,opens_on,closes_on,opened_by) VALUES ($1,$2,$3,$4,$5) RETURNING id", [scope.institution, department, x.opens, x.closes, scope.account]);
      for (const row of rows.filter(r => r.department_id === department)) {
        const id = crypto.randomUUID();
        try {
          await client.query("INSERT INTO course_feedback_course (institution_id,id,round_id,offering_id,asked,key_check) VALUES ($1,$2,$3,$4,$5,$6)", [scope.institution, id, round.id, row.id, row.students, keyCheck(key, scope.institution, id)]);
        } catch (error) {
          if ((error as { code?: string }).code === "23505") throw new WorkflowError(`${row.course}, ${row.section} already has a round. One at a time.`);
          throw error;
        }
        await client.query("INSERT INTO course_feedback_teacher (institution_id,course_id,teacher_id) SELECT $1,$2,t FROM unnest($3::text[]) t", [scope.institution, id, row.teachers]);
      }
      await audit(client, scope, round.id, "course_feedback.opened");
      if (when.starts === 0) await tell(client, scope.institution, round.id, "open");
    }
    return rows.length;
  });
}

/** Stops a round of the head's own department before it is over; the answers so far are deleted unread. */
export function cancelRound(scope: Scope, raw: unknown) {
  if (scope.role !== "hod") throw onlyFor("hod");
  return transaction(async client => {
    const round = z.uuid().parse(raw);
    const { rowCount } = await client.query(`SELECT 1 FROM course_feedback_round r JOIN membership m ON m.institution_id=r.institution_id AND m.department_id=r.department_id AND m.account_id=$2 AND m.role='hod' AND m.ended_at IS NULL
      WHERE r.institution_id=$1 AND r.id=$3 FOR SHARE OF m`, [scope.institution, scope.account, round]);
    if (!rowCount) throw stale();
    const { rows: [stopped] } = await client.query<{ ok: boolean }>("SELECT public.course_feedback_cancel($1,$2,$3) AS ok", [scope.institution, round, scope.account]);
    if (!stopped.ok) throw new WorkflowError("This round is already over or stopped.");
    await audit(client, scope, round, "course_feedback.stopped");
  });
}

// ---- Results: teachers, the head, the principal ----
export type OpenCourse = { id: string; round: string; course: string; section: string; teachers: string; opens: string; closes: string; asked: number; started: boolean; /** Only for the head. */ answered: number | null };
export type ClosedCourse = { id: string; course: string; section: string; teachers: string; opens: string; closes: string; answers: number; asked: number; shown: boolean; change: string | null };

/** What the person may read: rounds that are running (never an answer) and those that are over, by course name. Not a ranking. */
export async function feedbackOverview(scope: Scope): Promise<{ open: OpenCourse[]; closed: ClosedCourse[] }> {
  if (!["faculty", "hod", "principal"].includes(scope.role)) return { open: [], closed: [] };
  await countClosed(scope.institution);
  const key = [scope.institution, scope.account, scope.role];
  const [open, closed] = await Promise.all([
    db.query<OpenCourse>(`SELECT k.id,r.id AS round,${names},k.asked,r.opens_on<=${today} AS started,CASE WHEN $3='hod' THEN public.course_feedback_count(k.institution_id,k.id) END AS answered ${from}
      WHERE k.institution_id=$1 AND k.answers IS NULL AND NOT k.cancelled AND ${mayRead} ORDER BY r.closes_on,r.id,s.name,c.name,k.id`, key),
    db.query<ClosedCourse>(`SELECT k.id,${names},k.answers,k.asked,k.answers>=${MIN_ANSWERS} AS shown,k.change_words AS change ${from}
      WHERE k.institution_id=$1 AND k.answers IS NOT NULL AND ${mayRead} ORDER BY r.closes_on DESC,s.name,c.name,k.id LIMIT 200`, key),
  ]);
  return { open: open.rows, closed: closed.rows };
}

export type QuestionResult = { key: string; ask: string; short: string; choices: { label: string; good: boolean; percent: number }[]; /** Share of answers that say it goes well. */ good: number; before: number | null };
export type CourseResult = ClosedCourse & { questions: QuestionResult[]; lines: string[]; before: { section: string; closes: string; answers: number } | null; mayReply: boolean };
type Tally = { course_id: string; question: number; choice: number; answers: number };
const goodShare = (rows: Tally[], total: number) => questions.map((q, n) => Math.round(100 * rows.filter(t => t.question === n + 1 && (q.good as readonly number[]).includes(t.choice)).reduce((sum, t) => sum + t.answers, 0) / total));

/** One course after its round, or null when the person may not read it or it is not over. */
export async function feedbackResult(scope: Scope, id: string): Promise<CourseResult | null> {
  if (!["faculty", "hod", "principal"].includes(scope.role) || !z.uuid().safeParse(id).success) return null;
  await countClosed(scope.institution);
  const who = [scope.institution, scope.account, scope.role, id];
  const { rows: [row] } = await db.query<ClosedCourse>(`SELECT k.id,${names},k.answers,k.asked,k.answers>=${MIN_ANSWERS} AS shown,k.change_words AS change ${from} WHERE k.institution_id=$1 AND k.id=$4 AND k.answers IS NOT NULL AND ${mayRead}`, who);
  if (!row) return null;
  if (!row.shown) return { ...row, questions: [], lines: [], before: null, mayReply: false };
  // The round before it of the same course with one of the same teachers, if this person may read that one too.
  const { rows: [before] } = await db.query<{ id: string; section: string; closes: string; answers: number }>(`SELECT k.id,s.name AS section,to_char(r.closes_on,'YYYY-MM-DD') AS closes,k.answers ${from}
      JOIN course_feedback_course n ON n.institution_id=k.institution_id AND n.id=$4 JOIN course_feedback_round nr ON (nr.institution_id,nr.id)=(n.institution_id,n.round_id) JOIN offering no ON (no.institution_id,no.id)=(n.institution_id,n.offering_id)
    WHERE k.institution_id=$1 AND k.id<>n.id AND k.answers>=${MIN_ANSWERS} AND o.course_id=no.course_id AND r.closes_on<nr.closes_on AND ${mayRead}
      AND EXISTS (SELECT 1 FROM course_feedback_teacher a JOIN course_feedback_teacher b ON (b.institution_id,b.teacher_id)=(a.institution_id,a.teacher_id) WHERE a.institution_id=k.institution_id AND a.course_id=k.id AND b.course_id=n.id)
    ORDER BY r.closes_on DESC,(o.id=no.id) DESC,k.id LIMIT 1`, who);
  const [{ rows: tallies }, { rows: lines }] = await Promise.all([
    db.query<Tally>("SELECT course_id,question,choice,answers FROM course_feedback_tally WHERE institution_id=$1 AND course_id=ANY($2)", [scope.institution, [id, ...(before ? [before.id] : [])]]),
    db.query<{ words: string }>("SELECT words FROM course_feedback_line WHERE institution_id=$1 AND course_id=$2 ORDER BY id", [scope.institution, id]),
  ]);
  const own = tallies.filter(t => t.course_id === id), now = goodShare(own, row.answers), then = before ? goodShare(tallies.filter(t => t.course_id === before.id), before.answers) : null;
  return { ...row, lines: lines.map(l => l.words), before: before ? { section: before.section, closes: before.closes, answers: before.answers } : null, mayReply: scope.role === "faculty",
    questions: questions.map((q, n) => ({ key: q.key, ask: q.ask, short: q.short, good: now[n], before: then?.[n] ?? null, choices: q.choices.map((label, c) => ({ label, good: (q.good as readonly number[]).includes(c + 1),
      percent: Math.round(100 * (own.find(t => t.question === n + 1 && t.choice === c + 1)?.answers ?? 0) / row.answers) })) })) };
}

const replyInput = z.object({ course: z.uuid(), words: z.string().trim().min(1, "Write what you will change.").max(CHANGE_MAX, `Use at most ${CHANGE_MAX} letters.`) });
/** The teacher's one line back to the class. Writing it again replaces it. */
export function replyToClass(scope: Scope, raw: unknown) {
  const x = replyInput.parse(raw);
  if (scope.role !== "faculty") throw onlyFor("faculty");
  return transaction(async client => {
    const { rows: [row] } = await client.query<{ answers: number | null; words: string | null }>(`SELECT k.answers,k.change_words AS words FROM course_feedback_course k JOIN course_feedback_round r ON (r.institution_id,r.id)=(k.institution_id,k.round_id)
      WHERE k.institution_id=$1 AND k.id=$4 AND ${mayRead} FOR UPDATE OF k`, [scope.institution, scope.account, scope.role, x.course]);
    if (!row || row.answers === null) throw stale();
    if (row.answers < MIN_ANSWERS) throw new WorkflowError("Too few students answered, so there is nothing to reply to.");
    if (row.words === x.words) return;
    await client.query("UPDATE course_feedback_course SET change_words=$3,change_by=$4 WHERE institution_id=$1 AND id=$2", [scope.institution, x.course, x.words, scope.account]);
    await audit(client, scope, x.course, "course_feedback.replied");
  });
}

/** For lib/teaching-year.ts: one teacher's courses whose round closed in the academic year that starts on 1 June of `year`. Rounds with too few answers
 * are left out. For the teacher, a head (rounds of their own department only) and the principal; null for anyone else and when there is nothing. */
export async function courseFeedbackYear(scope: Scope, teacher: string, year: number): Promise<{ courses: number; answers: number; favourable: number } | null> {
  if (!["faculty", "hod", "principal"].includes(scope.role) || scope.role === "faculty" && scope.account !== teacher || !Number.isInteger(year) || year < 2000 || year > 2100) return null;
  await countClosed(scope.institution);
  const { rows } = await db.query<Tally & { total: number }>(`SELECT t.course_id,t.question,t.choice,t.answers,k.answers AS total FROM course_feedback_course k JOIN course_feedback_round r ON (r.institution_id,r.id)=(k.institution_id,k.round_id)
      JOIN course_feedback_tally t ON (t.institution_id,t.course_id)=(k.institution_id,k.id)
    WHERE k.institution_id=$1 AND k.answers>=${MIN_ANSWERS} AND r.closes_on>=make_date($5,6,1) AND r.closes_on<make_date($5+1,6,1) AND ${mayRead}
      AND EXISTS (SELECT 1 FROM course_feedback_teacher x WHERE (x.institution_id,x.course_id,x.teacher_id)=(k.institution_id,k.id,$4))`, [scope.institution, scope.account, scope.role, teacher, year]);
  if (!rows.length) return null;
  const totals = new Map(rows.map(row => [row.course_id, row.total])), answers = [...totals.values()].reduce((a, b) => a + b, 0);
  const good = rows.filter(row => (questions[row.question - 1].good as readonly number[]).includes(row.choice)).reduce((sum, row) => sum + row.answers, 0);
  return { courses: totals.size, answers, favourable: Math.round(100 * good / (answers * questions.length)) };
}

// ---- Alerts and counting (lib/schedules.ts) ----
type Asked = Pick<PoolClient, "query">;
/** Who is in the classes of a round now, each with the courses that ask them. */
async function studentsOf(client: Asked, institution: string, round: string) {
  return (await client.query<{ account: string; course: string; same: string }>(`SELECT x.account_id AS account,k.id AS course,k.key_check AS same FROM course_feedback_course k
    JOIN roster x ON x.institution_id=k.institution_id AND x.offering_id=k.offering_id AND x.role='student' AND x.ended_at IS NULL
    JOIN membership m ON (m.institution_id,m.account_id,m.role)=(x.institution_id,x.account_id,x.role) AND m.ended_at IS NULL
    WHERE k.institution_id=$1 AND k.round_id=$2 AND k.answers IS NULL AND NOT k.cancelled AND ${notSuspendedSql("m.institution_id", "m.account_id")}`, [institution, round])).rows;
}
/** 'open' tells everyone in the round's classes once; 'last' only those with a course they have not answered. Who that is stays in this function. */
async function tell(client: Asked, institution: string, round: string, stage: "open" | "last"): Promise<number> {
  let people = await studentsOf(client, institution, round);
  if (stage === "last") {
    const key = serverKey();
    // Without the round's own key nobody can answer any more, so nobody is reminded to.
    const asked = key ? people.filter(p => p.same === keyCheck(key, institution, p.course)).map(p => ({ ...p, code: code(key, institution, p.course, p.account) })) : [];
    const done = new Set((await client.query<{ code: string }>("SELECT x AS code FROM public.course_feedback_answered($1,$2) x", [institution, asked.map(p => p.code)])).rows.map(row => row.code));
    people = asked.filter(p => !done.has(p.code));
  }
  const { rows: [sent] } = await client.query<{ n: number }>("SELECT public.course_feedback_tell($1,$2,$3,$4) AS n", [institution, round, stage, [...new Set(people.map(p => p.account))]]);
  return sent.n;
}
/** For the worker, every college: counts closed rounds, tells students that one opened, and reminds on the day before the last (or the last day,
 * when the run before was missed). Each alert goes once; late for both, only the reminder. */
export async function feedbackRounds(pool: Pool): Promise<number> {
  await pool.query("SELECT public.course_feedback_close()");
  const { rows } = await pool.query<{ institution: string; round: string; last: boolean }>(`SELECT r.institution_id AS institution,r.id AS round,r.closes_on-${today}<=1 AS last FROM course_feedback_round r JOIN institution i ON i.id=r.institution_id
    WHERE r.cancelled_by IS NULL AND ${today} BETWEEN r.opens_on AND r.closes_on AND (NOT r.told_open OR NOT r.told_last AND r.closes_on-${today}<=1) ORDER BY r.closes_on,r.id`);
  let sent = 0;
  for (const row of rows) sent += await tell(pool, row.institution, row.round, row.last ? "last" : "open");
  return sent;
}
