import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { account, scope, workspaceQuery } from "../../../../../lib/scope";
import { quizDetail } from "../../../../../lib/quizzes";
import { Chrome } from "../../../../chrome";
import { PageHeader } from "../../../../page-header";
import { ActionForm } from "../../../../forms";
import { quizAction } from "../../../../actions/quizzes";
import { recoveryAction } from "../../../../actions/learning-tools";
import { quizOutcomeTags } from "../../../../../lib/learning-recovery";

const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;

// PL-008: take a practice quiz (student), review your own attempt, or read the answer key (teacher on the course).
export default async function QuizPage({ params, searchParams }: {
  params: Promise<{ id: string; quiz: string }>; searchParams: Promise<{ institution?: string; role?: string; attempt?: string }>;
}) {
  const [{ id, quiz }, selection, user] = await Promise.all([params, searchParams, account()]);
  if (!z.uuid().safeParse(id).success || !z.uuid().safeParse(quiz).success) notFound();
  const current = await scope(selection.institution, selection.role);
  const attempt = z.uuid().safeParse(selection.attempt).success ? selection.attempt : undefined;
  const data = await quizDetail(current, quiz, attempt);
  if (!data || data.offering_id !== id) notFound();
  const query = workspaceQuery(current);
  const outcomeTags = await quizOutcomeTags(current, quiz);
  const teacher = current.role === "faculty";
  const state = data.withdrawn_at ? "Withdrawn" : data.published_at ? "Published" : "Draft";
  return <Chrome user={user} current={current}>
    <PageHeader title={data.title} parent={{ href: `/courses/${id}?${query}`, label: data.course }}
      context={teacher ? `Practice quiz · ${state} · ${data.questions.length} questions. Scores are private practice for each student and never become marks.`
        : `Practice quiz · ${data.questions.length} questions. Your score is private to you and is not a mark.`} />

    {teacher && <section className="panel stack" aria-labelledby="quiz-state">
      <h2 id="quiz-state">{state}</h2>
      {!data.published_at && <ActionForm action={quizAction} context={current} operation="publish" label="Publish to the course">{hidden("quiz", quiz)}</ActionForm>}
      {data.published_at && !data.withdrawn_at && <ActionForm action={quizAction} context={current} operation="withdraw" label="Withdraw quiz" secondary>{hidden("quiz", quiz)}</ActionForm>}
    </section>}

    {teacher && <section className="panel stack" aria-labelledby="quiz-outcomes">
      <h2 id="quiz-outcomes">Outcomes this quiz practises</h2>
      <p className="meta">Students whose evidence on a tagged outcome is low can practise this quiz&apos;s questions in recovery practice, then check themselves on different ones. Their results stay private and never become marks.</p>
      {outcomeTags.length ? <ul className="items">{outcomeTags.map(k => <li key={k.id} className="row spread">
        <span><strong>{k.code}</strong> · {k.statement}</span>
        <ActionForm action={recoveryAction} context={current} operation={k.tagged ? "untag" : "tag"} label={k.tagged ? `Untag ${k.code}` : `Tag ${k.code}`} secondary>
          {hidden("quiz", quiz)}{hidden("outcome", k.id)}</ActionForm>
      </li>)}</ul> : <p>This course has no approved outcomes yet.</p>}
    </section>}

    {data.result && <section className="panel stack" id="result" aria-labelledby="result-title" tabIndex={-1}>
      <h2 id="result-title">You got {data.result.score} of {data.result.total}</h2>
      <p className="meta">Read the explanations below, then try again whenever you like. Only you see this score.</p>
    </section>}

    {teacher || data.result ? <section className="panel stack" aria-labelledby="review-title">
      <h2 id="review-title">{teacher ? "Answer key" : "Review your answers"}</h2>
      <ol className="items">{data.questions.map(q => <li key={q.position} className="stack">
        <p><b>{q.position}.</b> {q.prompt}</p>
        <ul className="stack">{q.options.map((option, o) => <li key={o}>
          {option}{o === q.answer && <span className="tag"> Correct answer</span>}{o === q.chosen && o !== q.answer && <span className="tag tag-attention"> Your answer</span>}
        </li>)}</ul>
        {!teacher && <p className="meta">{q.chosen === q.answer ? "You got this one." : "Not this time."}</p>}
        <p className="prose-text">{q.explanation}</p>
      </li>)}</ol>
      {!teacher && <Link className="button secondary" href={`/courses/${id}/quizzes/${quiz}?${query}`}>Try again</Link>}
    </section> : <section className="panel stack" aria-labelledby="take-title">
      <h2 id="take-title">Answer every question</h2>
      <ActionForm action={quizAction} context={current} operation="attempt" label="Check my answers">
        {hidden("quiz", quiz)}{hidden("offering", id)}{hidden("count", String(data.questions.length))}
        {data.questions.map((q, i) => <fieldset key={q.position} className="stack">
          <legend>{q.position}. {q.prompt}</legend>
          {q.options.map((option, o) => <label key={o} className="row"><input type="radio" name={`a${i}`} value={o} required /> {option}</label>)}
        </fieldset>)}
      </ActionForm>
    </section>}
  </Chrome>;
}
