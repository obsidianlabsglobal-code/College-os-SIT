import { actionLabel } from "../../lib/labels";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { automation } from "../actions/automation";
import { MANY_ALERTS, nightForecast } from "../../lib/night-forecast";
import { automationOverview } from "../../lib/automation";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { SegmentedBar } from "../experience/segmented-bar";
import styles from "./automation.module.css";
import { localeDateFormat } from "../../lib/locale-format";
import { RuleFlow } from "../experience/campus3-charts";

const authority: Record<string, string> = { L0: "Read only", L1: "Prepares drafts only", L2: "Runs after confirmation", L3: "Pre-authorized, low risk" };
const workflows: Record<string, string> = { attendance: "Attendance communication", assignments: "Assignment coordination",
  results: "Results communication", requests: "Administrative requests", timetable: "Timetable change coordination", cases: "Cases and grievances", sports: "Sports team decisions",
  partnerships: "Industry agreements", notices: "College notices" };
const stateLabel: Record<string, string> = { active: "Active", paused: "Paused · work is held", disabled: "Disabled · new events ignored" };
// Row 355: the checks each stored rule passes before its action, in words (never the exact status tag text above).
const stateCheck: Record<string, string> = { active: "Rule switched on", paused: "Rule paused, so work waits", disabled: "Rule switched off, so events are ignored" };

export const metadata = { title: "Automation Centre" };

export default async function AutomationCentre({ searchParams }: { searchParams: Promise<{ institution?: string; role?: string }> }) {
  const [selection, user] = await Promise.all([searchParams, account()]);
  const current = await scope(selection.institution, selection.role);
  const overview = await automationOverview(current);
  if (!overview) notFound();
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const { health, alerts } = overview;
  const waiting = [alerts.now_waiting && `${alerts.now_waiting} going out next`, alerts.night_waiting && `${alerts.night_waiting} for the night run`].filter(Boolean).join(" · ");
  const wait = health.oldest_wait_seconds;
  // A reminder set for a later hour is not in the count of what waits now, but it goes out tonight all the same.
  const forecast = await nightForecast(current.institution), tonight = alerts.night_waiting || forecast.students ? forecast : null;
  // A rule whose group has no name here still shows, so none can be missed again (PR-027).
  const groups = [...new Set([...Object.keys(workflows), ...overview.rules.map(rule => rule.workflow)])].map(key => [key, overview.rules.filter(rule => rule.workflow === key)] as const);
  return <Chrome user={user} current={current} section="/automation">
    <PageHeader title="Automation Centre" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }} />
    <section className="panel stack" aria-labelledby="alerts-title">
      <h2 id="alerts-title">When alerts go out</h2>
      <p>{!alerts.college_on ? <><strong>Once a night.</strong> Your office switched quick alerts off. People see an alert the next morning.</>
        : !alerts.server_on ? <><strong>Once a night.</strong> Quick alerts are switched off for this server. People see an alert the next morning.</>
        : alerts.quick ? <><strong>Right after a change, usually within a minute.</strong> From 9 PM to 7 AM no phone rings for a notice or a reminder. Phones get those after 7 AM.</>
        : <><strong>Not right away at the moment.</strong> Quick alerts are on, but this server has not sent them yet or is behind. The night run sends what is left.</>}</p>
      <dl className="metrics" aria-label="Alerts">
        <div><dt>Last alert sent</dt><dd>{alerts.last_sent ? when.format(alerts.last_sent) : "None yet"}</dd></div>
        <div><dt>Alerts waiting</dt><dd>{alerts.now_waiting + alerts.night_waiting}{waiting && <span className="meta"> {waiting}</span>}</dd></div>
        <div><dt>Phone alerts waiting</dt><dd>{alerts.phones_waiting}</dd></div>
        {tonight && <div><dt>Most waiting for one student</dt><dd>{tonight.most}</dd></div>}
      </dl>
      {tonight && <p>{!tonight.students ? "Nothing that waits for tonight's run is for a student." : `Tonight's run has at most ${tonight.most} waiting ${tonight.most === 1 ? "alert" : "alerts"} for one student, and reaches at most ${tonight.students} ${tonight.students === 1 ? "student" : "students"}.`} Reminders of a fee, a library book or low attendance come on top.
        {tonight.over > 0 && <> <strong>{tonight.over} of them would get more than {MANY_ALERTS}.</strong> Look at what is waiting below. Pause rule keeps it; Disable rule, then Resume rule, throws it away.</>}</p>}
      {current.role === "admin" && <ActionForm key={String(alerts.college_on)} action={automation} context={current} operation="quick-alerts" secondary
        label={alerts.college_on ? "Send alerts only at night" : "Send alerts right away"} confirmationTitle="Hold alerts for the night" confirmationLabel="Yes, only at night"
        confirmation={alerts.college_on ? "A cancelled class or a new notice is then announced the next morning, in the app. You can switch it back here."
          : undefined}>
        <input type="hidden" name="state" value={alerts.college_on ? "off" : "on"} />
      </ActionForm>}
    </section>
    <p className={styles.worker} data-live={overview.workerLive || undefined} role="status">
      {overview.workerOnTimer && !overview.workerLive ? <><strong>Automatic jobs run on a timer</strong>{` · last run ${when.format(overview.workerSeenAt!)}. `}
        {alerts.quick ? "The night run does the rest: reminders, clean-up and anything left over." : "This server runs it at set times, not all day, so alerts prepared here can arrive hours later, often the next morning."}</> : <>
      <strong>{overview.workerLive ? "Automatic jobs are running" : "Automatic jobs are not running"}</strong>
      {!overview.workerLive && alerts.quick ? " · That is normal here: alerts go out right after a change, and a night run does the rest."
        : overview.workerLive ? ` · last check-in ${when.format(overview.workerSeenAt!)}` : overview.workerSeenAt
        ? ` · last seen ${when.format(overview.workerSeenAt)}. New jobs wait in line until it starts again.`
        : " · Nothing has run yet. New jobs wait in line until it starts."}</>}
    </p>
    <dl className="metrics" aria-label="Job health for this institution">
      <div><dt>Completed in 24 hours</dt><dd>{health.succeeded_24h}</dd></div>
      <div><dt>Oldest waiting job</dt><dd>{wait === null ? "None" : wait < 120 ? `${wait} s` : `${Math.round(wait / 60)} min`}</dd></div>
      <div><dt>Failed in 24 hours</dt><dd>{health.failed_24h}</dd></div>
      <div><dt>Needs attention</dt><dd>{overview.failures.length}</dd></div>
    </dl>

    <section className="panel stack" aria-labelledby="effort-title">
      <h2 id="effort-title">Manual effort</h2>
      <p className="meta">Reduction = (baseline − remaining human minutes per case) ÷ baseline. Remaining time includes review, corrections, exceptions and recovery.{overview.effort.some(r => r.quality === "synthetic") ? " Synthetic rehearsals are engineering estimates, not pilot results." : ""}</p>
      {overview.effort.length ? <div className="table-scroll" role="region" aria-label="Effort evidence" tabIndex={0}><table>
        <thead><tr><th scope="col">Workflow</th><th scope="col">Evidence</th><th scope="col">Baseline min/case</th><th scope="col">Remaining min/case</th><th scope="col">Reduction</th></tr></thead>
        <tbody>{overview.effort.map(row => <tr key={row.workflow + row.quality}>
          <th scope="row">{workflows[row.workflow]}</th>
          <td><span className="tag">{row.quality === "synthetic" ? "Synthetic rehearsal" : "Measured"}</span></td>
          <td>{row.baseline?.toFixed(1) ?? "—"} <span className="meta">({row.baseline_cases} cases)</span></td>
          <td>{row.post?.toFixed(1) ?? "—"} <span className="meta">({row.post_cases} cases)</span></td>
          <td>{row.reduction === null ? "Not measured" : `${row.reduction}%`}</td>
        </tr>)}</tbody>
      </table></div> : <p className="empty-state">No effort evidence recorded. Institutional baselines stay unmeasured until authorized participants time representative tasks.</p>}
    </section>

    {groups.map(([workflow, rules]) => <section key={workflow} className="panel stack" aria-labelledby={`wf-${workflow}`}>
      <h2 id={`wf-${workflow}`}>{workflows[workflow] ?? "Other"}</h2>
      <ul className={styles.rules}>{rules.map(rule => {
        const total = rule.succeeded + rule.skipped + rule.waiting + rule.scheduled + rule.dead + rule.cancelled;
        return <li key={rule.key} className={styles.rule}>
          <div className={styles.ruleHead}>
            <h3>{rule.title}</h3>
            <span className="tag" data-state={rule.state}>{stateLabel[rule.state]}</span>
          </div>
          <p className="meta">When: {actionLabel(rule.event_type)} · {rule.authority} {authority[rule.authority]} · {rule.last_run ? `last run ${when.format(rule.last_run)}` : "not run yet"}</p>
          <RuleFlow trigger={actionLabel(rule.event_type)} checks={[stateCheck[rule.state] ?? rule.state, `${authority[rule.authority] ?? rule.authority} (${rule.authority})`]}
            action={rule.title} outcome={total ? `${rule.succeeded} of ${total} runs completed` : "No runs yet"} />
          <SegmentedBar label={`${rule.title} runs`} total={total} parts={[
            { label: "completed", value: rule.succeeded, tone: 1 },
            { label: "scheduled or waiting", value: rule.scheduled + rule.waiting, tone: 2 },
            { label: "skipped or cancelled", value: rule.skipped + rule.cancelled, tone: 3 }]} rest="failed" />
          {current.role === "admin" && <div className="row">
            {(rule.state === "active" ? ["paused", "disabled"] : rule.state === "paused" ? ["active", "disabled"] : ["active"]).map(next =>
              <ActionForm key={next} action={automation} context={current} operation="rule-state" secondary
                label={next === "active" ? "Resume rule" : next === "paused" ? "Pause rule" : "Disable rule"}
                confirmation={next === "disabled" ? "Disable this rule? Waiting jobs are cancelled and new events are ignored until you resume it." : undefined}>
                <input type="hidden" name="rule" value={rule.key} /><input type="hidden" name="state" value={next} />
              </ActionForm>)}
          </div>}
        </li>;
      })}</ul>
    </section>)}

    <section className="panel stack" aria-labelledby="active-title">
      <h2 id="active-title">Waiting and running</h2>
      {overview.active.length ? <ul className={styles.rules}>{overview.active.map(job => <li key={job.id} className={styles.rule}>
        <p><strong>Job {job.id}</strong> · {overview.rules.find(rule => rule.key === job.rule_key)?.title ?? "Automation"} · {job.status === "running" ? "Running now" : `Waiting until ${when.format(job.run_after)}`}</p>
        {current.role === "admin" && <ActionForm action={automation} context={current} operation="cancel-job" label="Cancel" secondary
          confirmation="Cancel this job? A running job stops before it saves anything.">
          <input type="hidden" name="id" value={job.id} /></ActionForm>}
      </li>)}</ul> : <p className="empty-state">No jobs are waiting or running.</p>}
    </section>

    <section className="panel stack" aria-labelledby="schedules-title">
      <h2 id="schedules-title">Recurring schedules</h2>
      <ul className={styles.rules}>{overview.schedules.map(item => <li key={item.key} className={styles.rule}>
        <h3>{item.title}</h3>
        <p className="meta">Every {item.every_minutes} minutes · next run {when.format(item.next_run_at)} · {item.last_finished_at
          ? `last run ${when.format(item.last_finished_at)}, ${item.last_outcome === "failed" ? "failed and will retry" : `${item.last_count ?? 0} handled`}`
          : "not run yet"}</p>
      </li>)}</ul>
    </section>

    <section className="panel stack" aria-labelledby="failures-title">
      <h2 id="failures-title">Needs attention</h2>
      {overview.failures.length ? <ul className={styles.rules}>{overview.failures.map(job => <li key={job.id} className={styles.rule}>
        <p><strong>Job {job.id}</strong> · {job.rule_key} · stopped after {job.attempt} attempts · {job.last_error ?? "unknown error"}</p>
        {current.role === "admin" && <div className="row">
          <ActionForm action={automation} context={current} operation="retry-job" label="Retry" secondary><input type="hidden" name="id" value={job.id} /></ActionForm>
          <ActionForm action={automation} context={current} operation="cancel-job" label="Cancel" secondary><input type="hidden" name="id" value={job.id} /></ActionForm>
        </div>}
      </li>)}</ul> : <p className="empty-state">No failed jobs.</p>}
    </section>
  </Chrome>;
}
