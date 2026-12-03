import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { conceptAction } from "../../actions/learning-tools";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { conceptLayout, conceptMap } from "../../../lib/concept-maps";

const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;

// PL-009: the student's own concept map, as an outline (primary) and a simple picture.
export default async function ConceptMapPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const map = await conceptMap(current);
  if (!map) notFound();
  const query = workspaceQuery(current);
  const title = new Map(map.concepts.map(k => [k.id, k.title]));
  const picture = conceptLayout(map);
  return <Chrome user={user} current={current} section="/learning">
    <PageHeader title="Concept map" parent={{ href: `/learning?${query}`, label: "My learning" }}
      context="Link the ideas you are learning to each other, to course materials and to your goals. Only you see your map. A linked material disappears if your teacher withdraws it or you leave the course." />

    <section className="panel stack" aria-labelledby="add-title">
      <h2 id="add-title">Add a concept</h2>
      <ActionForm action={conceptAction} context={current} operation="concept-add" label="Add concept">
        <label>Concept<input name="title" required maxLength={120} /></label>
        <label>Note (optional)<textarea name="note" maxLength={1000} /></label>
      </ActionForm>
    </section>

    <section className="panel stack" aria-labelledby="outline-title">
      <h2 id="outline-title">Your concepts</h2>
      {map.concepts.length ? <ul className="items">{map.concepts.map(k => {
        const out = map.links.filter(l => l.from === k.id), into = map.links.filter(l => l.to === k.id);
        return <li key={k.id}><article className="stack" aria-label={`Concept: ${k.title}`}>
          <h3>{k.title}</h3>
          {k.note && <p className="prose-text">{k.note}</p>}
          {(out.length > 0 || into.length > 0) && <ul className="stack" aria-label={`Links of ${k.title}`}>
            {out.map(l => <li key={`${l.from}-${l.to}`} className="row spread"><span>→ {l.label ? `${l.label} ` : ""}{title.get(l.to)}</span>
              <ActionForm action={conceptAction} context={current} operation="link-remove" label={`Unlink ${k.title} and ${title.get(l.to)}`} secondary>{hidden("from", l.from)}{hidden("to", l.to)}</ActionForm></li>)}
            {into.map(l => <li key={`${l.from}-${l.to}`}><span className="meta">← {title.get(l.from)}{l.label ? ` (${l.label})` : ""}</span></li>)}
          </ul>}
          <p className="meta">Materials: {k.sources.length ? "" : "none linked"}{k.hidden_sources > 0 && ` · ${k.hidden_sources} linked material${k.hidden_sources === 1 ? " is" : "s are"} no longer available to you`}</p>
          {k.sources.length > 0 && <ul className="stack">{k.sources.map(s => <li key={s.id} className="row spread">
            <span><a href={`/resources/${s.id}?${query}`} download>{s.title}</a> <span className="meta">· <Link href={`/courses/${s.offering}?${query}`}>{s.course}</Link></span></span>
            <ActionForm action={conceptAction} context={current} operation="source-remove" label={`Unlink ${s.title}`} secondary>{hidden("concept", k.id)}{hidden("resource", s.id)}</ActionForm>
          </li>)}</ul>}
          <p className="meta">Goals: {k.goals.length ? "" : "none linked"}</p>
          {k.goals.length > 0 && <ul className="stack">{k.goals.map(g => <li key={g.id} className="row spread">
            <span>{g.done ? <s>{g.title}</s> : g.title}{g.done && <span className="meta"> · done</span>}</span>
            <ActionForm action={conceptAction} context={current} operation="goal-unlink" label={`Unlink goal ${g.title}`} secondary>{hidden("concept", k.id)}{hidden("goal", g.id)}</ActionForm>
          </li>)}</ul>}
          <details><summary>Link or change {k.title}</summary>
            <div className="stack">
              {map.concepts.length > 1 && <ActionForm action={conceptAction} context={current} operation="link-add" label="Link concepts">
                {hidden("from", k.id)}
                <label>Links to<select name="to" required defaultValue="">{[<option key="" value="" disabled>Choose a concept</option>,
                  ...map.concepts.filter(o => o.id !== k.id).map(o => <option key={o.id} value={o.id}>{o.title}</option>)]}</select></label>
                <label>How they relate (optional)<input name="label" maxLength={60} placeholder="for example: needs, is part of" /></label>
              </ActionForm>}
              {map.materials.length > 0 && <ActionForm action={conceptAction} context={current} operation="source-add" label="Link material">
                {hidden("concept", k.id)}
                <label>Course material<select name="resource" required defaultValue="">{[<option key="" value="" disabled>Choose a material</option>,
                  ...map.materials.map(m => <option key={m.id} value={m.id}>{m.title} · {m.course}</option>)]}</select></label>
              </ActionForm>}
              {map.goals.length > 0 && <ActionForm action={conceptAction} context={current} operation="goal-link" label="Link goal">
                {hidden("concept", k.id)}
                <label>Goal<select name="goal" required defaultValue="">{[<option key="" value="" disabled>Choose a goal</option>,
                  ...map.goals.map(g => <option key={g.id} value={g.id}>{g.title}</option>)]}</select></label>
              </ActionForm>}
              <ActionForm action={conceptAction} context={current} operation="concept-edit" label="Save changes" secondary>
                {hidden("concept", k.id)}
                <label>Concept<input name="title" required maxLength={120} defaultValue={k.title} /></label>
                <label>Note (optional)<textarea name="note" maxLength={1000} defaultValue={k.note ?? ""} /></label>
              </ActionForm>
              <ActionForm action={conceptAction} context={current} operation="concept-remove" label={`Remove ${k.title}`} secondary>{hidden("concept", k.id)}</ActionForm>
            </div>
          </details>
        </article></li>;
      })}</ul> : <p className="empty-state">No concepts yet. Add the first idea you are working on.</p>}
    </section>

    {picture.nodes.length > 1 && <section className="panel stack" aria-labelledby="picture-title">
      <h2 id="picture-title">Map picture</h2>
      <p className="meta">The same map drawn as circles and lines. The list above has everything in it.{picture.truncated && " Only the first 24 concepts are drawn."}</p>
      <svg viewBox="0 0 360 360" role="img" aria-labelledby="picture-title" className="concept-picture" style={{ width: "100%", maxWidth: 480, height: "auto", color: "var(--ink)" }}>
        {picture.edges.map(e => <line key={`${e.from}-${e.to}`} x1={e.a.x} y1={e.a.y} x2={e.b.x} y2={e.b.y} stroke="var(--border-strong)" strokeWidth={1.5} />)}
        {picture.nodes.map(n => <g key={n.id}>
          <circle cx={n.x} cy={n.y} r={7} fill="var(--accent)" />
          <text x={n.x} y={n.y - 12} textAnchor="middle" fontSize={11} fill="currentColor">{n.title.length > 18 ? `${n.title.slice(0, 17)}…` : n.title}</text>
        </g>)}
      </svg>
    </section>}
  </Chrome>;
}
