import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { suggestionAction } from "../../actions/learning-tools";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { learningSuggestions, suggestionSource, type Suggestion } from "../../../lib/learning-recommendations";
import { localeDateFormat } from "../../../lib/locale-format";

const hidden = (name: string, value: string) => <input type="hidden" name={name} value={value} />;
const date = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });

export const metadata = { title: "Suggestions" };

// PL-012: suggestions with their reasons; the student corrects the inputs behind them.
export default async function SuggestionsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const view = await learningSuggestions(current);
  if (!view) notFound();
  const query = workspaceQuery(current);
  // One group per input, so the reason is read once and a topic can be marked understood once.
  const groups = [...view.suggestions.reduce((all, s) => all.set(s.input, [...(all.get(s.input) ?? []), s]), new Map<string, Suggestion[]>()).values()];
  return <Chrome user={user} current={current} section="/learning">
    <PageHeader title="Suggestions" parent={{ href: `/learning?${query}`, label: "My learning" }}
      context="Made only from your own records: deadlines, outcome evidence, practice quiz scores, your study plan and flashcards. Each one says why. If a reason is wrong, correct it here. No one else sees these." />

    <section className="panel stack" aria-labelledby="list-title">
      <h2 id="list-title">For you now</h2>
      {groups.length ? <ul className="items">{groups.map(group => <li key={group[0].input}><article className="stack" aria-label={group[0].reason}>
        <p><span className="tag">{suggestionSource(group[0].source)}</span></p>
        <p><strong>Why:</strong> {group[0].reason}</p>
        <ul className="stack">{group.map(s => <li key={s.key} className="row spread">
          {s.href.startsWith("/resources/") ? <a href={s.href} download>{s.action}</a> : <Link href={s.href}>{s.action}</Link>}
          <ActionForm action={suggestionAction} context={current} operation="dismiss" label={`Dismiss: ${s.action}`} secondary>{hidden("input", s.input)}{hidden("target", s.target)}</ActionForm>
        </li>)}</ul>
        {group[0].can_understand && <ActionForm action={suggestionAction} context={current} operation="understood" label="I already understand this" secondary>{hidden("input", group[0].input)}</ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">Nothing to suggest right now.</p>}
    </section>

    <section className="panel stack" aria-labelledby="corrections-title">
      <h2 id="corrections-title">Your corrections</h2>
      <p className="meta">Undo a correction to see its suggestions again.</p>
      {view.corrections.length ? <ul className="items">{view.corrections.map(c => <li key={c.id} className="row spread">
        <span>{c.label} <span className="meta">· {date.format(c.created_at)}</span></span>
        <ActionForm action={suggestionAction} context={current} operation="undo" label="Undo" secondary>{hidden("correction", c.id)}</ActionForm>
      </li>)}</ul> : <p>None yet.</p>}
    </section>
  </Chrome>;
}
