import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, offerings, WorkflowError } from "./assignments";
import { courseResources, resourceFile } from "./course-delivery";
import { db, transaction } from "./db";
import { catalogModel } from "./aura/catalog/runtime";
import type { ModelPort } from "./aura/catalog/types";
import type { Scope } from "./scope";
import { randomUUID } from "node:crypto";
import { reserveFeatureSpend, settleFeatureSpend } from "./aura/spend";
import { ModelNotSent } from "./providers/ai";
import { onlyFor, stale } from "./workflow-error";

// PL-001 / PL-002: course tutor. A student or teacher asks a question against the course materials they can open now
// (latest version of each material that is not withdrawn, through the course-delivery readers) and the concept
// explanations teachers have published for those courses. Passages are found by keyword retrieval and every one is
// cited (material, version, paragraph). Written answers go only through the AURA catalog model port, which is closed
// until a model is approved; without it the page says so and shows the cited passages. Nothing is sent anywhere else.

const unavailable = stale;
const text = (max: number) => z.string().trim().min(1).max(max);
export type TutorDeps = { model?: ModelPort | null };
export const tutorLimits = { passages: 5, perSource: 2, savesPerHour: 20, maxWords: 300, materialBytes: 200_000 } as const;
export const noModel = "Written answers need an approved AI model, and none is approved here. The passages below are quoted from your course materials, with where each one came from.";

// ---- Retrieval ----

const STOP = new Set(["the", "and", "for", "with", "from", "into", "about", "that", "this", "these", "those", "your", "you", "are", "was", "were",
  "what", "how", "why", "when", "where", "who", "which", "does", "did", "can", "could", "should", "would", "will", "have", "has", "had", "not",
  "but", "all", "any", "its", "our", "their", "there", "then", "than", "also", "use", "used", "using", "explain", "please", "help", "tell", "mean",
  "means", "meaning", "difference", "between", "show", "give", "need", "know", "understand", "is", "it", "of", "to", "in", "on", "a", "an", "be"]);
const suffix = (word: string) => word.length > 4 && word.endsWith("ies") ? `${word.slice(0, -3)}y`
  : word.length > 5 && word.endsWith("ing") ? word.slice(0, -3)
  : word.length > 4 && word.endsWith("ed") ? word.slice(0, -2)
  : word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word;
/** A light stem so "dereferencing", "dereferenced" and "dereference" meet: suffix removed, then a final "e" on longer words. */
const stem = (word: string) => { const base = suffix(word); return base.length > 4 && base.endsWith("e") ? base.slice(0, -1) : base; };
/** Lower-case word stems, accents and punctuation removed. */
const words = (value: string) => value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9+#]+/).filter(Boolean);
export function tokens(value: string) {
  return words(value).map(stem);
}
/** The searchable terms of a question: distinct stems of words of three letters or more, common words removed. */
export function terms(question: string) {
  return [...new Set(words(question).filter(word => word.length >= 3 && !STOP.has(word)).map(stem))].slice(0, 12);
}

/** Paragraphs of a text material; a long paragraph is cut into windows of about eighty words. */
export function paragraphs(body: string) {
  const out: string[] = [];
  for (const block of body.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    const words = block.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    if (!words.length) continue;
    if (words.length <= 120) out.push(words.join(" "));
    else for (let i = 0; i < words.length; i += 80) out.push(words.slice(i, i + 80).join(" "));
    if (out.length >= 400) break;
  }
  return out;
}

export type Passage = { ref: string; kind: "material" | "note"; source: string; version: number; passage: number; title: string;
  course: string; offering: string; text: string; matched: string[]; citation: string; score: number };
type Candidate = Omit<Passage, "matched" | "score" | "citation"> & { words: string[]; titleWords: Set<string> };

function cite(c: Pick<Passage, "kind" | "title" | "version" | "passage" | "course">) {
  return c.kind === "material" ? `${c.title}, version ${c.version}, paragraph ${c.passage} · ${c.course}`
    : `Teacher's explanation “${c.title}”, revision ${c.version} · ${c.course}`;
}

/** Deterministic ranking: weighted term matches, share of question terms covered, then course, title and paragraph order. */
export function rank(query: string[], candidates: Candidate[], limit: number = tutorLimits.passages) {
  const df = new Map(query.map(term => [term, candidates.filter(c => c.words.includes(term)).length]));
  const scored = candidates.map(c => {
    const matched = query.filter(term => c.words.includes(term));
    const weight = (term: string) => Math.log(1 + candidates.length / Math.max(1, df.get(term)!));
    const score = matched.reduce((sum, term) => sum + weight(term) * (1 + Math.log(c.words.filter(w => w === term).length)), 0)
      * (matched.length / query.length) + query.filter(term => c.titleWords.has(term)).reduce((sum, term) => sum + 0.25 * weight(term), 0);
    return { c, matched, score };
  }).filter(row => row.matched.length).sort((a, b) => b.score - a.score || a.c.course.localeCompare(b.c.course)
    || a.c.title.localeCompare(b.c.title) || a.c.passage - b.c.passage);
  const perSource = new Map<string, number>(), chosen: Passage[] = [];
  for (const { c, matched, score } of scored) {
    if ((perSource.get(c.source) ?? 0) >= tutorLimits.perSource) continue;
    perSource.set(c.source, (perSource.get(c.source) ?? 0) + 1);
    chosen.push({ ref: c.ref, kind: c.kind, source: c.source, version: c.version, passage: c.passage, title: c.title, course: c.course,
      offering: c.offering, text: c.text, matched, citation: cite(c), score: Math.round(score * 1000) / 1000 });
    if (chosen.length >= limit) break;
  }
  return chosen;
}

type Course = { id: string; label: string; course: string };
async function myCourses(scope: Scope, offering?: string): Promise<Course[]> {
  if (scope.role !== "student" && scope.role !== "faculty") return [];
  const rows = await offerings(scope, offering);
  return rows.map(row => ({ id: row.id, label: row.label, course: row.course }));
}

/** Published, not withdrawn concept explanations of the given courses, readable through the caller's active roster. */
async function publishedNotes(scope: Scope, offeringIds: string[]) {
  if (!offeringIds.length) return [];
  return (await db.query<{ id: string; offering_id: string; concept: string; explanation: string; revision: number }>(`SELECT n.id,n.offering_id,n.concept,n.explanation,n.revision
    FROM concept_note n WHERE n.institution_id=$1 AND n.offering_id=ANY($4::uuid[]) AND n.published_at IS NOT NULL AND n.withdrawn_at IS NULL
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role) WHERE r.institution_id=n.institution_id
        AND r.offering_id=n.offering_id AND r.account_id=$2 AND r.role=$3 AND $3 IN ('student','faculty') AND r.ended_at IS NULL AND m.ended_at IS NULL)
    ORDER BY n.concept,n.id`, [scope.institution, scope.account, scope.role, offeringIds])).rows;
}

type Corpus = { candidates: Candidate[]; materials: number; textMaterials: number; otherMaterials: number; notes: number };
/** Every passage the caller may read now in these courses: text materials (latest version) and published explanations. */
async function corpus(scope: Scope, courses: Course[], includeNotes = true): Promise<Corpus> {
  const out: Corpus = { candidates: [], materials: 0, textMaterials: 0, otherMaterials: 0, notes: 0 };
  for (const course of courses) {
    for (const material of await courseResources(scope, course.id)) {
      out.materials += 1;
      const file = await resourceFile(scope, material.id);
      if (!file || !/^text\//.test(file.mime)) { out.otherMaterials += 1; continue; }
      out.textMaterials += 1;
      const titleWords = new Set(tokens(`${material.title} ${material.note ?? ""}`));
      paragraphs(file.bytes.subarray(0, tutorLimits.materialBytes).toString("utf8")).forEach((body, index) => out.candidates.push({
        ref: `material:${material.id}:${material.version}:${index + 1}`, kind: "material", source: material.id, version: material.version,
        passage: index + 1, title: material.title, course: course.course, offering: course.id, text: body, words: tokens(body), titleWords }));
    }
  }
  if (includeNotes) for (const note of await publishedNotes(scope, courses.map(c => c.id))) {
    const course = courses.find(c => c.id === note.offering_id)!;
    out.notes += 1;
    out.candidates.push({ ref: `note:${note.id}:${note.revision}`, kind: "note", source: note.id, version: note.revision, passage: 1, title: note.concept,
      course: course.course, offering: course.id, text: note.explanation, words: tokens(`${note.concept} ${note.explanation}`), titleWords: new Set(tokens(note.concept)) });
  }
  return out;
}

const generatedSchema = z.object({ text: z.string().trim().min(1).max(4000), citations: z.array(z.string().max(160)).min(1).max(10) }).strict();
export type Written = z.infer<typeof generatedSchema>;
/** One model call through the approved port, given only the cited passages. Anything unparseable, over length or citing
 * something that was not supplied is discarded. Returns null when no model is approved. */
async function write(scope: Scope, model: ModelPort | null, instruction: string, passages: Passage[]): Promise<Written | null> {
  if (!model || !passages.length) return null;
  const materials = passages.map(p => ({ id: p.ref, title: p.citation.slice(0, 200), text: p.text.slice(0, 4000) }));
  // A priced (real) model has its worst case reserved under the office's AI limits first, and settled from the reported usage.
  let reservation: string | null = null;
  if (model.pricing) {
    const characters = instruction.length + materials.reduce((sum, m) => sum + m.title.length + m.text.length, 0);
    const reserveMicros = Math.max(1, Math.ceil((characters + 2048) * model.pricing.inputMicrosPerToken + (tutorLimits.maxWords * 3 + 200) * model.pricing.outputMicrosPerToken));
    const reserved = await reserveFeatureSpend(scope, { feature: "study_tutor", operation: `course-tutor:${randomUUID()}`, model: model.pricing.model, reserveMicros });
    if ("denied" in reserved) return null;
    reservation = reserved.id;
  }
  let answer: unknown;
  try {
    answer = await model.generate({ agent: "course-tutor", instruction, maxWords: tutorLimits.maxWords, materials });
  } catch (error) {
    // Refused inside NEXUS (personal data guard or request cap): nothing was sent, so nothing was spent.
    if (reservation) await settleFeatureSpend(scope, reservation, error instanceof ModelNotSent ? { state: "failed", costMicros: 0 } : { state: "indeterminate" });
    return null;
  }
  if (reservation && model.pricing) {
    const { usage, requestId, ...passage } = (answer && typeof answer === "object" ? answer : {}) as Record<string, unknown>;
    const tokens = z.object({ input: z.number().int().min(0), output: z.number().int().min(0) }).safeParse(usage);
    const id = z.string().regex(/^[A-Za-z0-9_.:-]{3,120}$/).safeParse(requestId);
    await settleFeatureSpend(scope, reservation, tokens.success
      ? { state: "settled", inputTokens: tokens.data.input, outputTokens: tokens.data.output, providerRequestId: id.success ? id.data : undefined,
        costMicros: Math.ceil(tokens.data.input * model.pricing.inputMicrosPerToken + tokens.data.output * model.pricing.outputMicrosPerToken) }
      : { state: "settled", providerRequestId: id.success ? id.data : undefined });
    answer = passage;
  }
  const parsed = generatedSchema.safeParse(answer);
  if (!parsed.success) return null;
  const refs = new Set(passages.map(p => p.ref));
  if (parsed.data.citations.some(ref => !refs.has(ref)) || parsed.data.text.split(/\s+/).length > tutorLimits.maxWords + 20) return null;
  return { text: parsed.data.text, citations: [...new Set(parsed.data.citations)] };
}
const modelFor = (deps: TutorDeps, scope: Scope) => deps.model === undefined ? catalogModel(scope.institution) : deps.model;

// ---- PL-001 ask ----

const askInput = z.object({ question: z.string().trim().min(2).max(500), offering: z.uuid().optional() }).strict();
export type TutorAnswer = { question: string; courses: Course[]; passages: Passage[]; searched: Omit<Corpus, "candidates">;
  written: Written | null; needsModel: string | null };

const clean = (raw: unknown) => raw && typeof raw === "object"
  ? Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([, v]) => v !== "" && v !== undefined && v !== null)) : raw;

/** Retrieval over the caller's current courses (or one of them). Read-only; a written answer only when `write` is set and a model is approved. */
export async function askCourseMaterial(scope: Scope, raw: unknown, deps: TutorDeps & { write?: boolean } = {}): Promise<TutorAnswer> {
  const input = askInput.parse(clean(raw));
  const query = terms(input.question);
  if (!query.length) throw new WorkflowError("Use a few specific words, such as the name of the concept.");
  const courses = await myCourses(scope, input.offering);
  if (!courses.length) throw unavailable();
  const { candidates, ...searched } = await corpus(scope, courses);
  const passages = rank(query, candidates);
  const model = modelFor(deps, scope);
  const written = deps.write ? await write(scope, model, `Answer this student's question in plain words using only the supplied course passages, and cite the passage ids you used: ${input.question}`, passages) : null;
  return { question: input.question, courses, passages, searched, written, needsModel: model ? null : noModel };
}

// ---- PL-002 concept explanations ----

const ids = z.array(z.uuid()).max(5).default([]);
const noteInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), offering: z.uuid(), concept: text(120), explanation: text(4000), sources: ids }),
  z.object({ operation: z.literal("edit"), note: z.uuid(), concept: text(120), explanation: text(4000), sources: ids }),
  z.object({ operation: z.literal("publish"), note: z.uuid() }),
  z.object({ operation: z.literal("withdraw"), note: z.uuid() }),
]);

async function teaches(client: PoolClient, scope: Scope, offering: string) {
  if (scope.role !== "faculty") throw onlyFor("faculty");
  const { rowCount } = await client.query(`SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role)
    WHERE r.institution_id=$1 AND r.offering_id=$2 AND r.account_id=$3 AND r.role='faculty' AND r.ended_at IS NULL AND m.ended_at IS NULL
    FOR SHARE OF r,m`, [scope.institution, offering, scope.account]);
  if (!rowCount) throw unavailable();
}
async function setSources(client: PoolClient, scope: Scope, note: string, offering: string, sources: string[]) {
  const unique = [...new Set(sources)];
  const { rowCount } = await client.query(`SELECT 1 FROM course_resource WHERE institution_id=$1 AND offering_id=$2 AND id=ANY($3::uuid[]) AND withdrawn_at IS NULL FOR SHARE`,
    [scope.institution, offering, unique]);
  if (rowCount !== unique.length) throw new WorkflowError("Link only current materials of this course.");
  await client.query("DELETE FROM concept_note_source WHERE institution_id=$1 AND note_id=$2", [scope.institution, note]);
  if (unique.length) await client.query(`INSERT INTO concept_note_source (institution_id,note_id,resource_id) SELECT $1,$2,unnest($3::uuid[])`,
    [scope.institution, note, unique]);
}

/** Teachers on the course write, revise, publish and withdraw concept explanations linked to the course's own materials. */
export function changeConceptNote(scope: Scope, raw: unknown) {
  const x = noteInput.parse(raw);
  return transaction(async client => {
    let id: string, revision = 1;
    if (x.operation === "create") {
      await teaches(client, scope, x.offering);
      id = (await client.query<{ id: string }>(`INSERT INTO concept_note (institution_id,offering_id,author_id,concept,explanation) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [scope.institution, x.offering, scope.account, x.concept, x.explanation])).rows[0].id;
      await setSources(client, scope, id, x.offering, x.sources);
    } else {
      const { rows: [note] } = await client.query<{ offering_id: string; revision: number; published_at: Date | null; withdrawn_at: Date | null }>(
        "SELECT offering_id,revision,published_at,withdrawn_at FROM concept_note WHERE institution_id=$1 AND id=$2 FOR UPDATE", [scope.institution, x.note]);
      if (!note) throw unavailable();
      await teaches(client, scope, note.offering_id);
      id = x.note; revision = note.revision;
      if (note.withdrawn_at) throw new WorkflowError("This explanation was withdrawn.");
      if (x.operation === "edit") {
        revision = note.revision + 1;
        await client.query(`UPDATE concept_note SET concept=$3,explanation=$4,revision=$5,updated_at=clock_timestamp() WHERE institution_id=$1 AND id=$2`,
          [scope.institution, id, x.concept, x.explanation, revision]);
        await setSources(client, scope, id, note.offering_id, x.sources);
      } else if (x.operation === "publish") {
        if (note.published_at) throw new WorkflowError("This explanation is already published.");
        await client.query("UPDATE concept_note SET published_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [scope.institution, id]);
      } else {
        if (!note.published_at) throw new WorkflowError("Only a published explanation can be withdrawn.");
        await client.query("UPDATE concept_note SET withdrawn_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", [scope.institution, id]);
      }
    }
    await audit(client, scope, id, `concept_note.${x.operation}`, revision);
    return id;
  });
}

export type ConceptNote = { id: string; concept: string; explanation: string; revision: number; author: string; updated_at: Date;
  published_at: Date | null; withdrawn_at: Date | null; sources: { id: string; title: string; version: number }[] };

/** Concept explanations of one course: everything for its teachers, published and current ones for its students. Linked
 * materials are listed only while they are current. */
export async function conceptNotes(scope: Scope, offering: string): Promise<ConceptNote[]> {
  if (scope.role !== "faculty" && scope.role !== "student") return [];
  return (await db.query<ConceptNote>(`SELECT n.id,n.concept,n.explanation,n.revision,u.name AS author,n.updated_at,n.published_at,n.withdrawn_at,
      coalesce((SELECT jsonb_agg(jsonb_build_object('id',cr.id,'title',cr.title,'version',
          (SELECT max(v.version) FROM course_resource_version v WHERE (v.institution_id,v.resource_id)=(cr.institution_id,cr.id))) ORDER BY cr.title)
        FROM concept_note_source s JOIN course_resource cr ON (cr.institution_id,cr.id)=(s.institution_id,s.resource_id)
        WHERE (s.institution_id,s.note_id)=(n.institution_id,n.id) AND cr.withdrawn_at IS NULL),'[]'::jsonb) AS sources
    FROM concept_note n JOIN "user" u ON u.id=n.author_id
    WHERE n.institution_id=$1 AND n.offering_id=$4
      AND EXISTS (SELECT 1 FROM roster r JOIN membership m USING (institution_id,account_id,role) WHERE r.institution_id=n.institution_id
        AND r.offering_id=n.offering_id AND r.account_id=$2 AND r.role=$3 AND r.ended_at IS NULL AND m.ended_at IS NULL)
      AND ($3='faculty' OR (n.published_at IS NOT NULL AND n.withdrawn_at IS NULL))
    ORDER BY (n.withdrawn_at IS NOT NULL),n.concept,n.id`, [scope.institution, scope.account, scope.role, offering])).rows;
}

const explainInput = z.object({ offering: z.uuid(), concept: z.string().trim().min(2).max(120) }).strict();
export type Explanation = { concept: string; course: Course; notes: ConceptNote[]; passages: Passage[]; written: Written | null; needsModel: string | null };

/** The teacher's published explanation of a concept, if any, with its linked materials, plus cited passages from the course materials. */
export async function explainConcept(scope: Scope, raw: unknown, deps: TutorDeps & { write?: boolean } = {}): Promise<Explanation> {
  const input = explainInput.parse(raw);
  const query = terms(input.concept);
  if (!query.length) throw new WorkflowError("Use a few specific words, such as the name of the concept.");
  const [course] = await myCourses(scope, input.offering);
  if (!course) throw unavailable();
  const all = (await conceptNotes(scope, course.id)).filter(n => n.published_at && !n.withdrawn_at);
  const noteRank = rank(query, all.map(n => ({ ref: `note:${n.id}:${n.revision}`, kind: "note" as const, source: n.id, version: n.revision, passage: 1,
    title: n.concept, course: course.course, offering: course.id, text: n.explanation, words: [...tokens(n.concept), ...tokens(n.concept), ...tokens(n.explanation)],
    titleWords: new Set(tokens(n.concept)) })), 2);
  const notes = noteRank.map(p => all.find(n => n.id === p.source)!);
  const { candidates } = await corpus(scope, [course], false);
  const passages = rank(query, candidates, 4);
  const model = modelFor(deps, scope);
  const written = deps.write ? await write(scope, model, `Explain the concept "${input.concept}" to a student in plain words using only the supplied teacher explanation and course passages, and cite the ids you used.`,
    [...noteRank, ...passages]) : null;
  return { concept: input.concept, course, notes, passages, written, needsModel: model ? null : noModel };
}

// ---- Private saved questions ----

const saveInput = z.object({ kind: z.enum(["question", "concept"]), question: z.string().trim().min(2).max(500), offering: z.uuid().optional() }).strict();

/** Keeps a question privately with references to the passages that answered it (and the written answer when a model wrote one). */
export async function saveTutorQuestion(scope: Scope, raw: unknown, deps: TutorDeps = {}) {
  const input = saveInput.parse(clean(raw));
  if (input.kind === "concept" && !input.offering) throw new WorkflowError("Choose a course.");
  const result = input.kind === "question" ? await askCourseMaterial(scope, { question: input.question, offering: input.offering }, { ...deps, write: true })
    : await explainConcept(scope, { offering: input.offering, concept: input.question }, { ...deps, write: true });
  const refs = [...("notes" in result ? result.notes.map(n => `note:${n.id}:${n.revision}`) : []), ...result.passages.map(p => p.ref)].slice(0, 10);
  if (!refs.length) throw new WorkflowError("Nothing in your course materials answers this yet, so there is nothing to keep.");
  return transaction(async client => {
    const { rowCount } = await client.query(`SELECT 1 FROM membership WHERE (institution_id,account_id,role)=($1,$2,$3) AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account, scope.role]);
    if (!rowCount) throw unavailable();
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`course-tutor:${scope.institution}:${scope.account}`]);
    const { rows: [count] } = await client.query<{ n: number }>(`SELECT count(*)::int AS n FROM tutor_question WHERE institution_id=$1 AND account_id=$2
      AND created_at > clock_timestamp()-interval '1 hour'`, [scope.institution, scope.account]);
    if (count.n >= tutorLimits.savesPerHour) throw new WorkflowError("You have kept many questions this hour. Try again later.");
    const offering = input.offering ?? null;
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO tutor_question
      (institution_id,account_id,role,offering_id,kind,question,citations,written,written_citations) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [scope.institution, scope.account, scope.role, offering, input.kind, input.question, JSON.stringify(refs),
      result.written?.text ?? null, result.written ? JSON.stringify(result.written.citations) : null]);
    await audit(client, scope, row.id, "tutor.question_kept");
    return row.id;
  });
}

export type SavedCitation = { ref: string; citation: string | null; text: string | null; state: "current" | "changed" | "unavailable" };
export type SavedQuestion = { id: string; kind: "question" | "concept"; question: string; created_at: Date; course: string | null;
  citations: SavedCitation[]; written: string | null; writtenNote: string | null };

/** The caller's own kept questions. Every reference is resolved again against what the caller can open now. */
export async function savedTutorQuestions(scope: Scope, limit = 10): Promise<SavedQuestion[]> {
  if (scope.role !== "student" && scope.role !== "faculty") return [];
  const { rows } = await db.query<{ id: string; kind: "question" | "concept"; question: string; created_at: Date; course: string | null; citations: string[];
    written: string | null; written_citations: string[] | null }>(`SELECT q.id,q.kind,q.question,q.created_at,c.name AS course,q.citations,q.written,q.written_citations
    FROM tutor_question q LEFT JOIN offering o ON (o.institution_id,o.id)=(q.institution_id,q.offering_id) LEFT JOIN course c ON (c.institution_id,c.id)=(o.institution_id,o.course_id)
    WHERE q.institution_id=$1 AND q.account_id=$2 AND q.role=$3
      AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id,m.role)=($1,$2,$3) AND m.ended_at IS NULL)
    ORDER BY q.created_at DESC,q.id LIMIT $4`, [scope.institution, scope.account, scope.role, Math.min(Math.max(limit, 1), 50)]);
  if (!rows.length) return [];
  const courses = await myCourses(scope);
  const { candidates } = await corpus(scope, courses);
  const byRef = new Map(candidates.map(c => [c.ref, c]));
  const bySource = new Map(candidates.map(c => [c.source, c]));
  const resolve = (ref: string): SavedCitation => {
    const found = byRef.get(ref);
    if (found) return { ref, citation: cite(found), text: found.text, state: "current" };
    const source = ref.split(":")[1];
    return bySource.has(source) ? { ref, citation: null, text: null, state: "changed" } : { ref, citation: null, text: null, state: "unavailable" };
  };
  return rows.map(row => {
    const citations = row.citations.map(resolve);
    const writtenRefs = (row.written_citations ?? []).map(resolve);
    const intact = writtenRefs.every(c => c.state === "current");
    return { id: row.id, kind: row.kind, question: row.question, created_at: row.created_at, course: row.course, citations,
      written: row.written && intact ? row.written : null,
      writtenNote: row.written && !intact ? "The written answer is hidden because a source it used has changed or is no longer available to you." : null };
  });
}

export function forgetTutorQuestion(scope: Scope, raw: unknown) {
  const id = z.uuid().parse(raw);
  return transaction(async client => {
    const { rowCount } = await client.query("DELETE FROM tutor_question WHERE institution_id=$1 AND id=$2 AND account_id=$3 AND role=$4",
      [scope.institution, id, scope.account, scope.role]);
    if (!rowCount) throw unavailable();
    await audit(client, scope, id, "tutor.question_forgotten");
  });
}

/** Courses the caller can ask about (their current roster). */
export const tutorCourses = (scope: Scope) => myCourses(scope);
/** Current materials of a course the teacher may link to an explanation. */
export async function linkableMaterials(scope: Scope, offering: string) {
  if (scope.role !== "faculty") return [];
  return (await courseResources(scope, offering)).map(m => ({ id: m.id, title: m.title, version: m.version }));
}
