import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { learningAction, revisionAction } from "../actions/learning";
import { FocusTimer } from "./focus-timer";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { myLearning } from "../../lib/learning";
import { REVISION_LINE, revisionSuggestions } from "../../lib/revision-evidence";
import { WorkloadBars } from "../experience/design-charts";
import { FlipCard, GoalTrend, PrerequisiteLadder, WeekGrid } from "../experience/learning-charts";
import { goalTrend, prerequisiteLadders } from "../../lib/learning-visuals";
import { localeDateFormat, wallClock } from "../../lib/locale-format";
import { learningStudio } from "../../lib/learning-studio";
import { planMoveAction } from "../actions/learn-tutor";
import { LearningStudio, PlanDrag, type StudioTile } from "../experience/learn-tutor";
import studio from "../experience/learn-tutor.module.css";

const date = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });
const dayName = localeDateFormat({ weekday: "long", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;
const count = (n: number, one: string, many: string) => `${n === 1 ? one : many}`;

export const metadata = { title: "My learning" };

export default async function MyLearning({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const [data, suggestions, trend, ladders, hub] = await Promise.all([myLearning(current), revisionSuggestions(current), goalTrend(current), prerequisiteLadders(current),
    learningStudio(current)]);
  if (!data) notFound();
  const query = workspaceQuery(current);
  const todayIso = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata" }).format(new Date());
  const openGoals = data.goals.filter(goal => !goal.done_at);
  const due = data.cards.filter(c => c.due);
  const decks = [...new Set(data.cards.map(c => c.deck))];
  const weekStarts = [0, 7].map(offset => new Date(new Date(`${todayIso}T00:00:00Z`).getTime() + offset * 86_400_000).toISOString().slice(0, 10));
  const movable = data.plan.map(({ id, day, start, minutes, topic, done }) => ({ id, day, start, minutes, topic, done }));
  const inWeek = (start: string, day: string) => day >= start && day < new Date(new Date(`${start}T00:00:00Z`).getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
  const lastDay = new Date(new Date(`${todayIso}T00:00:00Z`).getTime() + 60 * 86_400_000).toISOString().slice(0, 10);
  // Bible row 347: the Learning Studio hub, with live counts from the student's own courses and records.
  const guidedCourse = hub?.guided.courses[0], quizCourse = hub?.quizzes.courses[0];
  const tiles: StudioTile[] = hub ? [
    { key: "tutor", title: "Course tutor", href: `/aura/tutor?${query}`, count: hub.courses, unit: count(hub.courses, "course to ask about", "courses to ask about"), family: "sky",
      detail: `${hub.explanations} ${count(hub.explanations, "teacher explanation", "teacher explanations")} published` },
    { key: "guided", title: "Guided questions", href: `/aura/tutor?${query}${guidedCourse ? `&course=${guidedCourse.offering}` : ""}#guided-questions`, count: hub.guided.total,
      unit: count(hub.guided.total, "guided set", "guided sets"), family: "lavender", share: { done: hub.guided.finished, total: hub.guided.total, label: "guided sets finished" },
      detail: hub.guided.total ? `${hub.guided.finished} finished · ${hub.guided.inProgress} in progress` : "None published on your courses yet" },
    { key: "cards", title: "Flashcards", href: "#cards-title", count: due.length, unit: "due today", family: "mint",
      detail: `${data.cards.length} ${count(data.cards.length, "card", "cards")} in ${decks.length} ${count(decks.length, "deck", "decks")}` },
    { key: "quizzes", title: "Practice quizzes", href: quizCourse ? `/courses/${quizCourse.offering}?${query}#quizzes-title` : null, count: hub.quizzes.total,
      unit: count(hub.quizzes.total, "practice quiz", "practice quizzes"), family: "apricot", share: { done: hub.quizzes.tried, total: hub.quizzes.total, label: "practice quizzes tried" },
      detail: hub.quizzes.total ? `${hub.quizzes.tried} tried · ${hub.quizzes.total - hub.quizzes.tried} not tried yet${quizCourse && quizCourse.open ? ` · next in ${quizCourse.course}` : ""}`
        : "None published on your courses yet" },
    { key: "concepts", title: "Concepts", href: `/learning/concepts?${query}`, count: hub.concepts.total, unit: count(hub.concepts.total, "concept", "concepts"), family: "rose",
      detail: `${hub.concepts.links} ${count(hub.concepts.links, "link", "links")} between them` },
  ] : [];
  return <Chrome user={user} current={current} section="/learning">
    <PageHeader title="My learning" parent={{ href: `/?${query}`, label: "Today" }}
      context="Your own goals, study plan, saved materials, flashcards, focus sessions and reflections. Only you see them; a reflection reaches your mentor only if you share it." />

    {tiles.length > 0 && <section className="panel stack" aria-labelledby="studio-title">
      <h2 id="studio-title">Learning Studio</h2>
      <p className="meta">Your study tools in one place, with what is waiting for you now. Counts come from your current courses and your own cards and concepts.</p>
      <LearningStudio tiles={tiles} />
    </section>}

    <nav className="panel stack" aria-labelledby="tools-title">
      <h2 id="tools-title">Learning tools</h2>
      <ul className="items tool-links">
        <li><Link className="queue-detail-link" href={`/learning/suggestions?${query}`}><strong>Suggestions</strong><span className="sr-only">: </span><span className="meta">What to do next, and why</span></Link></li>
        <li><Link className="queue-detail-link" href={`/learning/recovery?${query}`}><strong>Recovery practice</strong><span className="sr-only">: </span><span className="meta">Practise an outcome you found hard</span></Link></li>
        <li><Link className="queue-detail-link" href={`/learning/concepts?${query}`}><strong>Concept map</strong><span className="sr-only">: </span><span className="meta">Link ideas, materials and goals</span></Link></li>
        <li><Link className="queue-detail-link" href={`/learning/hub?${query}`}><strong>Knowledge hub</strong><span className="sr-only">: </span><span className="meta">Collect and search your references</span></Link></li>
      </ul>
    </nav>

    <section className="panel stack" aria-labelledby="goals-title">
      <h2 id="goals-title">Goals</h2>
      {data.goals.length ? <ul className="items">{data.goals.map(g => <li key={g.id} className="row spread">
        <span>{g.done_at ? <s>{g.title}</s> : g.title}{g.target_on && <span className="meta"> · by {date.format(new Date(g.target_on))}</span>}</span>
        {g.done_at ? <span className="tag">Done</span> : <ActionForm action={learningAction} context={current} operation="goal-done" label={`Mark done: ${g.title}`} secondary>{hidden("goal", g.id)}</ActionForm>}
      </li>)}</ul> : <p className="empty-state">No goals yet.</p>}
      {trend && <GoalTrend data={trend} title="Study time per goal, week by week" />}
      <details><summary>Add a goal</summary>
        <ActionForm action={learningAction} context={current} operation="goal-add" label="Add goal">
          <label>Goal<input name="title" required maxLength={160} /></label>
          <label>Target date (optional)<input name="target" type="date" /></label>
        </ActionForm>
      </details>
    </section>

    <section className="panel stack" aria-labelledby="plan-title">
      <h2 id="plan-title">Study plan</h2>
      <p className="meta">Plan study time for the next two weeks. Only you see it; change it whenever you like.</p>
      <p><a href={`/learning/plan.ics?${query}`} download>Download to your calendar</a> <span className="meta">· a calendar file of your plan for your phone or laptop calendar; download it again after changes</span></p>
      {data.plan.length > 0 && <WorkloadBars title="Study minutes per day" rows={[...new Set(data.plan.map(b => b.day))].map(day => {
        const blocks = data.plan.filter(b => b.day === day);
        return { key: day, name: dayName.format(new Date(`${day}T00:00:00+05:30`)), parts: [
          { label: "Done", value: blocks.filter(b => b.done).reduce((n, b) => n + b.minutes, 0), family: "mint" as const },
          { label: "Planned", value: blocks.filter(b => !b.done).reduce((n, b) => n + b.minutes, 0), family: "sky" as const }] };
      })} />}
      {movable.some(b => !b.done) && <p className={studio.hint}>To move a planned block, drag it on the grid to another day or time, or use Move beside it in the list below.</p>}
      {weekStarts.map((start, i) => {
        const grid = <WeekGrid key={start} start={start} blocks={data.plan} today={todayIso}
          title={`${i ? "The 7 days after that" : "Your next 7 days"}, from ${dayName.format(new Date(`${start}T00:00:00+05:30`))}`} />;
        return movable.some(b => !b.done && inWeek(start, b.day))
          ? <PlanDrag key={start} start={start} blocks={movable} action={planMoveAction} context={{ institution: current.institution, role: current.role }}>{grid}</PlanDrag> : grid;
      })}
      {data.plan.length ? [...new Set(data.plan.map(b => b.day))].map(day => <div key={day} className="stack">
        <h3>{dayName.format(new Date(`${day}T00:00:00+05:30`))}</h3>
        <ul className="items">{data.plan.filter(b => b.day === day).map(b => <li key={b.id} className="row spread">
          <span>{b.done ? <s>{wallClock(b.start)} · {b.topic}</s> : <>{wallClock(b.start)} · {b.topic}</>} <span className="meta">· {b.minutes} min</span>
            {b.goal && <> <span className="tag">Revision</span> <span className="meta">Goal: {b.goal}</span></>}
            {b.evidence && <span className="stack">
              <span className="meta">Why: {b.evidence.note}</span>
              {b.evidence.improved ? <span><span className="tag">Evidence improved</span> <span className="meta">{b.evidence.latest}</span></span>
                : b.evidence.latest && <span className="meta">{b.evidence.latest}</span>}
            </span>}</span>
          <span className="row">{b.done ? <span className="tag">Done</span>
            : <ActionForm action={learningAction} context={current} operation="plan-done" label={`Done: ${b.topic} at ${wallClock(b.start)}`} secondary>{hidden("block", b.id)}</ActionForm>}
            <ActionForm action={learningAction} context={current} operation="plan-remove" label={`Remove: ${b.topic} at ${wallClock(b.start)}`} secondary>{hidden("block", b.id)}</ActionForm>
            {!b.done && <details><summary>Move</summary>
              <ActionForm action={planMoveAction} context={current} label={`Move: ${b.topic} at ${wallClock(b.start)}`} secondary>
                {hidden("block", b.id)}
                <label>New date<input name="day" type="date" required defaultValue={b.day} min={todayIso} max={lastDay} /></label>
                <label>New time<input name="start" type="time" required defaultValue={b.start} /></label>
              </ActionForm>
            </details>}</span>
        </li>)}</ul>
      </div>) : <p className="empty-state">No study time planned yet.</p>}
      <details><summary>Plan study time</summary>
        <ActionForm action={learningAction} context={current} operation="plan-add" label="Add to plan">
          <label>Day<input name="day" type="date" required defaultValue={todayIso} min={todayIso} /></label>
          <label>Start time<input name="start" type="time" required defaultValue="18:00" /></label>
          <label>Minutes<select name="minutes" defaultValue="45">{[30, 45, 60, 90, 120].map(m => <option key={m} value={m}>{m}</option>)}</select></label>
          <label>What you will study<input name="topic" required maxLength={120} /></label>
          {openGoals.length > 0 && <label>Revise for a goal (optional)<select name="goal">
            <option value="">General study</option>
            {openGoals.map(goal => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
          </select></label>}
        </ActionForm>
      </details>
    </section>

    <section className="panel stack" aria-labelledby="revise-title">
      <h2 id="revise-title">Revise from your results</h2>
      <p className="meta">Drawn from your own latest practice-quiz tries and published marks on the courses you are on now. Only you see them. A suggestion goes away once newer results reach {REVISION_LINE}%.</p>
      {suggestions.length ? <ul className="items">{suggestions.map(s => <li key={s.key}><article className="stack" aria-label={`Suggestion: ${s.title}`}>
        <h3>{s.kind === "outcome" ? `${s.course} · ${s.title}` : s.title} <span className="tag">{s.kind === "outcome" ? "Published marks" : "Practice quiz"}</span></h3>
        {s.detail && <p>{s.detail}</p>}
        <p>{s.evidence}</p>
        {s.planned.length > 0 && <p className="meta">In your plan: {s.planned.map(p => `${dayName.format(new Date(`${p.day}T00:00:00+05:30`))} at ${wallClock(p.start)}`).join(", ")}</p>}
        <details><summary>Schedule revision</summary>
          <ActionForm action={revisionAction} context={current} label="Add revision to plan">
            {hidden("evidence", s.key)}
            <label>Day<input name="day" type="date" required defaultValue={todayIso} min={todayIso} /></label>
            <label>Start time<input name="start" type="time" required defaultValue="18:00" /></label>
            <label>Minutes<select name="minutes" defaultValue="45">{[30, 45, 60, 90, 120].map(m => <option key={m} value={m}>{m}</option>)}</select></label>
            <label>What you will study<input name="topic" required maxLength={120} defaultValue={s.topic} /></label>
            {openGoals.length > 0 && <label>Revise for a goal (optional)<select name="goal">
              <option value="">No goal</option>
              {openGoals.map(goal => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
            </select></label>}
          </ActionForm>
        </details>
      </article></li>)}</ul> : <p className="empty-state">No suggestions right now. Your latest practice-quiz tries and published marks on your current courses are all at or above {REVISION_LINE}%.</p>}
    </section>

    <section className="panel stack" aria-labelledby="saved-title">
      <h2 id="saved-title">Saved materials</h2>
      <p className="meta">Save materials from a course page. A saved item disappears if the teacher withdraws it or you leave the course.</p>
      {data.saved.length ? <ul className="items">{data.saved.map(s => <li key={s.id} className="row spread">
        <span><a href={`/resources/${s.id}?${query}`} download>{s.title}</a> <span className="meta">· <Link href={`/courses/${s.offering}?${query}`}>{s.course}</Link></span></span>
        <ActionForm action={learningAction} context={current} operation="unsave" label={`Remove ${s.title}`} secondary>{hidden("resource", s.id)}</ActionForm>
      </li>)}</ul> : <p className="empty-state">Nothing saved yet.</p>}
    </section>

    {ladders.length > 0 && <section className="panel stack" aria-labelledby="ladder-title">
      <h2 id="ladder-title">How your courses build up</h2>
      <p className="meta">For each course you are on now, the earlier courses the college lists as needed first, from the foundation up. Only the courses themselves are linked, not individual topics.</p>
      {ladders.map(l => <PrerequisiteLadder key={l.course_id} ladder={l} href={`/courses/${l.offering}?${query}`} />)}
    </section>}

    <section className="panel stack" aria-labelledby="cards-title">
      <h2 id="cards-title">Flashcards</h2>
      <p className="meta">{due.length} due today · {data.cards.length} in {decks.length} deck{decks.length === 1 ? "" : "s"}. A card you know comes back later; one you miss comes back tomorrow.</p>
      {due.length > 0 && <ul className="items">{due.slice(0, 10).map(c => <li key={c.id}><FlipCard id={c.id} label={`Card: ${c.front}`}
        front={<p><span className="tag">{c.deck}</span> {c.front}</p>}
        back={<><p className="prose-text">{c.back}</p>
          <div className="row">
            <ActionForm action={learningAction} context={current} operation="card-review" label="I knew it">{hidden("card", c.id)}{hidden("knew", "true")}</ActionForm>
            <ActionForm action={learningAction} context={current} operation="card-review" label="Not yet" secondary>{hidden("card", c.id)}{hidden("knew", "false")}</ActionForm>
          </div></>} /></li>)}</ul>}
      {decks.length > 0 && <details><summary>Edit your decks</summary>
        {decks.map(deck => <div key={deck} className="stack">
          <h3>{deck}</h3>
          <details><summary>Rename {deck}</summary>
            <ActionForm action={learningAction} context={current} operation="deck-rename" label={`Rename deck ${deck}`}>
              {hidden("deck", deck)}<label>New deck name<input name="name" required maxLength={60} defaultValue={deck} /></label>
            </ActionForm>
          </details>
          <ul className="items">{data.cards.filter(c => c.deck === deck).map(c => <li key={c.id} className="stack">
            <details><summary>Edit card: {c.front}</summary>
              <ActionForm action={learningAction} context={current} operation="card-edit" label={`Save card: ${c.front}`}>
                {hidden("card", c.id)}
                <label>Deck<input name="deck" required maxLength={60} defaultValue={c.deck} list="learning-decks" /></label>
                <label>Front<textarea name="front" required maxLength={300} defaultValue={c.front} /></label>
                <label>Back<textarea name="back" required maxLength={600} defaultValue={c.back} /></label>
              </ActionForm>
              <ActionForm action={learningAction} context={current} operation="card-remove" label={`Remove card: ${c.front}`} secondary>{hidden("card", c.id)}</ActionForm>
            </details>
          </li>)}</ul>
        </div>)}
      </details>}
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
