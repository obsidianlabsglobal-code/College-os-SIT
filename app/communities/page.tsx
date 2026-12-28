import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { DoneNotice } from "../done-notice";
import { groupMessages } from "./messages";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { facultyGroupAction } from "../actions/faculty-communities";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { groupDetail, groupDirectory, inviteOptions, myGroups, reviewTurnaround } from "../../lib/faculty-communities";
import { duration } from "./duration";
import { FacultyGroup } from "./group";
import { viewerLocale } from "../../lib/locale-format";

export const metadata = { title: "Faculty communities" };

// FC-024: restricted faculty groups with draft review and release.
export default async function Communities({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["faculty", "hod", "admin"].includes(current.role)) notFound();
  const query = workspaceQuery(current);
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });
  const version = /^[1-9][0-9]{0,4}$/.test(params.version ?? "") ? params.version : null;
  const done = <DoneNotice done={params.done} messages={{ ...groupMessages, existing: "Already invited or a member.", saved: "Saved.",
    ...(version ? { release: `Released as version ${version}.`, already_released: `Already released as version ${version}.` } : {}) }} />;
  const parent = current.role === "admin" ? { href: `/?${query}`, label: "Today" } : { href: `/growth?${query}`, label: "Development and research" };
  if (current.role !== "faculty") {
    const groups = await groupDirectory(current);
    return <Chrome user={user} current={current} section={current.role === "admin" ? "/" : "/growth"}>
      <PageHeader title="Faculty communities" parent={parent}
        context="Restricted groups that teachers run. Only members can read a group's posts and drafts. You see how long drafts wait for a first review." />
      <section className="panel stack" aria-labelledby="directory-title">
        <h2 id="directory-title">Faculty groups</h2>
        {groups.length ? <ul className="items">{groups.map(group => <li key={group.id} className="row spread">
          <strong>{group.name}</strong><span className="meta">{group.members} {group.members === 1 ? "member" : "members"} · since {when.format(group.created_at)}
            {" "}· {group.turnaround.median_seconds === null ? "no first reviews yet" : `median first review ${duration(group.turnaround.median_seconds).toLowerCase()}`}
            {" "}· {group.turnaround.waiting} waiting
            {group.turnaround.waiting > 0 && ` (longest ${duration(group.turnaround.oldest_wait_seconds).toLowerCase()})`}</span>
        </li>)}</ul> : <p className="empty-state">No faculty groups yet.</p>}
      </section>
    </Chrome>;
  }
  if (params.group) {
    const [group, options, turnaround] = await Promise.all([groupDetail(current, params.group), inviteOptions(current, params.group),
      reviewTurnaround(current, params.group)]);
    if (!group) notFound();
    return <Chrome user={user} current={current} section="/growth">
      <PageHeader title={group.name} parent={{ href: `/communities?${query}`, label: "Faculty communities" }} context={group.purpose} />
      {done}
      <FacultyGroup current={current} group={group} options={options} turnaround={turnaround} />
    </Chrome>;
  }
  const groups = await myGroups(current);
  const invitations = groups.filter(group => group.state === "invited");
  const joined = groups.filter(group => group.state === "active");
  return <Chrome user={user} current={current} section="/growth">
    <PageHeader title="Faculty communities" parent={parent}
      context="Private groups for colleagues you invite. Members discuss, review drafts and release approved versions." />
    {done}
    {invitations.length > 0 && <section className="panel stack" aria-labelledby="invitations-title">
      <h2 id="invitations-title">Invitations</h2>
      <ul className="items">{invitations.map(group => <li key={group.id} id={`item-${group.id}`}><article aria-label={group.name} className="stack">
        <h3>{group.name}</h3>
        <p className="meta">Invited by {group.owner}{group.expires_at && ` · open until ${when.format(group.expires_at)}`}</p>
        <p className="prose-text">{group.purpose}</p>
        <div className="row">
          <ActionForm action={facultyGroupAction} context={current} operation="respond" label="Accept invitation">
            <input type="hidden" name="group" value={group.id} /><input type="hidden" name="decision" value="accept" /></ActionForm>
          <ActionForm action={facultyGroupAction} context={current} operation="respond" label="Decline invitation" secondary>
            <input type="hidden" name="group" value={group.id} /><input type="hidden" name="decision" value="decline" /></ActionForm>
        </div>
      </article></li>)}</ul>
    </section>}
    <section className="panel stack" aria-labelledby="groups-title">
      <h2 id="groups-title">Your groups</h2>
      {joined.length ? <ul className="items">{joined.map(group => <li key={group.id} className="row spread">
        <span><strong>{group.name}</strong> <span className="meta">· {group.mine ? "You run this group" : `Run by ${group.owner}`} · {group.members} {group.members === 1 ? "member" : "members"}</span></span>
        <Link className="button secondary" href={`/communities?${query}&group=${group.id}`}>Open {group.name}</Link>
      </li>)}</ul> : <p>You are not in any faculty group yet.</p>}
      <details><summary>Start a group</summary>
        <ActionForm action={facultyGroupAction} context={current} operation="create" label="Create group">
          <label>Group name<input name="name" required maxLength={120} /></label>
          <label>Purpose<textarea name="purpose" required maxLength={1000} /></label>
        </ActionForm>
      </details>
    </section>
  </Chrome>;
}
