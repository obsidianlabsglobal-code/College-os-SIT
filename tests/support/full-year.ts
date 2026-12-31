import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { academicYears, appraisalList, decideAppraisal, factsMark, myAppraisal, saveAppraisal, switchAppraisal } from "../../lib/appraisal";
import { answerFeedback, feedbackOverview, openRound, replyToClass } from "../../lib/course-feedback";
import { addWork, saveProfile } from "../../lib/faculty-profile";
import { addMentoringRecord, agreeGoal } from "../../lib/mentoring";
import { addProctorMeeting } from "../../lib/proctor-diary";
import type { Scope } from "../../lib/scope";
import { saveResultEntry, saveResultTry, saveReviewDate, myResults } from "../../lib/vtu-results";
import { demoEmail } from "../../scripts/fixtures";
import type { FullDay } from "./full-day";

// What a year leaves behind in the college of fullDay(): marks, a mentor and meetings, results with a subject to clear, a teacher's profile, appraisals at
// every step and course feedback. Written with the app's own functions, so a picture shows only what the app can hold. All made up.
export type FullYear = { head: string; principal: string; appraisal: string; form: string; result: string; /** The entry of a subject still failed. */ failed: string; /** The academic year now. */ year: number };

export async function fullYear({ institution: i, student, teacher }: FullDay): Promise<FullYear> {
  const url = process.env.MIGRATION_DATABASE_URL;
  if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname)) throw Error("Use a local fictional migration database.");
  const db = new Client({ connectionString: url }), tag = student.slice(-6), head = `day-head-${tag}`, principal = `day-principal-${tag}`;
  const as = (account: string, role: Scope["role"]): Scope => ({ institution: i, account, role }), day = (n: number) => new Date(Date.now() + 5.5 * 3600_000 + n * 86_400_000).toISOString().slice(0, 10);
  const own = as(student, "student"), taught = as(teacher, "faculty"), leads = as(head, "hod"), rules = as(principal, "principal");
  await db.connect();
  try {
    const { rows: subjects } = await db.query<{ offering: string; course: string; course_id: string; term_id: string; department_id: string }>(`SELECT o.id AS offering,c.name AS course,c.id AS course_id,o.term_id,c.department_id
      FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) WHERE o.institution_id=$1 ORDER BY c.name`, [i]);
    const department = subjects[0].department_id, section = randomUUID(), more = ["Dr. Asha Fictional", "Bhaskar Sample Raghavan", "Prof. Chitra Example"].map((name, n) => ({ id: `day-teacher-${n + 2}-${tag}`, name }));
    // The principal, and three more teachers of the department, each with a subject of the next class.
    await db.query(`INSERT INTO "user" (id,name,email,"emailVerified") SELECT x.id,x.name,x.email,true FROM jsonb_to_recordset($1::jsonb) x(id text,name text,email text)`,
      [JSON.stringify([{ id: principal, name: "Dr. Principal Fictional" }, ...more].map(p => ({ ...p, email: demoEmail(p.id) })))]);
    await db.query(`INSERT INTO account (id,"accountId","providerId","userId",password,"updatedAt") SELECT x||'-login',x,'credential',x,(SELECT a.password FROM account a JOIN "user" u ON u.id=a."userId" WHERE u.email=$2 AND a."providerId"='credential'),now()
      FROM unnest($1::text[]) x`, [[head, principal], demoEmail("student")]);
    await db.query("INSERT INTO membership (institution_id,account_id,role) SELECT $1::uuid,x,'faculty' FROM unnest($2::text[]) x UNION ALL SELECT $1,$3,'principal'", [i, more.map(t => t.id), principal]);
    await db.query("INSERT INTO guide_walkthrough (institution_id,account_id,role,outcome) VALUES ($1,$2,'hod','finished'),($1,$3,'principal','finished')", [i, head, principal]);
    await db.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,'Section E')", [i, section]);
    for (const [n, t] of more.entries()) {
      const offering = randomUUID();
      await db.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, offering, subjects[n].course_id, section, subjects[n].term_id]);
      await db.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')", [i, offering, t.id]);
    }
    // Two tests in each subject, the second not yet everywhere, for the whole class.
    const { rows: mates } = await db.query<{ id: string }>("SELECT account_id AS id FROM membership WHERE institution_id=$1 AND role='student' ORDER BY account_id", [i]);
    for (const [n, s] of subjects.entries()) for (const test of n < 3 ? [1, 2] : [1]) {
      const { rows: [a] } = await db.query<{ id: string }>("INSERT INTO internal_assessment (institution_id,offering_id,name,max_marks,created_by,published_by,published_at) VALUES ($1,$2,$3,50,$4,$4,now()) RETURNING id", [i, s.offering, `Test ${test}`, teacher]);
      await db.query(`INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,recorded_by) SELECT $1,$2,x,1,CASE WHEN x=$4 THEN $5 ELSE 14+(o::int*7+$6)%36 END,$7 FROM unnest($3::text[]) WITH ORDINALITY u(x,o)`,
        [i, a.id, mates.map(m => m.id), student, [16, 44, 38, 41, 29, 46][n] + test, n, teacher]);
    }
    // A mentor, two meetings and two goals.
    const { rows: [pair] } = await db.query<{ id: string }>("INSERT INTO mentor_assignment (institution_id,mentor_id,student_id,assigned_by,started_at) VALUES ($1,$2,$3,$4,now()-interval '90 days') RETURNING id", [i, teacher, student, principal]);
    for (const [met_on, topic, agreed_action, parent_contact] of [[day(-24), "First test", "Go to the doubt hour on Tuesdays until the second test", "none"], [day(-5), "Missed classes", "No more missed classes in Constitution of India this month. Meet again after the second test.", "call"]] as const)
      await addProctorMeeting(taught, { assignment: pair.id, met_on, topic, agreed_action, parent_contact });
    const goal = await addMentoringRecord(taught, { assignment: pair.id, kind: "goal", body: "Reach 85% attendance in every subject before the semester ends" });
    await agreeGoal(own, goal);
    await addMentoringRecord(taught, { assignment: pair.id, kind: "goal", body: "Solve one old question paper each week" });
    // Results: one subject failed twice, one cleared at the second try.
    for (const [semester, course_code, course_name, credits, internal_marks, external_marks] of [[1, "BMATE101", "Mathematics 1 for EE Stream", 4, 41, 36], [1, "BPHYE102", "Physics for EE Stream", 4, 38, 12], [1, "BBEE103", "Basics of Electrical Engineering", 3, 44, 40],
      [1, "BENGK106", "Communicative English", 1, 45, 41], [2, "BMATE201", "Mathematics 2 for EE Stream", 4, 33, 14], [2, "BCHEE202", "Chemistry for EE Stream", 4, 40, 31], [2, "BPLCK205", "Programming in C", 3, 47, 44]] as const)
      await saveResultEntry(own, { semester, course_code, course_name, credits, internal_marks, external_marks });
    const entry = async (code: string) => (await myResults(own))!.semesters.flatMap(s => s.courses).find(c => c.course_code === code)!;
    await saveResultTry(own, { entry: (await entry("BPHYE102")).id, attempt: 2, internal_marks: 38, external_marks: 27 });
    await saveReviewDate(own, { result: (await entry("BMATE201")).try_id, last_day: day(6) });
    // The teacher's profile.
    await saveProfile(taught, { designation: "Associate Professor", department, specialisation: "Power electronics, electric vehicle drives", highest_qualification: "Ph.D. in Power Electronics", further_qualifications: "", joined_on: "2014-07-21", orcid: "0000-0002-1825-0097", seen: 0 });
    const now = Number(day(0).slice(0, 4)), { current: year } = await academicYears(i);
    for (const [kind, title, place, y, month, link] of [["journal", "Soft switching of a two stage charger for light electric vehicles", "Fictional Transactions on Power Electronics", now - 1, 8, "10.1000/xyz123"], ["conference", "Teaching drives with a low cost bench", "Fictional Conference on Engineering Education", now - 1, 2, ""],
      ["patent", "A connector that locks while a battery charges", "Fictional Patent Office", now - 2, 11, ""], ["online_course", "Control of Electric Drives, 12 weeks", "Fictional Learning Platform", year, 9, ""], ["journal", "A review of battery models for buses", "Fictional Journal of Energy", year, 7, ""]] as const)
      await addWork(taught, { kind, title, place, year: y, month, link });
    await saveProfile(as(more[1].id, "faculty"), { designation: "Assistant Professor", department, seen: 0 });
    // Appraisals: last year's is closed and set the targets due now. This year one waits for the head, one for the principal, one was sent back and one is not begun.
    await switchAppraisal(rules, { on: true, revision: 0 });
    const target = (title: string, kind: string, number: number, y: number) => ({ id: randomUUID(), kind, title, number, year: y });
    const write = async (who: Scope, y: number, send: boolean, words: { teaching: string; research: string; service: string }, targets: ReturnType<typeof target>[], results: (due: { id: string }[]) => Record<string, unknown> = () => ({})) => {
      const page = (await myAppraisal(who, y))!;
      await saveAppraisal(who, { year: y, revision: page.revision, send, seen: factsMark(page.facts), words, notes: {}, results: results(page.past), targets });
    };
    const decide = async (who: Scope, id: string, y: number, decision: "approve" | "return", comment = "") => {
      const { id: appraisal } = (await appraisalList(who, y))!.find(t => t.teacherId === id)!;
      const { rows: [{ revision }] } = await db.query<{ revision: number }>("SELECT revision FROM teacher_year WHERE id=$1", [appraisal]);
      await decideAppraisal(who, { appraisal, revision, decision, comment });
    };
    const words = { teaching: "I moved the drives course to a bench that every student can use. Attendance rose after I began each class with one question from the last one.", research: "Two papers were accepted. A third is with the reviewers.", service: "I ran the lab safety week and mentored one student." };
    await write(taught, year - 1, true, words, [target("Papers in good journals", "papers", 2, year), target("Take the course on battery safety", "courses", 1, year)]);
    await decide(leads, teacher, year - 1, "approve"); await decide(rules, teacher, year - 1, "approve");
    await write(taught, year, false, { ...words, service: "" }, [target("Papers on battery chargers", "papers", 2, year + 1)], due => ({ [due[0].id]: { done: 1, note: "The second one is with the reviewers" } }));
    await write(as(more[0].id, "faculty"), year, true, words, [target("Redesign the machines laboratory", "projects", 1, year + 1), target("Papers", "papers", 2, year + 2)]);
    await write(as(more[1].id, "faculty"), year, true, words, [target("Training in assessment design", "hours", 30, year + 1)]);
    await decide(leads, more[1].id, year, "approve");
    await write(as(more[2].id, "faculty"), year, true, words, []);
    await decide(leads, more[2].id, year, "return", "Please set at least one target for next year.");
    const waiting = (await appraisalList(leads, year))!.find(t => t.teacherId === more[0].id)!.id!;
    // Feedback: a closed round of two courses, one with the teacher's line back, and a round that is open now, of which the student has answered one.
    const round = (courses: string[]) => openRound(leads, { courses, classes: [], opens: day(0), closes: day(6) }), asked = subjects.slice(0, 2);
    const ids = async (courses: string[]) => (await db.query<{ id: string }>("SELECT id FROM course_feedback_course WHERE institution_id=$1 AND offering_id=ANY($2) AND answers IS NULL ORDER BY array_position($2,offering_id)", [i, courses])).rows.map(r => r.id);
    await round(asked.map(s => s.offering));
    const closed = await ids(asked.map(s => s.offering)), lines = ["Keep the solved examples at the start of the class", "Please write bigger on the board", "The lab sheets help a lot, more of them", "A little slower before the test"];
    for (const course of closed) for (const [n, m] of mates.slice(0, 34).entries()) await answerFeedback(as(m.id, "student"), { course, answers: [1 + n % 3, 2 + n % 3, 1 + n % 2, 1 + n % 4, 1 + n % 5 % 3], words: lines[n] ?? "" });
    await db.query("UPDATE course_feedback_round SET opens_on=opens_on-12,closes_on=closes_on-12 WHERE institution_id=$1", [i]);
    await feedbackOverview(taught);
    await replyToClass(taught, { course: closed[1], words: "I will solve two old exam questions at the end of each unit." });
    const open = subjects.slice(2, 5).map(s => s.offering);
    await round(open);
    const answers = await ids(open);
    await answerFeedback(own, { course: answers[2], answers: [1, 3, 2, 2, 1], words: "" });
    return { head, principal, failed: (await entry("BMATE201")).id, year, appraisal: waiting, form: answers[0], result: closed[0] };
  } finally { await db.end(); }
}
