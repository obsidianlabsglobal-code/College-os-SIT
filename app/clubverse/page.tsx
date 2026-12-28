import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../chrome";
import { PageHeader } from "../page-header";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { catalogOptions, clubs, upcomingEvents } from "../../lib/club-views";
import { recognitionView } from "../../lib/club-recognition";
import { Founders, RecognitionPolicy } from "./governance";
import { ClubForm, ProposalFields, stateText } from "./controls";
import { StepFlow } from "../experience/step-flow";
import { mosaicFamily, mosaicStyles } from "../experience/campus-life-charts";

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]!.toUpperCase()).join("") || "?";
// Formation stepper: the proposal's own status on the road to recognition (display only; the status tag stays the text).
const formation = (state: string) => ({
  steps: [state === "changes_requested" ? "Changes requested" : "Draft", "Submitted", "Under review", state === "rejected" ? "Rejected" : "Recognized"],
  current: ({ draft: 0, changes_requested: 0, submitted: 1, under_review: 2, rejected: 3 } as Record<string, number>)[state] ?? 0,
  outcome: state === "rejected" ? "declined" as const : undefined,
});

export const metadata = { title: "CLUBVERSE" };

export default async function Clubverse({ searchParams }: { searchParams: Promise<Record<string,string | undefined>> }) {
  const [params,user] = await Promise.all([searchParams,account()]);
  const current = await scope(params.institution,params.role);
  if (!["student","faculty","admin"].includes(current.role)) notFound();
  const search = typeof params.q === "string" ? params.q.slice(0,120) : "";
  const category = typeof params.category === "string" ? params.category.slice(0,40) : "";
  const [options,{ recognized,proposals },upcoming,recognition] = await Promise.all([catalogOptions(),clubs(current,search,category),upcomingEvents(current,10),recognitionView(current)]);
  const query = workspaceQuery(current);
  const admin = current.role === "admin";
  return <Chrome user={user} current={current} section="/clubverse">
    <PageHeader title="CLUBVERSE" context="Find a club, see its events, or start one of your own." />
    <nav className="section-jumps" aria-label="Community operations"><a href="#upcoming-events">Upcoming events</a><a href="#community-directory">Discover clubs</a><a href="#community-proposals">Proposals</a><Link href={`/clubverse/productions?${query}`}>Cultural productions</Link><Link href={`/clubverse/booking?${query}`}>Resource bookings</Link><Link href={admin?`/clubverse/affiliates?${query}`:"/clubverse/affiliates"}>Staff and alumni communities</Link></nav>
    <section className="panel stack" aria-labelledby="upcoming-events">
      <h2 id="upcoming-events" tabIndex={-1}>Upcoming events</h2>
      {!upcoming.length ? <p className="empty-state">No upcoming club events you can join right now.</p> :
        <ul className="items nx-timeline">{upcoming.map(event => <li key={event.id}>
          <Link href={`/clubverse/${event.club_id}?${query}#event-${event.id}`}>{event.title}</Link>
          <span className="meta"> · {event.club} · {event.starts} · {event.location}</span>
        </li>)}</ul>}
    </section>
    <div className="grid">
      <section className="panel stack">
        <h2 id="community-directory" tabIndex={-1}>Explore communities</h2>
        <form className="form">
          <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
          <label>Search clubs<input name="q" type="search" defaultValue={search} maxLength={120} /></label>
          <label>Filter by category<select name="category" defaultValue={category}><option value="">All categories</option>
            {options.categories.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
          <div><button className="button secondary">Apply filters</button></div>
        </form>
        <nav aria-label="Club types" className="status-tabs">
          {[{ id: "", label: "All" }, ...options.categories].map(item => <Link key={item.id || "all"} aria-current={category === item.id ? "page" : undefined}
            href={`/clubverse?${new URLSearchParams({ institution: current.institution, role: current.role, ...(search ? { q: search } : {}), ...(item.id ? { category: item.id } : {}) })}#community-directory`}>{item.label}</Link>)}
        </nav>
        {!recognized.length && <p className="empty-state">No recognized clubs match this view.</p>}
        <ul className={mosaicStyles.list}>{recognized.map(club => <li key={club.id} className={mosaicStyles.tile}
          data-family={mosaicFamily(options.categories.findIndex(item => item.id === club.category_id))}>
          <span className={mosaicStyles.badge} aria-hidden="true">{initials(club.name)}</span>
          <div className="row"><Link href={`/clubverse/${club.id}?${query}`}>{club.name}</Link><span className="tag">{club.club_state}</span></div>
          <p className="meta">{club.category}{club.template && ` · ${club.template}`}</p><p className="prose-text">{club.purpose}</p>
        </li>)}</ul>
      </section>
      <div className="stack">
        <RecognitionPolicy current={current} data={recognition}/>
        {!admin && <section className="panel"><h2>Create club</h2>
          <ClubForm current={current} operation="draft" label="Save club draft"><ProposalFields options={options} /></ClubForm>
        </section>}
        <section className="panel stack"><h2 id="community-proposals" tabIndex={-1}>{admin ? "Proposal review" : "Your proposals"}</h2>
          {!proposals.length && <p className="empty-state">No proposals to display.</p>}
          {proposals.map(proposal => {
            const values = { id:proposal.id,revision:proposal.revision };
            const editable = !admin && ["draft","changes_requested"].includes(proposal.state);
            return <article className="stack" key={proposal.id} id={`item-${proposal.id}`}>
              <div><h3>{proposal.name}</h3><span className="tag">{stateText(proposal.state)}</span></div>
              <StepFlow {...formation(proposal.state)} />
              <p className="prose-text">{proposal.purpose}</p>
              {proposal.template && <p className="meta">{proposal.template}</p>}
              {proposal.affiliation && <p>Professional organization for review: {proposal.affiliation}</p>}
              <p className="prose-text">{proposal.rules}</p>
              <Founders current={current} proposal={proposal.id} data={recognition} editable={editable}/>
              {proposal.review_note && <p>Review note · {proposal.review_note}</p>}
              {editable && <><details><summary>Edit draft</summary><ClubForm current={current} operation="revise" values={values} label="Update draft">
                <ProposalFields options={options} draft={proposal} />
              </ClubForm></details><ClubForm current={current} operation="proposal" label="Submit proposal" values={{ ...values,next:"submitted" }} /></>}
              {admin && proposal.state === "submitted" && <ClubForm current={current} operation="proposal" label="Start review" values={{ ...values,next:"under_review" }} />}
              {admin && proposal.state === "under_review" && <ClubForm current={current} operation="proposal" label="Record decision" values={values}>
                <label>Decision<select name="next"><option value="approved">Approve club</option><option value="changes_requested">Request changes</option><option value="rejected">Reject proposal</option></select></label>
                <label>Review note<textarea name="note" maxLength={2000} /></label>
              </ClubForm>}
            </article>;
          })}
        </section>
      </div>
    </div>
  </Chrome>;
}
