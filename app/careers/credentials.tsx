import { learningCredentials } from "../../lib/learning-credentials";
import type { Scope } from "../../lib/scope";
import { careersAction } from "../actions/careers";
import { ActionForm } from "../forms";

export async function Credentials({ actor }: { actor: Scope }) {
  const records = await learningCredentials(actor);
  const student = actor.role === "student";
  return <section className="panel stack" aria-labelledby="credentials-title">
    <h2 id="credentials-title">{student ? "My learning credentials" : "Learning credentials to review"}</h2>
    <p className="meta">{student ? "Keep a record of learning certificates from external issuers. The office can check an issuer link."
      : "Check the issuer and the learner’s claim before recording verification. The student sees your reason."}</p>
    {records.length ? <ul className="items">{records.map(record => <li className="stack" key={record.id}>
      <div className="row spread"><h3>{record.title}</h3>
        <span className="tag">{record.decision === "verified" ? "Verified by the office" : record.decision === "returned" ? "Needs new evidence" : "Awaiting verification"}</span></div>
      <p className="meta">{record.student && `${record.student} · `}{record.issuer} · Earned {record.earned_on}</p>
      <a href={record.evidence_url} rel="noreferrer noopener" target="_blank">Open issuer evidence (new tab)</a>
      {record.reason && <p>{record.reason}</p>}
      {student ? <ActionForm action={careersAction} context={actor} operation="credential-withdraw" label={`Withdraw ${record.title}`} secondary>
        <input type="hidden" name="credential" value={record.id} />
      </ActionForm> : <details><summary>Record a verification decision</summary>
        <ActionForm action={careersAction} context={actor} operation="credential-review" label="Save decision">
          <input type="hidden" name="credential" value={record.id} />
          <label>Decision<select name="decision" required defaultValue="">
            <option value="" disabled>Choose a decision</option>
            <option value="verified">Verified with issuer</option><option value="returned">Needs new evidence</option>
          </select></label>
          <label>Reason<input name="reason" maxLength={500} required /></label>
        </ActionForm>
      </details>}
    </li>)}</ul> : <p>{student ? "No learning credentials yet." : "No credentials waiting for review."}</p>}
    {student && <details><summary>Add a credential</summary>
      <ActionForm action={careersAction} context={actor} operation="credential-submit" label="Submit for verification">
        <label>Credential name<input name="title" required maxLength={140} /></label>
        <label>Issuer<input name="issuer" required maxLength={140} /></label>
        <label>Date earned<input name="earnedOn" type="date" required /></label>
        <label>Issuer evidence link<input name="source" type="url" required maxLength={2048} /></label>
      </ActionForm>
    </details>}
  </section>;
}
