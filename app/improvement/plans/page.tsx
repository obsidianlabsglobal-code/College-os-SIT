import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { oversightAction } from "../../actions/oversight";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { improvementPlans, planDepartments, type Plan, type PlanMeasures } from "../../../lib/improvement-plans";
import { ObjectiveTree } from "../../experience/design-charts";

const stateLabel: Record<Plan["state"], string> = { submitted: "Awaiting the principal", approved: "Approved", returned: "Returned for changes" };
const GOAL_ROWS = 5;

function GoalFields({ plan }: { plan?: Plan }) {
  return <>{Array.from({ length: GOAL_ROWS }, (_, n) => {
    const goal = plan?.goals[n];
    return <fieldset key={n} className="stack" style={{ minWidth: 0 }}><legend>Goal {n + 1}{n === 0 ? "" : " (optional)"}</legend>
      <label>Goal<input name={`goal${n + 1}`} required={n === 0} maxLength={300} defaultValue={goal?.goal} /></label>
      <label>Target<input name={`target${n + 1}`} required={n === 0} maxLength={300} defaultValue={goal?.target} /></label>
    </fieldset>;
  })}</>;
}

function Measures({ m, label }: { m: PlanMeasures; label: string }) {
  return <dl className="metrics" aria-label={label}>
    <div><dt>Actions</dt><dd>{m.actions}</dd></div><div><dt>Open</dt><dd>{m.open}</dd></div><div><dt>Overdue</dt><dd>{m.overdue}</dd></div>
    <div><dt>Done on time</dt><dd>{m.on_time} of {m.done}</dd></div><div><dt>Milestones met</dt><dd>{m.milestones_met} of {m.milestones}</dd></div>
    <div><dt>Milestones met on time</dt><dd>{m.milestones_on_time}</dd></div><div><dt>Milestones overdue</dt><dd>{m.milestones_overdue}</dd></div>
  </dl>;
}

export const metadata = { title: "Improvement plans" };

/** LE-011: improvement plans the principal approves, measured through the actions that deliver each goal. */
export default async function ImprovementPlans({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role === "student") notFound();
  const [plans, departments] = await Promise.all([improvementPlans(current), planDepartments(current)]);
  const query = workspaceQuery(current);
  const drafter = current.role === "admin" || (current.role === "hod" && departments.length > 0);
  const waiting = current.role === "principal" ? plans.filter(p => p.state === "submitted") : [];
  return <Chrome user={user} current={current} section="/improvement">
    <PageHeader title="Improvement plans" parent={{ href: `/improvement?${query}`, label: "Improvement actions" }}
      context="The office or a department head drafts a plan with goals and targets; the principal approves it. Each goal is measured through the actions that deliver it." />
    {drafter && <section className="panel stack" aria-labelledby="draft-title">
      <h2 id="draft-title">Draft a plan</h2>
      <ActionForm action={oversightAction} context={current} operation="plan-draft" label="Send to the principal">
        <label>Plan title<input name="title" required maxLength={160} /></label>
        <label>Purpose<textarea name="purpose" required maxLength={1000} /></label>
        <label>Department<select name="department" required={current.role === "hod"} defaultValue={current.role === "hod" ? departments[0]?.id : ""}>
          {current.role === "admin" && <option value="">Whole college</option>}
          {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Starts<input name="starts" type="date" required /></label>
        <label>Ends<input name="ends" type="date" required /></label>
        <GoalFields />
      </ActionForm>
    </section>}
    {waiting.length > 0 && <section className="panel stack" aria-labelledby="waiting-title">
      <h2 id="waiting-title">Awaiting your decision</h2>
      <ul className="items">{waiting.map(p => <li key={p.id} id={`item-${p.id}`}><article className="stack" aria-label={`Decide ${p.title}`}>
        <h3>{p.title}</h3><p>{p.purpose}</p>
        <p className="meta">{p.department ?? "Whole college"} · {p.starts_on} to {p.ends_on} · Version {p.revision} · Sent by {p.submitted_by}</p>
        <ol className="items">{p.goals.map(g => <li key={g.id}><strong>{g.goal}</strong> · Target: {g.target}</li>)}</ol>
        <ActionForm action={oversightAction} context={current} operation="plan-decide" label="Record decision">
          <input type="hidden" name="plan" value={p.id} /><input type="hidden" name="revision" value={p.revision} />
          <label>Decision<select name="decision" defaultValue="approve"><option value="approve">Approve</option><option value="return">Return for changes</option></select></label>
          <label>Reason (needed to return)<input name="reason" maxLength={500} /></label>
        </ActionForm>
      </article></li>)}</ul>
    </section>}
    <section className="panel stack" aria-labelledby="plans-title">
      <h2 id="plans-title">Plans</h2>
      <ObjectiveTree title="Plans, their goals and actions done" plans={plans.map(p => ({ id: p.id, title: p.title, state: p.state,
        goals: p.goals.map(g => ({ id: g.id, position: g.position, goal: g.goal, actions: g.measures.actions, done: g.measures.done, overdue: g.measures.overdue })) }))} />
      {plans.length ? <ul className="items">{plans.map(p => <li key={p.id}><article className="stack" aria-label={p.title}>
        <div className="row spread"><h3>{p.title}</h3><span className={p.state === "approved" ? "tag" : "tag tag-attention"}>
          {stateLabel[p.state]}{p.state === "approved" ? (p.in_period ? " · in its period" : " · outside its period") : ""}</span></div>
        <p>{p.purpose}</p>
        <p className="meta">{p.department ?? "Whole college"} · {p.starts_on} to {p.ends_on} · Version {p.revision} · Drafted by {p.drafted_by}
          {p.decided_by ? ` · ${p.decided_by}${p.decision_reason ? `: ${p.decision_reason}` : ""}` : ""}</p>
        {p.state === "approved" && <Measures m={p.measures} label={`Progress on ${p.title}`} />}
        <ul className="items only-phone" aria-label={`Goals of ${p.title}`}>{p.goals.map(g => <li key={g.id} className="stack">
          <strong>Goal {g.position}: {g.goal}</strong><span className="meta">Target: {g.target}</span>
          {p.state === "approved" && <span className="meta">{g.measures.actions} actions · {g.measures.open} open · {g.measures.overdue} overdue · {g.measures.on_time} of {g.measures.done} done on time · milestones met {g.measures.milestones_met} of {g.measures.milestones}</span>}
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label={`Goals and progress for ${p.title}`}>
          <thead><tr><th scope="col">Goal</th><th scope="col">Target</th><th scope="col">Actions</th><th scope="col">Open</th><th scope="col">Overdue</th>
            <th scope="col">Done on time</th><th scope="col">Milestones met</th></tr></thead>
          <tbody>{p.goals.map(g => <tr key={g.id}><td>{g.position}. {g.goal}</td><td>{g.target}</td><td>{g.measures.actions}</td><td>{g.measures.open}</td>
            <td>{g.measures.overdue}</td><td>{g.measures.on_time} of {g.measures.done}</td><td>{g.measures.milestones_met} of {g.measures.milestones}</td></tr>)}</tbody>
        </table></div>
        {p.can_revise && <details><summary className="touch">Revise and send again</summary>
          <ActionForm action={oversightAction} context={current} operation="plan-revise" label="Send revised plan">
            <input type="hidden" name="plan" value={p.id} /><input type="hidden" name="revision" value={p.revision} />
            <label>Plan title<input name="title" required maxLength={160} defaultValue={p.title} /></label>
            <label>Purpose<textarea name="purpose" required maxLength={1000} defaultValue={p.purpose} /></label>
            <label>Starts<input name="starts" type="date" required defaultValue={p.starts_on} /></label>
            <label>Ends<input name="ends" type="date" required defaultValue={p.ends_on} /></label>
            <GoalFields plan={p} />
          </ActionForm></details>}
      </article></li>)}</ul> : <p className="empty-state">No improvement plans to show.</p>}
      <p><Link className="touch" href={`/improvement?${query}`}>Back to improvement actions</Link></p>
    </section>
  </Chrome>;
}
