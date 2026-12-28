import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Chrome } from "../../../../chrome";
import { PageHeader } from "../../../../page-header";
import { ActionForm } from "../../../../forms";
import { tutorAction } from "../../../../actions/course-tutor";
import { guidedSetDetail } from "../../../../../lib/guided-questions";
import { account, scope, workspaceQuery } from "../../../../../lib/scope";
import { localeDateFormat } from "../../../../../lib/locale-format";
import { HintLadder, type Rung } from "../../../../experience/learning-charts";

const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;
const date = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });

export const metadata = { title: "Guided practice" };

// PL-003: a student answers guiding questions one step at a time and reviews reasoning gaps; the teacher reads the key points and counts.
export default async function GuidedQuestions({ params, searchParams }: {
  params: Promise<{ set: string }>; searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ set }, search, user] = await Promise.all([params, searchParams, account()]);
  if (!z.uuid().safeParse(set).success) notFound();
  const current = await scope(search.institution, search.role);
  const attemptId = z.uuid().safeParse(search.attempt).success ? search.attempt : undefined;
  const data = await guidedSetDetail(current, set, attemptId);
  if (!data) notFound();
  const query = workspaceQuery(current);
  const teacher = current.role === "faculty";
  const context = { institution: current.institution, role: current.role };
  const state = data.withdrawn_at ? "Withdrawn" : data.published_at ? "Published" : "Draft";
  const open = data.attempt && !data.attempt.finished ? data.shown.find(s => s.answer === null) : undefined;
  // Bible rows 40 and 326: answered steps, the open step and the steps still locked, as one ladder; a hint opens only on a missed point.
  const rungs: Rung[] = data.attempt ? [
    ...data.shown.filter(s => s.answer !== null).map(s => ({ position: s.position, state: s.points.some(p => p.state === "missed") ? "missed" as const : "covered" as const,
      content: <>
        <p><strong>{s.position}. {s.prompt}</strong></p>
        <p className="prose-text">{s.answer}</p>
        <ul className="stack">{s.points.map(p => <li key={p.point}><span className={p.state === "covered" ? "tag" : "tag tag-attention"}>{p.state === "covered" ? "Covered" : "Missed"}</span> {p.label}</li>)}</ul>
        {s.hint && <p className="meta">Hint: {s.hint}</p>}
      </> })),
    ...(open ? [{ position: open.position, state: "open" as const, content: <p><a href="#step">Step {open.position}: answer it below</a></p> }] : []),
    ...(data.attempt.finished ? [] : Array.from({ length: Math.max(0, data.steps - (open ? open.position : data.attempt.answered)) }, (_, i) => {
      const position = (open ? open.position : data.attempt!.answered) + i + 1;
      return { position, state: "locked" as const, content: <p className="meta">Step {position}</p> };
    })),
  ] : [];
  return <Chrome user={user} current={current} section="/aura">
    <PageHeader title={data.topic} parent={{ href: `/aura/tutor?${query}&course=${data.offering_id}`, label: "Course tutor" }}
      context={`${data.course} · ${data.steps} step${data.steps === 1 ? "" : "s"}${teacher ? ` · ${state}` : ""}. Answers are checked against your teacher's key points by matching phrases, so read the hints rather than chasing words.`} />
    {data.intro && <section className="panel"><p className="prose-text">{data.intro}</p></section>}

    {teacher && <section className="panel stack" aria-labelledby="teacher-title">
      <h2 id="teacher-title">{state} · {data.responses} answer{data.responses === 1 ? "" : "s"} to the first step</h2>
      {!data.published_at && <ActionForm action={tutorAction} context={context} operation="guided-publish" label="Publish to the course">{hidden("set", set)}</ActionForm>}
      {data.published_at && !data.withdrawn_at && <ActionForm action={tutorAction} context={context} operation="guided-withdraw" label="Withdraw" secondary>{hidden("set", set)}</ActionForm>}
      <ol className="items">{data.shown.map(s => <li key={s.position} className="stack">
        <p><strong>{s.position}. {s.prompt}</strong></p>
        <ul className="stack">{s.points.map(p => <li key={p.point}>{p.label} <span className="meta">· accepts: {p.phrases?.join(", ")} · missed in {p.missedBy} answer{p.missedBy === 1 ? "" : "s"}</span></li>)}</ul>
        <p className="meta">Hint: {s.hint}</p>
      </li>)}</ol>
    </section>}

    {!teacher && <>
      {!data.attempt && <section className="panel stack" aria-labelledby="start-title">
        <h2 id="start-title">{data.attempts.length ? "Try again" : "Start"}</h2>
        <p className="meta">You will see one question at a time. Nothing you write is shown to your teacher.</p>
        <ActionForm action={tutorAction} context={context} operation="guided-start" label={data.attempts.length ? "Start again" : "Start"}>{hidden("set", set)}</ActionForm>
      </section>}
      {data.attempt && <section className="panel stack" aria-labelledby="steps-title">
        <h2 id="steps-title">{data.attempt.finished ? "Your answers" : `Step ${Math.min(data.attempt.answered + 1, data.steps)} of ${data.steps}`}</h2>
        <HintLadder rungs={rungs} />
        {open && <div className="stack" id="step" tabIndex={-1}>
          <h3>{open.position}. {open.prompt}</h3>
          <ActionForm action={tutorAction} context={context} operation="guided-answer" label="Check my answer">
            {hidden("set", set)}{hidden("attempt", data.attempt.id)}{hidden("position", String(open.position))}
            <label>Your answer<textarea name="answer" required maxLength={2000} rows={4} /></label>
          </ActionForm>
        </div>}
        {data.attempt.finished && <div className="stack" id="step" tabIndex={-1} aria-label="Reasoning gaps">
          <h3>{data.gaps.length ? `${data.gaps.length} reasoning gap${data.gaps.length === 1 ? "" : "s"} to review` : "You covered every key point"}</h3>
          {data.gaps.length > 0 && <ul className="items">{data.gaps.map((g, index) => <li key={index}>Step {g.position}: {g.label}</li>)}</ul>}
          <ActionForm action={tutorAction} context={context} operation="guided-start" label="Start again" secondary>{hidden("set", set)}</ActionForm>
        </div>}
      </section>}
      {data.attempts.length > 0 && <section className="panel stack" aria-labelledby="history-title">
        <h2 id="history-title">Your attempts</h2>
        <ul className="items">{data.attempts.map(a => <li key={a.id}>
          <Link href={`/aura/tutor/guided/${set}?${query}&attempt=${a.id}#step`}>{date.format(a.started_at)}</Link> · {a.finished ? `Finished · ${a.gaps} missed key point${a.gaps === 1 ? "" : "s"}` : "In progress"}
        </li>)}</ul>
      </section>}
    </>}
  </Chrome>;
}
