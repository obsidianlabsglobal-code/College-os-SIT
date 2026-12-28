import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { hubAction } from "../../actions/learning-tools";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { hubChoices, knowledgeHub } from "../../../lib/knowledge-hub";
import { myConceptEvidence, myTopicTree } from "../../../lib/concepts";
import { TopicTree } from "../../experience/design-charts";

const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;

export const metadata = { title: "Knowledge hub" };

// PL-010: the student's knowledge hub. Collections of references they can read, with tags and search.
export default async function KnowledgeHubPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const [hub, choices, topics, evidence] = await Promise.all([knowledgeHub(current, { q: params.q, tag: params.tag }), hubChoices(current), myTopicTree(current), myConceptEvidence(current)]);
  if (!hub) notFound();
  const query = workspaceQuery(current);
  const seen = new Map(evidence.map(e => [e.concept_id, e]));
  const courses: { id: string; name: string; outcomes: { id: string; code: string; statement: string; concepts: { id: string; name: string; answers: number; correct: number }[] }[] }[] = [];
  for (const t of topics) {
    let course = courses.find(c => c.id === t.course_id);
    if (!course) courses.push(course = { id: t.course_id, name: t.course, outcomes: [] });
    let outcome = course.outcomes.find(o => o.id === t.outcome_id);
    if (!outcome) course.outcomes.push(outcome = { id: t.outcome_id, code: t.code, statement: t.statement, concepts: [] });
    if (t.concept_id) outcome.concepts.push({ id: t.concept_id, name: t.concept!, answers: seen.get(t.concept_id)?.answers ?? 0, correct: seen.get(t.concept_id)?.correct ?? 0 });
  }
  const picks = [...choices.materials.map(m => ({ value: `material:${m.id}`, label: `Course material · ${m.title} · ${m.course}` })),
    ...choices.notices.map(n => ({ value: `notice:${n.id}`, label: `Notice · ${n.title}` })), ...choices.policies.map(p => ({ value: `policy:${p.id}`, label: `Policy · ${p.title}` }))];
  return <Chrome user={user} current={current} section="/learning">
    <PageHeader title="Knowledge hub" parent={{ href: `/learning?${query}`, label: "My learning" }}
      context="Keep course materials, notices, policies and your own links in collections. Only you see your hub. Each item is checked again every time you open this page, so anything you can no longer read is hidden." />

    {courses.length > 0 && <section className="panel stack" aria-labelledby="topics-title">
      <h2 id="topics-title">Topics in your subjects</h2>
      <TopicTree courses={courses} title="Each subject, its course outcomes and the topics your teachers added under them. Open a subject to see more." />
    </section>}

    <section className="panel stack" aria-labelledby="search-title">
      <h2 id="search-title">Search your hub</h2>
      <form className="form" action="/learning/hub" method="get" role="search">
        {hidden("institution", current.institution)}{hidden("role", current.role)}
        <label>Words in a title, note or tag<input name="q" type="search" maxLength={100} defaultValue={params.q ?? ""} /></label>
        {hub.tags.length > 0 && <label>Tag<select name="tag" defaultValue={params.tag ?? ""}>{[<option key="" value="">Any tag</option>, ...hub.tags.map(t => <option key={t} value={t}>{t}</option>)]}</select></label>}
        <div className="row"><button className="button">Search</button>{hub.filtered && <Link className="button secondary" href={`/learning/hub?${query}`}>Clear search</Link>}</div>
      </form>
    </section>

    {hub.collections.map(col => <section key={col.id} className="panel stack" aria-labelledby={`col-${col.id}`}>
      <h2 id={`col-${col.id}`}>{col.name}</h2>
      {col.hidden > 0 && <p className="meta">{col.hidden} item{col.hidden === 1 ? " is" : "s are"} hidden because you can no longer read {col.hidden === 1 ? "it" : "them"}.</p>}
      {col.references.length ? <ul className="items">{col.references.map(r => <li key={r.id}><article className="stack" aria-label={r.title}>
        <div className="row spread">
          {r.external ? <a href={r.href!} rel="noopener noreferrer nofollow" target="_blank">{r.title}</a>
            : r.kind === "material" ? <a href={r.href!} download>{r.title}</a> : <Link href={r.href!}>{r.title}</Link>}
          <span className="meta">{r.detail}</span>
        </div>
        {r.note && <p className="prose-text">{r.note}</p>}
        {r.tags.length > 0 && <p className="row">{r.tags.map(t => <Link key={t} className="tag" href={`/learning/hub?${query}&tag=${encodeURIComponent(t)}`}>{t}</Link>)}</p>}
        <details><summary>Edit or remove {r.title}</summary>
          <ActionForm action={hubAction} context={current} operation="reference-edit" label="Save note and tags">
            {hidden("reference", r.id)}
            <label>Note (optional)<textarea name="note" maxLength={500} defaultValue={r.note ?? ""} /></label>
            <label>Tags, separated by commas<input name="tags" maxLength={300} defaultValue={r.tags.join(", ")} /></label>
          </ActionForm>
          <ActionForm action={hubAction} context={current} operation="reference-remove" label={`Remove ${r.title}`} secondary>{hidden("reference", r.id)}</ActionForm>
        </details>
      </article></li>)}</ul> : <p>{hub.filtered ? "Nothing here matches your search." : "Nothing in this collection yet."}</p>}
      <details><summary>Add to {col.name}</summary>
        <div className="stack">
          {picks.length > 0 && <ActionForm action={hubAction} context={current} operation="reference-add" label="Add reference">
            {hidden("collection", col.id)}
            <label>Something you can read in NEXUS<select name="pick" required defaultValue="">{[<option key="" value="" disabled>Choose a material, notice or policy</option>,
              ...picks.map(p => <option key={p.value} value={p.value}>{p.label}</option>)]}</select></label>
            <label>Note (optional)<textarea name="note" maxLength={500} /></label>
            <label>Tags, separated by commas (optional)<input name="tags" maxLength={300} /></label>
          </ActionForm>}
          <ActionForm action={hubAction} context={current} operation="link-add" label="Add link">
            {hidden("collection", col.id)}
            <label>Link title<input name="title" required maxLength={160} /></label>
            <label>Web address (starts with https:// or http://)<input name="url" type="url" required maxLength={500} /></label>
            <label>Note (optional)<textarea name="note" maxLength={500} /></label>
            <label>Tags, separated by commas (optional)<input name="tags" maxLength={300} /></label>
          </ActionForm>
          <p className="meta">Outside links are saved as you type them. NEXUS does not open or check them.</p>
          <ActionForm action={hubAction} context={current} operation="collection-rename" label="Rename collection" secondary>
            {hidden("collection", col.id)}<label>New name<input name="name" required maxLength={80} defaultValue={col.name} /></label>
          </ActionForm>
          <ActionForm action={hubAction} context={current} operation="collection-remove" label={`Remove ${col.name}`} secondary>{hidden("collection", col.id)}</ActionForm>
        </div>
      </details>
    </section>)}

    <section className="panel stack" aria-labelledby="new-title">
      <h2 id="new-title">{hub.collections.length ? "New collection" : "Start your first collection"}</h2>
      <ActionForm action={hubAction} context={current} operation="collection-add" label="Add collection">
        <label>Collection name<input name="name" required maxLength={80} placeholder="for example: Signals exam" /></label>
      </ActionForm>
    </section>
  </Chrome>;
}
