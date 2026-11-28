import { ActionForm } from "../forms";
import { researchOpeningAction } from "../actions/research-openings";
import type { departmentOpenings } from "../../lib/research-openings";
import type { Scope } from "../../lib/scope";

type Opening = Awaited<ReturnType<typeof departmentOpenings>>[number];

export function ResearchOpening({actor,project,approved,opening}: {actor:Scope;project:string;approved:boolean;opening?:Opening}) {
  const hidden = <><input type="hidden" name="project" value={project}/><input type="hidden" name="expected" value={opening?.revision ?? 0}/></>;
  return <details>
    <summary>{opening && !opening.withdrawn ? "Manage student opening" : "Publish a student opening"}</summary>
    <p>Students with current courses in this department can see the title and summary you publish here.</p>
    {approved && <ActionForm action={researchOpeningAction} context={actor} operation="publish" label="Publish opening">
      {hidden}
      <label>Public title<input name="title" required maxLength={160} defaultValue={opening?.title}/></label>
      <label>Public summary<textarea name="summary" required maxLength={1200} defaultValue={opening?.summary}/></label>
      <label>Closing date<input type="date" name="deadline" required defaultValue={opening?.deadline}/></label>
    </ActionForm>}
    {opening && !opening.withdrawn && <ActionForm action={researchOpeningAction} context={actor} operation="withdraw" label="Withdraw opening" secondary>{hidden}</ActionForm>}
  </details>;
}
