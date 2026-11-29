import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { notices } from "./connected";
import { db, transaction } from "./db";
import { lockStudent, readableMaterial, unavailable } from "./learning-access";
import { publishedPolicies } from "./policies";
import type { Scope } from "./scope";

// PL-010: a student's knowledge hub. Private collections of references with tags and search. A course material, notice or
// policy is shown only while the student can still read it under that record's own rule (course roster, notice audience,
// policy audience), checked again on every read; links the student adds are kept as typed and never fetched.
const text = (max: number) => z.string().trim().min(1).max(max);
const tags = z.string().max(300).optional().transform((value, ctx) => {
  const list = [...new Set((value ?? "").split(",").map(t => t.trim().toLowerCase().replace(/\s+/g, " ")).filter(Boolean))];
  if (list.length > 8 || list.some(t => !/^[a-z0-9][a-z0-9 -]{0,29}$/.test(t))) {
    ctx.addIssue({ code: "custom", message: "Use up to 8 tags of letters, numbers, spaces or hyphens, 30 characters each." });
    return z.NEVER;
  }
  return list;
});
const note = z.string().trim().max(500).optional().transform(v => v || null);
const url = z.url({ protocol: /^https?$/ }).max(500);

const input = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("collection-add"), name: text(80) }),
  z.object({ operation: z.literal("collection-rename"), collection: z.uuid(), name: text(80) }),
  z.object({ operation: z.literal("collection-remove"), collection: z.uuid() }),
  z.object({ operation: z.literal("reference-add"), collection: z.uuid(), kind: z.enum(["material", "notice", "policy"]), target: z.uuid(), note, tags }),
  z.object({ operation: z.literal("link-add"), collection: z.uuid(), url, title: text(160), note, tags }),
  z.object({ operation: z.literal("reference-edit"), reference: z.uuid(), note, tags }),
  z.object({ operation: z.literal("reference-remove"), reference: z.uuid() }),
]);
export type HubChange = z.input<typeof input>;

/** Notices and policies the student can read right now, by the same readers their own pages use. */
async function readableRecords(scope: Scope) {
  const [published, policies] = await Promise.all([notices(scope, "published"), publishedPolicies(scope)]);
  return { notices: new Map(published.map(n => [n.id, n])), policies: new Map(policies.map(p => [p.id, p])) };
}

export async function changeKnowledgeHub(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "student") throw unavailable();
  // Notice and policy access is resolved by their own readers before the write.
  const records = x.operation === "reference-add" && x.kind !== "material" ? await readableRecords(scope) : null;
  return transaction(async client => {
    await lockStudent(client, scope);
    const args = [scope.institution, scope.account];
    const one = async (sql: string, values: unknown[]) => {
      const { rows: [row] } = await client.query<{ id: string }>(sql, [...args, ...values]);
      if (!row) throw unavailable();
      return row.id;
    };
    const unique = async (run: () => Promise<string>, message: string) => {
      try { return await run(); } catch (error) {
        if ((error as { code?: string }).code === "23505") throw new WorkflowError(message);
        throw error;
      }
    };
    const collection = async (id: string) => {
      const { rowCount } = await client.query("SELECT 1 FROM knowledge_collection WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND removed_at IS NULL FOR UPDATE", [...args, id]);
      if (!rowCount) throw unavailable();
    };
    const setTags = async (reference: string, list: string[]) => {
      await client.query("DELETE FROM knowledge_tag WHERE institution_id=$1 AND reference_id=$2", [scope.institution, reference]);
      for (const tag of list) await client.query("INSERT INTO knowledge_tag (institution_id,reference_id,tag) VALUES ($1,$2,$3)", [scope.institution, reference, tag]);
    };
    let id: string;
    switch (x.operation) {
      case "collection-add":
        id = await unique(() => one("INSERT INTO knowledge_collection (institution_id,student_id,name) VALUES ($1,$2,$3) RETURNING id", [x.name]),
          "You already have a collection with that name.");
        break;
      case "collection-rename":
        id = await unique(() => one("UPDATE knowledge_collection SET name=$4 WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND removed_at IS NULL RETURNING id", [x.collection, x.name]),
          "You already have a collection with that name.");
        break;
      case "collection-remove":
        id = await one("UPDATE knowledge_collection SET removed_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND removed_at IS NULL RETURNING id", [x.collection]);
        await client.query("UPDATE knowledge_reference SET removed_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2 AND collection_id=$3 AND removed_at IS NULL", [...args, id]);
        break;
      case "reference-add": {
        await collection(x.collection);
        if (x.kind === "material") {
          const { rowCount } = await client.query(`SELECT 1 WHERE ${readableMaterial("$3::uuid")}`, [...args, x.target]);
          if (!rowCount) throw new WorkflowError("Choose a material from a course you are on.");
        } else if (!(x.kind === "notice" ? records!.notices : records!.policies).has(x.target)) {
          throw new WorkflowError(x.kind === "notice" ? "Choose a published notice you can read." : "Choose a published policy you can read.");
        }
        const column = { material: "resource_id", notice: "notice_id", policy: "policy_id" }[x.kind];
        id = await unique(() => one(`INSERT INTO knowledge_reference (institution_id,student_id,collection_id,kind,${column},note) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [x.collection, x.kind, x.target, x.note]), "That reference is already in this collection.");
        await setTags(id, x.tags);
        break;
      }
      case "link-add":
        await collection(x.collection);
        id = await unique(() => one(`INSERT INTO knowledge_reference (institution_id,student_id,collection_id,kind,url,title,note) VALUES ($1,$2,$3,'link',$4,$5,$6) RETURNING id`,
          [x.collection, x.url, x.title, x.note]), "That link is already in this collection.");
        await setTags(id, x.tags);
        break;
      case "reference-edit":
        id = await one(`UPDATE knowledge_reference r SET note=$4 FROM knowledge_collection c
          WHERE r.institution_id=$1 AND r.student_id=$2 AND r.id=$3 AND r.removed_at IS NULL
            AND (c.institution_id,c.id)=(r.institution_id,r.collection_id) AND c.removed_at IS NULL RETURNING r.id`, [x.reference, x.note]);
        await setTags(id, x.tags);
        break;
      case "reference-remove":
        id = await one("UPDATE knowledge_reference SET removed_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2 AND id=$3 AND removed_at IS NULL RETURNING id", [x.reference]);
        break;
    }
    await audit(client, scope, id, `knowledge.${x.operation}`);
    return id;
  });
}

export type HubReference = { id: string; kind: "material" | "notice" | "policy" | "link"; title: string; detail: string; href: string | null;
  external: boolean; note: string | null; tags: string[] };
export type HubCollection = { id: string; name: string; references: HubReference[]; hidden: number };

const kindLabel = { material: "Course material", notice: "Notice", policy: "Policy", link: "Outside link" } as const;

/**
 * Student only. Every reference is checked again against its own access rule; one the student can no longer read is left
 * out and counted. Search is a case-insensitive match on title, note and tags; `tag` keeps references with that tag.
 */
export async function knowledgeHub(scope: Scope, filter: { q?: string; tag?: string } = {}) {
  if (scope.role !== "student") return null;
  const args = [scope.institution, scope.account];
  const { rowCount: member } = await db.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='student' AND ended_at IS NULL", args);
  if (!member) return null;
  const [collections, references, records] = await Promise.all([
    db.query<{ id: string; name: string }>(`SELECT id,name FROM knowledge_collection WHERE institution_id=$1 AND student_id=$2 AND removed_at IS NULL
      ORDER BY lower(name),id LIMIT 50`, args),
    db.query<{ id: string; collection_id: string; kind: HubReference["kind"]; resource_id: string | null; notice_id: string | null; policy_id: string | null;
      url: string | null; title: string | null; note: string | null; tags: string[]; material: string | null; course: string | null; offering: string | null; readable: boolean }>(`
      SELECT r.id,r.collection_id,r.kind,r.resource_id,r.notice_id,r.policy_id,r.url,r.title,r.note,
        coalesce((SELECT array_agg(t.tag ORDER BY t.tag) FROM knowledge_tag t WHERE (t.institution_id,t.reference_id)=(r.institution_id,r.id)),'{}') AS tags,
        cr.title AS material,c.name AS course,o.id AS offering,
        (r.resource_id IS NULL OR ${readableMaterial("r.resource_id")}) AS readable
      FROM knowledge_reference r
      LEFT JOIN course_resource cr ON (cr.institution_id,cr.id)=(r.institution_id,r.resource_id)
      LEFT JOIN offering o ON (o.institution_id,o.id)=(cr.institution_id,cr.offering_id)
      LEFT JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE r.institution_id=$1 AND r.student_id=$2 AND r.removed_at IS NULL ORDER BY r.created_at DESC,r.id LIMIT 500`, args),
    readableRecords(scope),
  ]);
  const query = workspace(scope);
  const q = filter.q?.trim().toLowerCase().slice(0, 100) || "";
  const tag = filter.tag?.trim().toLowerCase().slice(0, 30) || "";
  const allTags = new Set<string>();
  const result: HubCollection[] = collections.rows.map(col => ({ ...col, references: [], hidden: 0 }));
  const byId = new Map(result.map(col => [col.id, col]));
  for (const r of references.rows) {
    const col = byId.get(r.collection_id);
    if (!col) continue;
    let ref: HubReference | null = null;
    if (r.kind === "material" && r.readable) ref = { id: r.id, kind: r.kind, title: r.material!, detail: `${kindLabel.material} · ${r.course}`,
      href: `/resources/${r.resource_id}?${query}`, external: false, note: r.note, tags: r.tags };
    else if (r.kind === "notice" && records.notices.has(r.notice_id!)) {
      const n = records.notices.get(r.notice_id!)!;
      ref = { id: r.id, kind: r.kind, title: n.title, detail: `${kindLabel.notice} · ${n.audience}`, href: `/notices?${query}`, external: false, note: r.note, tags: r.tags };
    } else if (r.kind === "policy" && records.policies.has(r.policy_id!)) {
      const p = records.policies.get(r.policy_id!)!;
      ref = { id: r.id, kind: r.kind, title: p.title, detail: `${kindLabel.policy} · version ${p.version}`, href: `/policies?${query}`, external: false, note: r.note, tags: r.tags };
    } else if (r.kind === "link") ref = { id: r.id, kind: r.kind, title: r.title!, detail: `${kindLabel.link} · ${new URL(r.url!).hostname}`,
      href: r.url, external: true, note: r.note, tags: r.tags };
    if (!ref) { col.hidden++; continue; }
    ref.tags.forEach(t => allTags.add(t));
    if (tag && !ref.tags.includes(tag)) continue;
    if (q && ![ref.title, ref.note ?? "", ...ref.tags].some(v => v.toLowerCase().includes(q))) continue;
    col.references.push(ref);
  }
  return { collections: result, tags: [...allTags].sort(), filtered: !!(q || tag) };
}

function workspace(scope: Scope) {
  return new URLSearchParams({ institution: scope.institution, role: scope.role }).toString();
}

/** What a student can add: materials on their courses, published notices and policies they can read. */
export async function hubChoices(scope: Scope) {
  if (scope.role !== "student") return { materials: [], notices: [], policies: [] };
  const [materials, records] = await Promise.all([
    db.query<{ id: string; title: string; course: string }>(`SELECT cr.id,cr.title,c.name AS course FROM course_resource cr
      JOIN offering o ON (o.institution_id,o.id)=(cr.institution_id,cr.offering_id) JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
      WHERE cr.institution_id=$1 AND ${readableMaterial("cr.id")} ORDER BY c.name,lower(cr.title) LIMIT 200`, [scope.institution, scope.account]),
    readableRecords(scope),
  ]);
  return { materials: materials.rows, notices: [...records.notices.values()].slice(0, 40).map(n => ({ id: n.id, title: n.title })),
    policies: [...records.policies.values()].map(p => ({ id: p.id, title: p.title })) };
}
