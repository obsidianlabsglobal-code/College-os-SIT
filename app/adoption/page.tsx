import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { DoneNotice } from "../done-notice";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { adoptionAction } from "../actions/adoption";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { areaLabels, choiceLabels, myAdoption } from "../../lib/adoption";
import { localeDateFormat } from "../../lib/locale-format";

const when = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });
const day = (iso: string) => when.format(new Date(`${iso}T00:00:00+05:30`));

export const metadata = { title: "Who is using the app" };

// ID-013: a staff member's part in the App use in the college: decisions they own, training they were invited to, and help.
export default async function MyAdoption({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const data = await myAdoption(current);
  if (!data) notFound();
  const query = workspaceQuery(current);
  return <Chrome user={user} current={current} section="/work">
    <PageHeader title="App use in the college" parent={{ href: `/work?${query}`, label: "My work" }}
      context="Decisions about NEXUS that name you as the owner, the training you were invited to, and help from the office." />
    <DoneNotice done={params.done} messages={{ confirm: "Thank you. You confirmed this decision." }} />
    {current.role === "admin" && <p className="meta"><Link href={`/admin/adoption?${query}`}>Open the office rollout page</Link> to record decisions and training.</p>}

    <section className="panel stack" aria-labelledby="owned-title">
      <h2 id="owned-title">Decisions you own</h2>
      {data.decisions.length ? <ul className="items">{data.decisions.map(d => <li key={d.id}><article aria-label={areaLabels[d.area]} className="stack">
        <div className="row spread"><h3>{areaLabels[d.area]}</h3><span className="tag">{d.confirmed_at ? "Confirmed" : "Awaiting you"}</span></div>
        <p><strong>{choiceLabels[d.choice]}</strong>{d.current_system && <> · current system: {d.current_system}</>}</p>
        <p className="meta">Recorded by {d.decided_by} on {when.format(d.decided_at)} · {d.reason}</p>
        {d.confirmed_at ? <p className="meta">You confirmed this on {when.format(d.confirmed_at)}.</p>
          : <ActionForm action={adoptionAction} context={current} operation="confirm" label={`Confirm ${areaLabels[d.area]} decision`}>
            <input type="hidden" name="decision" value={d.id} />
            <p className="meta">Confirm only if you agree. If you do not, tell the office; they record a new decision for you to confirm.</p>
          </ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No decision names you as the owner.</p>}
    </section>

    <section className="panel stack" aria-labelledby="invites-title">
      <h2 id="invites-title">Your training</h2>
      {data.invitations.length ? <ul className="items nx-timeline">{data.invitations.map(i => <li key={i.session_id} className="row spread">
        <span>{i.topic} <span className="meta">· {day(i.held_on)} · run by {i.run_by}</span></span>
        <span className="tag">{i.attendance === "attended" ? "Attended" : i.attendance === "missed" ? "Missed" : "Invited"}</span>
      </li>)}</ul> : <p>You have not been invited to a training session yet.</p>}
    </section>

    <section className="panel stack" aria-labelledby="help-title">
      <h2 id="help-title">Ask the office for help</h2>
      <ActionForm action={adoptionAction} context={current} operation="request" label="Send request">
        <label>I need help with…<textarea name="body" required maxLength={300} placeholder="e.g. marking attendance for a lab batch" /></label>
      </ActionForm>
      {data.requests.length > 0 && <ul className="items">{data.requests.map(r => <li key={r.id} className="stack">
        <span>{r.body} <span className="meta">· {when.format(r.created_at)}</span></span>
        <span className="meta">{r.answer ? `Reply from ${r.answered_by}: ${r.answer}` : "Waiting for a reply"}</span>
      </li>)}</ul>}
    </section>
  </Chrome>;
}
