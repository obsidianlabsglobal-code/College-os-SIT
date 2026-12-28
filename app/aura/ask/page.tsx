import { randomUUID } from "node:crypto";
import Link from "next/link";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { account, scope, workspaceQuery, workspaces } from "../../../lib/scope";
import { askAura, askRun, askRuns } from "../../../lib/aura/ask";
import { retrievalNote } from "../../../lib/aura/knowledge";
import { localeDateFormat } from "../../../lib/locale-format";
import { SourceDrawer } from "../../experience/services-charts";
import { askQuestion } from "./actions";

export const metadata = { title: "Ask AURA" };

export default async function Ask({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  const zone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "Asia/Kolkata";
  // AI-019: a question sent with the form is stored as a run with the policy versions it cited (./actions.ts). Opening, refreshing or
  // sharing an address stores nothing: a saved run and a ?q= question are both answered from the records this person may read now.
  const run = params.run ? await askRun(current, params.run) : null;
  const question = run?.question ?? (params.q ?? "").trim().slice(0, 200);
  const answers = question.length >= 2 ? await askAura(current, question, zone, run?.created_at) : [];
  const history = await askRuns(current);
  const when = localeDateFormat({ timeZone: zone, dateStyle: "medium", timeStyle: "short" });
  return <Chrome user={user} current={current} section="/aura">
    <PageHeader title="Ask AURA" parent={{ href: `/aura?${query}`, label: "AURA" }}
      context="Ask in plain words. Answers come only from records you are allowed to see and from approved policies, published notices and your current course materials, each with its source. No AI model is used here." />
    <section className="panel stack" aria-labelledby="ask-title">
      <h2 id="ask-title">Your question</h2>
      <form action={askQuestion} className="form">
        <input type="hidden" name="id" value={randomUUID()} />
        <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
        <label>Question<input name="q" maxLength={200} defaultValue={question} placeholder="What's due this week and where is my lab?" required minLength={2} /></label>
        <div><button className="button">Ask</button></div>
      </form>
      <p className="meta">{retrievalNote}</p>
    </section>
    {answers.map((a, i) => <section key={i} className="panel stack" aria-label={a.heading}>
      <h2>{a.heading}</h2>
      <ul className="items">{a.lines.map((line, j) => <li key={j}>{line}</li>)}</ul>
      <p className="meta">Source: {a.source} · <Link href={`${a.path}?${query}`}>Open</Link></p>
      <SourceDrawer sources={[{ name: a.source, href: `${a.path}?${query}`, lines: a.lines.length,
        detail: a.policy ? `quotes ${a.heading}, version ${a.policy.version}` : undefined }]} />
      {a.action && <div><Link className="button secondary" href={`${a.action.path}?${query}`}>{a.action.label}</Link></div>}
    </section>)}
    {run && <p className="meta">Saved to your question history{run.answers.some(a => a.policy) ? " with the policy versions it quotes" : ""}.</p>}
    {history.length > 0 && <section className="panel stack" aria-labelledby="history-title">
      <h2 id="history-title">Your recent questions</h2>
      <p className="meta">Only the question and the policy versions quoted are shown here. Ask again to see answers from your current records.</p>
      <ul className="items">{history.map(h => {
        const cited = h.answers.filter(a => a.policy).map(a => `${a.heading}, version ${a.policy!.version}`);
        return <li key={h.id} className="stack">
          <strong>{h.question}</strong>
          <span className="meta">{when.format(h.created_at)}{cited.length ? ` · Quoted ${cited.join("; ")}` : " · No policy quoted"}</span>
          <div><Link className="button secondary" prefetch={false} href={`/aura/ask?${query}&q=${encodeURIComponent(h.question)}`}>Ask again</Link></div>
        </li>;
      })}</ul>
    </section>}
  </Chrome>;
}
