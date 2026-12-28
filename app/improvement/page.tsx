import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { planningAction } from "../actions/planning";
import { leadershipAction } from "../actions/leadership";
import { oversightAction } from "../actions/oversight";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { actionMeasures, actionOwners, improvementActions } from "../../lib/improvement";
import { linkableGoals } from "../../lib/improvement-plans";
import { viewerLocale } from "../../lib/locale-format";
import { KanbanBoard } from "../experience/design-charts";

export const metadata = { title: "Improvement actions" };

export default async function Improvement({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role === "student") notFound();
  const [rows, owners, goals] = await Promise.all([improvementActions(current), actionOwners(current), linkableGoals(current)]);
  const measures = actionMeasures(rows);
  const query = workspaceQuery(current);
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  return <Chrome user={user} current={current} section="/improvement">
    <PageHeader title="Improvement actions" parent={{ href: `/?${query}`, label: "Today" }}
      context="Each action has one owner, a measure of success and a due date. Only the owner records progress or closes it." />
    <p><Link className="touch" href={`/improvement/plans?${query}`}>Improvement plans and progress against them</Link></p>
    <section className="panel" aria-label="Action measures">
      <dl className="metrics"><div><dt>Open</dt><dd>{measures.open}</dd></div><div><dt>Overdue</dt><dd>{measures.overdue}</dd></div>
        <div><dt>Done</dt><dd>{measures.done}</dd></div><div><dt>Done on time</dt><dd>{measures.onTime}</dd></div>
        <div><dt>Milestones met</dt><dd>{measures.milestonesMet} of {measures.milestones}</dd></div><div><dt>Milestones met on time</dt><dd>{measures.milestonesOnTime}</dd></div>
        <div><dt>Milestones overdue</dt><dd>{measures.milestonesOverdue}</dd></div></dl>
    </section>
    {owners.length > 0 && <section className="panel stack" aria-labelledby="new-action">
      <h2 id="new-action">{current.role === "principal" ? "New institution action" : "New department action"}</h2>
      <ActionForm action={planningAction} context={current} operation="action-create" label="Create action">
        <label>Action<input name="title" required maxLength={160} /></label>
        <label>How success is measured<input name="measure" required maxLength={500} /></label>
        <label>Owner<select name="owner" required defaultValue=""><option value="" disabled>Choose</option>
          {owners.map(o => <option key={`${o.id}|${o.department ?? ""}`} value={`${o.id}|${o.department ?? ""}`}>{o.label}</option>)}</select></label>
        <label>Due<input name="due" type="date" required /></label>
        {goals.length > 0 && <label>Plan goal it delivers<select name="goal" defaultValue=""><option value="">Not part of a plan</option>
          {goals.map(g => <option key={g.goal} value={`${g.plan}|${g.goal}`}>{g.label}</option>)}</select></label>}
      </ActionForm>
    </section>}
    <section className="panel stack" aria-labelledby="actions-title">
      <h2 id="actions-title">Actions</h2>
      <KanbanBoard label="Actions by state" columns={[
        { key: "overdue", title: "Overdue", family: "rose", cards: rows.filter(a => a.state === "open" && a.overdue).map(a => ({ id: `action-${a.id}`, title: a.title, meta: `Due ${a.due_on} · ${a.owner}`, progress: a.progress })) },
        { key: "open", title: "In progress", family: "sky", cards: rows.filter(a => a.state === "open" && !a.overdue).map(a => ({ id: `action-${a.id}`, title: a.title, meta: `Due ${a.due_on} · ${a.owner}`, progress: a.progress })) },
        { key: "done", title: "Done", family: "mint", cards: rows.filter(a => a.state === "done").map(a => ({ id: `action-${a.id}`, title: a.title, meta: a.owner })) },
        { key: "dropped", title: "Dropped", family: "lavender", cards: rows.filter(a => a.state !== "open" && a.state !== "done").map(a => ({ id: `action-${a.id}`, title: a.title, meta: a.owner })) },
      ]} />
      {rows.length ? <ul className="items">{rows.map(a => <li key={a.id} id={`action-${a.id}`}><article aria-label={a.title} className="stack">
        <div className="row spread"><h3>{a.title}</h3><span className={a.overdue ? "tag tag-attention" : "tag"}>
          {a.state === "open" ? (a.overdue ? "Overdue" : `${a.progress}%`) : a.state === "done" ? "Done" : "Dropped"}</span></div>
        <p className="meta">{a.department ?? "Institution"} · Owner {a.owner} · Due {a.due_on}</p>
        <p>Measure: {a.measure}</p>
        {a.plan && <p className="meta">Plan: {a.plan} · {a.goal}</p>}
        {!a.plan_id && a.state === "open" && a.created_by === current.account && goals.length > 0 && <details><summary className="touch">Link to a plan goal</summary>
          <ActionForm action={oversightAction} context={current} operation="plan-link" label="Link to plan">
            <input type="hidden" name="action" value={a.id} />
            <label>Plan goal<select name="goal" required defaultValue=""><option value="" disabled>Choose</option>
              {goals.map(g => <option key={g.goal} value={`${g.plan}|${g.goal}`}>{g.label}</option>)}</select></label>
          </ActionForm></details>}
        {a.milestones.length > 0 && <section className="stack" aria-label={`Milestones for ${a.title}`}><h4>Milestones</h4>
          <ul className="items nx-timeline">{a.milestones.map(m => <li key={m.id} className="row spread">
            <span><strong>{m.title}</strong> · Due {m.due_on}{m.done_on ? ` · Met ${m.done_on}` : ""}</span>
            <span className="row"><span className={m.overdue ? "tag tag-attention" : "tag"}>{m.done_on ? (m.on_time ? "Met on time" : "Met late") : m.overdue ? "Overdue" : "Pending"}</span>
              {!m.done_on && a.owner_id === current.account && a.state === "open" && <ActionForm action={leadershipAction} context={current} operation="milestone-done" label="Mark met" secondary>
                <input type="hidden" name="milestone" value={m.id} /></ActionForm>}</span>
          </li>)}</ul></section>}
        {a.state === "open" && (a.owner_id === current.account || a.created_by === current.account) && <details><summary className="touch">Add a milestone</summary>
          <ActionForm action={leadershipAction} context={current} operation="milestone-add" label="Add milestone">
            <input type="hidden" name="action" value={a.id} />
            <label>Milestone<input name="title" required maxLength={160} /></label>
            <label>Milestone date<input name="due" type="date" required max={a.due_on} /></label>
          </ActionForm></details>}
        {a.updates.length > 0 && <ul className="items">{a.updates.map((u, n) => <li key={n} className="meta">{when.format(new Date(u.created_at))} · {u.author} · {u.progress}% — {u.note}</li>)}</ul>}
        {a.owner_id === current.account && a.state === "open" && <ActionForm action={planningAction} context={current} operation="action-update" label="Record progress">
          <input type="hidden" name="action" value={a.id} />
          <label>Progress (%)<input name="progress" type="number" min={0} max={100} required defaultValue={a.progress} /></label>
          <label>Update<textarea name="note" required maxLength={1000} /></label>
          <label>Close<select name="close" defaultValue=""><option value="">Keep open</option><option value="done">Mark done</option><option value="dropped">Drop</option></select></label>
        </ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No improvement actions.</p>}
    </section>
  </Chrome>;
}
