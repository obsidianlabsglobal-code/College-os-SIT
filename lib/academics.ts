import { z } from "zod";
import { db, transaction } from "./db";
import { WorkflowError, audit } from "./assignments";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

type Option = { id: string; name: string };
type RosterEntry = { offering_id: string; account_id: string; role: "faculty" | "student"; person: string; offering: string; ended_at: Date | null };

export const ROSTER_SHOWN = 200;
/** The setup page's lists. `roster` names the offering whose roster to read; with `limit`, a college with more entries than that gets none
 * until one is named, because every entry on the page is a form (6,000 of them for 1,000 students). */
export async function adminCatalog(scope: Scope, { roster: chosen, limit }: { roster?: string; limit?: number } = {}) {
  if (scope.role !== "admin") throw new WorkflowError("This action is unavailable.");
  const values = [scope.institution, scope.account];
  const allowed = "EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)";
  const catalog = (table: "department" | "course" | "section" | "academic_term") =>
    db.query<Option>(`SELECT id,name FROM ${table} WHERE institution_id=$1 AND ${allowed}${table === "course" || table === "section" ? " AND retired_at IS NULL" : ""} ORDER BY name,id`, values);
  const [departments, courses, sections, terms, offerings, people, roster] = await Promise.all([
    catalog("department"), catalog("course"), catalog("section"), catalog("academic_term"),
    db.query<Option>(`SELECT o.id,c.name || ' · ' || s.name || ' · ' || t.name AS name FROM offering o
     JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
     JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
     JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
     WHERE o.institution_id=$1 AND ${allowed} ORDER BY name,o.id`,values),
    db.query<Option & { role: "faculty" | "student" }>(`SELECT u.id,${studentName("$1", "u.id", "u.name")} AS name,m.role FROM membership m JOIN "user" u ON u.id=m.account_id
     WHERE m.institution_id=$1 AND m.role IN ('faculty','student') AND m.ended_at IS NULL AND ${allowed} ORDER BY name,m.role`,values),
    db.query<RosterEntry>(`SELECT r.offering_id,r.account_id,r.role,${studentName("$1", "u.id", "u.name")} AS person,
     c.name || ' · ' || s.name || ' · ' || t.name AS offering,r.ended_at
     FROM roster r JOIN "user" u ON u.id=r.account_id
     JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
     JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
     JOIN section s ON (s.institution_id,s.id)=(o.institution_id,o.section_id)
     JOIN academic_term t ON (t.institution_id,t.id)=(o.institution_id,o.term_id)
     WHERE r.institution_id=$1 AND ${allowed} AND CASE WHEN $3::uuid IS NOT NULL THEN r.offering_id=$3
       ELSE $4::int IS NULL OR (SELECT count(*) FROM roster x WHERE x.institution_id=$1) <= $4 END ORDER BY offering,person,r.role`,
    [...values, z.uuid().safeParse(chosen).success ? chosen : null, limit ?? null]),
  ] as const);
  return { departments: departments.rows, courses: courses.rows, sections: sections.rows, terms: terms.rows,
    offerings: offerings.rows, people: people.rows, roster: roster.rows };
}

type Change =
  | { operation: "course"; name: string; department: string }
  | { operation: "section"; name: string }
  | { operation: "offering"; course: string; section: string; term: string }
  | { operation: "add-roster" | "end-roster"; offering: string; account: string; role: "faculty" | "student" };

export async function changeCatalog(scope: Scope, change: Change) {
  if (scope.role !== "admin") throw new WorkflowError("This action is unavailable.");
  return transaction(async client => {
    const tenant = scope.institution;
    const admin = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE", [tenant,scope.account]);
    if (!admin.rowCount) throw new WorkflowError("This action is unavailable.");
    let result;
    switch (change.operation) {
      case "course":
        result = await client.query<{ id: string }>("INSERT INTO course (institution_id,department_id,name) VALUES ($1,$2,$3) RETURNING id", [tenant,change.department,change.name]);
        break;
      case "section":
        result = await client.query<{ id: string }>("INSERT INTO section (institution_id,name) VALUES ($1,$2) RETURNING id", [tenant,change.name]);
        break;
      case "offering": {
        const { rowCount: retired } = await client.query(`SELECT 1 FROM course WHERE institution_id=$1 AND id=$2 AND retired_at IS NOT NULL
          UNION ALL SELECT 1 FROM section WHERE institution_id=$1 AND id=$3 AND retired_at IS NOT NULL`, [tenant,change.course,change.section]);
        if (retired) throw new WorkflowError("This course or section is retired. Restore it first.");
        result = await client.query<{ id: string }>("INSERT INTO offering (institution_id,course_id,section_id,term_id) VALUES ($1,$2,$3,$4) RETURNING id", [tenant,change.course,change.section,change.term]);
        break;
      }
      case "add-roster":
        result = await client.query<{ id: string }>(
          `INSERT INTO roster (institution_id,offering_id,account_id,role)
           SELECT institution_id,$2,account_id,role FROM membership WHERE institution_id=$1 AND account_id=$3 AND role=$4 AND ended_at IS NULL
           ON CONFLICT (institution_id,offering_id,account_id,role) DO UPDATE SET ended_at=NULL
           WHERE roster.ended_at IS NOT NULL RETURNING offering_id AS id`, [tenant,change.offering,change.account,change.role],
        );
        break;
      case "end-roster":
        result = await client.query<{ id: string }>(
          "UPDATE roster SET ended_at=clock_timestamp() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3 AND role=$4 AND ended_at IS NULL RETURNING offering_id AS id",
          [tenant,change.offering,change.account,change.role],
        );
        break;
    }
    const [record] = result.rows;
    if (!record) throw new WorkflowError("No change was made. Check the current roster.");
    await audit(client,scope,record.id,`academic.${change.operation}`);
  });
}

/** AD-008 slice: correct a course or section name, keeping the old name, reason and who changed it. */
export async function renameCatalog(scope: Scope, input: { entity: "course" | "section"; id: string; name: string; reason: string }) {
  if (scope.role !== "admin" || !["course", "section"].includes(input.entity) || !/^[0-9a-f-]{36}$/i.test(input.id)) throw new WorkflowError("This action is unavailable.");
  const name = input.name.trim(), reason = input.reason.trim();
  if (!name || name.length > 160 || !reason || reason.length > 500) throw new WorkflowError("Enter the corrected name and a reason.");
  return transaction(async client => {
    const admin = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account]);
    if (!admin.rowCount) throw new WorkflowError("This action is unavailable.");
    const { rows: [old] } = await client.query<{ name: string }>(`SELECT name FROM ${input.entity} WHERE institution_id=$1 AND id=$2 FOR UPDATE`, [scope.institution, input.id]);
    if (!old || old.name === name) throw new WorkflowError("No change was made. Check the current name.");
    await client.query(`UPDATE ${input.entity} SET name=$3 WHERE institution_id=$1 AND id=$2`, [scope.institution, input.id, name]);
    await client.query(`INSERT INTO catalog_name_change (institution_id,entity,entity_id,old_name,new_name,reason,changed_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [scope.institution, input.entity, input.id, old.name, name, reason, scope.account]);
    await audit(client, scope, input.id, `academic.${input.entity}_renamed`);
  });
}

export async function catalogHistory(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<{ entity: string; old_name: string; new_name: string; reason: string; changed_by: string; changed_at: Date }>(
    `SELECT h.entity,h.old_name,h.new_name,h.reason,u.name AS changed_by,h.changed_at FROM catalog_name_change h JOIN "user" u ON u.id=h.changed_by
     WHERE h.institution_id=$1 AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)
     ORDER BY h.changed_at DESC LIMIT 50`, [scope.institution, scope.account])).rows;
}

const retirementInput = z.object({ entity: z.enum(["course", "section"]), id: z.uuid(), action: z.enum(["retired", "restored"]), reason: z.string().trim().min(1).max(500) });
/** AD-008: retire a course or section no current roster uses, or restore it, keeping who, when and why. Offerings and their
 * history stay; a retired record only stops getting new offerings. */
export function retireCatalog(scope: Scope, raw: unknown) {
  const input = retirementInput.parse(raw);
  if (scope.role !== "admin") throw new WorkflowError("This action is unavailable.");
  return transaction(async client => {
    const admin = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account]);
    if (!admin.rowCount) throw new WorkflowError("This action is unavailable.");
    const { rows: [row] } = await client.query<{ retired: boolean }>(`SELECT retired_at IS NOT NULL AS retired FROM ${input.entity} WHERE institution_id=$1 AND id=$2 FOR UPDATE`,
      [scope.institution, input.id]);
    if (!row) throw new WorkflowError("This action is unavailable.");
    if (row.retired === (input.action === "retired")) throw new WorkflowError(input.action === "retired" ? "This is already retired." : "This is not retired.");
    if (input.action === "retired") {
      const { rowCount } = await client.query(`SELECT 1 FROM roster r JOIN offering o ON (o.institution_id,o.id)=(r.institution_id,r.offering_id)
        WHERE r.institution_id=$1 AND o.${input.entity}_id=$2 AND r.ended_at IS NULL LIMIT 1`, [scope.institution, input.id]);
      if (rowCount) throw new WorkflowError("People are still on a roster for this. End those rosters first.");
    }
    await client.query(`UPDATE ${input.entity} SET retired_at=${input.action === "retired" ? "clock_timestamp()" : "NULL"} WHERE institution_id=$1 AND id=$2`, [scope.institution, input.id]);
    await client.query("INSERT INTO catalog_retirement (institution_id,entity,entity_id,action,reason,changed_by) VALUES ($1,$2,$3,$4,$5,$6)",
      [scope.institution, input.entity, input.id, input.action, input.reason, scope.account]);
    await audit(client, scope, input.id, `academic.${input.entity}_${input.action}`);
  });
}

export type Retirement = { id: string; entity: "course" | "section"; name: string; action: "retired" | "restored"; reason: string; changed_by: string; changed_at: Date };
/** AD-008: retired courses and sections (to restore) and the last 50 retire and restore decisions, for the office. */
export async function catalogRetirements(scope: Scope) {
  if (scope.role !== "admin") return { retired: [] as (Option & { entity: "course" | "section" })[], history: [] as Retirement[] };
  const values = [scope.institution, scope.account];
  const allowed = "EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)";
  const [retired, history] = await Promise.all([
    db.query<Option & { entity: "course" | "section" }>(`SELECT id,name,'course' AS entity FROM course WHERE institution_id=$1 AND retired_at IS NOT NULL AND ${allowed}
      UNION ALL SELECT id,name,'section' FROM section WHERE institution_id=$1 AND retired_at IS NOT NULL AND ${allowed} ORDER BY 3,2`, values),
    db.query<Retirement>(`SELECT h.id,h.entity,coalesce(c.name,s.name) AS name,h.action,h.reason,u.name AS changed_by,h.changed_at FROM catalog_retirement h
      JOIN "user" u ON u.id=h.changed_by
      LEFT JOIN course c ON h.entity='course' AND (c.institution_id,c.id)=(h.institution_id,h.entity_id)
      LEFT JOIN section s ON h.entity='section' AND (s.institution_id,s.id)=(h.institution_id,h.entity_id)
      WHERE h.institution_id=$1 AND ${allowed} ORDER BY h.changed_at DESC LIMIT 50`, values),
  ]);
  return { retired: retired.rows, history: history.rows };
}
