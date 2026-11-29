import Link from "next/link";
import { careerPathway } from "../../lib/career-pathways";
import { careerSkills } from "../../lib/career-skills";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { careersAction } from "../actions/careers";
import { ActionForm } from "../forms";

export async function SkillGoals({ actor, selected }: { actor: Scope; selected?: string }) {
  const data = await careerSkills(actor);
  if (!data) return null;
  const query = workspaceQuery(actor);
  const pathway = await careerPathway(actor, selected);
  return <section className="panel stack" aria-labelledby="skill-goals">
    <h2 id="skill-goals">My skill goals</h2>
    <p className="meta">List skills you want to develop and link records from your portfolio. A link shows the evidence you chose; it does not certify the skill.</p>
    {data.targets.length ? <ul className="items">{data.targets.map(target => <li className="stack" key={target.id}>
      <h3>{target.skill}</h3>
      <Link href={`/careers?${query}&pathway=${target.id}#career-pathway`}>Explore a path for {target.skill}</Link>
      <p className="meta">{target.evidence ? `Evidence linked: ${target.evidence.title}` : "No evidence linked yet"}</p>
      {data.evidence.length > 0 && <ActionForm action={careersAction} context={actor} operation="skill-link" label="Link evidence" secondary>
        <input type="hidden" name="target" value={target.id} />
        <label>Portfolio record<select name="evidence" required defaultValue="">
          <option value="" disabled>Choose a record</option>
          {data.evidence.map(row => <option value={`${row.source}|${row.source_id}`} key={`${row.source}:${row.source_id}`}>{row.title} · {row.detail}</option>)}
        </select></label>
      </ActionForm>}
      <ActionForm action={careersAction} context={actor} operation="skill-remove" label={`Remove ${target.skill}`} secondary>
        <input type="hidden" name="target" value={target.id} />
      </ActionForm>
    </li>)}</ul> : <p>No skills added yet.</p>}
    {selected && <section className="stack" aria-labelledby="career-pathway">
      <h3 id="career-pathway">Your career path</h3>
      {pathway ? <>
        <p className="meta">These are text matches for your skill in current courses, open research, and eligible verified listings.</p>
        <h4>Current courses</h4>
        {pathway.courses.length ? <ul className="items">{pathway.courses.map(course => <li key={course.id}><Link href={`/courses/${course.id}?${query}`}>{course.course}</Link></li>)}</ul> : <p>No matching enrolled courses.</p>}
        <h4>Research openings</h4>
        {pathway.openings.length ? <ul className="items">{pathway.openings.map(opening => <li key={opening.id}><strong>{opening.title}</strong> · {opening.lead}</li>)}</ul> : <p>No matching research openings.</p>}
        <h4>Verified opportunities</h4>
        {pathway.listings.length ? <ul className="items">{pathway.listings.map(listing => <li key={listing.id}><Link href={`/opportunities?${query}&query=${encodeURIComponent(pathway.skill)}`}>{listing.title}</Link></li>)}</ul> : <p>No matching eligible opportunities.</p>}
      </> : <p>This skill goal is unavailable.</p>}
    </section>}
    {data.evidence.length === 0 && <p><Link href={`/profile?${workspaceQuery(actor)}`}>Open your portfolio</Link> to add a verified record you can link here.</p>}
    <ActionForm action={careersAction} context={actor} operation="skill-add" label="Add skill">
      <label>Skill to develop<input name="skill" required maxLength={100} /></label>
    </ActionForm>
  </section>;
}
