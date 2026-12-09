import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { defaultPeriods, placeSlot, weekdays, type Period } from "./timetable-periods";
import { activeCover, insertDraftSeries, lockFaculty, lockSchedule, publishSeries, scheduleConflict, scheduleSlots, seriesWeeks, usableSlots } from "./academic-day";

// Weekly timetable grid (Mon–Sat × the college's periods) per section, for the office, the principal and the HOD of the section's
// department. Each filled cell is a weekly class_session series, drafted through the same slot, DST and roster checks as
// the office's weekly drafts and published through the same series publication. A section's department is the
// department that owns most of its subjects (ties: lowest department id).

export { defaultPeriods, placeSlot, weekdays, type Period } from "./timetable-periods";
// New slots run to the offering's term end (academic_term.ends_on), skipping holidays; 16 weeks while no term end is recorded.
const NOT_SET = "Not recorded";

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 09:00.");
const periodsInput = z.object({
  revision: z.number().int().min(0),
  periods: z.array(z.object({ label: z.string().trim().min(1, "Name every period.").max(24), start: clock, end: clock, kind: z.enum(["class", "break"]) }))
    .min(1).max(16)
    .refine(list => list.every(p => p.start < p.end), "Each period must end after it starts.")
    .refine(list => list.every((p, i) => i === 0 || list[i - 1].end <= p.start), "Periods must be in order and must not overlap.")
    .refine(list => list.some(p => p.kind === "class"), "Add at least one class period.")
    .refine(list => new Set(list.map(p => p.label.toLowerCase())).size === list.length, "Give each period a different name."),
});
const slotInput = z.object({
  section: z.uuid(), day: z.number().int().min(1).max(6), period: z.number().int().min(0).max(15), span: z.number().int().min(1).max(3),
  offering: z.uuid(), faculty: z.string().min(1).max(100), room: z.string().trim().max(60).optional(), batch: z.uuid().optional(),
  series: z.uuid().optional(), also: z.array(z.number().int().min(1).max(6)).max(5).default([]), reason: z.string().trim().max(200).optional(),
});
const clearInput = z.object({ section: z.uuid(), series: z.uuid(), reason: z.string().trim().max(200).optional() });
const sectionInput = z.object({ section: z.uuid() });

const unavailable = () => new WorkflowError("This timetable action is unavailable.");
export const planner = (scope: Scope) => scope.role === "admin" || scope.role === "hod" || scope.role === "principal";

// $1 institution, $2 account, $3 role; `sec` is the section row.
// The principal sets up any class's week, like the office.
export const manages = `(($3 IN ('admin','principal') AND EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role=$3 AND a.ended_at IS NULL))
  OR ($3='hod' AND EXISTS (SELECT 1 FROM membership h WHERE h.institution_id=$1 AND h.account_id=$2 AND h.role='hod' AND h.ended_at IS NULL
    AND h.department_id=(SELECT c.department_id FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE o.institution_id=sec.institution_id AND o.section_id=sec.id GROUP BY c.department_id ORDER BY count(*) DESC,c.department_id LIMIT 1))))`;

type Querier = Pick<PoolClient, "query">;
async function loadPlan(client: Querier, institution: string) {
  const { rows: [row] } = await client.query<{ periods: Period[]; revision: number }>(
    "SELECT periods,revision FROM timetable_period_plan WHERE institution_id=$1", [institution]);
  return row ? { periods: row.periods, revision: row.revision, saved: true } : { periods: defaultPeriods, revision: 0, saved: false };
}

/** The college's period plan (the editable default until someone saves one), for any current member. */
export async function periodPlan(scope: Scope) {
  const member = await db.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL",
    [scope.institution, scope.account, scope.role]);
  if (!member.rowCount) return { periods: defaultPeriods, revision: 0, saved: false };
  return loadPlan(db, scope.institution);
}

async function lockActor(client: PoolClient, scope: Scope) {
  const actor = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, scope.role]);
  if (!actor.rowCount) throw unavailable();
}

export async function savePeriods(scope: Scope, raw: unknown) {
  const input = periodsInput.parse(raw);
  if (!planner(scope)) throw unavailable();
  return transaction(async client => {
    await lockActor(client, scope);
    await lockSchedule(client, scope.institution);
    const current = await loadPlan(client, scope.institution);
    if (current.revision !== input.revision) throw new WorkflowError("The period times changed. Refresh before saving.");
    const periods = JSON.stringify(input.periods);
    await client.query(`INSERT INTO timetable_period_plan (institution_id,periods,updated_by) VALUES ($1,$2,$3)
      ON CONFLICT (institution_id) DO UPDATE SET periods=EXCLUDED.periods,revision=timetable_period_plan.revision+1,
        updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`, [scope.institution, periods, scope.account]);
    await audit(client, scope, scope.institution, "timetable.periods_saved", current.revision + 1);
  });
}

export type GridSection = { id: string; name: string; drafts: number };
export async function gridSections(scope: Scope): Promise<GridSection[]> {
  if (!planner(scope)) return [];
  return (await db.query<GridSection>(`SELECT sec.id,sec.name,
      (SELECT count(DISTINCT s.series_id)::int FROM class_session s WHERE s.institution_id=sec.institution_id AND s.section_id=sec.id
        AND s.state='draft' AND lower(s.slot)>now()) AS drafts
    FROM section sec WHERE sec.institution_id=$1 AND sec.retired_at IS NULL
      AND EXISTS (SELECT 1 FROM offering o WHERE o.institution_id=sec.institution_id AND o.section_id=sec.id) AND ${manages}
    ORDER BY sec.name,sec.id`, [scope.institution, scope.account, scope.role])).rows;
}

export type GridSlot = { series: string; state: "draft" | "published"; offering: string; course: string; faculty: string; teacher: string; pending: string | null;
  room: string | null; batch: string | null; batch_name: string | null; weekday: number; starts: string; ends: string; from: string; change_reason: string | null };
export type SectionGrid = { id: string; name: string; offerings: { id: string; course: string; teachers: { id: string; name: string }[] }[];
  batches: { id: string; name: string }[]; slots: GridSlot[] };

/** The weekly pattern of a section: each series with a class still to come, shown by its next occurrence. */
export async function sectionGrid(scope: Scope, section: string): Promise<SectionGrid | null> {
  if (!planner(scope)) return null;
  const args = [scope.institution, scope.account, scope.role, section];
  const { rows: [head] } = await db.query<{ id: string; name: string }>(`SELECT sec.id,sec.name FROM section sec
    WHERE sec.institution_id=$1 AND sec.id=$4 AND sec.retired_at IS NULL AND ${manages}`, args);
  if (!head) return null;
  const [offerings, batches, slots] = await Promise.all([
    db.query<SectionGrid["offerings"][number]>(`SELECT o.id,c.name AS course,
        coalesce((SELECT json_agg(json_build_object('id',u.id,'name',u.name) ORDER BY u.name,u.id) FROM roster r
          JOIN membership m USING (institution_id,account_id,role) JOIN "user" u ON u.id=r.account_id
          WHERE (r.institution_id,r.offering_id)=(o.institution_id,o.id) AND r.role='faculty' AND r.ended_at IS NULL AND m.ended_at IS NULL),'[]') AS teachers
      FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
      WHERE o.institution_id=$1 AND o.section_id=$2 AND c.retired_at IS NULL AND o.retired_at IS NULL ORDER BY c.name,o.id`, [scope.institution, section]),
    db.query<{ id: string; name: string }>("SELECT id,name FROM lab_batch WHERE institution_id=$1 AND section_id=$2 ORDER BY number", [scope.institution, section]),
    db.query<GridSlot>(`SELECT * FROM (SELECT DISTINCT ON (s.series_id) s.series_id AS series,s.state,s.offering_id AS offering,c.name AS course,
        s.faculty_id AS faculty,coalesce(s.teacher_pending||' (not joined yet)',u.name) AS teacher,s.teacher_pending AS pending,CASE WHEN r.location='${NOT_SET}' AND r.name LIKE '%(room not recorded)' THEN NULL ELSE r.name END AS room,
        s.batch_id AS batch,lb.name AS batch_name,extract(isodow FROM lower(s.slot) AT TIME ZONE i.timezone)::int AS weekday,
        to_char(lower(s.slot) AT TIME ZONE i.timezone,'HH24:MI') AS starts,to_char(upper(s.slot) AT TIME ZONE i.timezone,'HH24:MI') AS ends,
        to_char(lower(s.slot) AT TIME ZONE i.timezone,'YYYY-MM-DD') AS "from",s.change_reason
      FROM class_session s JOIN institution i ON i.id=s.institution_id
      JOIN offering o ON (o.institution_id,o.id)=(s.institution_id,s.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      JOIN "user" u ON u.id=s.faculty_id JOIN campus_resource r ON (r.institution_id,r.id)=(s.institution_id,s.room_id)
      LEFT JOIN lab_batch lb ON (lb.institution_id,lb.id)=(s.institution_id,s.batch_id)
      WHERE s.institution_id=$1 AND s.section_id=$2 AND s.state IN ('draft','published') AND upper(s.slot)>now()
      ORDER BY s.series_id,lower(s.slot)) x ORDER BY weekday,starts,batch_name NULLS FIRST,series`, [scope.institution, section]),
  ]);
  return { ...head, offerings: offerings.rows, batches: batches.rows, slots: slots.rows };
}

async function managedSection(client: PoolClient, scope: Scope, section: string) {
  const { rows: [row] } = await client.query<{ name: string }>(`SELECT sec.name FROM section sec
    WHERE sec.institution_id=$1 AND sec.id=$4 AND sec.retired_at IS NULL AND ${manages}`, [scope.institution, scope.account, scope.role, section]);
  if (!row) throw unavailable();
  return row.name;
}

/** A typed room is reused by name, or added as a room; no room means the section's own "room not recorded" entry. */
export async function roomFor(client: PoolClient, institution: string, typed: string | undefined, placeholder: string) {
  const name = typed || `${placeholder} (room not recorded)`;
  const find = () => client.query<{ id: string }>(`SELECT id FROM campus_resource WHERE institution_id=$1 AND kind='room' AND lower(name)=lower($2)
    ORDER BY (location='${NOT_SET}') DESC,name,id LIMIT 1`, [institution, name]);
  const found = (await find()).rows[0];
  if (found) return found.id;
  await client.query(`INSERT INTO campus_resource (institution_id,name,kind,location) VALUES ($1,$2,'room',$3)
    ON CONFLICT (institution_id,name,location) DO NOTHING`, [institution, name, NOT_SET]);
  return (await find()).rows[0].id;
}

type Clash = { kind: "teacher" | "section" | "room"; teacher: string; section: string; course: string; room: string; state: string; weekday: number; starts: string; ends: string };
export async function firstClash(client: PoolClient, institution: string, c: { slots: string[]; section: string; faculty: string; room: string; batch: number | null;
  skip: string[]; states: string[] }) {
  // A class another teacher's leave handed to this teacher (an active cover) is their busy time too.
  const covers = activeCover("o.institution_id", "o.id", "$4");
  const { rows: [row] } = await client.query<Clash>(`SELECT CASE WHEN o.section_id=$3 THEN 'section' WHEN (o.faculty_id=$4 AND o.teacher_pending IS NULL) OR ${covers} THEN 'teacher' ELSE 'room' END AS kind,
      CASE WHEN o.faculty_id<>$4 AND ${covers} THEN (SELECT name FROM "user" WHERE id=$4) ELSE u.name END AS teacher,sec.name AS section,co.name AS course,r.name AS room,o.state,
      extract(isodow FROM lower(o.slot) AT TIME ZONE i.timezone)::int AS weekday,to_char(lower(o.slot) AT TIME ZONE i.timezone,'HH24:MI') AS starts,
      to_char(upper(o.slot) AT TIME ZONE i.timezone,'HH24:MI') AS ends
    FROM class_session o JOIN institution i ON i.id=o.institution_id JOIN "user" u ON u.id=o.faculty_id
    JOIN section sec ON (sec.institution_id,sec.id)=(o.institution_id,o.section_id)
    JOIN offering f ON (f.institution_id,f.id)=(o.institution_id,o.offering_id) JOIN course co ON (co.institution_id,co.id)=(f.institution_id,f.course_id)
    JOIN campus_resource r ON (r.institution_id,r.id)=(o.institution_id,o.room_id)
    WHERE o.institution_id=$1 AND o.state=ANY($8::text[]) AND NOT (o.series_id=ANY($7::uuid[])) AND o.slot && ANY($2::tstzrange[])
      AND ((o.faculty_id=$4 AND o.teacher_pending IS NULL) OR o.room_id=$5 OR (o.section_id=$3 AND (o.batch_number IS NULL OR $6::smallint IS NULL OR o.batch_number=$6)) OR ${covers})
    ORDER BY (o.section_id=$3) DESC,(o.faculty_id=$4 OR ${covers}) DESC,lower(o.slot) LIMIT 1`,
  [institution, c.slots, c.section, c.faculty, c.room, c.batch, c.skip, c.states]);
  return row;
}

export function clashMessage(clash: Clash, periods: readonly Period[]) {
  const place = placeSlot(periods, clash.starts, clash.ends);
  const label = place && (place.span === 1 ? periods[place.period].label : `${periods[place.period].label}–${periods[place.period + place.span - 1].label}`);
  const when = `${label ? `in ${label}` : `at ${clash.starts}`} on ${weekdays[clash.weekday] ?? "that day"}`;
  const text = clash.kind === "teacher" ? `${clash.teacher} already teaches ${clash.section} ${when}`
    : clash.kind === "section" ? `${clash.section} already has ${clash.course} ${when}`
    : `${clash.room} is already used by ${clash.section} ${when}`;
  return new WorkflowError(`${text}${clash.state === "draft" ? " (a draft that is not published yet)" : ""}. Choose another period or teacher.`);
}

/** Fills or edits one grid cell (and optionally the same period on other days). New cells are drafts until "Publish week";
 * editing a published cell changes its future occurrences now, with a reason, and keeps past classes as they were. */
export async function saveSlot(scope: Scope, raw: unknown) {
  const v = slotInput.parse(raw);
  if (!planner(scope)) throw unavailable();
  try {
    return await transaction(async client => {
      const institution = scope.institution;
      await lockActor(client, scope);
      await lockSchedule(client, institution);
      const sectionName = await managedSection(client, scope, v.section);
      const offered = await client.query(`SELECT 1 FROM offering o JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
        JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) AND d.active
        WHERE o.institution_id=$1 AND o.id=$2 AND o.section_id=$3 AND c.retired_at IS NULL AND o.retired_at IS NULL`, [institution, v.offering, v.section]);
      if (!offered.rowCount) throw new WorkflowError("Choose a subject of this class.");
      await lockFaculty(client, institution, v.offering, v.faculty).catch(() => { throw new WorkflowError("Choose a teacher who is assigned to this subject."); });
      const { rows: [batch] } = v.batch ? await client.query<{ number: number; name: string }>(
        "SELECT number,name FROM lab_batch WHERE institution_id=$1 AND id=$2 AND section_id=$3", [institution, v.batch, v.section]) : { rows: [] };
      if (v.batch && !batch) throw new WorkflowError("Choose a lab batch of this class.");
      const { periods } = await loadPlan(client, institution);
      const first = periods[v.period], last = periods[v.period + v.span - 1];
      if (!first || !last || periods.slice(v.period, v.period + v.span).some(p => p.kind !== "class")) {
        throw new WorkflowError("Choose class periods next to each other, without a break in between.");
      }
      const room = await roomFor(client, institution, v.room || undefined, batch ? `${sectionName} · ${batch.name}` : sectionName);
      const check = (slots: string[], skip: string[], states = ["draft", "published", "conducted"]) =>
        firstClash(client, institution, { slots, section: v.section, faculty: v.faculty, room, batch: batch?.number ?? null, skip, states })
          .then(clash => { if (clash) throw clashMessage(clash, periods); });
      const days = new Set(v.also);
      days.add(v.day);

      if (v.series) {
        const { rows: existing } = await client.query<{ state: string; slot: string }>(`SELECT state,slot::text FROM class_session
          WHERE institution_id=$1 AND series_id=$2 AND section_id=$3 AND state IN ('draft','published') AND lower(slot)>clock_timestamp()
          ORDER BY lower(slot) FOR UPDATE`, [institution, v.series, v.section]);
        if (!existing.length) throw new WorkflowError("This class changed. Refresh before saving.");
        if (existing[0].state === "draft") {
          await client.query("DELETE FROM class_session WHERE institution_id=$1 AND series_id=$2 AND state='draft'", [institution, v.series]);
        } else {
          // Published: same day and time, new subject, teacher, room or batch from the next class onward.
          days.delete(v.day);
          await check(existing.map(row => row.slot), [v.series]);
          const { rows } = await client.query<{ id: string; revision: number }>(`UPDATE class_session
            SET offering_id=$3,faculty_id=$4,teacher_pending=NULL,room_id=$5,batch_id=$6,batch_number=$7,change_reason=$8,revision=revision+1
            WHERE institution_id=$1 AND series_id=$2 AND state='published' AND lower(slot)>clock_timestamp() RETURNING id,revision`,
          [institution, v.series, v.offering, v.faculty, room, v.batch ?? null, batch?.number ?? null, v.reason || "Timetable updated"]);
          for (const row of rows) await audit(client, scope, row.id, "class.timetable_changed", row.revision);
        }
      }

      let created = 0;
      for (const day of days) {
        const { rows: [next] } = await client.query<{ date: string }>(`SELECT to_char(d,'YYYY-MM-DD') AS date FROM institution i
          CROSS JOIN LATERAL generate_series((now() AT TIME ZONE i.timezone)::date,(now() AT TIME ZONE i.timezone)::date+7,interval '1 day') d
          WHERE i.id=$1 AND extract(isodow FROM d)=$2 AND d::date+$3::time > now() AT TIME ZONE i.timezone ORDER BY d LIMIT 1`, [institution, day, first.start]);
        const start = `${next.date}T${first.start}`, end = `${next.date}T${last.end}`;
        const weeks = await seriesWeeks(client, institution, v.offering, next.date);
        await check(await usableSlots(client, institution, v.offering, await scheduleSlots(client, institution, start, end, weeks)), v.series ? [v.series] : []);
        await insertDraftSeries(client, scope, { offering: v.offering, faculty: v.faculty, room, start, end, weeks, batch: v.batch });
        created++;
      }
      return { created };
    });
  } catch (error) {
    scheduleConflict(error);
  }
}

/** Removes a cell: a draft is deleted; a published class is cancelled from the next occurrence onward, keeping its history. */
export async function clearSlot(scope: Scope, raw: unknown) {
  const v = clearInput.parse(raw);
  if (!planner(scope)) throw unavailable();
  return transaction(async client => {
    const institution = scope.institution;
    await lockActor(client, scope);
    await lockSchedule(client, institution);
    await managedSection(client, scope, v.section);
    const drafts = await client.query("DELETE FROM class_session WHERE institution_id=$1 AND series_id=$2 AND section_id=$3 AND state='draft'",
      [institution, v.series, v.section]);
    const { rows } = await client.query<{ id: string; revision: number }>(`UPDATE class_session SET state='cancelled',change_reason=$4,revision=revision+1
      WHERE institution_id=$1 AND series_id=$2 AND section_id=$3 AND state='published' AND lower(slot)>clock_timestamp() RETURNING id,revision`,
    [institution, v.series, v.section, v.reason || "Removed from the timetable"]);
    for (const row of rows) await audit(client, scope, row.id, "class.cancelled", row.revision);
    if (!drafts.rowCount && !rows.length) throw new WorkflowError("This class changed. Refresh before saving.");
    return { cancelled: rows.length };
  });
}

/** "Publish week": publishes every draft weekly class of one section together, or nothing. */
export async function publishSection(scope: Scope, raw: unknown) {
  const v = sectionInput.parse(raw);
  if (!planner(scope)) throw unavailable();
  try {
    return await transaction(async client => {
      const institution = scope.institution;
      await lockActor(client, scope);
      await lockSchedule(client, institution);
      await managedSection(client, scope, v.section);
      const { periods } = await loadPlan(client, institution);
      // A draft occurrence whose time has already passed is never published.
      await client.query("DELETE FROM class_session WHERE institution_id=$1 AND section_id=$2 AND state='draft' AND lower(slot)<=clock_timestamp()",
        [institution, v.section]);
      const { rows: series } = await client.query<{ series_id: string; offering_id: string; faculty_id: string; room_id: string; batch_number: number | null; slots: string[] }>(`
        SELECT series_id,offering_id,faculty_id,room_id,batch_number,array_agg(slot::text ORDER BY lower(slot)) AS slots FROM class_session
        WHERE institution_id=$1 AND section_id=$2 AND state='draft' GROUP BY series_id,offering_id,faculty_id,room_id,batch_number ORDER BY min(lower(slot)),series_id`,
      [institution, v.section]);
      if (!series.length) throw new WorkflowError("There are no draft classes to publish for this class.");
      let classes = 0;
      for (const s of series) {
        const clash = await firstClash(client, institution, { slots: s.slots, section: v.section, faculty: s.faculty_id, room: s.room_id,
          batch: s.batch_number, skip: [s.series_id], states: ["published", "conducted"] });
        if (clash) throw clashMessage(clash, periods);
        classes += await publishSeries(client, scope, s);
      }
      await audit(client, scope, v.section, "timetable.week_published", series.length);
      return { series: series.length, classes };
    });
  } catch (error) {
    scheduleConflict(error);
  }
}

/** Whether the college has any class on a published weekly timetable (one-off "class you held" records do not count). Until it
 * does, "no class is missing attendance" would be a false all-clear, so the HOD and office pages say what to do instead. */
export async function weeklyTimetablePublished(institution: string): Promise<boolean> {
  return (await db.query("SELECT 1 FROM class_session WHERE institution_id=$1 AND state IN ('published','conducted') AND NOT recorded_after LIMIT 1",
    [institution])).rowCount === 1;
}
