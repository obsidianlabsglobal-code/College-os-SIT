import { ActionForm } from "../forms";
import { outcomesAction } from "../actions/outcomes";
import { CONCEPT_MIN_ANSWERS, conceptLimits, type Concept, type ConceptEvidence, type TaggableQuestion } from "../../lib/concepts";
import type { CourseOutcome } from "../../lib/outcomes";
import type { Scope } from "../../lib/scope";
import { viewerLocale } from "../../lib/locale-format";

// SA-019: concept-level evidence for the student, and the concepts and question tags behind it for staff.
export function MyConcepts({ rows, timezone }: { rows: ConceptEvidence[]; timezone: string }) {
  const day = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: timezone });
  const share = (r: ConceptEvidence) => `${r.correct} of ${r.answers} correct (${Math.round(100 * r.correct / r.answers)}%)`;
  return <section className="panel stack" aria-labelledby="concepts-title">
    <h2 id="concepts-title">Concept evidence from practice</h2>
    <p className="meta">How you answered practice questions your teachers tagged with a concept, from your own attempts only.</p>
    <details open><summary className="touch">What this evidence can and cannot tell you</summary>
      <ul>{conceptLimits.map(l => <li key={l}>{l}</li>)}</ul></details>
    {rows.length ? <>
      <ul className="items only-phone" aria-label="Concept evidence">{rows.map(r => <li key={r.concept_id} className="stack">
        <strong>{r.course} · {r.code} · {r.concept}</strong>
        <span className={r.few ? "tag tag-attention" : "tag"}>{share(r)}{r.few ? " · too few answers to read much into" : ""}</span>
        <span className="meta">{r.questions} question{r.questions === 1 ? "" : "s"} · latest attempt {day.format(r.latest)} · from {r.quizzes.join(", ")}</span>
      </li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Concept evidence">
        <thead><tr><th scope="col">Course and outcome</th><th scope="col">Concept</th><th scope="col">Answers</th><th scope="col">Correct</th><th scope="col">Questions</th>
          <th scope="col">Latest attempt</th><th scope="col">Source</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.concept_id}><td>{r.course} · {r.code}</td><td>{r.concept}</td>
          <td>{r.answers}{r.few ? ` (fewer than ${CONCEPT_MIN_ANSWERS})` : ""}</td><td>{share(r)}</td><td>{r.questions}</td><td>{day.format(r.latest)}</td>
          <td>Practice quiz: {r.quizzes.join(", ")}</td></tr>)}</tbody>
      </table></div>
    </> : <p>No concept evidence yet. It appears once you attempt a practice quiz whose questions your teacher has tagged with a concept.</p>}
  </section>;
}

export function StaffConcepts({ current, concepts, outcomes, questions }: { current: Scope; concepts: Concept[]; outcomes: CourseOutcome[]; questions: TaggableQuestion[] }) {
  const approved = outcomes.filter(o => o.state === "approved");
  const teacher = current.role === "faculty";
  return <section className="panel stack" aria-labelledby="concept-list-title">
    <h2 id="concept-list-title">Concepts</h2>
    <p className="meta">Concepts sit under an approved course outcome. Tag practice-quiz questions with them so each student sees their own practice evidence per concept. It is never a grade and never counts towards attainment.</p>
    {concepts.length ? <ul className="items">{concepts.map(k => <li key={k.id} className="row spread"><span><strong>{k.course} · {k.code} · {k.name}</strong>
      {k.description ? ` · ${k.description}` : ""}</span><span className="meta">{k.questions} tagged question{k.questions === 1 ? "" : "s"}</span></li>)}</ul> : <p>No concepts yet.</p>}
    {teacher && approved.length > 0 && <details><summary className="touch">Add a concept</summary>
      <ActionForm action={outcomesAction} context={current} operation="concept-add" label="Add concept">
        <label>Course outcome<select name="outcome" required defaultValue=""><option value="" disabled>Choose</option>
          {approved.map(o => <option key={o.id} value={o.id}>{o.course} · {o.code} · {o.statement.slice(0, 60)}</option>)}</select></label>
        <label>Concept<input name="name" required maxLength={120} /></label>
        <label>Description (optional)<input name="description" maxLength={300} /></label>
      </ActionForm></details>}
    {teacher && questions.length > 0 && <section className="stack" aria-labelledby="tag-questions-title">
      <h3 id="tag-questions-title">Tag practice questions</h3>
      <ul className="items">{questions.map(q => {
        const options = concepts.filter(k => k.course_id === q.course_id);
        return <li key={`${q.quiz_id}:${q.position}`}><article aria-label={`${q.quiz} question ${q.position}`} className="stack">
          <strong>{q.quiz} · question {q.position}</strong>
          <span className="meta">{q.offering} · {q.prompt.length > 140 ? `${q.prompt.slice(0, 140)}…` : q.prompt}</span>
          <div className="row">{options.filter(k => q.concepts.includes(k.id)).map(k =>
            <ActionForm key={k.id} action={outcomesAction} context={current} operation="concept-untag" label={`Untag ${k.name}`} secondary>
              <input type="hidden" name="quiz" value={q.quiz_id} /><input type="hidden" name="position" value={q.position} /><input type="hidden" name="concept" value={k.id} />
            </ActionForm>)}</div>
          {options.some(k => !q.concepts.includes(k.id)) ? <ActionForm action={outcomesAction} context={current} operation="concept-tag" label="Tag question">
            <input type="hidden" name="quiz" value={q.quiz_id} /><input type="hidden" name="position" value={q.position} />
            <label>Concept<select name="concept" required defaultValue=""><option value="" disabled>Choose</option>
              {options.filter(k => !q.concepts.includes(k.id)).map(k => <option key={k.id} value={k.id}>{k.code} · {k.name}</option>)}</select></label>
          </ActionForm> : options.length === 0 && <span className="meta">Add a concept for this course to tag this question.</span>}
        </article></li>;
      })}</ul>
    </section>}
  </section>;
}
