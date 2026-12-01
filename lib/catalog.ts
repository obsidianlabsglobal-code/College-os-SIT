import { z } from "zod";
import { db, transaction } from "./db";
import { audit, WorkflowError } from "./assignments";
import type { Scope } from "./scope";

// SA-002: the institution's course catalog for any active member. Offerings the office hides are listed only to admins
// and to people on their roster. Shows course, department, term, section and the
// current teacher only; rosters and records stay with their own read models. `mine` marks the caller's own rosters.
// AGST-005: `credits` and `prerequisites` (course names) are what the office records on the course; null and [] when not set.
// `seat_limit` is the office's seat count for the offering (null when not recorded) and `enrolled` the current student roster size.
export type CatalogEntry = { department: string; course: string; course_id: string; offering: string; term: string; scheme: string; section: string;
  faculty: string[]; mine: boolean; visible: boolean; credits: string | null; prerequisites: string[]; prerequisite_ids: string[];
  seat_limit: number | null; enrolled: number };

/** Plain-language seat line for one offering. */
export function seatsText(entry: Pick<CatalogEntry, "seat_limit" | "enrolled">) {
  if (entry.seat_limit === null) return "Seats not recorded";
  const left = Math.max(entry.seat_limit - entry.enrolled, 0);
  return left ? `${left} of ${entry.seat_limit} ${entry.seat_limit === 1 ? "seat" : "seats"} left` : `Full (${entry.seat_limit} ${entry.seat_limit === 1 ? "seat" : "seats"})`;
}

export async function courseCatalog(scope: Scope, search = "") {
  return (await db.query<CatalogEntry>(`SELECT d.name AS department,c.name AS course,o.id AS offering,t.name AS term,sc.name AS scheme,s.name AS section,
      coalesce(array_agg(DISTINCT u.name ORDER BY u.name) FILTER (WHERE f.account_id IS NOT NULL),'{}') AS faculty,
      bool_or(mine.account_id IS NOT NULL) AS mine,o.catalog_visible AS visible,c.id AS course_id,c.credits::text AS credits,
      coalesce((SELECT array_agg(pc.name ORDER BY pc.name) FROM course_prerequisite p JOIN course pc ON (pc.institution_id,pc.id)=(p.institution_id,p.prerequisite_id)
        WHERE (p.institution_id,p.course_id)=(c.institution_id,c.id)),'{}') AS prerequisites,
      coalesce((SELECT array_agg(p.prerequisite_id::text) FROM course_prerequisite p WHERE (p.institution_id,p.course_id)=(c.institution_id,c.id)),'{}') AS prerequisite_ids,
      o.seat_limit,(SELECT count(*)::int FROM roster st WHERE (st.institution_id,st.offering_id)=(o.institution_id,o.id) AND st.role='student' AND st.ended_at IS NULL) AS enrolled
    FROM offering o
    JOIN membership m ON m.institution_id=o.institution_id AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL
    JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
    JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
    JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
    JOIN academic_scheme sc ON (sc.institution_id,sc.id)=(t.institution_id,t.scheme_id)
    LEFT JOIN roster f ON (f.institution_id,f.offering_id)=(o.institution_id,o.id) AND f.role='faculty' AND f.ended_at IS NULL
    LEFT JOIN "user" u ON u.id=f.account_id
    LEFT JOIN roster mine ON (mine.institution_id,mine.offering_id)=(o.institution_id,o.id) AND mine.account_id=$2 AND mine.role=$3 AND mine.ended_at IS NULL
    WHERE o.institution_id=$1 AND (o.catalog_visible OR $3='admin' OR mine.account_id IS NOT NULL) AND ($4='' OR c.name ILIKE '%'||$4||'%' OR d.name ILIKE '%'||$4||'%')
    GROUP BY d.name,c.name,c.institution_id,c.id,o.institution_id,o.id,o.catalog_visible,o.seat_limit,t.name,sc.name,s.name ORDER BY d.name,c.name,t.name,s.name LIMIT 500`,
  [scope.institution, scope.account, scope.role, search.replace(/[%_\\]/g, "").slice(0, 80)])).rows;
}

/** Office: show or hide an offering in the catalog. Rosters and records are unaffected. */
export function setCatalogVisibility(scope: Scope, offering: string, visible: boolean) {
  if (scope.role !== "admin" || !/^[0-9a-f-]{36}$/i.test(offering)) throw new WorkflowError("This action is unavailable.");
  return transaction(async client => {
    const { rowCount } = await client.query(`UPDATE offering SET catalog_visible=$3 WHERE institution_id=$1 AND id=$2 AND catalog_visible<>$3
      AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$4 AND role='admin' AND ended_at IS NULL)`, [scope.institution, offering, visible, scope.account]);
    if (!rowCount) throw new WorkflowError("No change was made.");
    await audit(client, scope, offering, visible ? "catalog.shown" : "catalog.hidden");
  });
}

const details = z.object({ course: z.uuid(), credits: z.union([z.literal("").transform(() => null), z.coerce.number().multipleOf(0.5).positive().max(40)]),
  prerequisites: z.array(z.uuid()).max(10) }).strict();

/** AGST-005: office records a course's credits and replaces its prerequisite courses (same institution, not itself). */
export async function setCourseDetails(scope: Scope, input: unknown) {
  if (scope.role !== "admin") throw new WorkflowError("This action is unavailable.");
  const data = details.parse(input);
  const prerequisites = [...new Set(data.prerequisites)];
  if (prerequisites.includes(data.course)) throw new WorkflowError("A course cannot be its own prerequisite.");
  return transaction(async client => {
    const { rowCount: member } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account]);
    if (!member) throw new WorkflowError("This action is unavailable.");
    const { rowCount } = await client.query("UPDATE course SET credits=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, data.course, data.credits]);
    if (!rowCount) throw new WorkflowError("This course is unavailable.");
    const { rows: [found] } = await client.query<{ n: number }>("SELECT count(*)::int AS n FROM course WHERE institution_id=$1 AND id=ANY($2::uuid[])", [scope.institution, prerequisites]);
    if (found.n !== prerequisites.length) throw new WorkflowError("A prerequisite course is unavailable.");
    await client.query("DELETE FROM course_prerequisite WHERE institution_id=$1 AND course_id=$2", [scope.institution, data.course]);
    if (prerequisites.length) await client.query("INSERT INTO course_prerequisite (institution_id,course_id,prerequisite_id) SELECT $1,$2,unnest($3::uuid[])", [scope.institution, data.course, prerequisites]);
    await audit(client, scope, data.course, "course.details");
  });
}

const seats = z.object({ offering: z.uuid(), seats: z.union([z.literal("").transform(() => null), z.coerce.number().int().min(1).max(1000)]) }).strict();

/** AGST-005: office records or clears the seat count of one offering in its own college. */
export async function setOfferingSeats(scope: Scope, input: unknown) {
  if (scope.role !== "admin") throw new WorkflowError("This action is unavailable.");
  const data = seats.parse(input);
  return transaction(async client => {
    const { rowCount: member } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account]);
    if (!member) throw new WorkflowError("This action is unavailable.");
    const { rowCount } = await client.query("UPDATE offering SET seat_limit=$3 WHERE institution_id=$1 AND id=$2", [scope.institution, data.offering, data.seats]);
    if (!rowCount) throw new WorkflowError("This offering is unavailable.");
    await audit(client, scope, data.offering, "offering.seats");
  });
}
