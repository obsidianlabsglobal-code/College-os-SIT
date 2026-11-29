import Link from "next/link";
import { careerSkills } from "../../lib/career-skills";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { careersAction } from "../actions/careers";
import { ActionForm } from "../forms";

export async function SkillGoals({ actor }: { actor: Scope }) {
  const data = await careerSkills(actor);
  if (!data) return null;
  return <section className="panel stack" aria-labelledby="skill-goals">
    <h2 id="skill-goals">My skill goals</h2>
    <p className="meta">List skills you want to develop and link records from your portfolio. A link shows the evidence you chose; it does not certify the skill.</p>
    {data.targets.length ? <ul className="items">{data.targets.map(target => <li className="stack" key={target.id}>
      <h3>{target.skill}</h3>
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
    {data.evidence.length === 0 && <p><Link href={`/profile?${workspaceQuery(actor)}`}>Open your portfolio</Link> to add a verified record you can link here.</p>}
    <ActionForm action={careersAction} context={actor} operation="skill-add" label="Add skill">
      <label>Skill to develop<input name="skill" required maxLength={100} /></label>
    </ActionForm>
  </section>;
}
