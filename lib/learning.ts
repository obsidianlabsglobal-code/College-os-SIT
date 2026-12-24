import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { blockEvidence } from "./revision-evidence";
import type { Scope } from "./scope";

// PL-004 / PL-005 / PL-007 / PL-011 / PL-014 / PL-015: the student's private learning space ("My learning").
const unavailable = () => new WorkflowError("This action is unavailable.");
const today = "(now() AT TIME ZONE 'Asia/Kolkata')::date";
const text = (max: number) => z.string().trim().min(1).max(max);
// Students on an active roster of the material's course, as in course-delivery's read rule.
const onCourse = `EXISTS (SELECT 1 FROM course_resource cr JOIN roster r ON (r.institution_id,r.offering_id)=(cr.institution_id,cr.offering_id)
  WHERE cr.institution_id=$1 AND cr.id=b.resource_id AND cr.withdrawn_at IS NULL AND r.account_id=$2 AND r.role='student' AND r.ended_at IS NULL)`;

const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("goal-add"), title: text(160), target: z.iso.date().optional() }),
  z.object({ operation: z.literal("goal-done"), goal: z.uuid() }),
  z.object({ operation: z.literal("save"), resource: z.uuid() }),
  z.object({ operation: z.literal("unsave"), resource: z.uuid() }),
  z.object({ operation: z.literal("reflect"), body: text(2000), shared: z.boolean() }),
  z.object({ operation: z.literal("reflection-share"), reflection: z.uuid(), shared: z.boolean() }),
  z.object({ operation: z.literal("card-add"), deck: text(60), front: text(300), back: text(600) }),
  z.object({ operation: z.literal("card-review"), card: z.uuid(), knew: z.boolean() }),
  z.object({ operation: z.literal("card-edit"), card: z.uuid(), deck: text(60), front: text(300), back: text(600) }),
  z.object({ operation: z.literal("card-remove"), card: z.uuid() }),
  z.object({ operation: z.literal("deck-rename"), deck: text(60), name: text(60) }),
  z.object({ operation: z.literal("plan-add"), day: z.iso.date(), start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    minutes: z.number().int().min(15).max(240), topic: text(120), goal: z.uuid().optional() }),
  z.object({ operation: z.literal("plan-done"), block: z.uuid() }),
  z.object({ operation: z.literal("plan-remove"), block: z.uuid() }),
  z.object({ operation: z.literal("focus"), minutes: z.number().int().min(1).max(180), topic: z.string().trim().max(120).optional() }),
]);

async function student(client: PoolClient, scope: Scope) {
  if (scope.role !== "student") throw unavailable();
  const { rowCount } = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL FOR SHARE`,
    [scope.institution, scope.account]);
  if (!rowCount) throw unavailable();
}

export async function changeLearning(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  return transaction(async client => {
    await student(client, scope);
    const args = [scope.institution, scope.account];
    const one = async (sql: string, values: unknown[]) => {
      const { rows: [row] } = await client.query<{ id: string }>(sql, [...args, ...values]);
      if (!row) throw unavailable();
      return row.id;
    };
    let id: string;
    switch (x.operation) {
      case "goal-add":
        id = await one(`INSERT INTO learning_goal (institution_id,student_id,title,target_on) VALUES ($1,$2,$3,$4) RETURNING id`, [x.title, x.target ?? null]); break;
      case "goal-done":
        id = await one(`UPDATE learning_goal SET done_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND done_at IS NULL RETURNING id`, [x.goal]); break;
      case "save":
        id = await one(`SELECT b.resource_id AS id FROM (SELECT $3::uuid AS resource_id) b WHERE ${onCourse}`, [x.resource]);
        await client.query(`INSERT INTO learning_bookmark (institution_id,student_id,resource_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [...args, id]); break;
      case "unsave":
        id = await one(`DELETE FROM learning_bookmark WHERE institution_id=$1 AND student_id=$2 AND resource_id=$3 RETURNING resource_id AS id`, [x.resource]); break;
      case "reflect":
        id = await one(`INSERT INTO learning_reflection (institution_id,student_id,body,shared) VALUES ($1,$2,$3,$4) RETURNING id`, [x.body, x.shared]); break;
      case "reflection-share":
        id = await one(`UPDATE learning_reflection SET shared=$4 WHERE institution_id=$1 AND student_id=$2 AND id=$3 RETURNING id`, [x.reflection, x.shared]); break;
      case "card-add":
        id = await one(`INSERT INTO flashcard (institution_id,student_id,deck,front,back,due_on) VALUES ($1,$2,$3,$4,$5,${today}) RETURNING id`, [x.deck, x.front, x.back]); break;
      case "card-review":
        // Known: next box, due after 1/2/4/8/16 days. Missed: back to box 1, due tomorrow.
        id = await one(`UPDATE flashcard SET box=CASE WHEN $4 THEN least(box+1,5) ELSE 1 END,
            due_on=${today} + CASE WHEN $4 THEN (1 << (least(box+1,5)-1)) ELSE 1 END
          WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND due_on <= ${today} RETURNING id`, [x.card, x.knew]); break;
      case "card-edit":
        // PL-007: revising a card keeps its review box and due date.
        id = await one(`UPDATE flashcard SET deck=$4,front=$5,back=$6 WHERE institution_id=$1 AND student_id=$2 AND id=$3 RETURNING id`, [x.card, x.deck, x.front, x.back]); break;
      case "card-remove":
        id = await one(`DELETE FROM flashcard WHERE institution_id=$1 AND student_id=$2 AND id=$3 RETURNING id`, [x.card]); break;
      case "deck-rename": {
        // Every card in the deck moves to the new name, which may be an existing deck (the two merge).
        if (x.deck === x.name) throw unavailable();
        const { rows } = await client.query<{ id: string }>(`UPDATE flashcard SET deck=$4 WHERE institution_id=$1 AND student_id=$2 AND deck=$3 RETURNING id`, [...args, x.deck, x.name]);
        if (!rows.length) throw unavailable();
        id = rows[0].id; break;
      }
      case "plan-add":
        // Only today or later, up to 60 days ahead (India time).
        id = await one(`INSERT INTO study_block (institution_id,student_id,day,starts_at,minutes,topic,goal_id)
          SELECT $1,$2,$3::date,$4::time,$5,$6,$7::uuid WHERE $3::date BETWEEN ${today} AND ${today} + 60
            AND ($7::uuid IS NULL OR EXISTS (SELECT 1 FROM learning_goal
              WHERE institution_id=$1 AND student_id=$2 AND id=$7 AND done_at IS NULL FOR SHARE))
          RETURNING id`, [x.day, x.start, x.minutes, x.topic, x.goal ?? null]); break;
      case "plan-done":
        id = await one(`UPDATE study_block SET done_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND done_at IS NULL AND removed_at IS NULL RETURNING id`, [x.block]); break;
      case "plan-remove":
        id = await one(`UPDATE study_block SET removed_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND removed_at IS NULL RETURNING id`, [x.block]); break;
      case "focus":
        id = await one(`INSERT INTO focus_session (institution_id,student_id,minutes,topic) VALUES ($1,$2,$3,$4) RETURNING id`, [x.minutes, x.topic || null]); break;
    }
    await audit(client, scope, id, `learning.${x.operation}`);
    return id;
  });
}

export type Learning = Awaited<ReturnType<typeof myLearning>>;

/** The student's own goals: open ones first, by target date. Shared by My learning and My academics. */
export async function learningGoals(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<{ id: string; title: string; target_on: string | null; done_at: Date | null }>(`SELECT id,title,to_char(target_on,'YYYY-MM-DD') AS target_on,done_at
    FROM learning_goal WHERE institution_id=$1 AND student_id=$2 ORDER BY done_at IS NOT NULL,target_on NULLS LAST,created_at DESC LIMIT 50`, [scope.institution, scope.account])).rows;
}

/** Student only. Saved materials are re-checked against the current course roster on every read. */
export async function myLearning(scope: Scope) {
  if (scope.role !== "student") return null;
  const args = [scope.institution, scope.account];
  const [goals, saved, reflections, cards, focus, plan] = await Promise.all([
    learningGoals(scope),
    db.query<{ id: string; title: string; course: string; offering: string }>(`SELECT cr.id,cr.title,c.name AS course,o.id AS offering
      FROM learning_bookmark b JOIN course_resource cr ON (cr.institution_id,cr.id)=(b.institution_id,b.resource_id)
      JOIN offering o ON (o.institution_id,o.id)=(cr.institution_id,cr.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE b.institution_id=$1 AND b.student_id=$2 AND ${onCourse} ORDER BY b.created_at DESC LIMIT 50`, args),
    db.query<{ id: string; body: string; shared: boolean; created_at: Date }>(`SELECT id,body,shared,created_at FROM learning_reflection
      WHERE institution_id=$1 AND student_id=$2 ORDER BY created_at DESC LIMIT 20`, args),
    db.query<{ id: string; deck: string; front: string; back: string; box: number; due: boolean }>(`SELECT id,deck,front,back,box,due_on <= ${today} AS due
      FROM flashcard WHERE institution_id=$1 AND student_id=$2 ORDER BY due_on,deck,id LIMIT 200`, args),
    db.query<{ minutes: number; sessions: number }>(`SELECT coalesce(sum(minutes),0)::int AS minutes,count(*)::int AS sessions FROM focus_session
      WHERE institution_id=$1 AND student_id=$2 AND ended_at >= now() - interval '7 days'`, args),
    db.query<{ id: string; day: string; start: string; minutes: number; topic: string; done: boolean; goal: string | null }>(`SELECT b.id,to_char(b.day,'YYYY-MM-DD') AS day,
        to_char(b.starts_at,'HH24:MI') AS start,b.minutes,b.topic,b.done_at IS NOT NULL AS done,g.title AS goal
      FROM study_block b LEFT JOIN learning_goal g ON (g.institution_id,g.student_id,g.id)=(b.institution_id,b.student_id,b.goal_id)
      WHERE b.institution_id=$1 AND b.student_id=$2 AND b.removed_at IS NULL AND b.day BETWEEN ${today} AND ${today} + 13
      ORDER BY b.day,b.starts_at,b.id LIMIT 100`, args),
  ]);
  // PL-006: sessions planned from the student's own evidence say why, while that evidence is still released to them.
  const why = await blockEvidence(scope, plan.rows.map(b => b.id));
  return { goals, saved: saved.rows, reflections: reflections.rows, cards: cards.rows, focus: focus.rows[0],
    plan: plan.rows.map(b => ({ ...b, evidence: why.get(b.id) ?? null })) };
}

/** Saved state of the given materials, for the Save buttons on a course page. */
export async function savedResources(scope: Scope, resources: string[]) {
  if (scope.role !== "student" || !resources.length) return new Set<string>();
  const { rows } = await db.query<{ resource_id: string }>(`SELECT resource_id FROM learning_bookmark
    WHERE institution_id=$1 AND student_id=$2 AND resource_id = ANY($3::uuid[])`, [scope.institution, scope.account, resources]);
  return new Set(rows.map(r => r.resource_id));
}

/** Faculty: reflections a current mentee chose to share with them. */
export async function sharedReflections(scope: Scope, studentId: string) {
  if (scope.role !== "faculty") return [];
  return (await db.query<{ id: string; body: string; created_at: Date }>(`SELECT l.id,l.body,l.created_at FROM learning_reflection l
    JOIN mentor_assignment a ON a.institution_id=l.institution_id AND a.student_id=l.student_id AND a.mentor_id=$2 AND a.ended_at IS NULL
    WHERE l.institution_id=$1 AND l.student_id=$3 AND l.shared
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='faculty' AND m.ended_at IS NULL)
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$3 AND m.role='student' AND m.ended_at IS NULL)
    ORDER BY l.created_at DESC LIMIT 20`, [scope.institution, scope.account, studentId])).rows;
}

/** PL-004: the student's own study plan (today and the next 60 days) as an iCalendar file for their phone or laptop calendar.
 * Student only; removed blocks are left out and done blocks are marked so. Times are India time (UTC+05:30, no daylight saving). */
export async function studyPlanCalendar(scope: Scope, now = new Date()) {
  if (scope.role !== "student") return null;
  const { rows } = await db.query<{ id: string; day: string; start: string; minutes: number; topic: string; done: boolean; goal: string | null }>(
    `SELECT b.id,to_char(b.day,'YYYYMMDD') AS day,to_char(b.starts_at,'HH24MISS') AS start,b.minutes,b.topic,b.done_at IS NOT NULL AS done,g.title AS goal
      FROM study_block b LEFT JOIN learning_goal g ON (g.institution_id,g.student_id,g.id)=(b.institution_id,b.student_id,b.goal_id)
      WHERE b.institution_id=$1 AND b.student_id=$2 AND b.removed_at IS NULL AND b.day BETWEEN ${today} AND ${today} + 60
        AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
      ORDER BY b.day,b.starts_at,b.id LIMIT 500`, [scope.institution, scope.account]);
  // RFC 5545: escape text, CRLF line ends, fold lines over 75 octets.
  const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const fold = (line: string) => { const out: string[] = []; let rest = Buffer.from(line);
    while (rest.length > 75) { let cut = out.length ? 74 : 75; while ((rest[cut] & 0xc0) === 0x80) cut--; out.push(rest.subarray(0, cut).toString()); rest = rest.subarray(cut); }
    out.push(rest.toString()); return out.join("\r\n "); };
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//NEXUS//Study plan//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:My study plan",
    "BEGIN:VTIMEZONE", "TZID:Asia/Kolkata", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0530", "TZOFFSETTO:+0530", "TZNAME:IST", "END:STANDARD", "END:VTIMEZONE"];
  for (const b of rows) lines.push("BEGIN:VEVENT", `UID:${b.id}@study-plan.nexus`, `DTSTAMP:${stamp}`, `DTSTART;TZID=Asia/Kolkata:${b.day}T${b.start}`,
    `DURATION:PT${b.minutes}M`, `SUMMARY:${esc(`${b.done ? "Done: " : "Study: "}${b.topic}`)}`, ...(b.goal ? [`DESCRIPTION:${esc(`Revision for your goal: ${b.goal}`)}`] : []),
    "STATUS:CONFIRMED", "TRANSP:OPAQUE", "END:VEVENT");
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
