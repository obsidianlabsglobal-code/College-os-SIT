import Link from "next/link";
import { Chrome } from "../chrome";
import { PageHeader } from "../page-header";
import { experimentsFor } from "../../lib/innovation/runtime";
import { account, scope, workspaceQuery } from "../../lib/scope";

export default async function Innovation({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  const list = experimentsFor(current.role);
  return <Chrome user={user} current={current} section="/">
    <PageHeader title="Innovation lab" context="Ideas the college is testing. Each one compares a new way of working with how things work today, using records you can already see. Nothing here is proven until a person decides." />
    {!list.length && <section className="panel"><p>No experiments are open to this workspace.</p></section>}
    {list.length > 0 && <section className="panel stack" aria-labelledby="experiments-title">
      <h2 id="experiments-title">Experiments</h2>
      <ul className="grid listing-grid agent-list">
        {list.map(item => <li key={item.id} className="stack listing-card">
          <h3><Link href={`/innovation/${item.key}?${query}`}>{item.label}</Link></h3>
          <p className="meta">{item.hypothesis}</p>
          {item.participation && (item.participation.roles as readonly string[]).includes(current.role) && <p><span className="tag">Open to join</span></p>}
          {item.mode === "model" && <p><span className="tag tag-attention">Part of it needs an approved AI model</span></p>}
        </li>)}
      </ul>
    </section>}
  </Chrome>;
}
