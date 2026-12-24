import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures as f } from "../scripts/fixtures";

// One fictional student with their own section, term and subjects, for the AURA attendance tests. Nothing here is a real record.
// `student` puts an existing demo account on the subjects instead (the browser test signs in as them).
export const tz = "Asia/Kolkata";
export type Course = { name: string; code?: string; present: number; absent: number; left?: number };

export async function classroom(courses: Course[], options: { minimum?: number; floor?: number; endsIn?: number; rule?: boolean; student?: string } = {}) {
  const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
  for (const url of [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]) assert.ok(url && ["127.0.0.1", "localhost"].includes(new URL(url).hostname));
  const i = f.institution, tag = randomUUID().slice(0, 8), scheme = randomUUID(), term = randomUUID(), section = randomUUID(), room = randomUUID(), account = options.student ?? `aura-att-${tag}`, teacher = `aura-att-t-${tag}`;
  const admin = (await owner.query('SELECT id FROM "user" WHERE email=$1', [demoEmail("admin")])).rows[0].id as string;
  const offerings: string[] = [], made: string[] = [], sessions: string[] = [];
  const started = new Date(), invented = options.student ? [teacher] : [account, teacher];
  const student: Scope = { account, role: "student", institution: i };
  // After the last day used, so classes of the past never overlap: one five-minute class every six minutes.
  let minute = 0;

  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") SELECT a,'Fictional Person',a||'@nexus.example.invalid',true FROM unnest($1::text[]) a`, [invented]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) SELECT $1,a,CASE WHEN a=$3 THEN 'faculty' ELSE 'student' END FROM unnest($2::text[]) a", [i, invented, teacher]);
  await owner.query("INSERT INTO academic_scheme (institution_id,id,name) VALUES ($1,$2,$3)", [i, scheme, `Fictional AURA scheme ${tag}`]);
  await owner.query(`INSERT INTO academic_term (institution_id,id,scheme_id,name,ends_on) VALUES ($1,$2,$3,'Fictional AURA term',(now() AT TIME ZONE '${tz}')::date+$4::int)`, [i, term, scheme, options.endsIn ?? 20]);
  if (options.rule !== false) await owner.query(`INSERT INTO see_eligibility_rule (institution_id,scheme_id,revision,cie_max_marks,cie_min_percent,attendance_min_percent,condonation_floor_percent,confirmed,source,set_by)
    VALUES ($1,$2,1,50,40,$3,$4,true,'Fictional circular',$5)`, [i, scheme, options.minimum ?? 85, options.floor ?? 75, admin]);
  await owner.query("INSERT INTO section (institution_id,id,name) VALUES ($1,$2,$3)", [i, section, `AURA ${tag}`]);
  await owner.query("INSERT INTO campus_resource (institution_id,id,name,kind,location) VALUES ($1,$2,$3,'room','Fictional campus')", [i, room, `AURA room ${tag}`]);

  /** A class of subject `o` on `day` (college days from today) at `at` (local minutes; a free early slot when left out). */
  async function session(o: number, day: number, state: "draft" | "published" | "cancelled" | "conducted", more: { at?: number; start?: Date; length?: number; batch?: { id: string; number: number }; mark?: "present" | "absent" } = {}) {
    const id = randomUUID(), at = more.at ?? 60 + minute++ * 6;
    sessions.push(id);
    await owner.query(`INSERT INTO class_session (institution_id,id,series_id,offering_id,section_id,faculty_id,room_id,slot,state,created_by,published_at,batch_id,batch_number,change_reason)
      SELECT $1,$2,$2,$3,$4,$5,$6,tstzrange(x.at,x.at+make_interval(mins=>$7),'[)'),$8,$5,CASE WHEN $8<>'draft' THEN now() END,$9,$10,CASE WHEN $8='cancelled' THEN 'Fictional reason' END
      FROM (SELECT coalesce($11::timestamptz,((now() AT TIME ZONE '${tz}')::date+$12::int+make_interval(mins=>$13)) AT TIME ZONE '${tz}') AS at) x`,
    [i, id, offerings[o], section, teacher, room, more.length ?? 5, state, more.batch?.id ?? null, more.batch?.number ?? null, more.start ?? null, day, at]);
    if (more.mark) await mark(id, more.mark);
    return id;
  }
  async function mark(id: string, status: "present" | "absent") {
    await owner.query("INSERT INTO class_attendance_revision (institution_id,session_id,revision,actor_id) VALUES ($1,$2,1,$3)", [i, id, teacher]);
    await owner.query("INSERT INTO class_attendance_mark (institution_id,session_id,revision,student_id,status) VALUES ($1,$2,1,$3,$4)", [i, id, account, status]);
  }
  for (const [o, course] of courses.entries()) {
    const id = randomUUID(), offering = randomUUID();
    made.push(id); offerings.push(offering);
    await owner.query("INSERT INTO course (institution_id,id,department_id,name,code) VALUES ($1,$2,$3,$4,$5)", [i, id, f.department, course.name, course.code ?? null]);
    await owner.query("INSERT INTO offering (institution_id,id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4,$5)", [i, offering, id, section, term]);
    await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student'),($1,$2,$4,'faculty')", [i, offering, account, teacher]);
    for (let n = 0; n < course.present + course.absent; n++) await session(o, -2 - n % 40, "conducted", { at: 60 + o * 60 + Math.floor(n / 40) * 6, mark: n < course.present ? "present" : "absent" });
    // The classes left, a day apart and back from the term's last day, so the timetable counts as published to the end. None before the third day.
    // A holiday the seed or the office put in between is left out, since a class on it does not count.
    const { rows: days } = await owner.query<{ d: number }>(`SELECT n AS d FROM generate_series(3,$2::int) n WHERE n=$2 OR NOT EXISTS (SELECT 1 FROM calendar_entry e WHERE e.institution_id=$1
      AND e.kind='holiday' AND e.withdrawn_at IS NULL AND (now() AT TIME ZONE '${tz}')::date+n BETWEEN e.starts_on AND e.ends_on) ORDER BY n DESC`, [i, options.endsIn ?? 20]);
    for (let n = 0; n < (course.left ?? 0); n++) await session(o, days[n % days.length].d, "published", { at: 480 + o * 30 + Math.floor(n / days.length) * 6 });
  }
  async function done() {
    try {
      const gone = (sql: string, ...args: unknown[]) => owner.query(sql, [i, ...args]);
      for (const table of ["aura_agent_tool_call"]) await gone(`DELETE FROM ${table} WHERE institution_id=$1 AND run_id IN (SELECT id FROM aura_agent_run WHERE institution_id=$1 AND actor_id=ANY($2) AND created_at>=$3)`, [account, teacher], started);
      for (const table of ["aura_agent_run", "aura_request", "aura_ask_run"]) await gone(`DELETE FROM ${table} WHERE institution_id=$1 AND actor_id=ANY($2) AND created_at>=$3`, [account, teacher], started);
      await gone("DELETE FROM attendance_exception WHERE institution_id=$1 AND student_id=ANY($2)", invented);
      await gone("DELETE FROM see_eligibility_entry WHERE institution_id=$1 AND offering_id=ANY($2::uuid[])", offerings);
      await gone("DELETE FROM see_eligibility_freeze WHERE institution_id=$1 AND offering_id=ANY($2::uuid[])", offerings);
      await gone("DELETE FROM class_attendance_mark WHERE institution_id=$1 AND session_id IN (SELECT id FROM class_session WHERE institution_id=$1 AND section_id=$2)", section);
      await gone("DELETE FROM class_attendance_revision WHERE institution_id=$1 AND session_id IN (SELECT id FROM class_session WHERE institution_id=$1 AND section_id=$2)", section);
      await gone("DELETE FROM class_session WHERE institution_id=$1 AND section_id=$2", section);
      await gone("DELETE FROM lab_batch_member WHERE institution_id=$1 AND section_id=$2", section);
      await gone("DELETE FROM lab_batch WHERE institution_id=$1 AND section_id=$2", section);
      await gone("DELETE FROM roster WHERE institution_id=$1 AND offering_id=ANY($2::uuid[])", offerings);
      await gone("DELETE FROM offering WHERE institution_id=$1 AND id=ANY($2::uuid[])", offerings);
      await gone("DELETE FROM course WHERE institution_id=$1 AND id=ANY($2::uuid[])", made);
      await gone("DELETE FROM campus_resource WHERE institution_id=$1 AND id=$2", room);
      await gone("DELETE FROM section WHERE institution_id=$1 AND id=$2", section);
      await gone("DELETE FROM see_eligibility_rule WHERE institution_id=$1 AND scheme_id=$2", scheme);
      await gone("DELETE FROM academic_term WHERE institution_id=$1 AND id=$2", term);
      await gone("DELETE FROM academic_scheme WHERE institution_id=$1 AND id=$2", scheme);
      await gone("DELETE FROM audit_event WHERE institution_id=$1 AND actor_id=ANY($2)", invented);
      await gone("DELETE FROM membership WHERE institution_id=$1 AND account_id=ANY($2)", invented);
      await owner.query('DELETE FROM "user" WHERE id=ANY($1)', [invented]);
    } finally { await owner.end(); }
  }
  return { owner, institution: i, student, teacher: { account: teacher, role: "faculty", institution: i } as Scope, admin, offerings, section, term, scheme, tag, session, mark, done };
}
export type Classroom = Awaited<ReturnType<typeof classroom>>;
