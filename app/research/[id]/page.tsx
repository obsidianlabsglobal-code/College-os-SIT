import { notFound } from "next/navigation";
import { PageHeader } from "../../page-header";
import { Chrome } from "../../chrome";
import { ActionForm } from "../../forms";
import { researchRecordAction } from "../../actions/research-records";
import { account, scope, workspaceQuery, type Scope } from "../../../lib/scope";
import { projectWorkspace, type Contribution, type Experiment, type Milestone, type Workspace } from "../../../lib/research-records";
import { localeDateFormat } from "../../../lib/locale-format";
import { documentAccept, documentHint } from "../../../lib/files";
import { MilestoneGantt } from "../../experience/design-charts";
import { HubSummary } from "../../experience/campus3-charts";
import { collegeDay } from "../../../lib/time-format";

// CR-024 milestone outputs, CR-036 experiment records and CR-037 verified contributions for one approved research project.
const outputState = { submitted: "Waiting for review", accepted: "Accepted", changes: "Changes requested" };
const contributionState = { submitted: "Waiting for review", verified: "Verified", declined: "Declined" };
const fileTypes = documentAccept;

type Format = (value: Date | string) => string;

function Outputs({ actor, space, milestone, when }: { actor: Scope; space: Workspace; milestone: Milestone; when: Format }) {
  const query = workspaceQuery(actor);
  const pending = milestone.outputs.some(o => o.state === "submitted"), accepted = milestone.outputs.some(o => o.state === "accepted");
  const open = space.state === "approved";
  return <li><article aria-label={milestone.title} className="stack">
    <div className="row spread"><h3>{milestone.title}</h3>
      <span className={milestone.overdue && !accepted ? "tag tag-attention" : "tag"}>{milestone.done ? "Done" : accepted ? "Output accepted" : milestone.overdue ? "Overdue" : "Open"}</span></div>
    <p className="meta">Due {milestone.due_on}</p>
    {milestone.outputs.length ? <ul className="items" aria-label={`Outputs for ${milestone.title}`}>{milestone.outputs.map(o => <li key={o.id} id={`item-${o.id}`} className="stack">
      <div className="row spread"><strong>{o.author}</strong><span className={o.state === "submitted" ? "tag tag-attention" : "tag"}>{outputState[o.state]}</span></div>
      <p className="meta">Sent {when(o.submitted_at)}{o.late ? " · after the due date" : ""}</p>
      <p style={{ whiteSpace: "pre-wrap" }}>{o.summary}</p>
      {o.file_name && <p><a href={`/files/research/${o.id}?kind=output&${query}`}>Download {o.file_name}</a></p>}
      {o.review_note && <p><strong>Supervisor’s note:</strong> {o.review_note}</p>}
      {space.relation === "supervisor" && o.state === "submitted" && open && <ActionForm action={researchRecordAction} context={actor} operation="output-review" label="Record review">
        <input type="hidden" name="output" value={o.id} />
        <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
          <option value="accept">Accept</option><option value="changes">Ask for changes</option></select></label>
        <label>Note (needed when asking for changes)<textarea name="note" maxLength={1000} /></label>
      </ActionForm>}
    </li>)}</ul> : <p className="meta">No outputs yet.</p>}
    {space.relation === "member" && open && !milestone.done && !accepted && !pending && <details><summary>Send an output</summary>
      <ActionForm action={researchRecordAction} context={actor} operation="output-submit" label="Send for review">
        <input type="hidden" name="milestone" value={milestone.id} />
        <label>What you produced<textarea name="summary" required maxLength={2000} /></label>
        <label>File (optional: {documentHint})<input type="file" name="file" accept={fileTypes} /></label>
      </ActionForm></details>}
  </article></li>;
}

function ExperimentRecord({ actor, space, experiment, when }: { actor: Scope; space: Workspace; experiment: Experiment; when: Format }) {
  const [latest, ...earlier] = experiment.revisions;
  const writer = space.state === "approved" && space.relation !== "hod" && !experiment.locked;
  const fields = (r: typeof latest) => <dl className="stack">
    <div><dt><strong>Method</strong></dt><dd style={{ whiteSpace: "pre-wrap" }}>{r.method}</dd></div>
    <div><dt><strong>Materials</strong></dt><dd style={{ whiteSpace: "pre-wrap" }}>{r.materials}</dd></div>
    <div><dt><strong>Observations</strong></dt><dd style={{ whiteSpace: "pre-wrap" }}>{r.observations}</dd></div>
    <div><dt><strong>Evidence</strong></dt><dd style={{ whiteSpace: "pre-wrap" }}>{r.evidence}</dd></div>
  </dl>;
  return <li><article aria-label={experiment.title} className="stack">
    <div className="row spread"><h3>{experiment.title}</h3>
      <span className="tag">{experiment.locked ? `Locked at revision ${experiment.current_revision}` : `Revision ${experiment.current_revision}`}</span></div>
    <p className="meta">Revision {latest.revision} by {latest.author} · {when(latest.created_at)}{latest.change_note ? ` · Change: ${latest.change_note}` : ""}
      {experiment.locked && experiment.locked_by ? ` · Locked by ${experiment.locked_by}` : ""}</p>
    {fields(latest)}
    {earlier.length > 0 && <details><summary>Earlier revisions ({earlier.length})</summary>
      <ol className="items" aria-label={`Earlier revisions of ${experiment.title}`}>{earlier.map(r => <li key={r.revision} className="stack">
        <p className="meta">Revision {r.revision} by {r.author} · {when(r.created_at)}{r.change_note ? ` · Change: ${r.change_note}` : ""}</p>{fields(r)}
      </li>)}</ol></details>}
    {writer && <details><summary>Edit as a new revision</summary>
      <ActionForm action={researchRecordAction} context={actor} operation="experiment-revise" label="Save new revision">
        <input type="hidden" name="experiment" value={experiment.id} /><input type="hidden" name="expected" value={experiment.current_revision} />
        <label>Method<textarea name="method" required maxLength={4000} defaultValue={latest.method} /></label>
        <label>Materials<textarea name="materials" required maxLength={2000} defaultValue={latest.materials} /></label>
        <label>Observations<textarea name="observations" required maxLength={4000} defaultValue={latest.observations} /></label>
        <label>Evidence<textarea name="evidence" required maxLength={2000} defaultValue={latest.evidence} /></label>
        <label>What changed<input name="note" required maxLength={500} /></label>
      </ActionForm></details>}
    {writer && space.relation === "supervisor" && <ActionForm action={researchRecordAction} context={actor} operation="experiment-lock"
      label={`Lock revision ${experiment.current_revision}`} secondary confirmation="Locking keeps this revision as the record and stops further edits."
      confirmationTitle="Lock this experiment record" confirmationLabel="Lock revision">
      <input type="hidden" name="experiment" value={experiment.id} /><input type="hidden" name="expected" value={experiment.current_revision} />
    </ActionForm>}
  </article></li>;
}

function ContributionItem({ actor, space, item, when }: { actor: Scope; space: Workspace; item: Contribution; when: Format }) {
  const query = workspaceQuery(actor);
  return <li><article aria-label={item.title} className="stack">
    <div className="row spread"><h3>{item.title}</h3>
      <span className={item.state === "submitted" && !item.withdrawn ? "tag tag-attention" : "tag"}>{item.withdrawn ? "Consent withdrawn" : contributionState[item.state]}</span></div>
    <p className="meta">{space.relation === "supervisor" ? `By ${item.student}` : `Reviewer ${item.reviewer}`} · Sent {when(item.consent_at)}
      {item.reviewed_at ? ` · Reviewed ${when(item.reviewed_at)}` : ""}</p>
    {item.description && <p style={{ whiteSpace: "pre-wrap" }}>{item.description}</p>}
    {item.withdrawn && space.relation === "supervisor" && <p className="meta">The student withdrew consent, so the content is no longer shown.</p>}
    {item.file_name && <p><a href={`/files/research/${item.id}?kind=contribution&${query}`}>Download {item.file_name}</a></p>}
    {item.review_note && <p><strong>Reviewer’s note:</strong> {item.review_note}</p>}
    {item.mine && item.state === "verified" && !item.withdrawn && <p className="meta">Shown in your portfolio to the people your profile is shared with.</p>}
    {space.relation === "supervisor" && item.state === "submitted" && !item.withdrawn && <ActionForm action={researchRecordAction} context={actor} operation="contribution-review" label="Record review">
      <input type="hidden" name="contribution" value={item.id} />
      <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
        <option value="verify">Verify</option><option value="decline">Decline</option></select></label>
      <label>Note (needed when declining)<textarea name="note" maxLength={1000} /></label>
    </ActionForm>}
    {item.mine && !item.withdrawn && <ActionForm action={researchRecordAction} context={actor} operation="contribution-withdraw" label="Withdraw consent" secondary
      confirmation="The contribution leaves your portfolio and the reviewer can no longer read it. This cannot be undone." confirmationTitle="Withdraw consent"
      confirmationLabel="Withdraw consent">
      <input type="hidden" name="contribution" value={item.id} /></ActionForm>}
  </article></li>;
}

export const metadata = { title: "Research space" };

export default async function ResearchProject({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ id }, query, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(query.institution, query.role);
  const space = await projectWorkspace(current, id);
  if (!space) notFound();
  const format = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: space.timezone });
  const when: Format = value => format.format(new Date(value));
  const parent = current.role === "student" ? { href: `/careers?${workspaceQuery(current)}#research-teams`, label: "Careers" }
    : { href: `/growth?${workspaceQuery(current)}`, label: "Development and research" };
  const writer = space.state === "approved" && space.relation !== "hod";
  return <Chrome user={user} current={current} section={current.role === "student" ? "/careers" : "/growth"}>
    <PageHeader title={space.title} parent={parent}
      context={`${space.department} · Supervisor ${space.lead}${space.state === "completed" ? " · Completed, read only" : ""}. Only the team, the supervisor and the department head can read this.`} />
    <section className="panel stack" aria-labelledby="hub-title">
      <h2 id="hub-title">Project at a glance</h2>
      {/* Row 361: this project's hub in figures, from the same records listed below. */}
      <HubSummary title="Milestones, outputs, experiments and contributions" bar={{ done: space.milestones.filter(m => m.done).length, total: space.milestones.length, label: "Milestones done" }}
        figures={[
          { label: "Milestones", value: space.milestones.length },
          { label: "Past due", value: space.milestones.filter(m => m.overdue && !m.done).length, tone: "attention" },
          { label: "Outputs waiting for review", value: space.milestones.reduce((n, m) => n + m.outputs.filter(o => o.state === "submitted").length, 0), tone: "attention" },
          { label: "Experiment records", value: space.experiments.length, detail: `${space.experiments.filter(e => e.locked).length} locked` },
          { label: "Verified contributions", value: space.contributions.filter(c => c.state === "verified" && !c.withdrawn).length }]} />
      {space.milestones.length + space.experiments.length + space.contributions.length === 0 && <p className="empty-state">Nothing recorded on this project yet.</p>}
    </section>
    <section className="panel stack" aria-labelledby="milestones-title">
      <h2 id="milestones-title">Milestones and outputs</h2>
      <p className="meta">Team members send outputs for each milestone; the supervisor accepts them or asks for changes.</p>
      <MilestoneGantt title="Milestones on a timeline" today={collegeDay()}
        items={space.milestones.map(m => ({ id: m.id, title: m.title, due: m.due_on, done: m.done, overdue: m.overdue }))} />
      {space.milestones.length ? <ul className="items">{space.milestones.map(m => <Outputs key={m.id} actor={current} space={space} milestone={m} when={when} />)}</ul>
        : <p className="empty-state">No milestones yet. The supervisor adds them on Development and research.</p>}
    </section>
    <section className="panel stack" aria-labelledby="experiments-title">
      <h2 id="experiments-title">Experiment records</h2>
      <p className="meta">Every edit is saved as a new revision; earlier revisions stay. A locked record can no longer be edited.</p>
      {space.experiments.length ? <ul className="items">{space.experiments.map(e => <ExperimentRecord key={e.id} actor={current} space={space} experiment={e} when={when} />)}</ul>
        : <p className="empty-state">No experiment records yet.</p>}
      {writer && <details><summary>Start an experiment record</summary>
        <ActionForm action={researchRecordAction} context={current} operation="experiment-start" label="Save first revision">
          <input type="hidden" name="project" value={space.id} />
          <label>Experiment<input name="title" required maxLength={160} /></label>
          <label>Method<textarea name="method" required maxLength={4000} /></label>
          <label>Materials<textarea name="materials" required maxLength={2000} /></label>
          <label>Observations<textarea name="observations" required maxLength={4000} /></label>
          <label>Evidence<textarea name="evidence" required maxLength={2000} /></label>
        </ActionForm></details>}
    </section>
    {space.relation !== "hod" && <section className="panel stack" aria-labelledby="contributions-title">
      <h2 id="contributions-title">{space.relation === "supervisor" ? "Contributions to verify" : "My contributions"}</h2>
      <p className="meta">{space.relation === "supervisor" ? "Students send their own contributions with consent. Verified ones appear in their portfolio until they withdraw consent."
        : "Send your own part of the work. The supervisor verifies it before it appears in your portfolio, and you can withdraw consent at any time."}</p>
      {space.contributions.length ? <ul className="items">{space.contributions.map(c => <ContributionItem key={c.id} actor={current} space={space} item={c} when={when} />)}</ul>
        : <p className="empty-state">No contributions yet.</p>}
      {space.relation === "member" && space.state === "approved" && <details><summary>Send a contribution</summary>
        <ActionForm action={researchRecordAction} context={current} operation="contribution-submit" label="Send for verification">
          <input type="hidden" name="project" value={space.id} />
          <label>Contribution<input name="title" required maxLength={160} /></label>
          <label>What you did<textarea name="description" required maxLength={2000} /></label>
          <label>File (optional: {documentHint})<input type="file" name="file" accept={fileTypes} /></label>
          <label className="row"><input type="checkbox" name="consent" required />
            I agree that once {space.lead} verifies it, it appears in my portfolio for the people my profile is shared with.</label>
        </ActionForm></details>}
    </section>}
  </Chrome>;
}
