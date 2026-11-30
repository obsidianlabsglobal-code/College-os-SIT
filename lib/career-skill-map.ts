import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { listingEligible } from "./opportunities";
import type { Scope } from "./scope";

// CR-012: the office maps a skill to courses, published research openings and verified listings. A student's pathway
// for a chosen skill goal then shows the mapped records they can see, alongside the plain text matches.
const admin = "SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL";
const kinds = ["course", "research", "listing"] as const;
export const mapKindLabel: Record<typeof kinds[number], string> = { course: "Course", research: "Research opening", listing: "Verified opportunity" };
const command = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("skill-map-add"), skill: z.string().trim().min(1).max(100), kind: z.enum(kinds), record: z.uuid() }),
  z.object({ operation: z.literal("skill-map-remove"), id: z.uuid() }),
]);
const unavailable = () => new WorkflowError("Skill mapping is unavailable.");
const openingVisible = `r.withdrawn_at IS NULL AND p.state='approved' AND r.deadline >= (clock_timestamp() AT TIME ZONE i.timezone)::date`;
const listingOpen = `l.withdrawn_at IS NULL AND l.deadline >= (now() AT TIME ZONE i.timezone)::date`;
/** The record a mapping points to exists in this institution and is current. */
const recordExists = `CASE $4
  WHEN 'course' THEN EXISTS (SELECT 1 FROM course c JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id) WHERE c.institution_id=$1 AND c.id=$5 AND d.active)
  WHEN 'research' THEN EXISTS (SELECT 1 FROM research_opening r JOIN research_project p ON (p.institution_id,p.id)=(r.institution_id,r.project_id)
    JOIN institution i ON i.id=r.institution_id WHERE r.institution_id=$1 AND r.project_id=$5 AND ${openingVisible})
  ELSE EXISTS (SELECT 1 FROM opportunity_listing l JOIN institution i ON i.id=l.institution_id WHERE l.institution_id=$1 AND l.id=$5 AND ${listingOpen}) END`;

export async function changeSkillMap(scope: Scope, raw: unknown) {
  if (scope.role !== "admin") throw unavailable();
  const input = command.parse(raw);
  return transaction(async client => {
    if (!(await client.query(admin + " FOR SHARE", [scope.institution, scope.account])).rowCount) throw unavailable();
    let id: string | undefined;
    if (input.operation === "skill-map-add") {
      id = (await client.query<{ id: string }>(`INSERT INTO career_skill_map (institution_id,skill,record_kind,record_id,mapped_by)
        SELECT $1,$3,$4,$5,$2 WHERE ${recordExists} ON CONFLICT DO NOTHING RETURNING id`,
      [scope.institution, scope.account, input.skill, input.kind, input.record])).rows[0]?.id;
      if (!id) throw new WorkflowError("Choose a current record that is not already mapped to this skill.");
    } else {
      id = (await client.query<{ id: string }>("DELETE FROM career_skill_map WHERE institution_id=$1 AND id=$2 RETURNING id",
        [scope.institution, input.id])).rows[0]?.id;
      if (!id) throw unavailable();
    }
    await audit(client, scope, id, `career.${input.operation}`);
  });
}

/** The office's mappings with the record names, and the current records it can map. */
export async function skillMapAdmin(scope: Scope) {
  if (scope.role !== "admin" || !(await db.query(admin, [scope.institution, scope.account])).rowCount) return null;
  const key = [scope.institution];
  const [maps, courses, research, listings] = await Promise.all([
    db.query<{ id: string; skill: string; kind: typeof kinds[number]; record: string | null }>(`SELECT m.id,m.skill,m.record_kind AS kind,
        CASE m.record_kind WHEN 'course' THEN (SELECT c.name FROM course c WHERE c.institution_id=m.institution_id AND c.id=m.record_id)
          WHEN 'research' THEN (SELECT r.public_title FROM research_opening r WHERE r.institution_id=m.institution_id AND r.project_id=m.record_id)
          ELSE (SELECT l.title FROM opportunity_listing l WHERE l.institution_id=m.institution_id AND l.id=m.record_id) END AS record
      FROM career_skill_map m WHERE m.institution_id=$1 ORDER BY m.skill_key,m.record_kind,m.id LIMIT 200`, key),
    db.query<{ id: string; name: string }>(`SELECT c.id,c.name FROM course c JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
      WHERE c.institution_id=$1 AND d.active ORDER BY c.name,c.id LIMIT 200`, key),
    db.query<{ id: string; name: string }>(`SELECT r.project_id AS id,r.public_title AS name FROM research_opening r
      JOIN research_project p ON (p.institution_id,p.id)=(r.institution_id,r.project_id) JOIN institution i ON i.id=r.institution_id
      WHERE r.institution_id=$1 AND ${openingVisible} ORDER BY r.public_title,r.project_id LIMIT 200`, key),
    db.query<{ id: string; name: string }>(`SELECT l.id,l.title AS name FROM opportunity_listing l JOIN institution i ON i.id=l.institution_id
      WHERE l.institution_id=$1 AND ${listingOpen} ORDER BY l.title,l.id LIMIT 200`, key),
  ]);
  return { maps: maps.rows, choices: { course: courses.rows, research: research.rows, listing: listings.rows } };
}

export type MappedRecords = {
  courses: { id: string; name: string; offering: string | null }[];
  research: { id: string; title: string; lead: string; deadline: string }[];
  listings: { id: string; title: string; kind: string; deadline: string }[];
};
/** Records the office mapped to this skill that the student may see now: courses in switched-on departments (with the
 * student's current offering, if any), research openings in a department where they take a course, and open listings they meet. */
export async function mappedRecords(scope: Scope, skill: string): Promise<MappedRecords> {
  if (scope.role !== "student") return { courses: [], research: [], listings: [] };
  const key = [scope.institution, scope.account, skill];
  const map = (kind: string) => `SELECT record_id FROM career_skill_map WHERE institution_id=$1 AND skill_key=lower(btrim($3)) AND record_kind='${kind}'`;
  const student = "EXISTS (SELECT 1 FROM membership sm WHERE sm.institution_id=$1 AND sm.account_id=$2 AND sm.role='student' AND sm.ended_at IS NULL)";
  const [courses, research, listings] = await Promise.all([
    db.query<MappedRecords["courses"][number]>(`SELECT c.id,c.name,(SELECT o.id FROM roster ro JOIN offering o ON (o.institution_id,o.id)=(ro.institution_id,ro.offering_id)
        WHERE ro.institution_id=$1 AND ro.account_id=$2 AND ro.role='student' AND ro.ended_at IS NULL AND o.course_id=c.id ORDER BY o.id LIMIT 1) AS offering
      FROM course c JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
      WHERE c.institution_id=$1 AND d.active AND c.id IN (${map("course")}) AND ${student} ORDER BY c.name,c.id LIMIT 10`, key),
    db.query<MappedRecords["research"][number]>(`SELECT r.project_id AS id,r.public_title AS title,u.name AS lead,to_char(r.deadline,'YYYY-MM-DD') AS deadline
      FROM research_opening r JOIN research_project p ON (p.institution_id,p.id)=(r.institution_id,r.project_id) JOIN institution i ON i.id=r.institution_id
      JOIN department d ON (d.institution_id,d.id)=(p.institution_id,p.department_id) JOIN "user" u ON u.id=p.lead_id
      WHERE r.institution_id=$1 AND ${openingVisible} AND d.active AND r.project_id IN (${map("research")})
        AND EXISTS (SELECT 1 FROM membership lm WHERE lm.institution_id=$1 AND lm.account_id=p.lead_id AND lm.role='faculty' AND lm.ended_at IS NULL)
        AND EXISTS (SELECT 1 FROM membership m JOIN roster ro USING (institution_id,account_id,role)
          JOIN offering o ON (o.institution_id,o.id)=(ro.institution_id,ro.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
          WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL AND ro.ended_at IS NULL AND c.department_id=p.department_id)
      ORDER BY r.deadline,r.project_id LIMIT 10`, key),
    db.query<MappedRecords["listings"][number]>(`SELECT l.id,l.title,l.kind,to_char(l.deadline,'YYYY-MM-DD') AS deadline
      FROM opportunity_listing l JOIN institution i ON i.id=l.institution_id
      WHERE l.institution_id=$1 AND ${listingOpen} AND l.id IN (${map("listing")}) AND ${listingEligible("l", "$2")}
        AND (l.department_id IS NULL OR EXISTS (SELECT 1 FROM department d WHERE d.institution_id=l.institution_id AND d.id=l.department_id AND d.active))
      ORDER BY l.deadline,l.id LIMIT 10`, key),
  ]);
  return { courses: courses.rows, research: research.rows, listings: listings.rows };
}
