import { LearningAdditions } from "./additions";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { learningAction } from "../actions/learning";
import { FocusTimer } from "./focus-timer";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { myLearning } from "../../lib/learning";

const date = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });
const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;

export default async function MyLearning({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const data = await myLearning(current);
  if (!data) notFound();
  const query = workspaceQuery(current);
  const due = data.cards.filter(c => c.due);
  const decks = [...new Set(data.cards.map(c => c.deck))];
  return <Chrome user={user} current={current} section="/learning">
    <PageHeader title="My learning" parent={{ href: `/?${query}`, label: "Workspace" }}
      context="Your own goals, saved materials, flashcards, focus sessions and reflections. Only you see them; a reflection reaches your mentor only if you share it." />

    <section className="panel stack" aria-labelledby="goals-title">
      <h2 id="goals-title">Goals</h2>
      {data.goals.length ? <ul className="items">{data.goals.map(g => <li key={g.id} className="row spread">
        <span>{g.done_at ? <s>{g.title}</s> : g.title}{g.target_on && <span className="meta"> · by {date.format(new Date(g.target_on))}</span>}</span>
        {g.done_at ? <span className="tag">Done</span> : <ActionForm action={learningAction} context={current} operation="goal-done" label={`Mark done: ${g.title}`} secondary>{hidden("goal", g.id)}</ActionForm>}
      </li>)}</ul> : <p>No goals yet.</p>}
      <details><summary>Add a goal</summary>
        <ActionForm action={learningAction} context={current} operation="goal-add" label="Add goal">
          <label>Goal<input name="title" required maxLength={160} /></label>
          <label>Target date (optional)<input name="target" type="date" /></label>
        </ActionForm>
      </details>
    </section>

    <LearningAdditions actor={current} selected={params.planPage}/>

    <section className="panel stack" aria-labelledby="saved-title">
      <h2 id="saved-title">Saved materials</h2>
      <p className="meta">Save materials from a course page. A saved item disappears if the teacher withdraws it or you leave the course.</p>
      {data.saved.length ? <ul className="items">{data.saved.map(s => <li key={s.id} className="row spread">
        <span><a href={`/resources/${s.id}?${query}`} download>{s.title}</a> <span className="meta">· <Link href={`/courses/${s.offering}?${query}`}>{s.course}</Link></span></span>
        <ActionForm action={learningAction} context={current} operation="unsave" label={`Remove ${s.title}`} secondary>{hidden("resource", s.id)}</ActionForm>
      </li>)}</ul> : <p>Nothing saved yet.</p>}
    </section>

    <section className="panel stack" aria-labelledby="cards-title">
      <h2 id="cards-title">Flashcards</h2>
      <p className="meta">{due.length} due today · {data.cards.length} in {decks.length} deck{decks.length === 1 ? "" : "s"}. A card you know comes back later; one you miss comes back tomorrow.</p>
      {due.length > 0 && <ul className="items">{due.slice(0, 10).map(c => <li key={c.id}><article className="stack" aria-label={`Card: ${c.front}`}>
        <p><span className="tag">{c.deck}</span> {c.front}</p>
        <details><summary>Show answer</summary><p className="prose-text">{c.back}</p>
          <div className="row">
            <ActionForm action={learningAction} context={current} operation="card-review" label="I knew it">{hidden("card", c.id)}{hidden("knew", "true")}</ActionForm>
            <ActionForm action={learningAction} context={current} operation="card-review" label="Not yet" secondary>{hidden("card", c.id)}{hidden("knew", "false")}</ActionForm>
          </div>
        </details>
      </article></li>)}</ul>}
      <details><summary>Add a card</summary>
        <ActionForm action={learningAction} context={current} operation="card-add" label="Add card">
          <label>Deck<input name="deck" required maxLength={60} list="learning-decks" /></label>
          <datalist id="learning-decks">{decks.map(d => <option key={d} value={d} />)}</datalist>
          <label>Front<textarea name="front" required maxLength={300} /></label>
          <label>Back<textarea name="back" required maxLength={600} /></label>
        </ActionForm>
      </details>
    </section>

    <section className="panel stack" aria-labelledby="focus-title">
      <h2 id="focus-title">Focus</h2>
      <p className="meta">Last 7 days: {data.focus.minutes} minutes in {data.focus.sessions} session{data.focus.sessions === 1 ? "" : "s"}.</p>
      <FocusTimer context={current} />
    </section>

    <section className="panel stack" aria-labelledby="reflections-title">
      <h2 id="reflections-title">Reflections</h2>
      <ActionForm action={learningAction} context={current} operation="reflect" label="Save reflection">
        <label>What went well, what was hard, what you will try next<textarea name="body" required maxLength={2000} /></label>
        <label className="row"><input type="checkbox" name="shared" /> Share with my mentor</label>
      </ActionForm>
      {data.reflections.length > 0 && <ul className="items">{data.reflections.map(r => <li key={r.id} className="stack">
        <p className="prose-text">{r.body}</p>
        <div className="row spread"><span className="meta">{date.format(r.created_at)} · {r.shared ? "Shared with your mentor" : "Private"}</span>
          <ActionForm action={learningAction} context={current} operation="reflection-share" label={r.shared ? "Make private" : "Share with mentor"} secondary>
            {hidden("reflection", r.id)}{hidden("shared", r.shared ? "false" : "true")}
          </ActionForm></div>
      </li>)}</ul>}
    </section>
  </Chrome>;
}
