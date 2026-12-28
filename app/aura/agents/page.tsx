import { localOrFictional } from "../../../lib/channel-transport";
import Link from "next/link";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { catalogFor } from "../../../lib/aura/catalog/runtime";
import { switchedOffAgents } from "../../../lib/aura/catalog/switches";
import { account, scope, workspaceQuery } from "../../../lib/scope";

const areas = { student: "For your studies", faculty: "For your teaching", department: "For your department",
  leadership: "For leadership", office: "For the office", community: "For communities", campus: "For campus services" } as const;

export const metadata = { title: "AURA agents" };

export default async function Agents({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  const all = catalogFor(current.role);
  // Row 55 (tool picker): choose a reader to see only the agents that use it. Display only; agents and their readers are set in code.
  const readers = [...new Set(all.flatMap(agent => agent.tools.map(tool => tool.permission)))].sort((a, b) => a.localeCompare(b));
  const picked = readers.includes(params.reads ?? "") ? params.reads! : "";
  const agents = picked ? all.filter(agent => agent.tools.some(tool => tool.permission === picked)) : all;
  // PL-016: agents the office switched off for this college stay listed, marked off, without a link to run them.
  const off = agents.length ? await switchedOffAgents(current.institution) : new Set<string>();
  const groups = [...new Set(agents.map(agent => agent.area))];
  return <Chrome user={user} current={current} section={current.role === "student" || current.role === "faculty" ? "/aura" : "/aura/agents"}>
    <PageHeader title="AURA agents" parent={current.role === "student" || current.role === "faculty" ? { href: `/aura?${query}`, label: "AURA" } : undefined}
      context="Each agent reads only records you can already open, shows where every line came from, and saves nothing until you confirm." />
    {(current.role === "admin" || current.role === "principal") && <p><Link className="button secondary" href={`/aura/studio?${query}`}>Agent studio: how each agent is configured</Link></p>}
    {(current.role === "admin" || current.role === "principal") && <p className="row"><Link className="button secondary" href={`/aura/spend?${query}`}>AI spending</Link>
      {/* The evaluation runs fixed sample cases, not this college's records: shown on local and rehearsal builds only. */}
      {localOrFictional(process.env) && <Link className="button secondary" href={`/aura/evaluation?${query}`}>Agent evaluation</Link>}</p>}
    {readers.length > 1 && <form method="get" className="panel row" action="/aura/agents">
      <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
      <label style={{ minInlineSize: 0, maxInlineSize: "100%" }}>Show agents that read<select name="reads" defaultValue={picked} style={{ maxInlineSize: "100%" }}><option value="">Any records</option>
        {readers.map(permission => <option key={permission} value={permission}>{permission}</option>)}</select></label>
      <button className="button secondary">Show</button>
      {picked && <p className="meta">{agents.length} of {all.length} agents read “{picked}”. <Link href={`/aura/agents?${query}`}>Show all agents</Link></p>}
    </form>}
    {!agents.length && <section className="panel"><p>No AURA agents are available in this workspace.</p></section>}
    {groups.map(area => <section key={area} className="panel stack" aria-labelledby={`area-${area}`}>
      <h2 id={`area-${area}`}>{areas[area]}</h2>
      <ul className="grid listing-grid agent-list">
        {agents.filter(agent => agent.area === area).map(agent => <li key={agent.id} className="stack listing-card">
          <h3>{off.has(agent.id) ? agent.label : <Link href={`/aura/agents/${agent.key}?${query}`}>{agent.label}</Link>}</h3>
          <p className="meta">{agent.purpose}</p>
          <p className="meta">Reads: {agent.tools.map(tool => tool.permission).join(" · ")}</p>
          {off.has(agent.id) ? <p><span className="tag tag-attention">Switched off for your college</span></p>
            : agent.mode === "model" && <p><span className="tag tag-attention">Writing help needs an approved AI model</span></p>}
        </li>)}
      </ul>
    </section>)}
  </Chrome>;
}
