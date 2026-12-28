import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { ActionForm } from "../../forms";
import { DoneNotice } from "../../done-notice";
import { spendAction } from "../../actions/aura-platform";
import { capTargets, differenceLabels, periods, spendFeatures, spendOverview, statement, statementHeader, statements, usd } from "../../../lib/aura/spend";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { localeDateFormat } from "../../../lib/locale-format";
import { aiStatus } from "../../../lib/providers/ai";
import { Meter } from "../../experience/design-charts";

// AI-010: AI spending limits, this month's spend per feature, and provider statement reconciliation. Office acts; principal reads.
const time = (value: Date) => localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" }).format(value);
const money = (value: string | number | null) => value === null ? "Not recorded" : usd(value);

export const metadata = { title: "AI spending" };

export default async function Spend({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "admin" && current.role !== "principal") notFound();
  const office = current.role === "admin";
  const [overview, list, chosen] = await Promise.all([spendOverview(current), statements(current), params.statement ? statement(current, params.statement) : null]);
  if (!overview) notFound();
  const query = workspaceQuery(current);
  const context = { institution: current.institution, role: current.role };
  const model = aiStatus(current.institution);
  return <Chrome user={user} current={current} section="/aura/agents">
    <PageHeader title="AI spending" parent={{ href: `/aura/agents?${query}`, label: "AURA agents" }}
      context="Spending limits for AI features and a check of what NEXUS recorded against the provider's usage statement. No AI model is approved for this college yet, so most amounts are zero." />
    <DoneNotice done={params.done} messages={{ limit: "Limit saved.", removed: "Limit removed.", imported: "Statement imported and checked.", reviewed: "Review note saved." }} />

    <section className="panel stack" id="limits" aria-labelledby="limits-title">
      <h2 id="limits-title">Spending limits</h2>
      <p className="meta">A request that would pass a limit is refused before any AI model is called.</p>
      {model.notice && <p role="note" data-ai-notice=""><strong>{model.notice}</strong>{model.notice.startsWith("Free-tier")
        ? " Free-tier requests cost nothing, but each one is still counted against these limits and the request caps." : ""}</p>}
      {overview.caps.length ? <>
        <ul className="items only-phone">{overview.caps.map(cap => <li key={`${cap.feature}-${cap.period}`} className="stack">
          <strong>{cap.label}</strong>
          <span>{periods[cap.period]}: {usd(cap.cap_micros)} · spent {usd(cap.spent_micros)}</span>
          <Meter value={Number(cap.spent_micros)} max={Math.max(Number(cap.cap_micros), Number(cap.spent_micros))} target={Number(cap.cap_micros)}
            family={Number(cap.spent_micros) >= Number(cap.cap_micros) ? "rose" : "mint"} label={`${cap.label}: spent ${usd(cap.spent_micros)} of ${usd(cap.cap_micros)}`} />
        </li>)}</ul>
        <div className="table-scroll only-laptop"><table aria-label="Spending limits">
          <thead><tr><th scope="col">Feature</th><th scope="col">Period</th><th scope="col">Limit</th><th scope="col">Spent so far</th><th scope="col">Set</th></tr></thead>
          <tbody>{overview.caps.map(cap => <tr key={`${cap.feature}-${cap.period}`}><td>{cap.label}</td><td>{periods[cap.period]}</td>
            <td>{usd(cap.cap_micros)}</td><td>{usd(cap.spent_micros)}<Meter value={Number(cap.spent_micros)} max={Math.max(Number(cap.cap_micros), Number(cap.spent_micros))}
              target={Number(cap.cap_micros)} family={Number(cap.spent_micros) >= Number(cap.cap_micros) ? "rose" : "mint"} label={`${cap.label}: spent ${usd(cap.spent_micros)} of ${usd(cap.cap_micros)}`} /></td><td>{time(cap.set_at)}</td></tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No limits are set. Only the built-in per-call and daily limits of each AI feature apply.</p>}
      {office && <div className="grid">
        <ActionForm action={spendAction} context={context} operation="set-cap" label="Save limit">
          <label>Feature<select name="feature" required defaultValue="all">{Object.entries(capTargets).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label>Period<select name="period" required defaultValue="day">{Object.entries(periods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label>Limit in US dollars<input name="usd" type="number" min="0.000001" max="1000" step="any" required inputMode="decimal" /></label>
        </ActionForm>
        {overview.caps.length > 0 && <ActionForm action={spendAction} context={context} operation="remove-cap" label="Remove limit" secondary>
          <label>Limit to remove<select name="feature" required>{[...new Set(overview.caps.map(cap => cap.feature))].map(value => <option key={value} value={value}>{capTargets[value]}</option>)}</select></label>
          <label>Period<select name="period" required>{Object.entries(periods).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        </ActionForm>}
      </div>}
    </section>

    <section className="panel stack" aria-labelledby="month-title">
      <h2 id="month-title">This month by feature</h2>
      {overview.unknownCharges > 0 && <p className="meta" role="note">{overview.unknownCharges} call{overview.unknownCharges === 1 ? "" : "s"} this month ended without a known charge. Their full reservation is counted until a statement settles them.</p>}
      <ul className="items only-phone">{overview.features.map(row => <li key={row.feature} className="stack">
        <strong>{row.label}</strong><span>Today {usd(row.today_micros)} · this month {usd(row.month_micros)} · {row.calls_month} call{row.calls_month === 1 ? "" : "s"}</span>
      </li>)}</ul>
      <div className="table-scroll only-laptop"><table aria-label="Spend this month by feature">
        <thead><tr><th scope="col">Feature</th><th scope="col">Today</th><th scope="col">This month</th><th scope="col">Calls</th><th scope="col">Charge unknown</th></tr></thead>
        <tbody>{overview.features.map(row => <tr key={row.feature}><td>{row.label}</td><td>{usd(row.today_micros)}</td><td>{usd(row.month_micros)}</td>
          <td>{row.calls_month}</td><td>{row.unknown_month}</td></tr>)}</tbody>
      </table></div>
    </section>

    {chosen && <section className="panel stack" id="statement" aria-labelledby="statement-title">
      <h2 id="statement-title">Statement {chosen.reference}</h2>
      <p><span className={chosen.state === "open" ? "tag tag-attention" : "tag"}>{chosen.state === "open" ? `${chosen.open_items} difference${chosen.open_items === 1 ? "" : "s"} to review` : "Reconciled"}</span></p>
      <p className="meta">{chosen.provider} · {chosen.period_from} to {chosen.period_to} · {chosen.line_count} line{chosen.line_count === 1 ? "" : "s"} · billed {money(chosen.billed_micros)} · recorded in NEXUS {money(chosen.recorded_micros)} · {chosen.matched} matched</p>
      {chosen.items.filter(item => item.kind !== "matched").length === 0 && <p>Every line matches what NEXUS recorded.</p>}
      <ul className="items">{chosen.items.filter(item => item.kind !== "matched").map(item => <li key={item.sequence} className="stack">
        <div className="row spread"><strong>{differenceLabels[item.kind]}</strong>
          <span className={item.review_state === "open" ? "tag tag-attention" : "tag"}>{item.review_state === "open" ? "Needs review" : "Reviewed"}</span></div>
        <p className="meta">{item.feature ? spendFeatures[item.feature] : "Feature unknown"}{item.line ? ` · statement line ${item.line}` : ""}
          {item.occurred_at ? ` · recorded ${time(item.occurred_at)}` : ""} · recorded {money(item.recorded_micros)} · billed {money(item.billed_micros)}
          {item.kind === "tokens_differ" ? ` · tokens recorded ${item.recorded_tokens ?? 0}, billed ${item.billed_tokens ?? 0}` : ""}</p>
        {item.provider_request_id && <p className="meta">Provider request <code>{item.provider_request_id}</code></p>}
        {item.review_state === "reviewed" && <p className="prose-text">{item.review_note} <span className="meta">· {item.reviewer} · {item.reviewed_at ? time(item.reviewed_at) : ""}</span></p>}
        {office && item.review_state === "open" && <ActionForm action={spendAction} context={context} operation="review" label="Save review">
          <input type="hidden" name="statement" value={chosen.id} /><input type="hidden" name="sequence" value={item.sequence} />
          <label>Review note<textarea name="note" required minLength={3} maxLength={500} rows={2} /></label>
        </ActionForm>}
      </li>)}</ul>
    </section>}

    <section className="panel stack" aria-labelledby="statements-title">
      <h2 id="statements-title">Provider statements</h2>
      {list.length ? <ul className="items">{list.map(row => <li key={row.id}>
        <Link href={`/aura/spend?${query}&statement=${row.id}#statement`}>{row.reference}</Link> · {row.period_from} to {row.period_to} · billed {money(row.billed_micros)}
        · {row.state === "open" ? `${row.open_items} to review` : "Reconciled"}
      </li>)}</ul> : <p className="empty-state">No statements imported yet.</p>}
      {office && <ActionForm action={spendAction} context={context} operation="import-statement" label="Import and check">
        <label>Statement reference<input name="reference" required maxLength={80} /></label>
        <label>Provider<input name="provider" required maxLength={60} /></label>
        <label>First day covered<input name="from" type="date" required /></label>
        <label>Last day covered<input name="to" type="date" required /></label>
        <label>Usage lines<textarea name="csv" required rows={6} maxLength={400000} /></label>
        <p className="meta">Paste the provider&apos;s usage export. The first line must be <code>{statementHeader}</code>, then one line per call.</p>
      </ActionForm>}
    </section>
  </Chrome>;
}
