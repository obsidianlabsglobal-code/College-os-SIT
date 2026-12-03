import { labInductionView } from "../../lib/lab-induction";
import type { Scope } from "../../lib/scope";
import { operationsAction } from "../actions/operations";
import { ActionForm } from "../forms";

export async function LabSafety({ actor, rooms }: {actor:Scope;rooms:{id:string;name:string}[]}) {
  const data=await labInductionView(actor);
  if(!data || (actor.role==="student" && !data.policies.length))return null;
  return <section className="panel stack" aria-labelledby="lab-safety-title">
    <h2 id="lab-safety-title">Lab safety induction</h2>
    <p className="meta">{actor.role==="admin" ? "Turn on a requirement only for an approved lab procedure. Record a student’s completed induction before approving access."
      : "These labs require recorded induction through the end of your booking. Ask the office if your record is missing or expires before your visit."}</p>
    {data.policies.length ? <ul className="items">{data.policies.map(policy=><li key={policy.id} className="stack">
      <p><strong>{policy.room}</strong> · {policy.department}{actor.role==="student" &&
        (policy.valid_until ? ` · Induction recorded through ${policy.valid_until}` : " · No current record")}</p>
      {actor.role==="admin" && <ActionForm action={operationsAction} context={actor} operation="lab-clear-policy"
        label={`Turn off requirement for ${policy.room}`} secondary
        confirmation="New requests for this room will no longer require induction. Existing records are retained."
        confirmationTitle="Change lab requirement" confirmationLabel="Turn off requirement">
        <input type="hidden" name="room" value={policy.id} />
      </ActionForm>}
    </li>)}</ul> : <p className="empty-state">No lab requires induction yet.</p>}
    {actor.role==="admin" && <>
      <details><summary>Require induction for a lab</summary>
        <ActionForm action={operationsAction} context={actor} operation="lab-policy" label="Save lab requirement">
          <label>Lab room<select name="room" required defaultValue=""><option value="" disabled>Choose a room</option>
            {rooms.map(room=><option key={room.id} value={room.id}>{room.name}</option>)}</select></label>
          <label>Department<select name="department" required defaultValue=""><option value="" disabled>Choose a department</option>
            {data.departments.map(department=><option key={department.id} value={department.id}>{department.name}</option>)}</select></label>
        </ActionForm>
      </details>
      {data.policies.length>0 && <details><summary>Record or revoke an induction</summary>
        {(["lab-verify","lab-revoke"] as const).map(operation=><ActionForm key={operation} action={operationsAction} context={actor} operation={operation}
          label={operation==="lab-verify" ? "Record induction" : "Revoke induction"} secondary={operation==="lab-revoke"}>
          <label>Lab<select name="room" required defaultValue=""><option value="" disabled>Choose a lab</option>
            {data.policies.map(policy=><option key={policy.id} value={policy.id}>{policy.room}</option>)}</select></label>
          <label>Student<select name="student" required defaultValue=""><option value="" disabled>Choose a student</option>
            {data.students.map(student=><option key={student.id} value={student.id}>{student.name}</option>)}</select></label>
          {operation==="lab-verify" && <label>Valid through<input name="validThrough" type="date" required /></label>}
        </ActionForm>)}
      </details>}
    </>}
  </section>;
}
