// covers: PL-001, PL-002
import "../scripts/environment";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { Pool } from "pg";
import { db } from "../lib/db";
import { WorkflowError } from "../lib/assignments";
import { addResource, reviseResource, withdrawResource } from "../lib/course-delivery";
import { askCourseMaterial, changeConceptNote, conceptNotes, explainConcept, forgetTutorQuestion, noModel, paragraphs, rank, saveTutorQuestion,
  savedTutorQuestions, terms, tokens } from "../lib/course-tutor";
import type { ModelPort, ModelRequest } from "../lib/aura/catalog/types";
import { aiModelFor, ModelNotSent } from "../lib/providers/ai";
import type { Scope } from "../lib/scope";
import { demoEmail, fixtures } from "../scripts/fixtures";

const owner = new Pool({ connectionString: process.env.MIGRATION_DATABASE_URL });
const i = fixtures.institution, offering = fixtures.offering;
const id = new Map<string, string>();
const as = (alias: string, role: Scope["role"], institution = i): Scope => ({ institution, account: id.get(alias)!, role });
const tag = `Tutor test ${randomUUID().slice(0, 8)}`;
const temp = { student: `tutor-${randomUUID()}` };
const txt = (body: string) => ({ filename: "notes.txt", mime: "text/plain", bytes: Buffer.from(body) });
const rejects = (run: () => Promise<unknown>, pattern?: RegExp) => assert.rejects(async () => run(),
  (e: unknown) => (e instanceof WorkflowError || (e as Error).name === "ZodError") && (!pattern || pattern.test((e as Error).message)));

const pointers = [
  "Pointers store the address of another variable. Declare one with an asterisk, for example int *p.",
  "A null pointer points to nothing. Dereferencing a null pointer crashes the program, so check a pointer against NULL before you use it.",
  "Arrays decay to a pointer to their first element when passed to a function.",
].join("\n\n");
const recursion = "Recursion means a function calls itself.\n\nEvery recursive function needs a base case that stops the recursion; without a base case the calls never end.";

// A fixture standing in for an approved model: it cites the first supplied passage, or (when told to) an id it was not given.
const calls: ModelRequest[] = [];
const fixtureModel = (mode: "good" | "bad-citation" | "garbage" = "good"): ModelPort => ({ id: "fixture", async generate(request) {
  calls.push(request);
  if (mode === "garbage") return { nonsense: true };
  return { text: "A null pointer holds no address, so check it before dereferencing.", citations: [mode === "good" ? request.materials[0].id : "material:made-up"] };
} });

const resources: string[] = [];
before(async () => {
  for (const alias of ["student", "outsider", "faculty", "replacement", "admin", "hod", "tenant"])
    id.set(alias, (await owner.query<{ id: string }>('SELECT id FROM "user" WHERE email=$1', [demoEmail(alias)])).rows[0].id);
  // A second fictional student on the course, whose roster place ends during a test.
  await owner.query(`INSERT INTO "user" (id,name,email,"emailVerified") VALUES ($1,'Fictional Tutor Student',$2,false)`, [temp.student, `${temp.student}@nexus.example.invalid`]);
  await owner.query("INSERT INTO membership (institution_id,account_id,role) VALUES ($1,$2,'student')", [i, temp.student]);
  await owner.query("INSERT INTO roster (institution_id,offering_id,account_id,role) VALUES ($1,$2,$3,'student')", [i, offering, temp.student]);
  id.set("temp", temp.student);
  const riya = as("faculty", "faculty");
  resources.push(await addResource(riya, { offering, title: `${tag} pointers handout`, note: "Week 3" }, txt(pointers)));
  resources.push(await addResource(riya, { offering, title: `${tag} recursion notes` }, txt(recursion)));
  resources.push(await addResource(riya, { offering, title: `${tag} slides` }, { filename: "slides.pdf", mime: "application/pdf", bytes: Buffer.from("%PDF-1.4 pointer") }));
});
after(async () => {
  await owner.query("DELETE FROM tutor_question WHERE institution_id=$1 AND (question LIKE $2 OR account_id=$3 OR account_id=$4)", [i, `%${tag}%`, id.get("student"), temp.student]);
  await owner.query("DELETE FROM concept_note_source WHERE institution_id=$1 AND note_id IN (SELECT id FROM concept_note WHERE institution_id=$1 AND concept LIKE $2)", [i, `${tag}%`]);
  await owner.query("DELETE FROM concept_note WHERE institution_id=$1 AND concept LIKE $2", [i, `${tag}%`]);
  await owner.query("DELETE FROM course_resource_version WHERE institution_id=$1 AND resource_id=ANY($2::uuid[])", [i, resources]);
  await owner.query("DELETE FROM course_resource WHERE institution_id=$1 AND id=ANY($2::uuid[])", [i, resources]);
  await owner.query("DELETE FROM notification WHERE recipient_id=$1", [temp.student]);
  await owner.query("DELETE FROM audit_event WHERE actor_id=$1", [temp.student]);
  await owner.query("DELETE FROM roster WHERE account_id=$1", [temp.student]);
  await owner.query("DELETE FROM membership WHERE account_id=$1", [temp.student]);
  await owner.query('DELETE FROM "user" WHERE id=$1', [temp.student]);
  await Promise.all([db.end(), owner.end()]);
});

test("retrieval helpers are deterministic: stems, paragraphs and ranking", () => {
  assert.deepEqual(terms("What is the difference between pointers and arrays?"), ["pointer", "array"]);
  assert.deepEqual(terms("what is it?"), []);
  assert.deepEqual(tokens("Base cases, recursion!"), ["base", "case", "recursion"]);
  assert.deepEqual(paragraphs("one\n\n\ntwo  words\r\n\r\nthree"), ["one", "two words", "three"]);
  assert.equal(paragraphs(Array.from({ length: 200 }, (_, n) => `w${n}`).join(" ")).length, 3, "a long paragraph is cut into windows");
  const make = (source: string, passage: number, body: string) => ({ ref: `material:${source}:1:${passage}`, kind: "material" as const, source, version: 1, passage,
    title: "T", course: "C", offering: "o", text: body, words: tokens(body), titleWords: new Set<string>() });
  const ranked = rank(["pointer", "null"], [make("a", 1, "a pointer"), make("a", 2, "a null pointer and a null value"), make("a", 3, "a null pointer"), make("b", 1, "nothing here")]);
  assert.deepEqual(ranked.map(p => p.passage), [2, 3], "best first, at most two passages per material, unmatched passages dropped");
  assert.equal(ranked[0].citation, "T, version 1, paragraph 2 · C");
});

test("a student asks a question and gets cited passages from current course materials only; no model means no written answer", async () => {
  const asha = as("student", "student");
  const answer = await askCourseMaterial(asha, { question: "What happens when you dereference a null pointer?", offering });
  assert.equal(answer.needsModel, noModel);
  assert.equal(answer.written, null);
  assert.ok(answer.passages.length >= 1);
  const [top] = answer.passages;
  assert.equal(top.title, `${tag} pointers handout`);
  assert.equal(top.passage, 2);
  assert.match(top.text, /Dereferencing a null pointer crashes/);
  assert.match(top.citation, new RegExp(`^${tag} pointers handout, version 1, paragraph 2 · `));
  assert.ok(top.matched.includes("null") && top.matched.includes("pointer"));
  assert.ok(answer.searched.materials >= 3 && answer.searched.textMaterials >= 2 && answer.searched.otherMaterials >= 1, "PDF materials are counted but not quoted");
  assert.ok(answer.passages.every(p => !p.title.endsWith("slides")), "nothing is quoted from a PDF");
  // Asking across all current courses (no course chosen) finds the same passage.
  assert.ok((await askCourseMaterial(asha, { question: "null pointer dereference" })).passages.some(p => p.ref === top.ref));

  // A withdrawn material is no longer searched.
  const extra = await addResource(as("faculty", "faculty"), { offering, title: `${tag} withdrawn sheet` }, txt("Quantum flux capacitors store zebra energy."));
  resources.push(extra);
  assert.equal((await askCourseMaterial(asha, { question: "zebra flux", offering })).passages.length, 1);
  await withdrawResource(as("faculty", "faculty"), extra);
  assert.equal((await askCourseMaterial(asha, { question: "zebra flux", offering })).passages.length, 0);

  // The teacher on the course may ask too.
  assert.ok((await askCourseMaterial(as("faculty", "faculty"), { question: "base case recursion", offering })).passages[0].title.endsWith("recursion notes"));
});

test("asking is refused outside the asker's current courses, roles and college, and bad questions are rejected", async () => {
  const neel = as("outsider", "student");
  await rejects(() => askCourseMaterial(neel, { question: "null pointer", offering }), /unavailable|out of date|can do this/);
  assert.ok((await askCourseMaterial(neel, { question: "null pointer" })).passages.every(p => !p.title.startsWith(tag)), "another course's materials never appear");
  // The other college has a course with the same identifier; its student sees only that college's materials.
  assert.ok((await askCourseMaterial(as("tenant", "student", fixtures.otherInstitution), { question: "null pointer", offering })).passages.every(p => !p.title.startsWith(tag)));
  for (const who of [as("admin", "admin"), as("hod", "hod"), as("replacement", "faculty"), as("student", "student", fixtures.otherInstitution)])
    await rejects(() => askCourseMaterial(who, { question: "null pointer", offering }), /unavailable|out of date|can do this/);
  await rejects(() => askCourseMaterial(as("student", "student"), { question: "what is it?", offering }), /specific words/);
  await rejects(() => askCourseMaterial(as("student", "student"), { question: "x", offering }));
  await rejects(() => askCourseMaterial(as("student", "student"), { question: "null pointer", offering: "not-a-course" }));
  await rejects(() => askCourseMaterial(as("student", "student"), { question: "a".repeat(501) }));

  // A student whose roster place ended loses access at once.
  const temp = as("temp", "student");
  assert.ok((await askCourseMaterial(temp, { question: "null pointer", offering })).passages.length);
  await owner.query("UPDATE roster SET ended_at=now() WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3", [i, offering, temp.account]);
  try {
    await rejects(() => askCourseMaterial(temp, { question: "null pointer", offering }), /unavailable|out of date|can do this/);
  } finally {
    await owner.query("UPDATE roster SET ended_at=NULL WHERE institution_id=$1 AND offering_id=$2 AND account_id=$3", [i, offering, temp.account]);
  }
});

test("a written answer is produced only through the model port, citing only supplied passages", async () => {
  const asha = as("student", "student");
  calls.length = 0;
  const good = await askCourseMaterial(asha, { question: "null pointer dereference", offering }, { model: fixtureModel(), write: true });
  assert.equal(good.needsModel, null);
  assert.deepEqual(good.written?.citations, [good.passages[0].ref]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].agent, "course-tutor");
  assert.deepEqual(calls[0].materials.map(m => m.id), good.passages.map(p => p.ref), "the model receives only the cited passages");
  assert.ok(calls[0].materials.every(m => !/@|[0-9a-f]{8}-[0-9a-f]{4}-/.test(m.title)), "no account or record details beyond the citation");
  assert.equal((await askCourseMaterial(asha, { question: "null pointer", offering }, { model: fixtureModel("bad-citation"), write: true })).written, null);
  assert.equal((await askCourseMaterial(asha, { question: "null pointer", offering }, { model: fixtureModel("garbage"), write: true })).written, null);
  calls.length = 0;
  assert.equal((await askCourseMaterial(asha, { question: "null pointer", offering }, { model: fixtureModel() })).written, null, "a plain search never calls the model");
  assert.equal(calls.length, 0);
});

test("a request the AI provider refused inside NEXUS (Gemini guard or request cap) is settled at no cost", async () => {
  const asha = as("student", "student");
  const since = (await owner.query<{ now: Date }>("SELECT clock_timestamp() AS now")).rows[0].now;
  const refusing: ModelPort = { id: "gemini", pricing: { model: "gemini-test-flash-lite", inputMicrosPerToken: 0, outputMicrosPerToken: 0 },
    async generate() { throw new ModelNotSent("This request is about one person's marks, results or health, so it was not sent to the free AI model.", "personal_data"); } };
  try {
    const answer = await askCourseMaterial(asha, { question: "null pointer dereference", offering }, { model: refusing, write: true });
    assert.equal(answer.written, null);
    assert.ok(answer.passages.length, "the cited passages are still shown");
    const { rows } = await owner.query("SELECT feature,state,cost_micros FROM aura_usage_reservation WHERE institution_id=$1 AND actor_id=$2 AND created_at >= $3", [i, asha.account, since]);
    assert.deepEqual(rows, [{ feature: "study_tutor", state: "failed", cost_micros: "0" }]);
  } finally {
    await owner.query("DELETE FROM aura_usage_reservation WHERE institution_id=$1 AND actor_id=$2 AND created_at >= $3", [i, asha.account, since]);
  }
});

test("the deployment's AI switch: off says so, the test model writes from passages, a real model is reserved under the office's limits", async () => {
  const asha = as("student", "student");
  const off = await askCourseMaterial(asha, { question: "null pointer dereference", offering }, { write: true });
  assert.deepEqual([off.written, off.needsModel], [null, noModel], "with nothing switched on, the passages are shown and writing is off");

  process.env.NEXUS_AI_PROVIDER = "fake";
  try {
    const written = await askCourseMaterial(asha, { question: "null pointer dereference", offering }, { write: true });
    assert.equal(written.needsModel, null);
    assert.ok(written.written && written.written.citations.every(ref => written.passages.some(p => p.ref === ref) && written.written!.text.includes(`[${ref}]`)));
  } finally { delete process.env.NEXUS_AI_PROVIDER; }

  // The production Anthropic port, built from environment settings, with a stub transport in place of the network.
  const env = { DATABASE_URL: process.env.DATABASE_URL!, AURA_MODEL_ENABLED: "true", ANTHROPIC_API_KEY: "stub-key-never-sent", AURA_MODEL_INSTITUTIONS: i,
    AURA_MODEL_PRICES: JSON.stringify({ "claude-haiku-5-5": { input: 1, output: 5 } }) } as unknown as NodeJS.ProcessEnv;
  let refs: string[] = [];
  const stub = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    refs = [...String(JSON.parse(String(init?.body)).messages[0].content).matchAll(/material id="([^"]+)"/g)].map(m => m[1]);
    const text = JSON.stringify({ text: `A null pointer holds no valid address [${refs[0]}].`, citations: [refs[0]] });
    return Response.json({ id: "msg_stub", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_reason: "end_turn", stop_sequence: null,
      content: [{ type: "text", text }], usage: { input_tokens: 700, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
      { headers: { "request-id": "req_stub_tutor" } });
  }) as typeof fetch;
  const model = aiModelFor(i, { env, fetch: stub });
  assert.ok(model?.pricing);
  const priced = await askCourseMaterial(asha, { question: "null pointer dereference", offering }, { model, write: true });
  assert.deepEqual(priced.written, { text: `A null pointer holds no valid address [${refs[0]}].`, citations: [refs[0]] });
  const { rows: [spent] } = await owner.query("SELECT feature,state,input_tokens,output_tokens,cost_micros,provider_request_id FROM aura_usage_reservation WHERE institution_id=$1 AND provider_request_id='req_stub_tutor'", [i]);
  assert.deepEqual(spent, { feature: "study_tutor", state: "settled", input_tokens: 700, output_tokens: 40, cost_micros: "900", provider_request_id: "req_stub_tutor" });
  await owner.query("DELETE FROM aura_usage_reservation WHERE institution_id=$1 AND provider_request_id='req_stub_tutor'", [i]);
});

test("teachers write concept explanations linked to course materials; students see published ones with their sources", async () => {
  const riya = as("faculty", "faculty"), asha = as("student", "student");
  const input = { operation: "create", offering, concept: `${tag} null pointer`, explanation: "A null pointer is a pointer that holds no valid address. Always test it first.", sources: [resources[0]] };
  for (const who of [asha, as("replacement", "faculty"), as("admin", "admin"), as("faculty", "faculty", fixtures.otherInstitution)])
    await rejects(() => changeConceptNote(who, input), /unavailable|out of date|can do this/);
  await rejects(() => changeConceptNote(riya, { ...input, explanation: "" }));
  await rejects(() => changeConceptNote(riya, { ...input, sources: [resources[3]] }), /current materials/);  // withdrawn material
  const otherCourse = (await owner.query<{ id: string }>("SELECT id FROM course_resource WHERE institution_id=$1 AND offering_id<>$2 LIMIT 1", [i, offering])).rows[0]?.id;
  if (otherCourse) await rejects(() => changeConceptNote(riya, { ...input, sources: [otherCourse] }), /current materials/);
  const note = await changeConceptNote(riya, input);

  assert.equal((await conceptNotes(asha, offering)).filter(n => n.id === note).length, 0, "a draft is hidden from students");
  assert.equal((await conceptNotes(riya, offering)).find(n => n.id === note)?.sources[0].title, `${tag} pointers handout`);
  await rejects(() => changeConceptNote(riya, { operation: "withdraw", note }), /Only a published/);
  await changeConceptNote(riya, { operation: "publish", note });
  await rejects(() => changeConceptNote(riya, { operation: "publish", note }), /already published/);

  const seen = (await conceptNotes(asha, offering)).find(n => n.id === note)!;
  assert.deepEqual([seen.revision, seen.author, seen.sources.map(s => [s.title, s.version])], [1, "Riya Rao", [[`${tag} pointers handout`, 1]]]);
  assert.deepEqual(await conceptNotes(as("outsider", "student"), offering), []);
  assert.deepEqual(await conceptNotes(as("tenant", "student", fixtures.otherInstitution), offering), []);

  const explained = await explainConcept(asha, { offering, concept: "null pointer" });
  assert.equal(explained.notes[0].id, note);
  assert.ok(explained.passages.length && explained.passages.every(p => p.kind === "material"));
  assert.equal(explained.passages[0].passage, 2);
  assert.equal(explained.needsModel, noModel);
  await rejects(() => explainConcept(as("outsider", "student"), { offering, concept: "null pointer" }), /unavailable|out of date|can do this/);
  calls.length = 0;
  const written = await explainConcept(asha, { offering, concept: "null pointer" }, { model: fixtureModel(), write: true });
  assert.equal(written.written?.citations[0], `note:${note}:1`, "the teacher's explanation is supplied first");

  // Revising bumps the revision; withdrawing hides it from students and from explanations.
  await changeConceptNote(riya, { operation: "edit", note, concept: `${tag} null pointer`, explanation: "Revised: a null pointer holds no address.", sources: [] });
  assert.deepEqual((await conceptNotes(asha, offering)).filter(n => n.id === note).map(n => [n.revision, n.sources.length]), [[2, 0]]);
  await changeConceptNote(riya, { operation: "withdraw", note });
  assert.equal((await conceptNotes(asha, offering)).filter(n => n.id === note).length, 0);
  assert.equal((await explainConcept(asha, { offering, concept: "null pointer" })).notes.filter(n => n.id === note).length, 0);
  await rejects(() => changeConceptNote(riya, { operation: "edit", note, concept: "x", explanation: "y", sources: [] }), /withdrawn/);

  const { rows } = await owner.query<{ action: string; revision: number }>("SELECT action,revision FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, note]);
  assert.deepEqual(rows.map(r => [r.action, r.revision]), [["concept_note.create", 1], ["concept_note.publish", 1], ["concept_note.edit", 2], ["concept_note.withdraw", 2]]);
});

test("a student keeps a question privately; its references are re-checked against current access when reopened", async () => {
  const asha = as("student", "student"), riya = as("faculty", "faculty");
  const question = `${tag}: why does a null pointer crash?`;
  const kept = await saveTutorQuestion(asha, { kind: "question", question, offering }, { model: fixtureModel() });
  let [mine] = (await savedTutorQuestions(asha)).filter(q => q.id === kept);
  assert.equal(mine.question, question);
  assert.ok(mine.citations.length && mine.citations.every(c => c.state === "current"));
  assert.match(mine.citations[0].citation!, /pointers handout, version 1, paragraph 2/);
  assert.equal(mine.written, "A null pointer holds no address, so check it before dereferencing.");

  // Nobody else sees or removes it.
  for (const who of [as("outsider", "student"), riya, as("tenant", "student", fixtures.otherInstitution)])
    assert.equal((await savedTutorQuestions(who)).filter(q => q.id === kept).length, 0);
  await rejects(() => forgetTutorQuestion(as("outsider", "student"), kept), /unavailable|out of date|can do this/);
  await rejects(() => saveTutorQuestion(asha, { kind: "question", question: `${tag} zebra quantum`, offering }), /nothing to keep/);
  await rejects(() => saveTutorQuestion(asha, { kind: "concept", question: "null pointer" }), /Choose a course/);

  // A new version of the cited material: the old reference is marked changed and the written answer is hidden.
  await reviseResource(riya, { resource: resources[0], note: "Clarified" }, txt(pointers.replace("crashes the program", "stops the program")));
  [mine] = (await savedTutorQuestions(asha)).filter(q => q.id === kept);
  assert.equal(mine.citations.find(c => c.ref.startsWith(`material:${resources[0]}`))?.state, "changed");
  assert.equal(mine.written, null);
  assert.match(mine.writtenNote!, /no longer available|changed/);
  // Withdrawn: the reference is no longer available at all.
  await withdrawResource(riya, resources[0]);
  [mine] = (await savedTutorQuestions(asha)).filter(q => q.id === kept);
  assert.equal(mine.citations.find(c => c.ref.startsWith(`material:${resources[0]}`))?.state, "unavailable");
  assert.equal(mine.citations.find(c => c.ref.startsWith(`material:${resources[0]}`))?.text, null, "withdrawn text is never shown again");

  await forgetTutorQuestion(asha, kept);
  await rejects(() => forgetTutorQuestion(asha, kept), /unavailable|out of date|can do this/);
  assert.equal((await savedTutorQuestions(asha)).filter(q => q.id === kept).length, 0);
  const { rows } = await owner.query<{ action: string }>("SELECT action FROM audit_event WHERE institution_id=$1 AND entity_id=$2 ORDER BY id", [i, kept]);
  assert.deepEqual(rows.map(r => r.action), ["tutor.question_kept", "tutor.question_forgotten"]);
});
