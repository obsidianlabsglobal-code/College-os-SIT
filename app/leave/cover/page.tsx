import { notFound } from "next/navigation";
import { Chrome } from "../../chrome";
import { DoneNotice } from "../../done-notice";
import { ActionForm } from "../../forms";
import { PageHeader } from "../../page-header";
import { leaveAction } from "../../actions/leave";
import { account, scope, workspaceQuery, workspaces } from "../../../lib/scope";
import { coverPlan } from "../../../lib/staff-leave";
import { formatters, stateLabel } from "../leave-card";
import styles from "../leave.module.css";

export const metadata = { title: "Cover for a teacher on leave" };

// HOD: choose who takes each class of one approved leave or absence. Only teachers of the department who are free at that time
// (no class of their own, no other cover, not on leave) are offered; the choice is checked again when it is saved.
export default async function Cover({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const [user, current] = await Promise.all([account(), scope(params.institution, params.role)]);
  if (current.role !== "hod") notFound();
  const workspace = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role);
  const plan = workspace && params.leave ? await coverPlan(current, params.leave) : null;
  if (!workspace || !plan) notFound();
  const f = formatters(workspace.timezone);
  const query = workspaceQuery(current);
  const dates = `${f.day(plan.starts_on)}${plan.ends_on !== plan.starts_on ? ` – ${f.day(plan.ends_on)}` : ""}${plan.half_day ? " (half day)" : ""}`;
  return <Chrome user={user} current={current} section="/leave"><div className={styles.page}>
    <PageHeader title={`Cover for ${plan.teacher}`} parent={{ href: `/leave?${query}`, label: "Leave" }}
      context={`${plan.kind} · ${dates}. Choose who takes each class. They are told in the app, see the class on their Today and can record its attendance.`} />
    <DoneNotice done={params.done} messages={{ absence: "Absence recorded. Choose who takes each class.", covered: "Substitute set and told in the app.",
      uncovered: "Cover removed. The class is back with its own teacher." }} />
    {plan.state !== "approved" ? <section className="panel"><p className="empty-state">This leave is {stateLabel[plan.state].toLowerCase()}. Cover can be arranged once it is approved.</p></section>
      : <section className="panel stack" aria-labelledby="classes-title">
        <h2 id="classes-title">Classes in these dates ({plan.classes.length})</h2>
        {plan.classes.length ? <ul className={styles.cards}>{plan.classes.map(c => <li key={c.id} className={styles.card} data-state={c.substitute ? "approved" : "pending"}>
          <h3>{c.course} · {c.section}</h3>
          <p className="meta">{f.time.format(c.start)}</p>
          <p>{c.substitute ? <span className="tag">Taken by {c.substitute}</span> : c.ended ? <span className="meta">{c.state === "conducted" ? "Held, attendance recorded" : "Already over"}</span>
            : <span className="tag tag-attention">No cover yet</span>}</p>
          {!c.ended && (c.free.length ? <ActionForm action={leaveAction} context={current} operation="cover" label={c.substitute ? "Change substitute" : "Set substitute"}>
            <input type="hidden" name="leave" value={plan.id} /><input type="hidden" name="session" value={c.id} />
            <label>Free teacher<select name="substitute" required defaultValue=""><option value="" disabled>Choose</option>
              {c.free.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          </ActionForm> : <p className="meta">No other teacher of your department is free at this time.</p>)}
          {c.substitute && !c.ended && <ActionForm action={leaveAction} context={current} operation="uncover" label="Remove cover" secondary>
            <input type="hidden" name="leave" value={plan.id} /><input type="hidden" name="session" value={c.id} />
          </ActionForm>}
        </li>)}</ul> : <p className="empty-state">{plan.teacher} has no classes in these dates.</p>}
      </section>}
  </div></Chrome>;
}
