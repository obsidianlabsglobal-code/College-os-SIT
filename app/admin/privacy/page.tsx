import { notFound } from "next/navigation";
import { localeDateFormat } from "../../../lib/locale-format";
import { account, scope, workspaceQuery } from "../../../lib/scope";
import { staffSecondSteps } from "../../../lib/second-step";
import { deletionRequests, deletionStates, privacyContact } from "../../../lib/your-data";
import { officeSecondStepOff } from "../../actions/account-security";
import { yourDataAction } from "../../actions/your-data";
import { Chrome, roleLabels } from "../../chrome";
import { ActionForm } from "../../forms";
import { Erasures } from "./erasures";
import { PageHeader } from "../../page-header";

export const metadata = { title: "Privacy and staff sign-in" };

export default async function PrivacyDesk({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  // The principal comes here only as the second person for a deletion that the office checked.
  if (current.role === "principal") return <Chrome user={user} current={current}>
    <PageHeader title="Delete a person's data" parent={{ href: `/work?${workspaceQuery(current)}`, label: "My work" }} context="The office agreed to a request and checked it. You are the second person." />
    <Erasures current={current} />
  </Chrome>;
  const [requests, contact, staff] = await Promise.all([deletionRequests(current), privacyContact(current), staffSecondSteps(current)]);
  if (!requests) notFound();
  const when = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const open = requests.filter(request => request.state === "open"), closed = requests.filter(request => request.state !== "open");
  const on = staff.filter(person => person.on), can = staff.filter(person => person.can_switch_off);
  return <Chrome user={user} current={current} section="/admin">
    <PageHeader title="Privacy and staff sign-in" parent={{ href: `/admin?${workspaceQuery(current)}`, label: "College setup" }} context="Who people ask about their data, requests to delete data, and which staff accounts use a second step." />
    <section className="panel stack" aria-labelledby="contact-title">
      <h2 id="contact-title">Who people ask about their data</h2>
      <p className="meta">Everyone sees this on their Your data page in Settings.{contact ? "" : " Until you name someone, they are told that there is no contact yet."}</p>
      <ActionForm key={`${contact?.name}${contact?.reach}`} action={yourDataAction} context={current} operation="contact" label="Save contact">
        <label>Person or office<input name="name" required minLength={2} maxLength={120} defaultValue={contact?.name ?? ""} /></label>
        <label>How to reach them<input name="reach" required minLength={3} maxLength={200} defaultValue={contact?.reach ?? ""} placeholder="Email, phone number or room" /></label>
      </ActionForm>
    </section>
    <section className="panel stack" aria-labelledby="requests-title">
      <h2 id="requests-title">Requests to delete data</h2>
      <p className="meta">You decide and answer. Answering deletes nothing. When you agree to delete everything, the next step appears below. If you agree to a part, the office changes those records itself.</p>
      {open.length ? <ul className="items">{open.map(request => <li key={request.id} id={`item-${request.id}`} className="stack">
        <strong>{request.name || request.email}</strong><span className="meta">{request.email} · {request.roles} · asked on {when.format(request.asked_at)}</span>
        <span>{request.what === "everything" ? "Everything the college may delete." : "Some records."} {request.details}</span>
        <ActionForm action={yourDataAction} context={current} operation="delete-answer" label="Send the answer">
          <input type="hidden" name="request" value={request.id} />
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option><option value="agreed">Agreed</option><option value="partly">Agreed in part</option><option value="declined">Declined</option></select></label>
          <label>What they will read<textarea name="answer" required maxLength={1000} rows={3} /></label>
        </ActionForm></li>)}</ul> : <p className="empty-state">No request is waiting.</p>}
      {closed.length > 0 && <details><summary>{closed.length} answered or taken back</summary><ul className="items">{closed.map(request => <li key={request.id}>
        <strong>{request.name || request.email}</strong> · {deletionStates[request.state]}{request.closed_at ? ` · ${when.format(request.closed_at)}` : ""}{request.answer ? ` · ${request.answer}` : ""}</li>)}</ul></details>}
    </section>
    <Erasures current={current} />
    <section className="panel stack" aria-labelledby="second-title">
      <h2 id="second-title">Second step for staff</h2>
      <p>{on.length} of {staff.length} office, HOD and principal {staff.length === 1 ? "account uses" : "accounts use"} a second step. Each person switches it on in their own Settings.</p>
      <ul className="items">{staff.map(person => <li key={person.account} className="row spread"><span><strong>{person.name}</strong> <span className="meta">{person.roles.split(",").map(role => roleLabels[role as keyof typeof roleLabels] ?? role).join(", ")}</span></span><span className="tag">{person.on ? "On" : "Off"}</span></li>)}</ul>
      {can.length > 0 && <details><summary>Someone lost their phone and their codes</summary>
        <p className="meta">Meet them, or call a number you already have. Never do this for a message or an email alone.</p>
        <ActionForm action={officeSecondStepOff} context={current} label="Switch off their second step" confirmation="They are signed out everywhere, and sign in without the second step until they switch it on again." confirmationTitle="Switch off the second step" confirmationLabel="Switch off">
          <label>Person<select name="account" required defaultValue=""><option value="" disabled>Choose</option>{can.map(person => <option key={person.account} value={person.account}>{person.name}</option>)}</select></label>
          <label><input type="checkbox" name="checked" required /> I checked who is asking, in person or on a phone number we already have</label>
        </ActionForm></details>}
    </section>
  </Chrome>;
}
