import type { PoolClient } from "pg";
import { createHash } from "node:crypto";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { csv } from "./exports";
import { cellText, parseCell, type Entry } from "./mark-cell";
import type { Scope } from "./scope";
import { phaseOrder, semesterJoin, subjectClosed, type SemesterPhase } from "./semester-dates";
import { studentName } from "./student-name";
import { once } from "./send-once";
import { onlyFor, stale } from "./workflow-error";

// SA-015 (marks): per-student internal (CIE) marks. lib/cie.ts holds the department-approved scheme (weights); this module
// records the marks themselves. A current teacher of an offering defines an assessment (IA-1, out of 30, optional weight and
// date), enters each rostered student's marks or "AB" for absent, and publishes it to students with confirmation. Until then
// marks are visible only to the course's teachers. After publication a change needs a reason and becomes a new revision;
// earlier revisions stay as the correction trail. Students see their own published marks; mentors see their current mentees'
// published marks; the course's department head sees published averages and distributions. Nobody else reads them.

export { cellText, parseCell, type Entry };

/** A published score below this share of the maximum is flagged to the mentor. */
export const LOW_MARKS_PERCENT = 40;

export type Scored = { max_marks: number; weight: number | null; marks: number | null; absent: boolean };
/**
 * The internal score from entered marks. Absent counts as 0 out of the maximum; components with no entry are left out.
 * When every counted component has a weight, the weighted score is also given (each component's share times its weight,
 * over the weights counted).
 */
export function internalScore(items: Scored[]) {
  const counted = items.filter(i => i.absent || i.marks !== null);
  const scored = counted.reduce((sum, i) => sum + (i.marks ?? 0), 0);
  const max = counted.reduce((sum, i) => sum + i.max_marks, 0);
  const weights = counted.reduce((sum, i) => sum + (i.weight ?? 0), 0);
  const weighted = counted.length && counted.every(i => i.weight) ? Math.round(1000 * counted.reduce((sum, i) => sum + (i.marks ?? 0) / i.max_marks * i.weight!, 0) / weights) / 10 : null;
  return { counted: counted.length, scored, max, percent: max ? Math.round(1000 * scored / max) / 10 : null, weighted };
}
export const isLow = (marks: number | null, max: number) => (marks ?? 0) * 100 < LOW_MARKS_PERCENT * max;

// The teacher holds a current faculty membership, a current faculty roster place on the offering, and its department is on.
const teaching = (offering: string) => `EXISTS (SELECT 1 FROM roster t JOIN membership tm USING (institution_id,account_id,role)
  JOIN offering tof ON (tof.institution_id,tof.id)=(t.institution_id,t.offering_id) JOIN course tc ON (tc.institution_id,tc.id)=(tof.institution_id,tof.course_id)
  JOIN department td ON (td.institution_id,td.id)=(tc.institution_id,tc.department_id) AND td.active
  WHERE t.institution_id=$1 AND t.offering_id=${offering} AND t.account_id=$2 AND t.role='faculty' AND t.ended_at IS NULL AND tm.ended_at IS NULL)`;
const rostered = (offering: string, student: string) => `EXISTS (SELECT 1 FROM roster sr JOIN membership sm USING (institution_id,account_id,role)
  WHERE sr.institution_id=$1 AND sr.offering_id=${offering} AND sr.account_id=${student} AND sr.role='student' AND sr.ended_at IS NULL AND sm.ended_at IS NULL)`;
const latest = `(SELECT DISTINCT ON (m.student_id) m.* FROM internal_mark m WHERE m.institution_id=$1 AND m.assessment_id=a.id ORDER BY m.student_id,m.revision DESC)`;

async function lockTeacher(client: PoolClient, scope: Scope, offering: string) {
  if (scope.role !== "faculty") throw onlyFor("faculty");
  const { rowCount } = await client.query(`SELECT 1 FROM roster t JOIN membership tm USING (institution_id,account_id,role)
    WHERE t.institution_id=$1 AND t.offering_id=$3 AND t.account_id=$2 AND t.role='faculty' AND t.ended_at IS NULL AND tm.ended_at IS NULL
      AND ${teaching("$3")} FOR SHARE OF t,tm`, [scope.institution, scope.account, offering]);
  if (!rowCount) throw new WorkflowError("Only a teacher who takes this class now can do this. If you do, refresh and try again.");
}
async function lockAssessment(client: PoolClient, scope: Scope, assessment: string) {
  const { rows: [row] } = await client.query<{ offering_id: string; max_marks: number; published: boolean; published_by: string | null }>(
    "SELECT offering_id,max_marks,published_at IS NOT NULL AS published,published_by FROM internal_assessment WHERE institution_id=$1 AND id=$2 FOR UPDATE",
    [scope.institution, assessment]);
  if (!row) throw stale();
  await lockTeacher(client, scope, row.offering_id);
  return row;
}

const createInput = z.object({
  offering: z.uuid(), name: z.string("Give the test a name, for example IA-1.").trim().min(1, "Give the test a name, for example IA-1.").max(60, "Use at most 60 letters."),
  max_marks: z.coerce.number("Say how many marks the test is out of, from 1 to 200.").int("Use a whole number.").min(1, "Maximum marks must be from 1 to 200.").max(200, "Maximum marks must be from 1 to 200."),
  weight: z.coerce.number("Use a number from 1 to 100.").int("Use a whole number.").min(1, "Use a number from 1 to 100.").max(100, "Use a number from 1 to 100.").optional(),
  held_on: z.iso.date("Choose the date it was held.").optional(),
});

async function insertAssessment(client: PoolClient, scope: Scope, input: z.infer<typeof createInput>) {
  await lockTeacher(client, scope, input.offering);
  const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO internal_assessment (institution_id,offering_id,name,max_marks,weight,held_on,created_by)
    VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`, [scope.institution, input.offering, input.name, input.max_marks, input.weight ?? null, input.held_on ?? null, scope.account]);
  if (!row) throw new WorkflowError("This course already has an assessment with that name.", { name: "This class already has a test with that name. Open it from the list, or use another name." });
  await audit(client, scope, row.id, "internal_marks.assessment_created", 1);
  return row.id;
}

/** A current teacher of the offering defines an assessment. Names are unique per offering, ignoring case. */
export function createAssessment(scope: Scope, raw: unknown, key?: string) {
  const input = createInput.parse(raw);
  return transaction(client => once(client, scope, "marks-create", key, input, () => insertAssessment(client, scope, input)));
}

/** A teacher deletes an unpublished assessment and its draft marks. Published assessments are kept. */
export function deleteAssessment(scope: Scope, raw: unknown) {
  const { assessment, seen } = z.object({ assessment: z.uuid(), seen: z.string().max(64).optional() }).parse(raw);
  return transaction(async client => {
    const row = await lockAssessment(client, scope, assessment);
    if (row.published) throw new WorkflowError("A published assessment cannot be deleted.");
    if (seen !== undefined && seen !== await savedFingerprint(client, scope, assessment, row.offering_id))
      throw new WorkflowError("Not deleted. Somebody changed these marks after you opened this page. Refresh and look at them first.");
    await client.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id=$2", [scope.institution, assessment]);
    await client.query("DELETE FROM internal_assessment WHERE institution_id=$1 AND id=$2", [scope.institution, assessment]);
    await audit(client, scope, assessment, "internal_marks.assessment_deleted");
  });
}

const entriesInput = z.array(z.object({ student: z.string().min(1).max(100), value: z.string().max(10),
  /** What the box held when the person opened the page. */ was: z.string().max(10).optional(),
  /** The person asked to take a saved draft mark away. An empty box alone never does. */ remove: z.boolean().optional() })).max(400);
/** The wish to publish in the same step, after the person saw the summary. `seen`: what was saved when their page was opened. */
const publishInput = z.object({ confirm: z.literal("yes", "Check the summary and confirm it."), seen: z.string().max(64).optional() });
const saveInput = z.object({ assessment: z.uuid(), reason: z.string().trim().max(300, "Use at most 300 letters.").optional(), entries: entriesInput, publish: publishInput.optional() });

/** A mark the person changed that somebody else changed first. Neither is lost: the saved one stays and the person chooses. */
export type MarkConflict = { student: string; name: string; mine: string; theirs: string; by: string | null };
export type SavedMarks = { /** Marks written now. */ saved: number; /** Marks the person typed that were already saved. */ same: number;
  /** Boxes the person emptied; the saved mark stayed. */ kept: number; conflicts: MarkConflict[];
  /** Asked to publish too: true when students see the marks now; false when they were only saved, because somebody else changed some first. */ published?: boolean };

/**
 * Saves the marks a person changed on one assessment. Each box comes with what it held when the page was opened (`was`), so an old page
 * changes nothing the person did not touch, and a mark somebody else changed since is not overwritten but returned with both values.
 * An empty box never takes a mark away; `remove` does, on a draft. After publication each change is a new revision carrying the reason, and
 * a published mark cannot be removed. Every student must be on the course now and every mark is checked against the maximum: with one
 * wrong box nothing is saved. `replace`: the caller worked out the marks itself (lab totals), so a different saved mark is replaced.
 */
async function writeMarks(client: PoolClient, scope: Scope, input: z.infer<typeof saveInput>, replace: boolean): Promise<SavedMarks> {
  const row = await lockAssessment(client, scope, input.assessment);
  const students = [...new Set(input.entries.map(e => e.student))];
  if (students.length !== input.entries.length) throw new WorkflowError("Each student can appear only once.");
  // Their places on the course are held until the marks are saved, so ending one at the same moment (undoing an approval) waits and then sees the mark.
  const { rows: allowed } = await client.query<{ id: string }>(`SELECT sr.account_id AS id FROM roster sr JOIN membership sm USING (institution_id,account_id,role)
    WHERE sr.institution_id=$1 AND sr.offering_id=$2 AND sr.account_id=ANY($3) AND sr.role='student' AND sr.ended_at IS NULL AND sm.ended_at IS NULL
    ORDER BY sr.account_id FOR SHARE OF sr`, [scope.institution, row.offering_id, students]);
  if (allowed.length !== students.length) throw new WorkflowError("Marks can be entered only for students currently on this course.");
  const { rows: current } = await client.query<{ student_id: string; revision: number; marks: string | null; absent: boolean; by: string }>(
    `SELECT DISTINCT ON (m.student_id) m.student_id,m.revision,m.marks,m.absent,u.name AS by FROM internal_mark m JOIN "user" u ON u.id=m.recorded_by
     WHERE m.institution_id=$1 AND m.assessment_id=$2 AND m.student_id=ANY($3) ORDER BY m.student_id,m.revision DESC`, [scope.institution, input.assessment, students]);
  const now = new Map(current.map(c => [c.student_id, { revision: c.revision, by: c.by, text: cellText({ marks: c.marks === null ? null : Number(c.marks), absent: c.absent }) }]));
  const changes: { student: string; entry: Entry | null; revision: number }[] = [], wrong: Record<string, string> = {};
  const clashes: Omit<MarkConflict, "name">[] = [];
  let same = 0, kept = 0;
  for (const e of input.entries) {
    const before = now.get(e.student), saved = before?.text ?? "", was = e.was?.trim();
    const clash = (mine: string) => clashes.push({ student: e.student, mine, theirs: saved, by: before?.by ?? null });
    if (e.remove) {
      if (!saved) same++;
      else if (row.published) wrong[`m:${e.student}`] = "A published mark can be corrected but not removed.";
      else if (was !== undefined && was !== saved) clash("");
      else changes.push({ student: e.student, entry: null, revision: before!.revision });
      continue;
    }
    const entry = parseCell(e.value, row.max_marks);
    if (entry === "invalid") { wrong[`m:${e.student}`] = `Enter marks from 0 to ${row.max_marks} (halves allowed), or AB for absent.`; continue; }
    const mine = cellText(entry);
    if (was !== undefined && mine === was) continue;  // not touched on that page, whatever is saved now
    if (!entry) { if (saved) kept++; }
    else if (mine === saved) { if (was !== undefined) same++; }
    else if (saved && !replace && (was === undefined || was !== saved)) clash(mine);
    else if (!saved && was) clash(mine);  // somebody took the mark away since
    else changes.push({ student: e.student, entry, revision: before?.revision ?? 0 });
  }
  const bad = Object.keys(wrong).length;
  if (bad) throw new WorkflowError(bad === 1 ? `Nothing was saved. ${Object.values(wrong)[0]}` : `Nothing was saved. Fix the ${bad} marks shown in red. ${Object.values(wrong)[0]}`, wrong);
  if (row.published && changes.some(c => c.revision) && !input.reason) throw new WorkflowError("Give a reason for correcting published marks.",
    { reason: "Say why you are changing a published mark. Students see this." });
  for (const c of changes) {
    if (!c.entry) await client.query("DELETE FROM internal_mark WHERE institution_id=$1 AND assessment_id=$2 AND student_id=$3", [scope.institution, input.assessment, c.student]);
    else if (!row.published && c.revision === 1) await client.query(`UPDATE internal_mark SET marks=$4,absent=$5,recorded_by=$6,recorded_at=clock_timestamp()
      WHERE institution_id=$1 AND assessment_id=$2 AND student_id=$3 AND revision=1`, [scope.institution, input.assessment, c.student, c.entry.marks, c.entry.absent, scope.account]);
    else await client.query(`INSERT INTO internal_mark (institution_id,assessment_id,student_id,revision,marks,absent,reason,recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [scope.institution, input.assessment, c.student, c.revision + 1, c.entry.marks, c.entry.absent, c.revision ? input.reason : null, scope.account]);
  }
  if (changes.length) await audit(client, scope, input.assessment, row.published && changes.some(c => c.revision) ? "internal_marks.corrected" : "internal_marks.saved");
  const names = clashes.length ? new Map((await client.query<{ id: string; name: string }>(`SELECT u.id,${studentName("$1", "u.id")} AS name FROM "user" u WHERE u.id=ANY($2)`,
    [scope.institution, clashes.map(c => c.student)])).rows.map(r => [r.id, r.name])) : null;
  return { saved: changes.length, same, kept, conflicts: clashes.map(c => ({ ...c, name: names!.get(c.student) ?? "" })) };
}

/** Saves the marks and, when asked, publishes them in the same step. Marks a colleague changed since the page was opened are never published
 * unseen: the person's own marks are saved then, and publishing waits until they have looked. */
async function writeAndPublish(client: PoolClient, scope: Scope, input: z.infer<typeof saveInput>, replace: boolean): Promise<SavedMarks> {
  if (!input.publish) return writeMarks(client, scope, input, replace);
  const row = await lockAssessment(client, scope, input.assessment);
  const behind = !row.published && input.publish.seen !== undefined && input.publish.seen !== await savedFingerprint(client, scope, input.assessment, row.offering_id);
  const result = await writeMarks(client, scope, input, replace);
  // A colleague may have published it a moment ago: what was saved is then seen by students already, so it is not called unpublished.
  if (behind || result.conflicts.length) return row.published ? result : { ...result, published: false };
  await publishLocked(client, scope, input.assessment, row);
  return { ...result, published: true };
}

export function saveMarks(scope: Scope, raw: unknown, { replace = false }: { replace?: boolean } = {}): Promise<SavedMarks> {
  const input = saveInput.parse(raw);
  return transaction(client => writeAndPublish(client, scope, input, replace));
}

/** A new test and its first marks in one step, published too when asked: all of it is stored, or nothing. The same send twice makes one test. */
export function startAssessment(scope: Scope, raw: unknown, key?: string): Promise<SavedMarks & { assessment: string }> {
  const input = createInput.extend({ entries: entriesInput, publish: publishInput.optional() }).parse(raw), { entries, publish, ...test } = input;
  return transaction(async client => {
    const assessment = await once(client, scope, "marks-start", key, input, () => insertAssessment(client, scope, test));
    return { assessment, ...await writeAndPublish(client, scope, { assessment, entries, publish: publish && { confirm: publish.confirm } }, false) };
  });
}

/** What a teacher saw before publishing: one short fingerprint of every mark on the test. */
export const marksFingerprint = (cells: { student: string; text: string }[]) =>
  createHash("sha256").update(cells.filter(c => c.text).map(c => `${c.student}=${c.text}`).sort().join("|")).digest("hex").slice(0, 16);

/** The same fingerprint of what is saved now, for the students the teacher's page lists. */
async function savedFingerprint(client: PoolClient, scope: Scope, assessment: string, offering: string) {
  const { rows } = await client.query<{ student_id: string; marks: string | null; absent: boolean }>(`SELECT DISTINCT ON (m.student_id) m.student_id,m.marks,m.absent FROM internal_mark m
    WHERE m.institution_id=$1 AND m.assessment_id=$2 AND ${rostered("$3", "m.student_id")} ORDER BY m.student_id,m.revision DESC`, [scope.institution, assessment, offering]);
  return marksFingerprint(rows.map(m => ({ student: m.student_id, text: cellText({ marks: m.marks === null ? null : Number(m.marks), absent: m.absent }) })));
}

/** Shows the marks to the students on the course. The caller holds the test's row and has checked the teacher. */
async function publishLocked(client: PoolClient, scope: Scope, assessment: string, row: { published: boolean; published_by: string | null }) {
  if (row.published) {
    // The same person's second press, or the same send again: it is published, as they asked.
    if (row.published_by === scope.account) return;
    throw new WorkflowError("These marks are already published.");
  }
  if (!(await client.query("SELECT 1 FROM internal_mark WHERE institution_id=$1 AND assessment_id=$2 LIMIT 1", [scope.institution, assessment])).rowCount)
    throw new WorkflowError("Enter at least one student's marks before publishing.");
  await client.query("UPDATE internal_assessment SET published_by=$3,published_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [scope.institution, assessment, scope.account]);
  await audit(client, scope, assessment, "internal_marks.published");
}

/** Publishes the marks as they are saved. Needs at least one entered mark and an explicit confirmation. */
export function publishAssessment(scope: Scope, raw: unknown) {
  const { assessment, seen } = publishInput.extend({ assessment: z.uuid() }).parse(raw);
  return transaction(async client => {
    const row = await lockAssessment(client, scope, assessment);
    if (!row.published && seen !== undefined && seen !== await savedFingerprint(client, scope, assessment, row.offering_id))
      throw new WorkflowError("Not published. Somebody changed these marks after you opened this page. Refresh, check them, then publish.");
    await publishLocked(client, scope, assessment, row);
  });
}

export type Assessment = { id: string; name: string; max_marks: number; weight: number | null; held_on: string | null; published_at: Date | null };
export type Revision = { revision: number; marks: number | null; absent: boolean; reason: string | null; recorded_at: Date; by: string };
export type GridStudent = { id: string; name: string; usn: string | null; entries: Record<string, Entry & { revisions: Revision[] }> };
export type TeacherCourse = { offering_id: string; course: string; section: string; term: string; phase: SemesterPhase; retired?: boolean };

/** Offerings the reader currently teaches; retired subjects (still readable) come last. */
export async function teachingCourses(scope: Scope): Promise<TeacherCourse[]> {
  if (scope.role !== "faculty") return [];
  return (await db.query<TeacherCourse>(`SELECT o.id AS offering_id,c.name AS course,s.name AS section,t.name AS term,w.phase,${subjectClosed("o")} AS retired FROM offering o
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) ${semesterJoin("o")}
    WHERE o.institution_id=$1 AND ${teaching("o.id")} ORDER BY ${subjectClosed("o")},${phaseOrder("w.phase")},t.created_at DESC,c.name,s.name`, [scope.institution, scope.account])).rows;
}

/** The teacher's grid: the offering's current roster, every assessment (drafts too) and each entry with its revision trail. */
export async function teacherGrid(scope: Scope, offering: string): Promise<{ course: TeacherCourse; assessments: Assessment[]; students: GridStudent[] } | null> {
  if (scope.role !== "faculty" || !z.uuid().safeParse(offering).success) return null;
  const course = (await teachingCourses(scope)).find(c => c.offering_id === offering);
  if (!course) return null;
  const args = [scope.institution, scope.account, offering];
  const [{ rows: assessments }, { rows: students }, { rows: marks }] = await Promise.all([
    db.query<Assessment>(`SELECT a.id,a.name,a.max_marks,a.weight,to_char(a.held_on,'YYYY-MM-DD') AS held_on,a.published_at
      FROM internal_assessment a WHERE a.institution_id=$1 AND a.offering_id=$3 AND ${teaching("$3")} ORDER BY a.held_on NULLS LAST,a.created_at`, args),
    db.query<{ id: string; name: string; usn: string | null }>(`SELECT u.id,${studentName("$1", "u.id")} AS name,p.usn FROM roster r JOIN "user" u ON u.id=r.account_id
      LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(r.institution_id,r.account_id)
      WHERE r.institution_id=$1 AND r.offering_id=$3 AND r.role='student' AND ${rostered("$3", "r.account_id")} AND ${teaching("$3")} ORDER BY p.usn NULLS LAST,name`, args),
    db.query<{ assessment_id: string; student_id: string } & Omit<Revision, "marks"> & { marks: string | null }>(`SELECT m.assessment_id,m.student_id,m.revision,m.marks,m.absent,m.reason,m.recorded_at,u.name AS by
      FROM internal_mark m JOIN internal_assessment a ON (a.institution_id,a.id)=(m.institution_id,m.assessment_id) JOIN "user" u ON u.id=m.recorded_by
      WHERE m.institution_id=$1 AND a.offering_id=$3 AND ${teaching("$3")} ORDER BY m.revision DESC`, args),
  ]);
  return { course, assessments, students: students.map(s => {
    const entries: GridStudent["entries"] = {};
    for (const m of marks.filter(m => m.student_id === s.id)) {
      const revision = { ...m, marks: m.marks === null ? null : Number(m.marks) };
      if (entries[m.assessment_id]) entries[m.assessment_id].revisions.push(revision);
      else entries[m.assessment_id] = { marks: revision.marks, absent: m.absent, revisions: [revision] };
    }
    return { ...s, entries };
  }) };
}

/** CSV class sheet for a teacher of the offering: every student and assessment, with each assessment's status. */
export async function marksSheet(scope: Scope, offering: string) {
  const grid = await teacherGrid(scope, offering);
  if (!grid) return null;
  await transaction(async client => { await lockTeacher(client, scope, offering); await audit(client, scope, offering, "internal_marks.exported"); });
  const head = grid.assessments.map(a => `${a.name} (out of ${a.max_marks}${a.weight ? `, ${a.weight}%` : ""}${a.published_at ? "" : ", draft"})`);
  return { name: `${grid.course.course}-${grid.course.section}`.replace(/[^\w-]+/g, "-").toLowerCase(), body: csv([["Student", "USN", ...head, "Total", "Out of", "Percent"],
    ...grid.students.map(s => {
      const score = internalScore(grid.assessments.map(a => ({ ...a, marks: s.entries[a.id]?.marks ?? null, absent: s.entries[a.id]?.absent ?? false })));
      return [s.name, s.usn, ...grid.assessments.map(a => cellText(s.entries[a.id])), score.counted ? score.scored : null, score.counted ? score.max : null, score.percent];
    })]) };
}

export type PublishedCourse = TeacherCourse & { items: (Assessment & { marks: number | null; absent: boolean; entered: boolean; corrected: { reason: string | null; at: Date } | null })[] };

type PublishedRow = Assessment & { student_id: string; offering_id: string; marks: string | null; absent: boolean | null; revision: number | null; reason: string | null; recorded_at: Date | null };
/** Published assessments with each student's latest entry, all in one read: for the students and subjects named in pairs, and for `own`, one
 * student's subjects now. */
const publishedRows = async (institution: string, students: string[], offerings: string[], own: string | null = null) => (await db.query<PublishedRow>(
  `WITH q AS (SELECT p.student_id,p.offering_id FROM unnest($2::text[],$3::uuid[]) p(student_id,offering_id)
     UNION SELECT r.account_id,r.offering_id FROM roster r WHERE r.institution_id=$1 AND r.account_id=$4 AND r.role='student' AND r.ended_at IS NULL)
   SELECT q.student_id,a.offering_id,a.id,a.name,a.max_marks,a.weight,to_char(a.held_on,'YYYY-MM-DD') AS held_on,a.published_at,l.marks,l.absent,l.revision,l.reason,l.recorded_at
   FROM q JOIN internal_assessment a ON (a.institution_id,a.offering_id)=($1,q.offering_id)
   LEFT JOIN LATERAL (SELECT m.* FROM internal_mark m WHERE (m.institution_id,m.assessment_id)=(a.institution_id,a.id) AND m.student_id=q.student_id
     ORDER BY m.revision DESC LIMIT 1) l ON true
   WHERE a.published_at IS NOT NULL ORDER BY a.held_on NULLS LAST,a.published_at`, [institution, students, offerings, own])).rows;
/** One student's published entries on the subjects they are on now. It checks nobody: the caller decides which subjects the reader may see (lib/student-record-page.ts). */
export const publishedEntries = async (institution: string, student: string) => (await publishedRows(institution, [], [], student))
  .map(r => ({ offering_id: r.offering_id, name: r.name, max_marks: r.max_marks, marks: r.marks === null ? null : Number(r.marks), absent: !!r.absent }));
const withItems = (offerings: TeacherCourse[], rows: PublishedRow[]): PublishedCourse[] => offerings.map(o => ({ ...o, items: rows.filter(r => r.offering_id === o.offering_id).map(r => ({ id: r.id, name: r.name, max_marks: r.max_marks, weight: r.weight,
  held_on: r.held_on, published_at: r.published_at, marks: r.marks === null ? null : Number(r.marks), absent: !!r.absent, entered: r.revision !== null,
  corrected: r.revision && r.revision > 1 ? { reason: r.reason, at: r.recorded_at! } : null })) }));

/** The published marks of many students: a teacher's thirty mentees took sixty reads. */
async function publishedFor(institution: string, students: { student: string; offerings: TeacherCourse[] }[]): Promise<PublishedCourse[][]> {
  const asked = students.flatMap(s => s.offerings.map(o => ({ student: s.student, offering: o.offering_id })));
  if (!asked.length) return students.map(() => []);
  const found = Map.groupBy(await publishedRows(institution, asked.map(q => q.student), asked.map(q => q.offering)), r => r.student_id);
  return students.map(s => withItems(s.offerings, found.get(s.student) ?? []));
}
/** The subjects each of these students is on now, in the order they are shown. */
async function subjectsOf(institution: string, students: string[]) {
  if (!students.length) return new Map<string, TeacherCourse[]>();
  const { rows } = await db.query<TeacherCourse & { student_id: string }>(`WITH mine AS (SELECT DISTINCT sr.account_id AS student_id,sr.offering_id FROM roster sr JOIN membership sm USING (institution_id,account_id,role)
      WHERE sr.institution_id=$1 AND sr.account_id=ANY($2::text[]) AND sr.role='student' AND sr.ended_at IS NULL AND sm.ended_at IS NULL)
    SELECT mine.student_id,o.id AS offering_id,c.name AS course,s.name AS section,t.name AS term,w.phase FROM mine JOIN offering o ON (o.institution_id,o.id)=($1,mine.offering_id)
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
    JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active ${semesterJoin("o")}
    ORDER BY ${phaseOrder("w.phase")},t.created_at DESC,c.name`, [institution, students]);
  const of = new Map<string, TeacherCourse[]>(students.map(s => [s, []]));
  for (const { student_id, ...course } of rows) of.get(student_id)!.push(course);
  return of;
}

/** A student's own published marks on the courses they are enrolled on now. */
export async function ownMarks(scope: Scope): Promise<PublishedCourse[]> {
  if (scope.role !== "student") return [];
  // Both at once, so a page that asks for them waits for the database once. Whose subjects count is decided by the first read alone.
  const [subjects, rows] = await Promise.all([subjectsOf(scope.institution, [scope.account]), publishedRows(scope.institution, [], [], scope.account)]);
  return withItems(subjects.get(scope.account) ?? [], rows);
}

/** A mentor's current mentees, each with their published marks per course. */
export async function menteeMarks(scope: Scope): Promise<{ student_id: string; name: string; usn: string | null; courses: PublishedCourse[] }[]> {
  if (scope.role !== "faculty") return [];
  const { rows: mentees } = await db.query<{ student_id: string; name: string; usn: string | null }>(`SELECT a.student_id,${studentName("$1", "a.student_id")} AS name,p.usn
    FROM mentor_assignment a JOIN "user" u ON u.id=a.student_id LEFT JOIN person_detail p ON (p.institution_id,p.account_id)=(a.institution_id,a.student_id)
    WHERE a.institution_id=$1 AND a.mentor_id=$2 AND a.ended_at IS NULL
      AND EXISTS (SELECT 1 FROM membership x WHERE x.institution_id=$1 AND x.account_id=$2 AND x.role='faculty' AND x.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM membership x WHERE x.institution_id=$1 AND x.account_id=a.student_id AND x.role='student' AND x.ended_at IS NULL)
    ORDER BY name`, [scope.institution, scope.account]);
  const subjects = await subjectsOf(scope.institution, mentees.map(m => m.student_id));
  const courses = await publishedFor(scope.institution, mentees.map(m => ({ student: m.student_id, offerings: subjects.get(m.student_id) ?? [] })));
  return mentees.map((m, i) => ({ ...m, courses: courses[i] }));
}

/** Histogram bands of the maximum, in percent. */
export const BANDS = ["0–39%", "40–59%", "60–74%", "75–89%", "90–100%"] as const;
export const band = (marks: number, max: number) => { const p = 100 * marks / max; return p < 40 ? 0 : p < 60 ? 1 : p < 75 ? 2 : p < 90 ? 3 : 4; };
export type DepartmentAssessment = Assessment & { entered: number; absent: number; average: number | null; bands: number[] };

/** The department head: published assessments on their department's offerings, with the average and distribution. */
export async function departmentMarks(scope: Scope): Promise<(TeacherCourse & { assessments: DepartmentAssessment[] })[]> {
  if (scope.role !== "hod") return [];
  const { rows: courses } = await db.query<TeacherCourse>(`SELECT o.id AS offering_id,c.name AS course,s.name AS section,t.name AS term,w.phase FROM offering o
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id) JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id) ${semesterJoin("o")}
    WHERE o.institution_id=$1 AND EXISTS (SELECT 1 FROM membership h WHERE h.institution_id=$1 AND h.account_id=$2 AND h.role='hod'
      AND h.department_id=c.department_id AND h.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM internal_assessment a WHERE (a.institution_id,a.offering_id)=(o.institution_id,o.id) AND a.published_at IS NOT NULL)
    ORDER BY ${phaseOrder("w.phase")},t.created_at DESC,c.name,s.name`, [scope.institution, scope.account]);
  if (!courses.length) return [];
  // Students who have since left the course are not counted, so the figures match the class list.
  const { rows } = await db.query<Assessment & { offering_id: string; marks: (string | null)[] }>(`SELECT a.offering_id,a.id,a.name,a.max_marks,a.weight,
      to_char(a.held_on,'YYYY-MM-DD') AS held_on,a.published_at,coalesce(array_agg(l.marks) FILTER (WHERE l.student_id IS NOT NULL),'{}') AS marks
    FROM internal_assessment a LEFT JOIN LATERAL ${latest} l ON ${rostered("a.offering_id", "l.student_id")}
    WHERE a.institution_id=$1 AND a.offering_id=ANY($2) AND a.published_at IS NOT NULL
    GROUP BY a.institution_id,a.id ORDER BY a.held_on NULLS LAST,a.published_at`, [scope.institution, courses.map(c => c.offering_id)]);
  return courses.map(c => ({ ...c, assessments: rows.filter(r => r.offering_id === c.offering_id).map(({ marks, offering_id, ...a }) => {
    void offering_id;
    const scored = marks.filter(m => m !== null).map(Number);
    const bands = BANDS.map(() => 0);
    for (const m of scored) bands[band(m, a.max_marks)]++;
    return { ...a, entered: marks.length, absent: marks.length - scored.length,
      average: scored.length ? Math.round(10 * scored.reduce((x, y) => x + y, 0) / scored.length) / 10 : null, bands };
  }) }));
}
