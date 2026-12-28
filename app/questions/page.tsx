import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { planningAction } from "../actions/planning";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { bankDepartments, bankQuestions } from "../../lib/question-bank";
import { offerings } from "../../lib/assignments";
import { courseOutcomes, type CourseOutcome } from "../../lib/outcomes";
import { courseConcepts, type Concept } from "../../lib/concepts";
import { BankGrid } from "../experience/teaching-charts";

const difficultyLabel = { easy: "Easy", medium: "Medium", hard: "Hard" } as const;
// AGFT-002: the teacher's judged difficulty for this version; AURA assessment creation uses it to pick questions.
function DifficultyChoice({ value }: { value?: string | null }) {
  return <label>Difficulty<select name="difficulty" defaultValue={value ?? ""}><option value="">Not set</option>
    {Object.entries(difficultyLabel).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>;
}

// FC-008: approved outcomes of courses the teacher teaches; a question version names the ones it assesses.
function OutcomeChoices({ outcomes, chosen = [] }: { outcomes: CourseOutcome[]; chosen?: string[] }) {
  if (!outcomes.length) return <p className="meta">No approved course outcomes yet, so questions cannot be aligned.</p>;
  return <fieldset className="stack"><legend>Outcomes this question assesses (optional)</legend>
    {outcomes.map(o => <label key={o.id}><input type="checkbox" name="outcomes" value={o.id} defaultChecked={chosen.includes(o.id)} /> {o.course} · {o.code}: {o.statement}</label>)}
  </fieldset>;
}

// FC-008: approved concepts of courses the teacher teaches, finer than outcomes. Choosing one also aligns the question to its outcome.
function ConceptChoices({ concepts, chosen = [] }: { concepts: Concept[]; chosen?: string[] }) {
  if (!concepts.length) return <p className="meta">No approved concepts yet. Propose concepts on Outcomes and attainment; the department head approves them.</p>;
  return <fieldset className="stack"><legend>Concepts this question assesses (optional)</legend>
    <p className="meta">Only approved concepts are listed. Choosing a concept also aligns the question to its outcome.</p>
    {concepts.map(k => <label key={k.id}><input type="checkbox" name="concepts" value={k.id} defaultChecked={chosen.includes(k.id)} /> {k.course} · {k.code} · {k.name}</label>)}
  </fieldset>;
}

export const metadata = { title: "Question bank" };

export default async function Questions({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "faculty") notFound();
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const [questions, departments, courses, outcomes, concepts] = await Promise.all([bankQuestions(current), bankDepartments(current), offerings(current),
    courseOutcomes(current).then(list => list.filter(o => o.state === "approved")), courseConcepts(current).then(list => list.filter(k => k.state === "approved"))]);
  const query = workspaceQuery(current);
  return <Chrome user={user} current={current} section="/questions">
    <PageHeader title="Question bank" parent={{ href: `/?${query}`, label: "Today" }}
      context="Your questions and those shared in departments you teach in. Editing adds a new version; earlier versions are kept." />
    <section className="panel stack" aria-labelledby="add-title">
      <h2 id="add-title">Add a question</h2>
      {departments.length ? <ActionForm action={planningAction} context={current} operation="question-save" label="Save question">
        <label>Department<select name="department" required defaultValue={departments[0].id}>{departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Topic<input name="topic" required maxLength={120} /></label>
        <label>Question<textarea name="prompt" required maxLength={4000} /></label>
        <label>Marks<input name="marks" type="number" min={1} max={100} required defaultValue={5} /></label>
        <DifficultyChoice />
        <label>Visibility<select name="visibility" defaultValue="private"><option value="private">Only me</option><option value="department">Share with my department</option></select></label>
        <OutcomeChoices outcomes={outcomes} />
        <ConceptChoices concepts={concepts} />
      </ActionForm> : <p>You need a current teaching assignment to keep a question bank.</p>}
    </section>
    <section className="panel stack" aria-labelledby="bank-title">
      <h2 id="bank-title">Questions</h2>
      {/* Board 13 assessment pieces: the bank at a glance before the full list. */}
      <BankGrid questions={questions.map(q => ({ topic: q.topic, difficulty: q.difficulty, aligned: q.outcomes.length > 0 }))} />
      {questions.length ? <ul className="items">{questions.map(q => <li key={q.id}><article aria-label={`${q.topic} question`} className="stack">
        <div className="row spread"><h3>{q.topic}</h3><span className="tag">v{q.version} · {q.marks} marks · {q.difficulty ? difficultyLabel[q.difficulty] : "Difficulty not set"} · {q.visibility === "private" ? "Private" : `Shared · ${q.department}`}</span></div>
        <p>{q.prompt}</p>{!q.mine && <p className="meta">By {q.owner}</p>}
        <p className="meta">{q.outcomes.length ? `Assesses ${q.outcomes.map(o => `${o.course} ${o.code}`).join(", ")}` : "Not aligned to an outcome"}</p>
        <p className="meta">{q.concepts.length ? `Concepts: ${q.concepts.map(k => `${k.name} (${k.code})${k.state === "retired" ? " · retired" : ""}`).join(", ")}` : "No concepts chosen"}</p>
        {q.mine && <details><summary>New version</summary>
          <ActionForm action={planningAction} context={current} operation="question-save" label="Save new version">
            <input type="hidden" name="question" value={q.id} />
            <label>Question<textarea name="prompt" required maxLength={4000} defaultValue={q.prompt} /></label>
            <label>Marks<input name="marks" type="number" min={1} max={100} required defaultValue={q.marks} /></label>
            <DifficultyChoice value={q.difficulty} />
            <label>Visibility<select name="visibility" defaultValue={q.visibility}><option value="private">Only me</option><option value="department">Share with my department</option></select></label>
            <OutcomeChoices outcomes={outcomes} chosen={q.outcomes.map(o => o.id)} />
            <ConceptChoices concepts={concepts} chosen={q.concepts.map(k => k.id)} />
          </ActionForm></details>}
      </article></li>)}</ul> : <p className="empty-state">No questions yet.</p>}
    </section>
    {questions.length > 0 && courses.length > 0 && <section className="panel stack" aria-labelledby="compose-title">
      <h2 id="compose-title">Build a draft assignment</h2>
      <p className="meta">Creates a private draft in the chosen course with the selected questions, their total marks and the marks for each outcome. The draft counts towards those outcomes&rsquo; attainment. Publish it from the assignment page.</p>
      <p className="meta">It also lists every approved concept of the course with the marks the questions give it. A question counts in full towards each concept it is tagged with. A concept no chosen question covers is shown as not assessed.</p>
      <ActionForm action={planningAction} context={current} operation="compose" label="Create draft assignment">
        <label>Course<select name="offering" required defaultValue="">{[<option key="" value="" disabled>Choose</option>, ...courses.map(c => <option key={c.id} value={c.id}>{c.label}</option>)]}</select></label>
        <label>Title<input name="title" required maxLength={160} /></label>
        <label>Deadline ({timezone})<input name="deadline" type="datetime-local" required /></label>
        <fieldset><legend>Questions</legend>{questions.map(q => <label key={q.id}><input type="checkbox" name="questions" value={q.id} /> {q.topic} · v{q.version} · {q.marks} marks{q.outcomes.length > 0 && ` · ${q.outcomes.map(o => o.code).join(", ")}`}{q.concepts.length > 0 && ` · concepts: ${q.concepts.map(k => k.name).join(", ")}`}</label>)}</fieldset>
      </ActionForm>
    </section>}
  </Chrome>;
}
