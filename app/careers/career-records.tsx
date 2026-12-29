import { SkillMatrix } from "../experience/services-charts";
import Link from "next/link";
import type { RequirementCheck } from "../../lib/careers";
import { mapKindLabel, skillMapAdmin } from "../../lib/career-skill-map";
import { graduateOutcomeSummary, graduateRecords, outcomeDefinitions, outcomeKindLabel, outcomeKinds } from "../../lib/graduate-outcomes";
import { myResumeReviews, resumeReviewers, resumeReviewQueue } from "../../lib/resume-review";
import { viewerLocale } from "../../lib/locale-format";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { careersAction } from "../actions/careers";
import { ActionForm } from "../forms";

const date = () => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" });

/** CR-010: each requirement as met or missing, with the way to correct it. */
export function RequirementList({ actor, checks }: { actor: Scope; checks: RequirementCheck[] }) {
  const missing = checks.filter(c => !c.met).length;
  return <section className="stack" aria-label="What this application needs">
    <h4>What this application needs</h4>
    <p className="meta">{missing ? `${missing} of ${checks.length} still missing.` : "Everything listed here is in place."} The organizer still makes the final decision.</p>
    <ul className="items">{checks.map(c => <li key={c.requirement} className="stack">
      <span><strong>{c.met ? "Met" : "Missing"}</strong> · {c.requirement}</span>
      <span className="meta">{c.detail}</span>
      {c.fix && <span className="meta">How to fix: {c.fix}{c.href && <> {" "}{c.href.startsWith("https://")
        ? <a href={c.href} rel="noreferrer">Official source</a>
        : <Link href={`${c.href}?${workspaceQuery(actor)}`}>Open {c.href === "/support" ? "Support" : "page"}</Link>}</>}</span>}
    </li>)}</ul>
  </section>;
}

/** CR-013: ask a current mentor to review the saved draft, and read their comment. */
export async function ResumeReviews({ actor, revision }: { actor: Scope; revision: number }) {
  const [mentors, reviews] = await Promise.all([resumeReviewers(actor), myResumeReviews(actor)]);
  const when = date();
  const waiting = reviews.find(r => !r.reviewed_at);
  return <section className="panel stack" aria-labelledby="resume-review-title">
    <h2 id="resume-review-title">Résumé review</h2>
    <p className="meta">Share your saved draft with a current mentor. They see only the version you share, and only until you withdraw it or they reply.</p>
    {!revision ? <p>Save your résumé draft first.</p>
      : !mentors.length ? <p className="empty-state">You have no current mentor. <Link href={`/mentoring?${workspaceQuery(actor)}`}>Find a mentor</Link>.</p>
      : !waiting && <ActionForm action={careersAction} context={actor} operation="resume-review-request" label="Ask for review">
        <label>Mentor<select name="reviewer" required defaultValue=""><option value="" disabled>Choose a mentor</option>
          {mentors.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
      </ActionForm>}
    {reviews.length > 0 && <ul className="items">{reviews.map(r => <li key={r.id}><article className="stack" aria-label={`Review by ${r.reviewer}`}>
      <p className="row spread"><strong>{r.reviewer}</strong><span className="tag">{r.reviewed_at ? "Reviewed" : "Waiting"}</span></p>
      <p className="meta">Draft version {r.revision} · shared {when.format(r.requested_at)}{r.revision !== revision ? " · you have changed the draft since" : ""}</p>
      {r.comment && <p style={{ whiteSpace: "pre-wrap" }}>{r.comment}</p>}
      {!r.reviewed_at && <ActionForm action={careersAction} context={actor} operation="resume-review-withdraw" label="Withdraw request" secondary>
        <input type="hidden" name="review" value={r.id} /></ActionForm>}
    </article></li>)}</ul>}
  </section>;
}

/** CR-013: a mentor's open résumé review requests. */
export async function ResumeReviewQueue({ actor }: { actor: Scope }) {
  const queue = await resumeReviewQueue(actor);
  if (actor.role !== "faculty") return null;
  const when = date();
  return <section className="panel stack" aria-labelledby="resume-queue-title">
    <h2 id="resume-queue-title">Résumés to review</h2>
    {queue.length ? <ul className="items">{queue.map(r => <li key={r.id} id={`item-${r.id}`}><article className="stack" aria-label={`Résumé from ${r.student}`}>
      <h3>{r.student}</h3>
      <p className="meta">Draft version {r.revision} · shared {when.format(r.requested_at)}</p>
      <pre className="prose-text" style={{ whiteSpace: "pre-wrap" }}>{r.body}</pre>
      <ActionForm action={careersAction} context={actor} operation="resume-review-comment" label="Send review">
        <input type="hidden" name="review" value={r.id} />
        <label>Your comments<textarea name="comment" rows={5} required maxLength={3000} /></label>
      </ActionForm>
    </article></li>)}</ul> : <p className="empty-state">No résumés are waiting for your review.</p>}
  </section>;
}

/** CR-012: the office maps skills to courses, research openings and listings. */
export async function SkillMapAdmin({ actor }: { actor: Scope }) {
  const data = await skillMapAdmin(actor);
  if (!data) return null;
  const groups = (["course", "research", "listing"] as const).filter(kind => data.choices[kind].length);
  return <section className="panel stack" aria-labelledby="skill-map-title">
    <h2 id="skill-map-title">Skill map</h2>
    <p className="meta">Link a skill to the records that build it. A student who sets that skill as a goal sees the mapped records they can take part in.</p>
    {groups.length > 0 && <ActionForm action={careersAction} context={actor} operation="skill-map-add" label="Map skill">
      <label>Skill<input name="skill" required maxLength={100} /></label>
      <label>Record<select name="record" required defaultValue=""><option value="" disabled>Choose a record</option>
        {groups.map(kind => <optgroup key={kind} label={mapKindLabel[kind]}>
          {data.choices[kind].map(r => <option key={r.id} value={`${kind}|${r.id}`}>{r.name}</option>)}</optgroup>)}</select></label>
    </ActionForm>}
    {/* Row 248: every mapped skill against the kinds of record that build it. */}
    <SkillMatrix title="Skills by what builds them" columns={["Courses", "Research openings", "Opportunities"]}
      rows={[...new Set(data.maps.map(m => m.skill.trim().toLowerCase()))].slice(0, 40).map(key => {
        const maps = data.maps.filter(m => m.skill.trim().toLowerCase() === key);
        return { skill: maps[0].skill, cells: (["course", "research", "listing"] as const).map(kind => maps.filter(m => m.kind === kind && m.record).length) };
      })} />
    {data.maps.length ? <ul className="items">{data.maps.map(m => <li key={m.id} className="row spread">
      <span><strong>{m.skill}</strong> · {mapKindLabel[m.kind]}: {m.record ?? "record no longer available"}</span>
      <ActionForm action={careersAction} context={actor} operation="skill-map-remove" label={`Remove ${m.skill} mapping`} secondary>
        <input type="hidden" name="map" value={m.id} /></ActionForm>
    </li>)}</ul> : <p className="empty-state">No skills mapped yet.</p>}
  </section>;
}

/** CR-033: verified graduate outcomes with their definitions; the office also records them. */
export async function GraduateOutcomes({ actor }: { actor: Scope }) {
  const [summary, records] = await Promise.all([graduateOutcomeSummary(actor), graduateRecords(actor)]);
  if (!summary) return null;
  const pct = (n: number, d: number) => d ? ` (${Math.round(n * 100 / d)}%)` : "";
  const when = date();
  return <section className="panel stack" aria-labelledby="graduate-title">
    <h2 id="graduate-title">Graduate outcomes</h2>
    {summary.length ? <div className="table-scroll"><table className="standings"><caption className="meta">Verified outcomes by graduating year</caption>
      <thead><tr><th scope="col">Year</th><th scope="col">Graduates</th>{outcomeKinds.map(k => <th scope="col" key={k}>{outcomeKindLabel[k]}</th>)}
        <th scope="col">Any verified outcome</th><th scope="col">No verified outcome</th></tr></thead>
      <tbody>{summary.map(s => <tr key={s.year}><th scope="row">{s.year}</th><td>{s.graduates}</td>
        {outcomeKinds.map(k => <td key={k}>{s[k]}{pct(s[k], s.graduates)}</td>)}
        <td>{s.any}{pct(s.any, s.graduates)}</td><td>{s.none}{pct(s.none, s.graduates)}</td></tr>)}</tbody></table></div>
      : <p className="empty-state">No graduating years recorded yet.</p>}
    <details open><summary>How these figures are counted</summary>
      <ul>{outcomeDefinitions.map(line => <li key={line}>{line}</li>)}</ul></details>
    {records && <>
      <h3>Record outcomes</h3>
      <ActionForm action={careersAction} context={actor} operation="graduate-add" label="Add graduate">
        <label>Student<select name="student" required defaultValue=""><option value="" disabled>Choose a student</option>
          {records.candidates.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label>Graduating year<input name="year" type="number" min={2000} max={2100} required /></label>
      </ActionForm>
      {records.graduates.length > 0 && <ul className="items">{records.graduates.map(g => <li key={g.student_id}><article className="stack" aria-label={`${g.name} · ${g.year}`}>
        <h4>{g.name} · {g.year}</h4>
        {g.outcomes.length ? <ul>{g.outcomes.map(o => <li key={o.id} className="row spread">
          <span>{outcomeKindLabel[o.kind]} · {o.evidence} · verified {when.format(o.verified_at)}</span>
          <ActionForm action={careersAction} context={actor} operation="graduate-retract" label={`Retract ${outcomeKindLabel[o.kind]}`} secondary>
            <input type="hidden" name="outcome" value={o.id} /></ActionForm>
        </li>)}</ul> : <p className="meta">No verified outcome yet.</p>}
        <ActionForm action={careersAction} context={actor} operation="graduate-outcome" label="Record verified outcome" secondary>
          <input type="hidden" name="student" value={g.student_id} />
          <label>Outcome<select name="kind" required>{outcomeKinds.map(k => <option key={k} value={k}>{outcomeKindLabel[k]}</option>)}</select></label>
          <label>Evidence checked<input name="evidence" required maxLength={500} placeholder="For example: offer letter seen" /></label>
        </ActionForm>
      </article></li>)}</ul>}
    </>}
  </section>;
}
