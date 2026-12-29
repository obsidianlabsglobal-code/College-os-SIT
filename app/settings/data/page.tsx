import Link from "next/link";
import { NOTICE } from "../../../lib/consent";
import { localeDateFormat } from "../../../lib/locale-format";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { deletionStates, keptRecords, myDeletionRequests, openChoices, privacyContact } from "../../../lib/your-data";
import { openedWords, whoOpenedMine, type OpenedLine } from "../../../lib/record-access";
import { yourDataAction } from "../../actions/your-data";
import { Chrome, roleLabels } from "../../chrome";
import { ActionForm } from "../../forms";
import { PageHeader } from "../../page-header";

export const metadata = { title: "Your data" };

export default async function YourData({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  const [choices, contact, requests, opened] = await Promise.all([openChoices(current), privacyContact(current), myDeletionRequests(current), current.role === "student" ? whoOpenedMine(current) : null]);
  const waiting = requests.find(request => request.state === "open");
  const when = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" }), moment = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const line = (o: OpenedLine) => <li key={o.id}><strong>{openedWords[o.what]}</strong><br /><span className="meta">{o.reader}, {o.role === "guardian" ? "your parent or guardian" : roleLabels[o.role].toLowerCase()} · {moment.format(o.opened_at)}</span></li>;
  return <Chrome user={user} current={current} section="/settings">
    <PageHeader title="Your data" parent={{ href: `/settings?${query}`, label: "Settings" }} context="What the college keeps about you here, why, and what you can do about it." />
    <section className="panel stack" aria-labelledby="ask-title">
      <h2 id="ask-title">Who to ask</h2>
      {contact ? <p><strong>{contact.name}</strong> · {contact.reach}</p>
        : <p className="empty-state">The college has not named a contact yet. Ask the college office{current.role === "student" ? "" : ", which sets it under College setup"}.</p>}
    </section>
    <section className="panel stack" aria-labelledby="kept-title">
      <h2 id="kept-title">What is kept and why</h2>
      <ul className="items">{keptRecords.filter(line => !line.for || line.for.includes(current.role)).map(line => <li key={line.what} className="stack">
        <strong>{line.what}</strong><span>{line.why}</span><span className="meta">{line.long}</span></li>)}</ul>
      <details><summary>The privacy notice in full</summary><ul>{NOTICE.points.map(point => <li key={point}>{point}</li>)}</ul></details>
    </section>
    {opened && <section className="panel stack" aria-labelledby="opened-title">
      <h2 id="opened-title">Who opened your records</h2>
      <p className="meta">Every time someone other than you opens one of your private records. Kept for one year. Your teachers seeing the class list or marks of the whole class is not listed.</p>
      {opened.length ? <><ul className="items">{opened.slice(0, 5).map(line)}</ul>
        {opened.length > 5 && <details><summary>{opened.length - 5} more</summary><ul className="items">{opened.slice(5).map(line)}</ul></details>}</>
        : <p className="empty-state">Nobody has opened them so far.</p>}
    </section>}
    <section className="panel stack" aria-labelledby="copy-title">
      <h2 id="copy-title">A copy of your data</h2>
      <p>One file with your records at this college that you can open yourself. It opens on any phone or computer. It is private, so keep it somewhere only you can reach.</p>
      <div className="row">
        <a className="button" href={`/settings/data/copy?${query}`} download>Download my data</a>
        <a href={`/settings/data/copy?${query}&format=json`} download>For another program (JSON)</a>
      </div>
    </section>
    <section className="panel stack" aria-labelledby="choices-title">
      <h2 id="choices-title">Choices you can take back</h2>
      <p className="meta">Everything here is optional. Taking it back works at once and does not affect your classes, marks or bus.</p>
      {choices.length ? <ul className="items">{choices.map(choice => <li key={choice.key} className="stack">
        <strong>{choice.title}</strong><span>{choice.detail}</span>
        <ActionForm action={yourDataAction} context={current} operation="take-back" label="Take this back" secondary><input type="hidden" name="choice" value={choice.key} /></ActionForm>
      </li>)}</ul> : <p className="empty-state">Nothing optional is on.</p>}
    </section>
    <section className="panel stack" aria-labelledby="wrong-title">
      <h2 id="wrong-title">Something is wrong</h2>
      <p>{current.role === "student" ? "Name, USN, semester or phone wrong? The college office corrects them, and the old value stays in the history." : "Name, role or phone wrong? The college office corrects them, and the old value stays in the history."}</p>
      <p><Link className="button secondary" href={current.role === "student" ? `/requests?${query}` : `/policies?${query}`}>{current.role === "student" ? "Ask the office to correct it" : "Find the office"}</Link></p>
    </section>
    <section className="panel stack" aria-labelledby="delete-title">
      <h2 id="delete-title">Ask to delete your data</h2>
      <p>The college decides, because some records, such as marks and attendance, may have to be kept. Nothing is deleted until the office answers you here.</p>
      {requests.length > 0 && <ul className="items">{requests.map(request => <li key={request.id} className="stack">
        <strong>{request.what === "everything" ? "Everything the college may delete" : request.details}</strong>
        <span><span className="tag">{deletionStates[request.state]}</span> Asked on {when.format(request.asked_at)}</span>
        {request.answer && <span>The college wrote: {request.answer}</span>}
        {request.state === "agreed" && request.open && <span className="meta">Nothing is deleted yet. You can still take this back.</span>}
        {request.open && <ActionForm action={yourDataAction} context={current} operation="delete-withdraw" label="Take back this request" secondary><input type="hidden" name="request" value={request.id} /></ActionForm>}
      </li>)}</ul>}
      {!waiting && <ActionForm action={yourDataAction} context={current} operation="delete-ask" label="Send to the college office">
        <fieldset><legend>What to delete</legend>
          <label><input type="radio" name="what" value="part" defaultChecked /> Some records</label>
          <label><input type="radio" name="what" value="everything" /> Everything the college may delete</label></fieldset>
        <label>Which records, or anything the office should know<textarea name="details" maxLength={1000} rows={3} /></label>
      </ActionForm>}
    </section>
  </Chrome>;
}
