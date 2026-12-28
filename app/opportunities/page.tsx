import { randomUUID } from "node:crypto";
import Link from "next/link";
import { notFound } from "next/navigation";
import { account,scope,workspaceQuery,workspaces } from "../../lib/scope";
import { courseProviderLabel,courseProviders,directoryFilters,kinds,opportunities } from "../../lib/opportunities";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { ExperienceHeading } from "../experience/heading";
import { opportunityAction } from "./actions";
import { careersAction } from "../actions/careers";
import { compareListings } from "../../lib/careers";
import { db } from "../../lib/db";
import { viewerLocale } from "../../lib/locale-format";
import { MonthGrid } from "../experience/design-charts";

export const metadata = { title: "Opportunities" };

export default async function Directory({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}) {
  const [params,user]=await Promise.all([searchParams,account()]);
  const current=await scope(params.institution,params.role);
  const parsed=directoryFilters(params);
  if (!parsed.success || !["student","admin"].includes(current.role)) notFound();
  const {rows,more}=await opportunities(current,parsed.data);
  const chosen=[params.compare].flat().filter((value):value is string=>typeof value==="string");
  const compared=chosen.length ? await compareListings(current,chosen) : null;
  const departments=current.role==="admin" ? (await db.query<{id:string;name:string}>("SELECT id,name FROM department WHERE institution_id=$1 ORDER BY name",[current.institution])).rows : [];
  const zone=(await workspaces(user.id)).find(w=>w.id===current.institution && w.role===current.role)?.timezone;
  if (!zone) notFound();
  const date=new Intl.DateTimeFormat(viewerLocale(),{dateStyle:"medium",timeZone:zone});
  const admin=current.role==="admin";
  const filters=new URLSearchParams(workspaceQuery(current));
  if (parsed.data.kind) filters.set("kind",parsed.data.kind);
  if (parsed.data.provider) filters.set("provider",parsed.data.provider);
  if (parsed.data.query) filters.set("query",parsed.data.query);
  const link=(page:number)=>`/opportunities?${filters}&page=${page}`;
  // Row 246: apply-by dates of the open listings on this page, on a month calendar. lib/calendar.ts is one query over course
  // records with its own kinds, so listings stay here instead of on /calendar.
  const today=new Intl.DateTimeFormat("en-CA",{timeZone:zone}).format(new Date());
  const dated=rows.filter(row=>row.status==="Open");
  const byDay=new Map<string,typeof dated>();
  for (const row of dated) byDay.set(row.deadline,[...(byDay.get(row.deadline)??[]),row]);
  const months=[...new Set(dated.map(row=>row.deadline.slice(0,7)))].sort().slice(0,3);
  const dayLabel=(iso:string)=>new Date(`${iso}T00:00:00Z`).toLocaleDateString(viewerLocale(),{weekday:"short",day:"numeric",month:"short",year:"numeric",timeZone:"UTC"});
  return <Chrome current={current} user={user} section="/opportunities">
    <ExperienceHeading title="Opportunities" context="Verified internships, jobs, placement drives, scholarships, fellowships, research openings, hackathons, competitions and courses" />
    {admin && <details className="panel"><summary>Publish a verified opportunity</summary>
      <ActionForm action={opportunityAction} context={current} label="Publish listing" operation="publish">
        <input name="id" type="hidden" value={randomUUID()}/>
        <label>Title<input name="title" maxLength={140} required/></label>
        <label>Organizer<input name="sponsor" maxLength={140} required/></label>
        <label>Opportunity type<select name="kind">{kinds.map(k=><option key={k} value={k}>{k==="course" ? "Course" : k}</option>)}</select></label>
        <label>Course provider (for courses)<select name="provider" defaultValue="">
          <option value="">Choose if publishing a course</option>
          {courseProviders.map(provider=><option key={provider} value={provider}>{courseProviderLabel[provider]}</option>)}
        </select></label>
        <label>Eligibility and requirements<textarea name="eligibility" maxLength={1500} required/></label>
        <label>Minimum team size (hackathons)<input name="teamMin" type="number" min={1} max={50} /></label>
        <label>Maximum team size (hackathons)<input name="teamMax" type="number" min={1} max={50} /></label>
        <label>Funding terms (fellowships)<textarea name="funding" maxLength={400} /></label>
        <label>Required materials (one per line, up to 10)<textarea name="requirements" maxLength={1700} rows={3} /></label>
        <label>Only for students taking a course in<select name="department" defaultValue=""><option value="">Any department</option>{departments.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Official source URL<input type="url" name="source" maxLength={2048} required/></label>
        <label>Last application day ({zone})<input type="date" name="deadline" required/></label>
        <label><input type="checkbox" name="verified" required/> I checked the requirements and deadline against the official source.</label>
      </ActionForm>
    </details>}
    {current.role==="student" && chosen.length>0 && <section className="panel stack" aria-labelledby="compare-title">
      <h2 id="compare-title">Compare listings</h2>
      {compared && compared.length>=2 ? <div className="table-scroll"><table className="standings">
        <thead><tr><th scope="col">Detail</th>{compared.map(c=><th scope="col" key={c.id}>{c.title}</th>)}</tr></thead>
        <tbody>
          <tr><th scope="row">Type and provider</th>{compared.map(c=><td key={c.id}>{c.course_provider ? `Course · ${courseProviderLabel[c.course_provider as keyof typeof courseProviderLabel]}` : c.kind} · {c.sponsor}</td>)}</tr>
          <tr><th scope="row">Prerequisites or eligibility</th>{compared.map(c=><td key={c.id}>{c.eligibility}</td>)}</tr>
          <tr><th scope="row">You</th>{compared.map(c=><td key={c.id}>{c.eligible ? "Meets" : "Does not meet"} the college rule. {c.explanation}</td>)}</tr>
          <tr><th scope="row">Funding</th>{compared.map(c=><td key={c.id}>{c.funding_terms ?? (["fellowship","scholarship"].includes(c.kind) ? "Check the official listing." : "Not applicable")}</td>)}</tr>
          <tr><th scope="row">Team size</th>{compared.map(c=><td key={c.id}>{c.team_min===null ? "Not set" : `${c.team_min}–${c.team_max} people`}</td>)}</tr>
          <tr><th scope="row">Required materials</th>{compared.map(c=><td key={c.id}>{c.required.length ? c.required.join("; ") : "None listed"}</td>)}</tr>
          <tr><th scope="row">Apply by</th>{compared.map(c=><td key={c.id}>{c.deadline} · {zone}</td>)}</tr>
          <tr><th scope="row">Official source</th>{compared.map(c=><td key={c.id}><a href={c.source_url} rel="noreferrer">{new URL(c.source_url).hostname}</a> · checked {date.format(c.verified_at)}</td>)}</tr>
        </tbody></table></div>
        : <p>Choose two or three open listings you can see to compare them.</p>}
    </section>}
    {current.role==="student" && <form id="compare-form" method="get" action="/opportunities" className="row">
      <input type="hidden" name="institution" value={current.institution}/><input type="hidden" name="role" value={current.role}/>
      <p className="meta">Tick “Compare” on two or three listings, then</p><button className="button secondary">Compare selected</button>
    </form>}
    <section className="panel stack" aria-labelledby="directory-title"><h2 id="directory-title">{admin?"Institution listings":"Open opportunities"}</h2>
      <form method="get" className="row"><input type="hidden" name="institution" value={current.institution}/><input type="hidden" name="role" value={current.role}/>
        <label>Search listings<input type="search" name="query" maxLength={120} defaultValue={parsed.data.query}/></label>
        <label>Filter by type<select name="kind" defaultValue={parsed.data.kind??""}><option value="">All types</option>{kinds.map(k=><option key={k} value={k}>{k==="course" ? "Course" : k}</option>)}</select></label>
        <label>Course provider<select name="provider" defaultValue={parsed.data.provider??""}>
          <option value="">All providers</option>
          {courseProviders.map(provider=><option key={provider} value={provider}>{courseProviderLabel[provider]}</option>)}
        </select></label>
        <button className="button secondary">Filter</button>
      </form>
      {!rows.length && <p className="empty-state">No listings match this page.</p>}
      {months.length>0 && <details className="stack" open={current.role==="student"}><summary className="touch">Deadline calendar · {dated.length} open {dated.length===1?"listing":"listings"} on this page</summary>
        <div className="grid">{months.map(month=><div key={month} className="stack">
          <h3>{new Date(`${month}-01T00:00:00Z`).toLocaleDateString(viewerLocale(),{month:"long",year:"numeric",timeZone:"UTC"})}</h3>
          <MonthGrid month={month} today={today} label={`Apply-by dates in ${month}`}
            days={Object.fromEntries([...byDay].filter(([d])=>d.startsWith(month)).map(([d,list])=>[d,list.map(()=>"deadline")]))} />
        </div>)}</div>
        <ol className="items nx-timeline">{[...byDay].filter(([d])=>months.includes(d.slice(0,7))).sort(([a],[b])=>a.localeCompare(b)).map(([d,list])=><li key={d} id={`day-${d}`}>
          <strong>{dayLabel(d)}</strong>{d===today?" · today":""}
          <ul>{list.map(row=><li key={row.id}><a href={`#listing-${row.id}`}>{row.title}</a> <span className="meta">· {row.sponsor}</span></li>)}</ul>
        </li>)}</ol>
      </details>}
      <div className="record-cards listing-grid">{rows.map(row=><article key={row.id} id={`listing-${row.id}`} className="listing-card stack">
        <p className="row spread"><span className="meta">{row.course_provider ? `Course · ${courseProviderLabel[row.course_provider]}` : row.kind} · {row.sponsor}</span><span className="tag">{row.status}</span></p><h3>{row.title}</h3><p className="prose-text">{row.course_provider && <strong>Prerequisites: </strong>}{row.eligibility}</p>
        {row.kind==="hackathon" && <p>{row.team_min===null ? "Team size: check the official rules." : `Team size: ${row.team_min}–${row.team_max} people.`}</p>}
        {row.kind==="fellowship" && <p><strong>Funding:</strong> {row.funding_terms ?? "Check the official listing for funding terms."}</p>}
        <p>Apply by {row.deadline} · {zone}</p>
        <p className="meta">Source checked {date.format(row.verified_at)}</p>
        <a href={row.source_url} rel="noreferrer">Official source · {new URL(row.source_url).hostname}</a>
        {row.department && <p className="meta">Only for students taking a {row.department} course</p>}
        {current.role==="student" && <label><input type="checkbox" name="compare" value={row.id} form="compare-form" defaultChecked={chosen.includes(row.id)}/> Compare {row.title}</label>}
        {current.role==="student" && <ActionForm action={careersAction} context={current} operation="track" label="Track" secondary><input type="hidden" name="listing" value={row.id}/></ActionForm>}
        {admin && (row.withdrawal_reason ? <p>Withdrawal reason · {row.withdrawal_reason}</p> : <details><summary>Withdraw listing</summary>
          <ActionForm action={opportunityAction} context={current} operation="withdraw" label="Confirm withdrawal">
            <input name="id" type="hidden" value={row.id}/><label>Reason<input name="reason" required maxLength={300}/></label>
          </ActionForm></details>)}
      </article>)}</div>
      <nav className="row" aria-label="Directory pages">{parsed.data.page>1 && <Link href={link(parsed.data.page-1)}>Previous page</Link>}
        <span>Page {parsed.data.page}</span>{more && <Link href={link(parsed.data.page+1)}>Next page</Link>}</nav>
    </section>
  </Chrome>;
}
