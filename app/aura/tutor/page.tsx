import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { ActionForm } from "../../forms";
import { tutorAction } from "../../actions/course-tutor";
import { GuidedBuilder } from "./guided-builder";
import { ReadingNav, SourceChips } from "../../experience/learn-tutor";
import reading from "../../experience/learn-tutor.module.css";
import { WorkflowError } from "../../../lib/assignments";
import { askCourseMaterial, conceptNotes, explainConcept, linkableMaterials, savedTutorQuestions, tutorCourses, type Passage, type TutorAnswer,
  type Explanation } from "../../../lib/course-tutor";
import { guidedSets } from "../../../lib/guided-questions";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { localeDateFormat } from "../../../lib/locale-format";

const date = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });
const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
const savedState = { current: null, changed: "This material has a newer version since you kept this question. Ask again for its current text.",
  unavailable: "No longer available to you." } as const;

async function attempt<T>(run: () => Promise<T>): Promise<{ value: T | null; error: string | null }> {
  try { return { value: await run(), error: null }; } catch (error) {
    if (error instanceof WorkflowError) return { value: null, error: error.message };
    if (error instanceof z.ZodError) return { value: null, error: "Write a question of two to five hundred characters." };
    throw error;
  }
}

function Passages({ passages, query }: { passages: Passage[]; query: string }) {
  return <ol className={`items ${reading.reading}`}>{passages.map(p => <li key={p.ref} className={`stack ${reading.passage}`}>
    <blockquote className="prose-text">{p.text}</blockquote>
    <p className="meta">Source: <Link href={`/courses/${p.offering}?${query}`}>{p.citation}</Link> · Matched: {p.matched.join(", ")}</p>
  </li>)}</ol>;
}

function ModelNote({ text }: { text: string | null }) {
  return text ? <p><span className="tag tag-attention">No AI model approved</span> <span className="meta">{text}</span></p> : null;
}

export const metadata = { title: "Course tutor" };

// PL-001..003: ask about course materials, read teachers' concept explanations, and work through guided questions.
export default async function CourseTutor({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "student" && current.role !== "faculty") notFound();
  const query = workspaceQuery(current);
  const teacher = current.role === "faculty";
  const courses = await tutorCourses(current);
  const selected = courses.find(c => c.id === params.course) ?? courses[0] ?? null;
  const question = (params.q ?? "").trim().slice(0, 500);
  const askIn = courses.some(c => c.id === params.in) ? params.in : undefined;
  const concept = (params.concept ?? "").trim().slice(0, 120);
  const [asked, explained, notes, sets, materials, kept] = await Promise.all([
    question ? attempt<TutorAnswer>(() => askCourseMaterial(current, { question, offering: askIn })) : null,
    concept && selected ? attempt<Explanation>(() => explainConcept(current, { offering: selected.id, concept })) : null,
    selected ? conceptNotes(current, selected.id) : [], selected ? guidedSets(current, selected.id) : [],
    selected && teacher ? linkableMaterials(current, selected.id) : [], savedTutorQuestions(current),
  ]);
  const context = { institution: current.institution, role: current.role };
  // Bible row 38: section anchors for the reading page, only for sections that are on screen now.
  const sections = [
    ...(courses.length ? [{ id: "ask-title", label: "Ask" }] : []),
    ...(asked?.value ? [{ id: "answer", label: "Answer" }] : []),
    ...(explained?.value ? [{ id: "explanation", label: "Explanation" }] : []),
    ...(selected ? [{ id: "teacher-explanations", label: "Teacher explanations" }, { id: "guided-questions", label: "Guided questions" }] : []),
    ...(kept.length ? [{ id: "kept-title", label: "Kept questions" }] : []),
  ];
  return <Chrome user={user} current={current} section="/aura">
    <PageHeader title="Course tutor" parent={{ href: `/aura?${query}`, label: "AURA" }}
      context="Ask about your course materials and read your teachers' explanations. Every passage is quoted from a material you can open now, with where it came from." />
    <ReadingNav sections={sections} />
    {!courses.length && <section className="panel"><p>You are not on any current course, so there are no course materials to ask about.</p></section>}

    {courses.length > 0 && <section className="panel stack" aria-labelledby="ask-title">
      <h2 id="ask-title">Ask about your course materials</h2>
      <form method="get" className="form" action="/aura/tutor">
        {hidden("institution", current.institution)}{hidden("role", current.role)}{selected && hidden("course", selected.id)}
        <label>Question<input name="q" required minLength={2} maxLength={500} defaultValue={question} placeholder="What happens when a pointer is null?" /></label>
        <label>Course<select name="in" defaultValue={askIn ?? ""}><option value="">All my courses</option>{courses.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
        <div><button className="button">Search my materials</button></div>
      </form>
      {asked?.error && <p className="error" role="alert">{asked.error}</p>}
      {asked?.value && <div className={`stack ${reading.reading}`} id="answer" aria-label="Passages that answer your question">
        <h3>{asked.value.passages.length ? `${plural(asked.value.passages.length, "passage")} from your course materials` : "Nothing in your course materials answers this yet"}</h3>
        <ModelNote text={asked.value.needsModel} />
        {asked.value.passages.length > 0 && <Passages passages={asked.value.passages} query={query} />}
        <p className="meta">Searched {plural(asked.value.searched.textMaterials, "text material")} and {plural(asked.value.searched.notes, "teacher explanation")} in {plural(asked.value.courses.length, "course")}.
          {asked.value.searched.otherMaterials > 0 && ` ${plural(asked.value.searched.otherMaterials, "PDF or other file")} cannot be quoted here; open them from the course page.`}
          {!asked.value.passages.length && " Ask your teacher where to read about this."}</p>
        {asked.value.passages.length > 0 && <ActionForm action={tutorAction} context={context} operation="keep" label="Keep this question" secondary>
          {hidden("kind", "question")}{hidden("question", question)}{askIn && hidden("offering", askIn)}
        </ActionForm>}
      </div>}
    </section>}

    {selected && <section className="panel stack" aria-labelledby="course-title">
      <h2 id="course-title">Explanations and guided questions</h2>
      {courses.length > 1 && <nav aria-label="Choose a course" className="row">{courses.map(c => <Link key={c.id} className={c.id === selected.id ? "button" : "button secondary"}
        aria-current={c.id === selected.id ? "page" : undefined} href={`/aura/tutor?${query}&course=${c.id}`}>{c.course}</Link>)}</nav>}
      <p className="meta">{selected.label}</p>
      <form method="get" className="form" action="/aura/tutor" aria-label="Explain a concept">
        {hidden("institution", current.institution)}{hidden("role", current.role)}{hidden("course", selected.id)}
        <label>Explain a concept<input name="concept" required minLength={2} maxLength={120} defaultValue={concept} placeholder="Recursion" /></label>
        <div><button className="button">Explain</button></div>
      </form>
      {explained?.error && <p className="error" role="alert">{explained.error}</p>}
      {explained?.value && <div className={`stack ${reading.reading}`} id="explanation" aria-label="Explanation with sources">
        <ModelNote text={explained.value.needsModel} />
        {explained.value.notes.map(n => <article key={n.id} className={`stack ${reading.passage}`} aria-label={`Teacher's explanation: ${n.concept}`}>
          <h3>Your teacher’s explanation: {n.concept}</h3>
          <p className={`prose-text ${reading.prose}`}>{n.explanation}</p>
          <p className="meta">Written by {n.author} · revision {n.revision} · updated {date.format(n.updated_at)}
            {n.sources.length > 0 && <> · <SourceChips lead="Read more:" sources={n.sources.map(s => ({ ...s, href: `/resources/${s.id}?${query}` }))} /></>}</p>
        </article>)}
        {!explained.value.notes.length && <p>Your teacher has not published an explanation of this concept yet.</p>}
        {explained.value.passages.length > 0 ? <><h3>From the course materials</h3><Passages passages={explained.value.passages} query={query} /></>
          : <p className="meta">No passage in this course’s text materials mentions it.</p>}
        {(explained.value.notes.length > 0 || explained.value.passages.length > 0) && <ActionForm action={tutorAction} context={context} operation="keep" label="Keep this explanation" secondary>
          {hidden("kind", "concept")}{hidden("question", concept)}{hidden("offering", selected.id)}
        </ActionForm>}
      </div>}

      <h3 id="teacher-explanations">Teacher explanations</h3>
      {notes.length ? <ul className={`items ${reading.reading}`}>{notes.map(n => <li key={n.id} className="stack">
        <div className="row spread"><strong>{n.concept}</strong>
          {teacher && <span className={n.published_at && !n.withdrawn_at ? "tag" : "tag tag-attention"}>{n.withdrawn_at ? "Withdrawn" : n.published_at ? "Published" : "Draft"}</span>}</div>
        <p className={`prose-text ${reading.prose}`}>{n.explanation}</p>
        <p className="meta">By {n.author} · revision {n.revision}{n.sources.length > 0 && ` · Linked: ${n.sources.map(s => s.title).join(", ")}`}</p>
        {teacher && !n.withdrawn_at && <>
          {/* One form in one place, so its confirmation stays on screen when publishing turns it into the withdraw control. */}
          <ActionForm action={tutorAction} context={context} operation={n.published_at ? "note-withdraw" : "note-publish"}
            label={n.published_at ? `Withdraw ${n.concept}` : `Publish ${n.concept}`} secondary={!!n.published_at}>{hidden("note", n.id)}</ActionForm>
          <details><summary>Revise this explanation</summary>
            <ActionForm action={tutorAction} context={context} operation="note-edit" label="Save revision">
              {hidden("note", n.id)}
              <label>Concept<input name="concept" required maxLength={120} defaultValue={n.concept} /></label>
              <label>Explanation<textarea name="explanation" required maxLength={4000} rows={5} defaultValue={n.explanation} /></label>
              {materials.length > 0 && <fieldset><legend>Linked materials (up to five)</legend>{materials.map(m => <label key={m.id} className="row">
                <input type="checkbox" name="sources" value={m.id} defaultChecked={n.sources.some(s => s.id === m.id)} /> {m.title}</label>)}</fieldset>}
            </ActionForm>
          </details>
        </>}
      </li>)}</ul> : <p className="meta">{teacher ? "No explanations yet." : "Your teacher has not published explanations for this course yet."}</p>}
      {teacher && <details><summary>Write an explanation</summary>
        <ActionForm action={tutorAction} context={context} operation="note-create" label="Save draft explanation">
          {hidden("offering", selected.id)}
          <label>Concept<input name="concept" required maxLength={120} /></label>
          <label>Explanation<textarea name="explanation" required maxLength={4000} rows={5} /></label>
          {materials.length > 0 ? <fieldset><legend>Linked materials (up to five)</legend>{materials.map(m => <label key={m.id} className="row">
            <input type="checkbox" name="sources" value={m.id} /> {m.title}</label>)}</fieldset> : <p className="meta">Publish course materials to link them here.</p>}
        </ActionForm>
      </details>}

      <h3 id="guided-questions">Guided questions</h3>
      <p className="meta">{teacher ? "Students answer one step at a time and see which key points their answer covered. You see how many answers missed each point, not the answers."
        : "Answer one step at a time. After each answer you see which key points you covered and which you missed. Your answers are private to you."}</p>
      {sets.length ? <ul className="items">{sets.map(s => <li key={s.id} className="row spread">
        <span><Link href={`/aura/tutor/guided/${s.id}?${query}`}>{s.topic}</Link> <span className="meta">· {plural(s.steps, "step")}</span></span>
        <span className="tag">{teacher ? (s.withdrawn_at ? "Withdrawn" : s.published_at ? `Published · ${plural(s.students, "student")} · ${s.finished} finished` : "Draft")
          : s.mine === "in progress" ? "In progress" : s.mine === "finished" ? "Finished" : "Not started"}</span>
      </li>)}</ul> : <p className="meta">{teacher ? "No guided questions yet." : "No guided questions for this course yet."}</p>}
      {teacher && <details><summary>Write guided questions</summary>
        <ActionForm action={tutorAction} context={context} operation="guided-create" label="Save draft guided questions">
          {hidden("offering", selected.id)}
          <label>Topic<input name="topic" required maxLength={160} /></label>
          <label>Introduction (optional)<textarea name="intro" maxLength={1000} rows={2} /></label>
          <GuidedBuilder />
        </ActionForm>
      </details>}
    </section>}

    {kept.length > 0 && <section className="panel stack" aria-labelledby="kept-title">
      <h2 id="kept-title">Your kept questions</h2>
      <p className="meta">Only you see these. Sources are checked again each time, so withdrawn or replaced material is not shown.</p>
      <ul className="items">{kept.map(k => <li key={k.id} className="stack">
        <div className="row spread"><strong>{k.question}</strong><span className="meta">{k.kind === "concept" ? "Concept" : "Question"}{k.course && ` · ${k.course}`} · {date.format(k.created_at)}</span></div>
        {k.written && <p className={`prose-text ${reading.prose}`}>{k.written}</p>}
        {k.writtenNote && <p className="meta">{k.writtenNote}</p>}
        <ul className="stack">{k.citations.map(c => <li key={c.ref} className="meta">{c.state === "current" ? c.citation : savedState[c.state]}</li>)}</ul>
        <ActionForm action={tutorAction} context={context} operation="forget" label="Remove" secondary>{hidden("question", k.id)}</ActionForm>
      </li>)}</ul>
    </section>}
  </Chrome>;
}
