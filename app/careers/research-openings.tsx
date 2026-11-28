import Link from "next/link";
import { studentOpenings } from "../../lib/research-openings";
import { workspaceQuery, type Scope } from "../../lib/scope";

export async function ResearchOpenings({actor,selected}: {actor:Scope;selected?:string}) {
  const page = selected === undefined ? 1 : /^(?:[1-9]\d{0,3}|10000)$/.test(selected) ? Number(selected) : 0;
  const rows = await studentOpenings(actor,page);
  const href = (n:number) => `/careers?${workspaceQuery(actor)}&researchPage=${n}#research-openings`;
  return <section className="panel stack" aria-labelledby="research-openings">
    <h2 id="research-openings">Research openings</h2>
    {rows.length ? <ul className="items">{rows.slice(0,12).map(row=><li key={row.id}>
      <h3>{row.title}</h3><p>{row.department} · Lead {row.lead}</p>
      <p className="prose-text">{row.summary}</p><p>Closes <time dateTime={row.deadline}>{row.deadline}</time></p>
    </li>)}</ul> : <p>{page === 1 ? "No active openings for your departments." : "No research openings on this page."}</p>}
    {(page!==1||rows.length>12) && <nav aria-label="Research opening pages" className="row">
      {page!==1 && <Link href={href(rows.length && page>1 ? page-1 : 1)}>{rows.length && page>1 ? "Previous openings" : "First openings page"}</Link>}
      {rows.length>12 && <Link href={href(page+1)}>Next openings</Link>}
    </nav>}
  </section>;
}
