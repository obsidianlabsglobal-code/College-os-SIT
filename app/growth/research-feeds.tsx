import { ActionForm } from "../forms";
import { researchFeedAction } from "../actions/research-feeds";
import { callKinds } from "../../lib/research-calls";
import { MAX_FEEDS_PER_DEPARTMENT, type FeedStatus, type FeedSuggestion, type ResearchFeed } from "../../lib/research-feeds";
import type { Scope } from "../../lib/scope";

const outcomes: Record<NonNullable<ResearchFeed["last_outcome"]>, string> = {
  fetched: "read", timeout: "took too long to answer", network: "could not be reached", too_large: "was too large to read",
  bad_status: "answered with an error", invalid_feed: "is not an RSS or Atom feed NEXUS can read", blocked_address: "points to an address NEXUS does not read",
};

// FC-021: outside feeds the office or a department head adds per department, and the department head's review of what
// they suggest. Nothing from a feed reaches teachers until the department head shares it.
export function OpportunityFeeds({ current, feeds, departments, status }: { current: Scope; feeds: ResearchFeed[];
  departments: { id: string; name: string }[]; status: FeedStatus }) {
  return <section className="panel stack" aria-labelledby="feeds-title">
    <h2 id="feeds-title">Opportunity feeds</h2>
    <p className="meta">RSS or Atom feeds of funding calls and conferences. New items wait for the department head, who decides what teachers see.</p>
    <p className={status.state === "not_configured" ? "tag tag-attention" : "tag"}>{status.detail}</p>
    {feeds.length ? <ul className="items">{feeds.map(f => <li key={f.id}><article aria-label={f.label} className="stack">
      <h3>{f.label}</h3>
      <p className="meta" style={{ overflowWrap: "anywhere" }}>{f.department} · {f.url}</p>
      <p className="meta">Added by {f.added_by} on {f.added_on}. {f.last_read && f.last_outcome
        ? f.last_outcome === "fetched" ? `Last read ${f.last_read}: ${f.last_item_count ?? 0} new.` : `Last try ${f.last_read}: the feed ${outcomes[f.last_outcome]}.`
        : "Not read yet."}{f.waiting ? ` ${f.waiting} waiting for review.` : ""}</p>
      <ActionForm action={researchFeedAction} context={current} operation="feed-remove" label="Remove feed" secondary
        confirmationTitle="Remove this feed?" confirmationLabel="Remove" confirmation="NEXUS stops reading it. Opportunities already shared stay.">
        <input type="hidden" name="feed" value={f.id} /></ActionForm>
    </article></li>)}</ul> : <p className="empty-state">No feeds yet.</p>}
    {departments.length > 0 && <details><summary>Add a feed</summary>
      <ActionForm action={researchFeedAction} context={current} operation="feed-add" label="Add feed">
        <label>Department<select name="department" required defaultValue={departments[0].id}>{departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label>Name<input name="label" required maxLength={120} /></label>
        <label>Feed address<input name="url" type="url" required maxLength={500} placeholder="https://" /></label>
        <p className="meta">Up to {MAX_FEEDS_PER_DEPARTMENT} feeds a department. Only https addresses.</p>
      </ActionForm></details>}
  </section>;
}

export function FeedSuggestions({ current, suggestions }: { current: Scope; suggestions: FeedSuggestion[] }) {
  return <section className="panel stack" aria-labelledby="suggested-title">
    <h2 id="suggested-title">Suggested from feeds</h2>
    <p className="meta">Only you see these. Share one to post it to teachers in the department, or dismiss it.</p>
    {suggestions.length ? <ul className="items">{suggestions.map(s => <li key={s.id}><article aria-label={s.title} className="stack">
      <h3>{s.title}</h3>
      <p className="meta">{s.feed} · {s.department} · found {s.fetched_on}{s.published_on ? ` · published ${s.published_on}` : ""}</p>
      {s.summary && <p>{s.summary}</p>}
      <p className="meta" style={{ overflowWrap: "anywhere" }}>Original notice: <a href={s.link} rel="noopener noreferrer nofollow" target="_blank">{s.link}</a></p>
      <details><summary>Share with teachers</summary>
        <ActionForm action={researchFeedAction} context={current} operation="suggestion-share" label="Share opportunity">
          <input type="hidden" name="item" value={s.id} />
          <label>Type<select name="kind" required defaultValue="funding">{Object.entries(callKinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          <label>Title<input name="title" required maxLength={160} defaultValue={s.title} /></label>
          <label>Offered by<input name="sponsor" required maxLength={160} defaultValue={s.feed} /></label>
          <label>Summary<textarea name="summary" required maxLength={1200} defaultValue={s.summary ?? s.title} /></label>
          <label>Closing date<input type="date" name="deadline" required /></label>
        </ActionForm></details>
      <ActionForm action={researchFeedAction} context={current} operation="suggestion-dismiss" label="Dismiss" secondary>
        <input type="hidden" name="item" value={s.id} /></ActionForm>
    </article></li>)}</ul> : <p className="empty-state">No suggestions waiting.</p>}
  </section>;
}
