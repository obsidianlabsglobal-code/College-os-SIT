import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../../page-header";
import { Chrome } from "../../../chrome";
import { ActionForm } from "../../../forms";
import { recoveryAction } from "../../../actions/learning-tools";
import { account, scope, workspaceQuery } from "../../../../lib/scope";
import { RECOVERY_LINE, recoveryDetail, type RecoveryQuestion } from "../../../../lib/learning-recovery";
import { EvidenceBars } from "../../../experience/learning-charts";

const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;

function Review({ questions }: { questions: RecoveryQuestion[] }) {
  return <ol className="items">{questions.map(q => <li key={`${q.stage}-${q.ordinal}`} className="stack">
    <p><b>{q.ordinal}.</b> {q.prompt}</p>
    <ul className="stack">{q.options.map((option, o) => <li key={o}>
      {option}{o === q.answer && <span className="tag"> Correct answer</span>}{o === q.chosen && o !== q.answer && <span className="tag tag-attention"> Your answer</span>}
    </li>)}</ul>
    <p className="meta">{q.chosen === q.answer ? "You got this one." : "Not this time."}</p>
    {q.explanation && <p className="prose-text">{q.explanation}</p>}
  </li>)}</ol>;
}

function Answer({ questions, operation, recovery, current, label }: { questions: RecoveryQuestion[]; operation: string; recovery: string;
  current: Parameters<typeof ActionForm>[0]["context"]; label: string }) {
  return <ActionForm action={recoveryAction} context={current} operation={operation} label={label}>
    {hidden("recovery", recovery)}{hidden("count", String(questions.length))}
    {questions.map((q, n) => <fieldset key={q.ordinal} className="stack">
      <legend>{q.ordinal}. {q.prompt}</legend>
      {q.options.map((option, o) => <label key={o} className="row"><input type="radio" name={`a${n}`} value={o} required /> {option}</label>)}
    </fieldset>)}
  </ActionForm>;
}

export const metadata = { title: "Recovery practice for one subject" };

// PL-013: one recovery — practise, read explanations, then reassess on different questions.
export default async function RecoveryDetailPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ id }, selection, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(selection.institution, selection.role);
  const data = await recoveryDetail(current, id);
  if (!data) notFound();
  const query = workspaceQuery(current);
  const open = data.state === "practising" || data.state === "reassessing";
  return <Chrome user={user} current={current} section="/learning">
    <PageHeader title={`${data.course} · ${data.code}`} parent={{ href: `/learning/recovery?${query}`, label: "Recovery practice" }}
      context={`${data.statement} Your results here are private practice and never change your marks.`} />

    <section className="panel stack" id="result" aria-labelledby="evidence-title" tabIndex={-1}>
      <h2 id="evidence-title">Before and after</h2>
      <dl className="stack">
        <div><dt className="meta">Before</dt><dd>{data.before_percent}% from your {data.gap_source === "assessment" ? "published marks" : "latest practice quizzes"}</dd></div>
        <div><dt className="meta">Practice</dt><dd>{data.practice_total ? `${data.practice_score} of ${data.practice_total}` : "Not checked yet"}</dd></div>
        <div><dt className="meta">Check on new questions</dt><dd>{data.after_total ? `${data.after_score} of ${data.after_total} (${data.after_percent}%)` : "Not yet"}</dd></div>
      </dl>
      {(() => {
        const practice = data.practice_total ? Math.round(100 * (data.practice_score ?? 0) / data.practice_total) : null;
        return <EvidenceBars title="Your evidence as bars" line={RECOVERY_LINE} lineLabel={`the ${RECOVERY_LINE}% line for this outcome`} rows={[
          { key: "before", label: "Before", value: data.before_percent, detail: `${data.before_percent}%` },
          { key: "practice", label: "Practice", value: practice, detail: practice === null ? "not yet" : `${practice}%` },
          { key: "after", label: "New questions", value: data.after_percent, detail: data.after_percent === null ? "not yet" : `${data.after_percent}%` },
        ]} />;
      })()}
      {data.state === "completed" && <p className="meta">This record is yours. It shows how you did on new questions; it is not a mark and your teachers do not see it.</p>}
      {data.state === "stopped" && <p className="meta">You stopped this practice. Start a new one from Recovery practice whenever you like.</p>}
    </section>

    {data.state === "practising" && <section className="panel stack" aria-labelledby="practice-title">
      <h2 id="practice-title">Practise</h2>
      <p className="meta">Answer every question, then read the explanations.</p>
      <Answer questions={data.practice} operation="practice" recovery={data.id} current={current} label="Check my practice" />
    </section>}

    {data.practice_total !== null && data.practice.length > 0 && <section className="panel stack" aria-labelledby="practice-review-title">
      <h2 id="practice-review-title">Practice explanations</h2>
      <Review questions={data.practice} />
    </section>}

    {data.state === "reassessing" && <section className="panel stack" aria-labelledby="reassess-title">
      <h2 id="reassess-title">Check yourself on new questions</h2>
      <p className="meta">These questions are different from your practice questions.</p>
      <Answer questions={data.reassess} operation="reassess" recovery={data.id} current={current} label="Check my answers" />
    </section>}

    {data.state === "completed" && <section className="panel stack" aria-labelledby="reassess-review-title">
      <h2 id="reassess-review-title">Check explanations</h2>
      <Review questions={data.reassess} />
    </section>}

    <section className="panel stack" aria-labelledby="next-title">
      <h2 id="next-title">Next</h2>
      {open && <ActionForm action={recoveryAction} context={current} operation="stop" label="Stop this practice" secondary>{hidden("recovery", data.id)}</ActionForm>}
      <Link href={`/learning/recovery?${query}`}>Back to recovery practice</Link>
    </section>
  </Chrome>;
}
