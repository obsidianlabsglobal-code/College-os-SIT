import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { supportCutoffScenario, thresholdScenario } from "../../lib/department";
import { ATTAIN_PERCENT } from "../../lib/outcomes";

export default async function Decisions({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "principal") notFound();
  const proposed = Number(params.threshold ?? 75);
  const cutoff = Number(params.cutoff ?? 50);
  const [rows, support] = await Promise.all([thresholdScenario(current, proposed).then(r => r ?? []), supportCutoffScenario(current, cutoff).then(r => r ?? [])]);
  const query = workspaceQuery(current);
  const current_ = rows[0]?.current ?? null;
  return <Chrome user={user} current={current} section="/decisions">
    <PageHeader title="Decision simulation" parent={{ href: `/?${query}`, label: "Workspace" }}
      context="Compare proposed changes with current rules on the same records before deciding. Nothing here changes any record." />
    <section className="panel stack" aria-labelledby="scenario-title">
      <h2 id="scenario-title">Attendance minimum scenario</h2>
      <p className="meta">Assumptions: each student’s rate so far from each class’s latest attendance record; no future classes. Absences inside an approved exception are left out, as for student eligibility. The proposal replaces every scheme minimum. {current_ === null ? "No attendance policy is approved yet." : rows.some(r => r.scheme_rule) ? "Approved minimums include scheme rules; each section is compared with its own." : `The approved minimum is ${current_}%.`}</p>
      <form method="get" className="row" aria-label="Scenario">
        {[...new URLSearchParams(query)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input type="hidden" name="cutoff" value={cutoff} />
        <label>Proposed minimum (%)<input name="threshold" type="number" min={1} max={100} defaultValue={proposed} required /></label>
        <button className="button secondary">Compare</button>
      </form>
      {rows.length ? <><ul className="items only-phone">{rows.map(r => <li key={`${r.course}|${r.section}`} className="stack"><strong>{r.course} · {r.section}</strong>
        <span className="meta">{r.measured} with records · below approved {r.below_current ?? "—"} · below proposed {r.below_proposed}</span></li>)}</ul>
      <div className="table-scroll only-laptop" role="region" aria-label="Scenario results" tabIndex={0}><table>
        <thead><tr><th scope="col">Course · section</th><th scope="col">Students with records</th><th scope="col">Below approved</th><th scope="col">Below proposed ({proposed}%)</th></tr></thead>
        <tbody>{rows.map(r => <tr key={`${r.course}|${r.section}`}><th scope="row">{r.course} · {r.section}</th><td>{r.measured}</td>
          <td>{r.below_current ?? "—"}</td><td>{r.below_proposed}</td></tr>)}</tbody>
      </table></div></> : <p>No attendance has been recorded yet.</p>}
    </section>
    <section className="panel stack" aria-labelledby="support-title">
      <h2 id="support-title">Extra support cut-off scenario</h2>
      <p className="meta">Assumptions: each student’s average of their latest published results in the course so far; unpublished marks and future assessments are not counted. The current line is the {ATTAIN_PERCENT}% outcome attainment rule.</p>
      <form method="get" className="row" aria-label="Support scenario">
        {[...new URLSearchParams(query)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input type="hidden" name="threshold" value={proposed} />
        <label>Proposed cut-off (%)<input name="cutoff" type="number" min={1} max={100} defaultValue={cutoff} required /></label>
        <button className="button secondary">Compare</button>
      </form>
      {support.length ? <><ul className="items only-phone">{support.map(r => <li key={`${r.course}|${r.section}`} className="stack"><strong>{r.course} · {r.section}</strong>
        <span className="meta">{r.assessed} with results · below {ATTAIN_PERCENT}% {r.below_line} · below proposed {r.below_proposed}</span></li>)}</ul>
      <div className="table-scroll only-laptop" role="region" aria-label="Support scenario results" tabIndex={0}><table>
        <thead><tr><th scope="col">Course · section</th><th scope="col">Students with results</th><th scope="col">Below {ATTAIN_PERCENT}%</th><th scope="col">Below proposed ({cutoff}%)</th></tr></thead>
        <tbody>{support.map(r => <tr key={`${r.course}|${r.section}`}><th scope="row">{r.course} · {r.section}</th><td>{r.assessed}</td>
          <td>{r.below_line}</td><td>{r.below_proposed}</td></tr>)}</tbody>
      </table></div></> : <p>No results have been published yet.</p>}
    </section>
  </Chrome>;
}
