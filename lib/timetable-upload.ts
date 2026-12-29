import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { insertDraftSeries, lockSchedule, publishSeries, scheduleConflict, scheduleSlots, seriesWeeks, usableSlots } from "./academic-day";
import { newestTerm, syncSectionRoster } from "./class-subjects";
import { firstClassDate } from "./semester-dates";
import { applyTeachingCalendar } from "./term-end";
import { clashMessage, firstClash, manages, roomFor } from "./timetable-grid";
import { defaultPeriods, weekdays, type Period } from "./timetable-periods";
import { entryProblems, pendingName, personKeys, type ClassContext, type Draft } from "./timetable-draft";

// Timetable upload: the people who set up timetables (the office, the principal and the HOD of the class's department) check a
// draft read from a file and save it as the class's week. A teacher of the class can upload too; their draft waits for one of
// those people to check and save, because saving changes what every student of the class sees.
//
// Saving replaces the class's coming weekly classes in one step: classes still to come are cancelled (without one alert per
// class), draft classes are removed, and the uploaded week is added and published through the same checks as the grid
// (teacher, class, lab batch and room clashes, holidays, term end). Classes already held keep their attendance. Everything
// saving changed is recorded on the upload, so "Undo" puts the previous week back.

export const savers: Scope["role"][] = ["admin", "hod", "principal"];
const canSave = (scope: Scope) => savers.includes(scope.role);
const canUpload = (scope: Scope) => canSave(scope) || scope.role === "faculty";
const unavailable = () => new WorkflowError("This timetable upload is unavailable.");
export const REPLACED = "Replaced by an uploaded timetable";
const UNDONE = "Timetable upload undone";

// $1 institution, $2 account, $3 role; `sec` is the section row. A teacher uploads for a class they teach.
const teaches = `($3::text='faculty' AND EXISTS (SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
  JOIN membership m ON (m.institution_id,m.account_id,m.role)=(r.institution_id,r.account_id,r.role)
  WHERE r.institution_id=sec.institution_id AND o.section_id=sec.id AND r.account_id=$2 AND r.role='faculty' AND r.ended_at IS NULL AND m.ended_at IS NULL
    AND o.retired_at IS NULL))`;
const reaches = `(${manages} OR ${teaches})`;

export type UploadClass = { id: string; name: string };
export async function uploadClasses(scope: Scope): Promise<UploadClass[]> {
  if (!canUpload(scope)) return [];
  return (await db.query<UploadClass>(`SELECT sec.id,sec.name FROM section sec WHERE sec.institution_id=$1 AND sec.retired_at IS NULL
      AND EXISTS (SELECT 1 FROM offering o WHERE o.institution_id=sec.institution_id AND o.section_id=sec.id) AND ${reaches}
    ORDER BY sec.name,sec.id`, [scope.institution, scope.account, scope.role])).rows;
}

async function plan(client: Pick<PoolClient, "query">, institution: string) {
  const { rows: [row] } = await client.query<{ periods: Period[]; revision: number }>("SELECT periods,revision FROM timetable_period_plan WHERE institution_id=$1", [institution]);
  return row ? { periods: row.periods, revision: row.revision, saved: true } : { periods: defaultPeriods, revision: 0, saved: false };
}

/** What a draft for one class is matched against: its subjects and teachers, the college's teachers, lab batches and periods. */
export async function uploadContext(scope: Scope, section: string): Promise<ClassContext | null> {
  if (!canUpload(scope) || !z.uuid().safeParse(section).success) return null;
  const { rows: [head] } = await db.query<{ name: string }>(`SELECT sec.name FROM section sec WHERE sec.institution_id=$1 AND sec.id=$4
    AND sec.retired_at IS NULL AND ${reaches}`, [scope.institution, scope.account, scope.role, section]);
  if (!head) return null;
  const [subjects, staff, batches, periods] = await Promise.all([
    db.query<ClassContext["subjects"][number]>(`SELECT o.id,c.name,c.code,
        coalesce((SELECT json_agg(json_build_object('id',u.id,'name',u.name) ORDER BY u.name,u.id) FROM roster r
          JOIN membership m USING (institution_id,account_id,role) JOIN "user" u ON u.id=r.account_id
          WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='faculty' AND r.ended_at IS NULL AND m.ended_at IS NULL),'[]') AS teachers
      FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
      WHERE o.institution_id=$1 AND o.section_id=$2 AND c.retired_at IS NULL AND o.retired_at IS NULL AND o.term_id=${newestTerm("$1", "$2")}
      ORDER BY c.name,o.id`, [scope.institution, section]),
    db.query<{ id: string; name: string }>(`SELECT DISTINCT u.id,u.name FROM membership m JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL ORDER BY u.name,u.id`, [scope.institution]),
    db.query<{ id: string; name: string }>("SELECT id,name FROM lab_batch WHERE institution_id=$1 AND section_id=$2 ORDER BY number", [scope.institution, section]),
    plan(db, scope.institution),
  ]);
  return { sectionName: head.name, periods: periods.periods, subjects: subjects.rows, staff: staff.rows, batches: batches.rows };
}

// --- The draft as it comes back from the page ---

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const periodList = z.array(z.object({ label: z.string().trim().min(1).max(24), start: clock, end: clock, kind: z.enum(["class", "break"]) })).min(1).max(16);
const draftInput = z.object({
  version: z.literal(1),
  fileName: z.string().trim().min(1).max(200),
  tables: z.array(z.string().max(300)).max(30),
  table: z.number().int().min(0).max(29),
  periods: periodList,
  filePeriods: periodList.nullable(),
  useFilePeriods: z.boolean(),
  cells: z.array(z.object({
    day: z.number().int().min(1).max(6), slot: z.number().int().min(0).max(15), span: z.number().int().min(1).max(4),
    entries: z.array(z.object({ text: z.string().max(300), subject: z.string().max(160), teacher: z.string().max(128), batch: z.string().max(60),
      room: z.string().trim().max(60), skip: z.boolean(), teacherHint: z.string().max(400) })).min(1).max(4),
  })).max(120),
  subjects: z.array(z.object({ key: z.string().min(1).max(160), code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 ./-]{0,15}$/).nullable(),
    name: z.string().trim().min(2).max(120), teachers: z.array(z.string().max(160)).max(8), add: z.boolean() })).max(40),
  batches: z.array(z.object({ key: z.string().min(1).max(40), name: z.string().trim().min(1).max(40), add: z.boolean() })).max(9),
  room: z.string().trim().max(60),
  notes: z.array(z.string().max(400)).max(30),
});
const saveInput = z.object({ section: z.uuid(), draft: draftInput, upload: z.uuid().optional() });
const idInput = z.object({ upload: z.uuid() });

function checkPeriods(periods: Period[]) {
  const ok = periods.every(p => p.start < p.end) && periods.every((p, i) => i === 0 || periods[i - 1].end <= p.start)
    && periods.some(p => p.kind === "class") && new Set(periods.map(p => p.label.toLowerCase())).size === periods.length;
  if (!ok) throw new WorkflowError("The period times from the file overlap or are out of order. Keep the college's period times instead.");
}

async function lockActor(client: PoolClient, scope: Scope) {
  const actor = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, scope.role]);
  if (!actor.rowCount) throw unavailable();
}

async function managedClass(client: PoolClient, scope: Scope, section: string) {
  const { rows: [row] } = await client.query<{ name: string; department: string | null; term: string | null }>(`SELECT sec.name,
      (SELECT c.department_id FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        WHERE o.institution_id=sec.institution_id AND o.section_id=sec.id GROUP BY c.department_id ORDER BY count(*) DESC,c.department_id LIMIT 1) AS department,
      ${newestTerm("sec.institution_id", "sec.id")} AS term
    FROM section sec WHERE sec.institution_id=$1 AND sec.id=$4 AND sec.retired_at IS NULL AND ${manages}`, [scope.institution, scope.account, scope.role, section]);
  if (!row) throw unavailable();
  return row;
}

const cellName = (draft: Pick<Draft, "periods">, periods: Period[], cell: { day: number; slot: number }, subject: string) => {
  const classes = periods.filter(p => p.kind === "class");
  return `${weekdays[cell.day]} ${classes[cell.slot]?.label ?? `period ${cell.slot + 1}`}${subject ? ` (${subject})` : ""}`;
};

/** SQL: a class that belongs to the week being replaced: any, except the old term's while the class waits for a semester that has not started. */
const ofWeek = `(offering_id IN (SELECT w.offering_id FROM offering_semester w WHERE w.institution_id=$1 AND w.section_id=$2 AND w.phase='next')
  OR NOT EXISTS (SELECT 1 FROM offering_semester w WHERE w.institution_id=$1 AND w.section_id=$2 AND w.phase='next'))`;

/** Saves a checked draft as the class's week, replacing the classes still to come. Returns what changed. */
export async function saveUpload(scope: Scope, raw: unknown) {
  const { section, draft, upload } = saveInput.parse(raw);
  if (!canSave(scope)) throw unavailable();
  for (const cell of draft.cells) for (const entry of cell.entries) {
    const problems = entryProblems(entry, cell, draft);
    if (problems.length) throw new WorkflowError(`${weekdays[cell.day]}, period ${cell.slot + 1}: ${problems[0]}, or leave it out.`);
  }
  if (!draft.cells.some(c => c.entries.some(e => !e.skip))) throw new WorkflowError("Every class is left out. Keep at least one class to save.");
  try {
    return await transaction(async client => {
      const institution = scope.institution;
      await lockActor(client, scope);
      await lockSchedule(client, institution);
      const cls = await managedClass(client, scope, section);
      if (upload) {
        const waiting = await client.query("SELECT 1 FROM timetable_upload WHERE institution_id=$1 AND id=$2 AND section_id=$3 AND state='waiting' FOR UPDATE",
          [institution, upload, section]);
        if (!waiting.rowCount) throw new WorkflowError("This upload was already saved or dismissed. Refresh the page.");
      }

      // 1. Period times: the file's, when the person chose them.
      const before = await plan(client, institution);
      let periods = before.periods, periodsRevision: number | null = null;
      if (draft.useFilePeriods && draft.filePeriods) {
        checkPeriods(draft.filePeriods);
        periods = draft.filePeriods;
        const { rows: [saved] } = await client.query<{ revision: number }>(`INSERT INTO timetable_period_plan (institution_id,periods,updated_by) VALUES ($1,$2,$3)
          ON CONFLICT (institution_id) DO UPDATE SET periods=EXCLUDED.periods,revision=timetable_period_plan.revision+1,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()
          RETURNING revision`, [institution, JSON.stringify(periods), scope.account]);
        periodsRevision = saved.revision;
        await audit(client, scope, institution, "timetable.periods_saved", saved.revision);
      }
      const classPeriods = periods.map((p, i) => ({ ...p, index: i })).filter(p => p.kind === "class");

      // 2. Subjects and lab batches the file named that the class doesn't have yet, when the person kept them ticked.
      const used = (prefix: string, pick: (e: Draft["cells"][number]["entries"][number]) => string) =>
        new Set(draft.cells.flatMap(c => c.entries).filter(e => !e.skip).map(pick).filter(v => v.startsWith(prefix)).map(v => v.slice(prefix.length)));
      const offerings = new Map<string, { id: string; name: string }>();
      const { rows: own } = await client.query<{ id: string; name: string }>(`SELECT o.id,c.name FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
        WHERE o.institution_id=$1 AND o.section_id=$2 AND o.retired_at IS NULL AND c.retired_at IS NULL FOR SHARE OF o`, [institution, section]);
      for (const o of own) offerings.set(o.id, o);
      let subjectsAdded = 0;
      const newSubjects = used("new:", e => e.subject);
      if (newSubjects.size) {
        const { rowCount: on } = await client.query("SELECT 1 FROM department WHERE institution_id=$1 AND id=$2 AND active", [institution, cls.department]);
        if (!cls.department || !cls.term || !on) throw new WorkflowError(`${cls.name} has no subjects yet, so its department and term are unknown. Add one subject on Class subjects first.`);
      }
      for (const key of newSubjects) {
        const subject = draft.subjects.find(s => s.key === key && s.add);
        if (!subject) throw new WorkflowError("Pick a subject for every class, or leave it out.");
        const { rows: [found] } = await client.query<{ id: string; retired: boolean }>(`SELECT id,retired_at IS NOT NULL AS retired FROM course
          WHERE institution_id=$1 AND department_id=$2 AND (($3::text IS NOT NULL AND upper(replace(code,' ',''))=upper(replace($3,' ',''))) OR lower(name)=lower($4))
          ORDER BY retired_at NULLS FIRST,(upper(replace(code,' ',''))=upper(replace(coalesce($3,''),' ',''))) DESC NULLS LAST,id LIMIT 1 FOR UPDATE`,
        [institution, cls.department, subject.code, subject.name]);
        if (found?.retired) throw new WorkflowError(`The subject ${subject.name} is retired. Ask the office to restore it in College setup.`);
        let course = found?.id;
        if (!course) {
          course = (await client.query<{ id: string }>("INSERT INTO course (institution_id,department_id,name,code) VALUES ($1,$2,$3,$4) RETURNING id",
            [institution, cls.department, subject.name, subject.code])).rows[0].id;
          await audit(client, scope, course, "academic.course");
        }
        const { rows: [offering] } = await client.query<{ id: string; retired: boolean }>(`WITH added AS (INSERT INTO offering (institution_id,course_id,section_id,term_id)
            VALUES ($1,$2,$3,$4) ON CONFLICT (institution_id,course_id,section_id,term_id) DO NOTHING RETURNING id,false AS retired)
          SELECT id,retired FROM added UNION ALL SELECT id,retired_at IS NOT NULL FROM offering WHERE institution_id=$1 AND course_id=$2 AND section_id=$3 AND term_id=$4 LIMIT 1`,
        [institution, course, section, cls.term]);
        if (offering.retired) throw new WorkflowError(`${cls.name}'s subject ${subject.name} is retired. Restore it on Class subjects first.`);
        if (!offerings.has(offering.id)) { subjectsAdded++; await audit(client, scope, offering.id, "class.subject_added"); }
        offerings.set(`new:${key}`, { id: offering.id, name: subject.name });
        offerings.set(offering.id, { id: offering.id, name: subject.name });
      }
      if (subjectsAdded) await syncSectionRoster(client, institution, section);

      const batchIds = new Map<string, { id: string; number: number; name: string }>();
      const { rows: batches } = await client.query<{ id: string; number: number; name: string }>("SELECT id,number,name FROM lab_batch WHERE institution_id=$1 AND section_id=$2 ORDER BY number",
        [institution, section]);
      for (const b of batches) batchIds.set(b.id, b);
      for (const key of used("new:", e => e.batch)) {
        const wanted = draft.batches.find(b => b.key === key && b.add);
        if (!wanted) throw new WorkflowError("Pick a lab batch for every lab, or leave it out.");
        let batch = batches.find(b => b.name.toLowerCase() === wanted.name.toLowerCase());
        if (!batch) {
          const number = [1, 2, 3, 4, 5, 6, 7, 8, 9].find(n => !batches.some(b => b.number === n));
          if (!number) throw new WorkflowError(`${cls.name} already has nine lab batches.`);
          batch = (await client.query<{ id: string; number: number; name: string }>(`INSERT INTO lab_batch (institution_id,section_id,number,name,created_by)
            VALUES ($1,$2,$3,$4,$5) RETURNING id,number,name`, [institution, section, number, wanted.name, scope.account])).rows[0];
          batches.push(batch);
          await audit(client, scope, batch.id, "class.lab_batch_added");
        }
        batchIds.set(`new:${key}`, batch);
      }

      // 3. Every entry names a subject of this class and a current teacher of the college; the teacher joins that subject.
      const entries = draft.cells.flatMap(cell => cell.entries.filter(e => !e.skip).map(entry => ({ cell, entry })));
      for (const { cell, entry } of entries) {
        const offering = offerings.get(entry.subject);
        if (!offering) throw new WorkflowError(`${cellName(draft, periods, cell, "")}: choose a subject of ${cls.name}.`);
        const pending = pendingName(entry.teacher);
        if (pending !== null) {
          if (!pending || pending.length > 120) throw new WorkflowError(`${cellName(draft, periods, cell, offering.name)}: give the teacher's name.`);
        } else {
          const teacher = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE`,
            [institution, entry.teacher]);
          if (!teacher.rowCount) throw new WorkflowError(`${cellName(draft, periods, cell, offering.name)}: choose a teacher from the college's teachers.`);
          await client.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')
            ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL WHERE roster.ended_at IS NOT NULL`, [institution, offering.id, entry.teacher]);
        }
        if (entry.batch && !batchIds.has(entry.batch)) throw new WorkflowError(`${cellName(draft, periods, cell, offering.name)}: choose a lab batch of ${cls.name}.`);
        if (cell.slot + cell.span > classPeriods.length) throw new WorkflowError(`${cellName(draft, periods, cell, offering.name)}: the college has only ${classPeriods.length} class periods.`);
        const covered = periods.slice(classPeriods[cell.slot].index, classPeriods[cell.slot + cell.span - 1].index + 1);
        if (covered.some(p => p.kind !== "class")) throw new WorkflowError(`${cellName(draft, periods, cell, offering.name)} runs across a break. Make it shorter.`);
      }

      // 4. The class's coming week is replaced: drafts removed (kept here for Undo), coming classes cancelled. When the class is moving to a
      // semester that has not started, its week is that semester's: the old term's classes up to its last day are left alone.
      const { rows: drafts } = await client.query<{ row: object }>(`SELECT jsonb_build_object('id',id,'series_id',series_id,'offering_id',offering_id,'faculty_id',faculty_id,
          'room_id',room_id,'slot',slot::text,'created_by',created_by,'batch_id',batch_id,'batch_number',batch_number,'revision',revision) AS row
        FROM class_session WHERE institution_id=$1 AND section_id=$2 AND state='draft' AND lower(slot)>clock_timestamp() AND ${ofWeek}`, [institution, section]);
      await client.query(`DELETE FROM class_session WHERE institution_id=$1 AND section_id=$2 AND state='draft' AND ${ofWeek}`, [institution, section]);
      const { rows: cancelled } = await client.query<{ id: string; revision: number }>(`UPDATE class_session SET state='cancelled',change_reason=$3,revision=revision+1
        WHERE institution_id=$1 AND section_id=$2 AND state='published' AND lower(slot)>clock_timestamp() AND NOT recorded_after AND ${ofWeek} RETURNING id,revision`,
      [institution, section, REPLACED]);
      // Its own action, not class.cancelled: replacing a week must not send one cancellation alert per class.
      for (const row of cancelled) await audit(client, scope, row.id, "class.timetable_replaced", row.revision);

      // 5. The uploaded week, each class from its next day onward, through the grid's checks, published.
      const created: string[] = [];
      for (const { cell, entry } of entries) {
        const offering = offerings.get(entry.subject)!, batch = entry.batch ? batchIds.get(entry.batch)! : null;
        const name = cellName(draft, periods, cell, offering.name);
        try {
          const first = classPeriods[cell.slot], last = classPeriods[cell.slot + cell.span - 1];
          const date = await firstClassDate(client, institution, offering.id, cell.day, first.start);
          const start = `${date}T${first.start}`, end = `${date}T${last.end}`;
          const weeks = await seriesWeeks(client, institution, offering.id, date);
          const room = await roomFor(client, institution, entry.room || (batch ? undefined : draft.room) || undefined, batch ? `${cls.name} · ${batch.name}` : cls.name);
          const slots = await usableSlots(client, institution, offering.id, await scheduleSlots(client, institution, start, end, weeks));
          if (!slots.length) throw new WorkflowError("Every one of these classes falls on a holiday or after the term ends.");
          const pending = pendingName(entry.teacher);
          // A teacher who hasn't joined has no other classes to clash with; the class, batch and room are still checked.
          const clash = await firstClash(client, institution, { slots, section, faculty: pending !== null ? "" : entry.teacher, room, batch: batch?.number ?? null,
            skip: [], states: ["published", "conducted"] });
          if (clash) throw clashMessage(clash, periods);
          if (pending !== null) {
            created.push(await insertPendingSeries(client, scope, { offering: offering.id, section, room, slots, batch, teacher: pending }));
          } else {
            const ids = await insertDraftSeries(client, scope, { offering: offering.id, faculty: entry.teacher, room, start, end, weeks, batch: batch?.id });
            const { rows: [series] } = await client.query<{ series_id: string }>("SELECT series_id FROM class_session WHERE institution_id=$1 AND id=$2", [institution, ids[0]]);
            await publishSeries(client, scope, { series_id: series.series_id, offering_id: offering.id, faculty_id: entry.teacher, room_id: room });
            created.push(series.series_id);
          }
        } catch (error) {
          if (error instanceof WorkflowError) throw new WorkflowError(`${name}: ${error.message}`);  // as it is: it may begin with a teacher's name
          const conflict = error as { code?: string };
          if (conflict.code === "23P01") throw new WorkflowError(`${name}: this teacher, class, lab batch or room already has a class at that time.`);
          throw error;
        }
      }

      // 6. The record that makes Undo possible.
      const values = [institution, section, draft.fileName, JSON.stringify(draft), scope.account, cancelled.map(c => c.id), JSON.stringify(drafts.map(d => d.row)),
        created, periodsRevision ? JSON.stringify(before.periods) : null, periodsRevision];
      const { rows: [saved] } = upload
        ? await client.query<{ id: string }>(`UPDATE timetable_upload SET state='saved',file_name=$3,saved_by=$5,saved_at=clock_timestamp(),draft=$4,replaced=$6,removed_drafts=$7,
            created_series=$8,previous_periods=$9,periods_revision=$10 WHERE institution_id=$1 AND section_id=$2 AND id=$11 RETURNING id`, [...values, upload])
        : await client.query<{ id: string }>(`INSERT INTO timetable_upload (institution_id,section_id,file_name,draft,state,uploaded_by,uploaded_role,saved_by,saved_at,
            replaced,removed_drafts,created_series,previous_periods,periods_revision)
          VALUES ($1,$2,$3,$4,'saved',$5,$11,$5,clock_timestamp(),$6,$7,$8,$9,$10) RETURNING id`, [...values, scope.role]);
      await audit(client, scope, saved.id, "timetable.upload_saved", created.length);
      return { upload: saved.id, classes: created.length, cancelled: cancelled.length, subjectsAdded, periodsChanged: periodsRevision !== null, section: cls.name };
    });
  } catch (error) {
    scheduleConflict(error);
  }
}

/** A weekly series for a teacher who hasn't joined yet, published at once. The person saving stands in as faculty_id (the
 * column can't be empty) and can take its attendance; the class shows the teacher's name until it is handed over. */
async function insertPendingSeries(client: PoolClient, scope: Scope, input: { offering: string; section: string; room: string; slots: string[];
  batch: { id: string; number: number } | null; teacher: string }) {
  const { rows } = await client.query<{ id: string; series_id: string }>(`WITH series AS (SELECT gen_random_uuid() AS id)
    INSERT INTO class_session (institution_id,series_id,offering_id,section_id,faculty_id,room_id,slot,created_by,batch_id,batch_number,state,published_at,revision,teacher_pending)
    SELECT $1,series.id,$2,$3,$4,$5,slot,$4,$6,$7,'published',now(),1,$9 FROM series CROSS JOIN unnest($8::tstzrange[]) AS slots(slot)
    RETURNING id,series_id`, [scope.institution, input.offering, input.section, scope.account, input.room, input.batch?.id ?? null, input.batch?.number ?? null,
    input.slots, input.teacher]);
  for (const row of rows) await audit(client, scope, row.id, "class.published", 1);
  // The person saving stands in for the teacher, so they can take the class's attendance until it is handed over.
  await client.query(`INSERT INTO roster (institution_id,offering_id,account_id,role)
    SELECT $1,$2,$3,'faculty' FROM membership WHERE institution_id=$1 AND account_id=$3 AND role='faculty' AND ended_at IS NULL
    ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL WHERE roster.ended_at IS NOT NULL`, [scope.institution, input.offering, scope.account]);
  return rows[0].series_id;
}

export type PendingTeacher = { name: string; classes: number; sections: string[]; match: string | null };
/** Teachers named on the timetable who haven't joined yet, with their classes still to come, and the one college teacher whose
 * name matches theirs (if exactly one does), for the office, principal or HOD to hand the classes over. */
export async function pendingTeachers(scope: Scope): Promise<{ list: PendingTeacher[]; staff: { id: string; name: string }[] }> {
  if (!canSave(scope)) return { list: [], staff: [] };
  const [{ rows }, { rows: staff }] = await Promise.all([
    db.query<{ name: string; classes: number; sections: string[] }>(`SELECT s.teacher_pending AS name,count(*)::int AS classes,array_agg(DISTINCT sec.name ORDER BY sec.name) AS sections
      FROM class_session s JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
      WHERE s.institution_id=$1 AND s.teacher_pending IS NOT NULL AND s.state='published' AND lower(s.slot)>now() AND ${manages}
      GROUP BY s.teacher_pending ORDER BY s.teacher_pending`, [scope.institution, scope.account, scope.role]),
    db.query<{ id: string; name: string }>("SELECT DISTINCT u.id,u.name FROM membership m JOIN \"user\" u ON u.id=m.account_id WHERE m.institution_id=$1 AND m.role='faculty' AND m.ended_at IS NULL",
      [scope.institution]),
  ]);
  const list = rows.map(row => {
    // "Dr. Lokesh M / Prof. Hemanth Kumar S": the first name listed is matched, like the timetable's first-listed teacher.
    const first = personKeys(row.name.split("/")[0]).full;
    const hits = staff.filter(t => personKeys(t.name).full === first);
    return { ...row, match: hits.length === 1 ? hits[0].id : null };
  });
  return { list, staff: staff.sort((a, b) => a.name.localeCompare(b.name)) };
}

const handInput = z.object({ name: z.string().trim().min(1).max(120), teacher: z.string().min(1).max(128) });
/** Hands every coming class of a teacher who hasn't joined over to their account, once they have joined. Their own other
 * classes are checked for clashes first; the teacher is put on each subject. */
export async function handOverClasses(scope: Scope, raw: unknown) {
  const { name, teacher } = handInput.parse(raw);
  if (!canSave(scope)) throw unavailable();
  try {
    return await transaction(async client => {
      const institution = scope.institution;
      await lockActor(client, scope);
      await lockSchedule(client, institution);
      const joined = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='faculty' AND ended_at IS NULL FOR SHARE", [institution, teacher]);
      if (!joined.rowCount) throw new WorkflowError("Choose a teacher who has joined the college.");
      const { rows } = await client.query<{ id: string; offering_id: string; revision: number }>(`SELECT s.id,s.offering_id,s.revision FROM class_session s
        JOIN section sec ON (sec.institution_id,sec.id)=(s.institution_id,s.section_id)
        WHERE s.institution_id=$1 AND s.teacher_pending=$4 AND s.state='published' AND lower(s.slot)>clock_timestamp() AND ${manages} FOR UPDATE OF s`,
      [institution, scope.account, scope.role, name]);
      if (!rows.length) throw new WorkflowError("These classes were already handed over. Refresh the page.");
      for (const offering of new Set(rows.map(r => r.offering_id))) {
        await client.query(`INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'faculty')
          ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL WHERE roster.ended_at IS NOT NULL`, [institution, offering, teacher]);
      }
      const { rows: moved } = await client.query<{ id: string; revision: number }>(`UPDATE class_session SET faculty_id=$3,teacher_pending=NULL,revision=revision+1
        WHERE institution_id=$1 AND id=ANY($2::uuid[]) RETURNING id,revision`, [institution, rows.map(r => r.id), teacher]);
      for (const row of moved) await audit(client, scope, row.id, "class.teacher_handed_over", row.revision);
      return { classes: moved.length };
    });
  } catch (error) {
    if ((error as { code?: string }).code === "23P01") throw new WorkflowError("This teacher already has another class at one of these times. Change that class first, then hand these over.");
    throw error;
  }
}

/** A teacher's checked draft, sent to the office, principal and HOD to save. */
export async function sendUpload(scope: Scope, raw: unknown) {
  const { section, draft } = saveInput.parse(raw);
  if (scope.role !== "faculty") throw unavailable();
  return transaction(async client => {
    await lockActor(client, scope);
    const { rows: [sec] } = await client.query<{ name: string }>(`SELECT sec.name FROM section sec WHERE sec.institution_id=$1 AND sec.id=$4 AND sec.retired_at IS NULL AND ${teaches}`,
      [scope.institution, scope.account, scope.role, section]);
    if (!sec) throw unavailable();
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO timetable_upload (institution_id,section_id,file_name,draft,state,uploaded_by,uploaded_role)
      VALUES ($1,$2,$3,$4,'waiting',$5,'faculty') RETURNING id`, [scope.institution, section, draft.fileName, JSON.stringify(draft), scope.account]);
    await audit(client, scope, row.id, "timetable.upload_sent");
    return { upload: row.id, section: sec.name };
  });
}

export type UploadRow = { id: string; section_id: string; section: string; file_name: string; state: "waiting" | "saved" | "undone" | "dismissed";
  uploader: string; created_at: Date; saved_at: Date | null; saver: string | null; classes: number; undoable: boolean };
/** Uploads to show: for the office, principal and HOD, the waiting ones and each class's latest saved one; for a teacher, their own. */
export async function uploads(scope: Scope): Promise<UploadRow[]> {
  if (!canUpload(scope)) return [];
  const mine = scope.role === "faculty";
  return (await db.query<UploadRow>(`SELECT t.id,t.section_id,sec.name AS section,t.file_name,t.state,u.name AS uploader,t.created_at,t.saved_at,s.name AS saver,
      cardinality(t.created_series) AS classes,
      (t.state='saved' AND NOT EXISTS (SELECT 1 FROM timetable_upload later WHERE later.institution_id=t.institution_id AND later.section_id=t.section_id
        AND later.state='saved' AND later.saved_at>t.saved_at)) AS undoable
    FROM timetable_upload t JOIN section sec ON (sec.institution_id,sec.id)=(t.institution_id,t.section_id)
    JOIN "user" u ON u.id=t.uploaded_by LEFT JOIN "user" s ON s.id=t.saved_by
    WHERE t.institution_id=$1 AND ${mine ? "t.uploaded_by=$2 AND $3::text='faculty'" : manages}
      AND t.created_at > now() - interval '120 days'
    ORDER BY (t.state='waiting') DESC,coalesce(t.saved_at,t.created_at) DESC LIMIT 30`, [scope.institution, scope.account, scope.role])).rows;
}

/** A waiting upload's draft, for the office, principal or HOD to open and check. */
export async function waitingDraft(scope: Scope, id: string): Promise<{ section: string; draft: Draft; uploader: string } | null> {
  if (!canSave(scope) || !z.uuid().safeParse(id).success) return null;
  const { rows: [row] } = await db.query<{ section: string; draft: Draft; uploader: string }>(`SELECT t.section_id AS section,t.draft,u.name AS uploader
    FROM timetable_upload t JOIN section sec ON (sec.institution_id,sec.id)=(t.institution_id,t.section_id) JOIN "user" u ON u.id=t.uploaded_by
    WHERE t.institution_id=$1 AND t.id=$4 AND t.state='waiting' AND ${manages}`, [scope.institution, scope.account, scope.role, id]);
  return row ?? null;
}

export async function dismissUpload(scope: Scope, raw: unknown) {
  const { upload } = idInput.parse(raw);
  if (!canSave(scope)) throw unavailable();
  return transaction(async client => {
    await lockActor(client, scope);
    const { rows: [row] } = await client.query<{ id: string }>(`UPDATE timetable_upload t SET state='dismissed',closed_by=$2,closed_at=clock_timestamp()
      FROM section sec WHERE t.institution_id=$1 AND t.id=$4 AND t.state='waiting' AND (sec.institution_id,sec.id)=(t.institution_id,t.section_id) AND ${manages}
      RETURNING t.id`, [scope.institution, scope.account, scope.role, upload]);
    if (!row) throw new WorkflowError("This upload was already saved or dismissed. Refresh the page.");
    await audit(client, scope, row.id, "timetable.upload_dismissed");
  });
}

/** Undo: the uploaded week's coming classes are cancelled and the week it replaced comes back, as it was. Only a class's latest
 * saved upload can be undone, and only while nothing added since takes the same times. */
export async function undoUpload(scope: Scope, raw: unknown) {
  const { upload } = idInput.parse(raw);
  if (!canSave(scope)) throw unavailable();
  try {
    return await transaction(async client => {
      const institution = scope.institution;
      await lockActor(client, scope);
      await lockSchedule(client, institution);
      const { rows: [row] } = await client.query<{ section_id: string; replaced: string[]; removed_drafts: Record<string, unknown>[]; created_series: string[];
        previous_periods: Period[] | null; periods_revision: number | null; later: boolean }>(`SELECT t.section_id,t.replaced,t.removed_drafts,t.created_series,
          t.previous_periods,t.periods_revision,EXISTS (SELECT 1 FROM timetable_upload l WHERE l.institution_id=t.institution_id AND l.section_id=t.section_id
            AND l.state='saved' AND l.saved_at>t.saved_at) AS later
        FROM timetable_upload t WHERE t.institution_id=$1 AND t.id=$2 AND t.state='saved' FOR UPDATE`, [institution, upload]);
      if (!row) throw new WorkflowError("This upload was already undone. Refresh the page.");
      await managedClass(client, scope, row.section_id);
      if (row.later) throw new WorkflowError("A newer upload replaced this class's week. Undo that one first.");
      const { rows: removed } = await client.query<{ id: string; revision: number }>(`UPDATE class_session SET state='cancelled',change_reason=$3,revision=revision+1
        WHERE institution_id=$1 AND series_id=ANY($2::uuid[]) AND state='published' AND lower(slot)>clock_timestamp() RETURNING id,revision`,
      [institution, row.created_series, UNDONE]);
      for (const r of removed) await audit(client, scope, r.id, "class.timetable_replaced", r.revision);
      await client.query("DELETE FROM class_session WHERE institution_id=$1 AND series_id=ANY($2::uuid[]) AND state='draft'", [institution, row.created_series]);
      const { rows: restored } = await client.query<{ id: string; revision: number }>(`UPDATE class_session SET state='published',change_reason=NULL,revision=revision+1
        WHERE institution_id=$1 AND id=ANY($2::uuid[]) AND state='cancelled' AND change_reason=$3 AND lower(slot)>clock_timestamp() RETURNING id,revision`,
      [institution, row.replaced, REPLACED]);
      for (const r of restored) await audit(client, scope, r.id, "class.timetable_restored", r.revision);
      await client.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,created_by,batch_id,batch_number,revision)
        SELECT $1,x.id,x.series_id,x.offering_id,$2,x.faculty_id,x.room_id,x.slot::tstzrange,x.created_by,x.batch_id,x.batch_number,x.revision
        FROM jsonb_to_recordset($3::jsonb) AS x(id uuid,series_id uuid,offering_id uuid,faculty_id text,room_id uuid,slot text,created_by text,batch_id uuid,batch_number smallint,revision int)
        WHERE lower(x.slot::tstzrange)>clock_timestamp() ON CONFLICT DO NOTHING`, [institution, row.section_id, JSON.stringify(row.removed_drafts)]);
      await applyTeachingCalendar(client, scope, null, row.section_id);  // what came back still stops on its semester's last day
      if (row.previous_periods && row.periods_revision !== null) {
        const now = await plan(client, institution);
        if (now.revision === row.periods_revision) {
          await client.query(`UPDATE timetable_period_plan SET periods=$2,revision=revision+1,updated_by=$3,updated_at=clock_timestamp() WHERE institution_id=$1`,
            [institution, JSON.stringify(row.previous_periods), scope.account]);
          await audit(client, scope, institution, "timetable.periods_saved", now.revision + 1);
        }
      }
      await client.query("UPDATE timetable_upload SET state='undone',closed_by=$3,closed_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [institution, upload, scope.account]);
      await audit(client, scope, upload, "timetable.upload_undone", restored.length);
      return { removed: removed.length, restored: restored.length };
    });
  } catch (error) {
    const conflict = error as { code?: string };
    if (conflict.code === "23P01") throw new WorkflowError("The previous week can't come back: a class added since takes the same time. Remove that class first, then undo.");
    throw error;
  }
}
