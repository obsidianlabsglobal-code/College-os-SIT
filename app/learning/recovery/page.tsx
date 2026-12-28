import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { recoveryAction } from "../../actions/learning-tools";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { myRecoveries, RECOVERY_LINE, recoveryGaps } from "../../../lib/learning-recovery";
import { Meter } from "../../experience/design-charts";
import { RecoveryTrajectory } from "../../experience/learning-charts";
import { localeDateFormat } from "../../../lib/locale-format";

const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;
const date = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });
const stateLabel = { practising: "Practising", reassessing: "Ready to reassess", completed: "Completed", stopped: "Stopped" } as const;
const sourceLabel = { assessment: "published marks", quiz: "practice quizzes" } as const;

export const metadata = { title: "Recovery practice" };

// PL-013: pick a gap from your own evidence, practise, reassess; your before and after stay private.
export default async function RecoveryPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "student") notFound();
  const [gaps, records] = await Promise.all([recoveryGaps(current), myRecoveries(current)]);
  const query = workspaceQuery(current);
  return <Chrome user={user} current={current} section="/learning">
    <PageHeader title="Recovery practice" parent={{ href: `/learning?${query}`, label: "My learning" }}
      context={`Pick an outcome where your evidence is below ${RECOVERY_LINE}%, practise questions your teachers wrote for it, then check yourself on different questions. Your results are private to you and never change your marks.`} />

    <section className="panel stack" aria-labelledby="gaps-title">
      <h2 id="gaps-title">Outcomes to work on</h2>
      {gaps.length ? <ul className="items">{gaps.map(g => <li key={`${g.offering_id}:${g.outcome_id}`} id={`gap-${g.outcome_id}`}><article className="stack" aria-label={`${g.course} ${g.code}`}>
        <h3>{g.course} · {g.code}</h3>
        <p>{g.statement}</p>
        <Meter value={g.before} max={100} target={RECOVERY_LINE} family="rose" label={`${g.code}: ${g.before}% of ${RECOVERY_LINE}%`} />
        <p className="meta">Your evidence: {g.before}% from {sourceLabel[g.source]}
          {g.assessment_percent !== null && g.source !== "assessment" && ` · published marks ${g.assessment_percent}%`}
          {g.quiz_percent !== null && g.source !== "quiz" && ` · practice quizzes ${g.quiz_percent}%`}</p>
        {g.open ? <Link className="button" href={`/learning/recovery/${g.open}?${query}`}>Continue practice</Link>
          : g.pool >= 2 ? <ActionForm action={recoveryAction} context={current} operation="start" label={`Start practice for ${g.code}`}>{hidden("offering", g.offering_id)}{hidden("outcome", g.outcome_id)}</ActionForm>
            : <p className="meta">Your teacher has not added enough practice questions for this outcome yet.</p>}
      </article></li>)}</ul> : <p className="empty-state">No outcome is below {RECOVERY_LINE}% in your current evidence.</p>}
    </section>

    <section className="panel stack" aria-labelledby="records-title">
      <h2 id="records-title">Your practice record</h2>
      {records.length ? <>
        <RecoveryTrajectory line={RECOVERY_LINE} title="Before, practice and check, per outcome" items={records.slice(0, 12).map(r => ({ id: r.id, label: `${r.course} · ${r.code}`,
          href: `/learning/recovery/${r.id}?${query}`, before: r.before_percent,
          practice: r.practice_total ? Math.round(100 * (r.practice_score ?? 0) / r.practice_total) : null, after: r.after_percent }))} />
        <ul className="items only-phone">{records.map(r => <li key={r.id} className="stack">
          <div className="row spread"><Link href={`/learning/recovery/${r.id}?${query}`}>{r.course} · {r.code}</Link><span className="tag">{stateLabel[r.state]}</span></div>
          <p className="meta">Before {r.before_percent}% · practice {r.practice_total ? `${r.practice_score} of ${r.practice_total}` : "not yet"} · check {r.after_total ? `${r.after_score} of ${r.after_total} (${r.after_percent}%)` : "not yet"} · started {date.format(r.started_at)}</p>
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Your practice record">
          <thead><tr><th scope="col">Outcome</th><th scope="col">State</th><th scope="col">Before</th><th scope="col">Practice</th><th scope="col">Check</th><th scope="col">Started</th></tr></thead>
          <tbody>{records.map(r => <tr key={r.id}><td><Link href={`/learning/recovery/${r.id}?${query}`}>{r.course} · {r.code}</Link></td><td>{stateLabel[r.state]}</td>
            <td>{r.before_percent}%</td><td>{r.practice_total ? `${r.practice_score} of ${r.practice_total}` : "—"}</td>
            <td>{r.after_total ? `${r.after_score} of ${r.after_total} (${r.after_percent}%)` : "—"}</td><td>{date.format(r.started_at)}</td></tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No practice yet.</p>}
    </section>
  </Chrome>;
}
