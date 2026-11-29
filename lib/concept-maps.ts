import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { lockStudent, readableMaterial, unavailable } from "./learning-access";
import type { Scope } from "./scope";

// PL-009: a student's private concept map. Concepts, the links between them, the course materials each one draws on
// (shown only while the student can still read them) and the student's own goals each one serves.
const text = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => z.string().trim().max(max).optional().transform(v => v || null);

const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("concept-add"), title: text(120), note: optional(1000) }),
  z.object({ operation: z.literal("concept-edit"), concept: z.uuid(), title: text(120), note: optional(1000) }),
  z.object({ operation: z.literal("concept-remove"), concept: z.uuid() }),
  z.object({ operation: z.literal("link-add"), from: z.uuid(), to: z.uuid(), label: optional(60) }),
  z.object({ operation: z.literal("link-remove"), from: z.uuid(), to: z.uuid() }),
  z.object({ operation: z.literal("source-add"), concept: z.uuid(), resource: z.uuid() }),
  z.object({ operation: z.literal("source-remove"), concept: z.uuid(), resource: z.uuid() }),
  z.object({ operation: z.literal("goal-link"), concept: z.uuid(), goal: z.uuid() }),
  z.object({ operation: z.literal("goal-unlink"), concept: z.uuid(), goal: z.uuid() }),
]);
export type ConceptChange = z.input<typeof input>;

const live = (column: string) => `EXISTS (SELECT 1 FROM concept k WHERE k.institution_id=$1 AND k.student_id=$2 AND k.id=${column} AND k.removed_at IS NULL)`;

export async function changeConceptMap(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  return transaction(async client => {
    await lockStudent(client, scope);
    const args = [scope.institution, scope.account];
    const one = async (sql: string, values: unknown[]) => {
      const { rows: [row] } = await client.query<{ id: string }>(sql, [...args, ...values]);
      if (!row) throw unavailable();
      return row.id;
    };
    const duplicate = async (run: () => Promise<string>, message: string) => {
      try { return await run(); } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new WorkflowError(message);
        throw error;
      }
    };
    let id: string;
    switch (x.operation) {
      case "concept-add":
        id = await duplicate(() => one("INSERT INTO concept (institution_id,student_id,title,note) VALUES ($1,$2,$3,$4) RETURNING id", [x.title, x.note]),
          "You already have a concept with that name.");
        break;
      case "concept-edit":
        id = await duplicate(() => one("UPDATE concept SET title=$4,note=$5 WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND removed_at IS NULL RETURNING id",
          [x.concept, x.title, x.note]), "You already have a concept with that name.");
        break;
      case "concept-remove":
        id = await one("UPDATE concept SET removed_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND removed_at IS NULL RETURNING id", [x.concept]);
        await client.query("DELETE FROM concept_link WHERE institution_id=$1 AND student_id=$2 AND (from_id=$3 OR to_id=$3)", [...args, id]);
        break;
      case "link-add":
        if (x.from === x.to) throw new WorkflowError("Link two different concepts.");
        id = await duplicate(() => one(`INSERT INTO concept_link (institution_id,student_id,from_id,to_id,label)
          SELECT $1,$2,$3,$4,$5 WHERE ${live("$3::uuid")} AND ${live("$4::uuid")}
            AND NOT EXISTS (SELECT 1 FROM concept_link l WHERE l.institution_id=$1 AND l.from_id=$4 AND l.to_id=$3)
          RETURNING from_id AS id`, [x.from, x.to, x.label]), "These concepts are already linked.");
        break;
      case "link-remove":
        id = await one("DELETE FROM concept_link WHERE institution_id=$1 AND student_id=$2 AND from_id=$3 AND to_id=$4 RETURNING from_id AS id", [x.from, x.to]);
        break;
      case "source-add":
        id = await duplicate(() => one(`INSERT INTO concept_source (institution_id,student_id,concept_id,resource_id)
          SELECT $1,$2,$3,$4 WHERE ${live("$3::uuid")} AND ${readableMaterial("$4::uuid")} RETURNING concept_id AS id`, [x.concept, x.resource])
          .catch(error => { if (error instanceof WorkflowError) throw new WorkflowError("Choose a material from a course you are on, for one of your concepts."); throw error; }),
        "That material is already linked to this concept.");
        break;
      case "source-remove":
        id = await one("DELETE FROM concept_source WHERE institution_id=$1 AND student_id=$2 AND concept_id=$3 AND resource_id=$4 RETURNING concept_id AS id", [x.concept, x.resource]);
        break;
      case "goal-link":
        id = await duplicate(() => one(`INSERT INTO concept_goal (institution_id,student_id,concept_id,goal_id)
          SELECT $1,$2,$3,$4 WHERE ${live("$3::uuid")}
            AND EXISTS (SELECT 1 FROM learning_goal g WHERE g.institution_id=$1 AND g.student_id=$2 AND g.id=$4)
          RETURNING concept_id AS id`, [x.concept, x.goal])
          .catch(error => { if (error instanceof WorkflowError) throw new WorkflowError("Choose one of your own goals, for one of your concepts."); throw error; }),
        "That goal is already linked to this concept.");
        break;
      case "goal-unlink":
        id = await one("DELETE FROM concept_goal WHERE institution_id=$1 AND student_id=$2 AND concept_id=$3 AND goal_id=$4 RETURNING concept_id AS id", [x.concept, x.goal]);
        break;
    }
    await audit(client, scope, id, `concept.${x.operation}`);
    return id;
  });
}

export type ConceptNode = { id: string; title: string; note: string | null;
  sources: { id: string; title: string; course: string; offering: string }[]; hidden_sources: number;
  goals: { id: string; title: string; done: boolean }[] };
export type ConceptEdge = { from: string; to: string; label: string | null };
export type ConceptMap = { concepts: ConceptNode[]; links: ConceptEdge[]; materials: { id: string; title: string; course: string }[]; goals: { id: string; title: string }[] };

/** Student only. Linked materials are re-checked against the student's current courses on every read. */
export async function conceptMap(scope: Scope): Promise<ConceptMap | null> {
  if (scope.role !== "student") return null;
  const args = [scope.institution, scope.account];
  const member = `EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)`;
  const [concepts, links, sources, goals, materials, myGoals] = await Promise.all([
    db.query<{ id: string; title: string; note: string | null }>(`SELECT id,title,note FROM concept
      WHERE institution_id=$1 AND student_id=$2 AND removed_at IS NULL AND ${member} ORDER BY lower(title),id LIMIT 200`, args),
    db.query<ConceptEdge>(`SELECT l.from_id AS "from",l.to_id AS "to",l.label FROM concept_link l
      WHERE l.institution_id=$1 AND l.student_id=$2 AND ${live("l.from_id")} AND ${live("l.to_id")} ORDER BY l.created_at,l.from_id LIMIT 500`, args),
    db.query<{ concept_id: string; id: string; title: string; course: string; offering: string; readable: boolean }>(`SELECT s.concept_id,cr.id,cr.title,c.name AS course,o.id AS offering,
        ${readableMaterial("s.resource_id")} AS readable
      FROM concept_source s JOIN course_resource cr ON (cr.institution_id,cr.id)=(s.institution_id,s.resource_id)
      JOIN offering o ON (o.institution_id,o.id)=(cr.institution_id,cr.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE s.institution_id=$1 AND s.student_id=$2 ORDER BY lower(cr.title),cr.id`, args),
    db.query<{ concept_id: string; id: string; title: string; done: boolean }>(`SELECT cg.concept_id,g.id,g.title,g.done_at IS NOT NULL AS done
      FROM concept_goal cg JOIN learning_goal g ON (g.institution_id,g.id)=(cg.institution_id,cg.goal_id) AND g.student_id=cg.student_id
      WHERE cg.institution_id=$1 AND cg.student_id=$2 ORDER BY g.created_at`, args),
    db.query<{ id: string; title: string; course: string }>(`SELECT cr.id,cr.title,c.name AS course FROM course_resource cr
      JOIN offering o ON (o.institution_id,o.id)=(cr.institution_id,cr.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE cr.institution_id=$1 AND ${readableMaterial("cr.id")} ORDER BY c.name,lower(cr.title) LIMIT 200`, args),
    db.query<{ id: string; title: string }>(`SELECT id,title FROM learning_goal WHERE institution_id=$1 AND student_id=$2 AND done_at IS NULL ORDER BY created_at DESC LIMIT 50`, args),
  ]);
  if (!concepts.rowCount && !(await db.query(`SELECT 1 WHERE ${member}`, args)).rowCount) return null;
  return {
    concepts: concepts.rows.map(k => {
      const mine = sources.rows.filter(s => s.concept_id === k.id);
      return { ...k, sources: mine.filter(s => s.readable).map(({ id, title, course, offering }) => ({ id, title, course, offering })),
        hidden_sources: mine.filter(s => !s.readable).length,
        goals: goals.rows.filter(g => g.concept_id === k.id).map(({ id, title, done }) => ({ id, title, done })) };
    }),
    links: links.rows, materials: materials.rows, goals: myGoals.rows,
  };
}

/** Deterministic circular layout for the optional picture of the map: the outline list stays the primary view. */
export function conceptLayout(map: Pick<ConceptMap, "concepts" | "links">, size = 360) {
  const nodes = map.concepts.slice(0, 24);
  const centre = size / 2, radius = nodes.length > 1 ? size / 2 - 48 : 0;
  const at = new Map(nodes.map((k, n) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * n) / Math.max(nodes.length, 1);
    return [k.id, { x: Math.round(centre + radius * Math.cos(angle)), y: Math.round(centre + radius * Math.sin(angle)) }];
  }));
  return {
    nodes: nodes.map(k => ({ id: k.id, title: k.title, ...at.get(k.id)! })),
    edges: map.links.filter(l => at.has(l.from) && at.has(l.to)).map(l => ({ ...l, a: at.get(l.from)!, b: at.get(l.to)! })),
    truncated: map.concepts.length > nodes.length,
  };
}
