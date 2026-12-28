import Link from "next/link";
import { Chrome } from "../chrome";
import { PageHeader } from "../page-header";
import { experimentsFor, measurements } from "../../lib/innovation/runtime";
import { campusEcosystem } from "../../lib/campus-ecosystem";
import { viewerLocale } from "../../lib/locale-format";
import { EcosystemNetwork, ResultMini } from "../experience/campus3-charts";

const decisionLabel: Record<string, string> = { retain: "Decision: keep the idea", revise: "Decision: revise the idea", stop: "Decision: stop the idea" };
import { account, scope, workspaceQuery } from "../../lib/scope";

export const metadata = { title: "Innovation lab" };

export default async function Innovation({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  const list = experimentsFor(current.role);
  // Row 367: each card's status and its latest result, from the measurements this role may already read (measurements()
  // returns nothing for a role that only joins). Row 413: the campus ecosystem network for leadership roles.
  const [history, ecosystem] = await Promise.all([Promise.all(list.map(item => measurements(current, item.key, 6))), campusEcosystem(current)]);
  const day = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  return <Chrome user={user} current={current} section="/">
    <PageHeader title="Innovation lab" context="Ideas the college is testing. Each one compares a new way of working with how things work today, using records you can already see. Nothing here is proven until a person decides." />
    {!list.length && <section className="panel"><p>No experiments are open to this workspace.</p></section>}
    {list.length > 0 && <section className="panel stack" aria-labelledby="experiments-title">
      <h2 id="experiments-title">Experiments</h2>
      <ul className="grid listing-grid agent-list">
        {list.map((item, n) => { const runs = history[n], last = runs[0], first = last?.result.comparisons.find(c => c.baseline.value !== null && c.prototype.value !== null);
          const measures = (item.roles as readonly string[]).includes(current.role);
          return <li key={item.id} className="stack listing-card">
          <h3><Link href={`/innovation/${item.key}?${query}`}>{item.label}</Link></h3>
          <p className="meta">{item.hypothesis}</p>
          {measures && <p className="meta">{last ? `${runs.length === 6 ? "6 or more measurements" : `${runs.length} ${runs.length === 1 ? "measurement" : "measurements"}`} · last ${day.format(last.created_at)} · ${last.sample_size} records`
            : "Not measured yet"}{last?.decision ? ` · ${decisionLabel[last.decision] ?? last.decision}` : ""}</p>}
          {first && <ResultMini measure={first.measure} today={first.baseline.value} next={first.prototype.value} unit={first.baseline.unit || first.prototype.unit} better={first.better} />}
          {item.participation && (item.participation.roles as readonly string[]).includes(current.role) && <p><span className="tag">Open to join</span></p>}
          {item.mode === "model" && <p><span className="tag tag-attention">Part of it needs an approved AI model</span></p>}
        </li>; })}
      </ul>
    </section>}
    {ecosystem && <section className="panel stack" aria-labelledby="ecosystem-title">
      <h2 id="ecosystem-title">Campus ecosystem</h2>
      <p className="meta">{current.role === "hod" ? "Your departments: classes, the teachers on their subjects and linked clubs." : `Departments, classes, the teachers on their subjects and clubs${ecosystem.routes.length ? ", with bus routes" : ""}, from current records.`}</p>
      <EcosystemNetwork title="How the campus connects" data={ecosystem} />
    </section>}
  </Chrome>;
}
