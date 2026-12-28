import Link from "next/link";
import { notFound } from "next/navigation";
import { localeDateFormat } from "../../../lib/locale-format";
import { outsideKeys, outsideLimits } from "../../../lib/outside-key";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { KeyForm } from "./new-key";

export const metadata = { title: "Keys for other software" };

export default async function OtherSoftware({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (current.role !== "admin") notFound();
  const keys = await outsideKeys(current), live = keys.filter(k => !k.ended_at), over = keys.filter(k => k.ended_at), context = { institution: current.institution, role: current.role };
  const day = localeDateFormat({ timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }), origin = process.env.BETTER_AUTH_URL ? new URL(process.env.BETTER_AUTH_URL).origin : "";
  return <Chrome user={user} current={current} section="/admin">
    <PageHeader title="Keys for other software" parent={{ href: `/admin?${workspaceQuery(current)}`, label: "College setup" }} context="Let the college website or a notice board show the timetable and notices." />
    <section className="panel stack" aria-labelledby="live-title">
      <h2 id="live-title">Keys in use</h2>
      {live.length ? <ul className="items">{live.map(k => <li key={k.id} className="stack">
        <span><strong>{k.name}</strong> <span className="tag">{k.may_draft ? "Reads, leaves drafts" : "Reads only"}</span></span>
        <span className="meta">{k.works ? `Made by ${k.made_by} on ${day.format(k.created_at)}. ${k.last_used_at ? `Last used ${day.format(k.last_used_at)}` : "Not used yet"}.` : `Stopped: ${k.made_by} is no longer in the college office. Make a new one.`}</span>
        <KeyForm context={context} ends={{ id: k.id, name: k.name }} />
      </li>)}</ul> : <p className="empty-state">No key, so other software can read nothing.</p>}
    </section>
    {/* Always there: the form shows the key it just made, also when that was the last one allowed. */}
    <section className="panel stack" aria-labelledby="make-title">
      <h2 id="make-title">Make a key</h2>
      <p>It opens the class timetable, notices to the whole college and counts per class. Never a name, a mark or one student’s attendance. At most {outsideLimits.keys} keys at a time.</p>
      <KeyForm context={context} />
    </section>
    <section className="panel stack" aria-labelledby="setup-title">
      <h2 id="setup-title">For the person who sets it up</h2>
      <p>The address for this college:</p>
      <p><code style={{ overflowWrap: "anywhere" }}>{`${origin}/api/college/${current.institution}`}</code></p>
      <p><Link className="button secondary" href="/help/software">How to use a key</Link></p>
    </section>
    {over.length > 0 && <details className="panel"><summary className="touch">Keys taken back ({over.length})</summary><ul className="items">{over.map(k => <li key={k.id}>{k.name}<span className="meta"> · taken back {day.format(k.ended_at!)}</span></li>)}</ul></details>}
  </Chrome>;
}
