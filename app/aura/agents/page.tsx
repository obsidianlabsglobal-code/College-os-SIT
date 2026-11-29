import Link from "next/link";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { catalogFor } from "../../../lib/aura/catalog/runtime";
import { account, scope, workspaceQuery } from "../../../lib/scope";

const areas = { student: "For your studies", faculty: "For your teaching", department: "For your department",
  leadership: "For leadership", office: "For the office", community: "For communities", campus: "For campus services" } as const;

export default async function Agents({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  const agents = catalogFor(current.role);
  const groups = [...new Set(agents.map(agent => agent.area))];
  return <Chrome user={user} current={current} section={current.role === "student" || current.role === "faculty" ? "/aura" : "/aura/agents"}>
    <PageHeader title="AURA agents" parent={current.role === "student" || current.role === "faculty" ? { href: `/aura?${query}`, label: "AURA" } : undefined}
      context="Each agent reads only records you can already open, shows where every line came from, and saves nothing until you confirm." />
    {(current.role === "admin" || current.role === "principal") && <p><Link className="button secondary" href={`/aura/studio?${query}`}>Agent studio: how each agent is configured</Link></p>}
    {(current.role === "admin" || current.role === "principal") && <p className="row"><Link className="button secondary" href={`/aura/spend?${query}`}>AI spending</Link>
      <Link className="button secondary" href={`/aura/evaluation?${query}`}>Agent evaluation</Link></p>}
    {!agents.length && <section className="panel"><p>No AURA agents are available in this workspace.</p></section>}
    {groups.map(area => <section key={area} className="panel stack" aria-labelledby={`area-${area}`}>
      <h2 id={`area-${area}`}>{areas[area]}</h2>
      <ul className="grid listing-grid agent-list">
        {agents.filter(agent => agent.area === area).map(agent => <li key={agent.id} className="stack listing-card">
          <h3><Link href={`/aura/agents/${agent.key}?${query}`}>{agent.label}</Link></h3>
          <p className="meta">{agent.purpose}</p>
          {agent.mode === "model" && <p><span className="tag tag-attention">Writing help needs an approved AI model</span></p>}
        </li>)}
      </ul>
    </section>)}
  </Chrome>;
}
