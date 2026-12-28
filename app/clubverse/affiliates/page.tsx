import Link from "next/link";
import { affiliateOfficeView,myAffiliateCommunities } from "../../../lib/club-affiliates";
import { account,scope,workspaceQuery } from "../../../lib/scope";
import { ActionForm } from "../../forms";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { affiliateMemberAction,affiliateOfficeAction } from "../../actions/club-records";

const labels={staff:"College staff",alumni:"Alumni"};
const Kind=()=> <label>Community type<select name="kind"><option value="staff">College staff</option><option value="alumni">Alumni</option></select></label>;

export const metadata = { title: "Staff and alumni communities" };

export default async function Affiliates({searchParams}:{searchParams:Promise<{institution?:string;role?:string}>}) {
  const [user,params]=await Promise.all([account(),searchParams]);
  const current=params.role==="admin" ? await scope(params.institution,params.role) : null;
  const [groups,office]=await Promise.all([myAffiliateCommunities(user.id),current?affiliateOfficeView(current):Promise.resolve(null)]);
  return <Chrome user={user} current={current} section="/clubverse">
    <PageHeader title="Staff and alumni communities" context="Private communities for verified college members and graduates."/>
    {current && <p><Link href={`/clubverse?${workspaceQuery(current)}`}>Back to Clubverse</Link></p>}
    <section className="panel stack" aria-label="Your verified communities">
      <h2>Your communities</h2>
      {!groups.length&&<p className="empty-state">No staff or alumni communities are available to your verified account. If you expected access, ask your college office.</p>}
      {groups.map(group=><article key={`${group.institution_id}:${group.id}`} className="stack club-record">
        <h3>{group.title}</h3><p className="meta">{group.institution} · {labels[group.kind]}</p><p>{group.purpose}</p>
        {group.notice&&<p className="prose-text">{group.notice}</p>}
        <ActionForm action={affiliateMemberAction} operation={group.member?"affiliate-leave":"affiliate-join"} label={group.member?"Leave community":"Join community"} secondary>
          <input type="hidden" name="institution" value={group.institution_id}/><input type="hidden" name="community" value={group.id}/>
        </ActionForm>
      </article>)}
    </section>
    {current&&office&&<div className="grid">
      <section className="panel stack" aria-label="Verify staff or alumni eligibility">
        <h2>Verify an affiliation</h2>
        <p>Check the college’s approved staff or graduate records first. Record only the reference, not a copy of the personal record. This grants access only to the selected community type.</p>
        <ActionForm action={affiliateOfficeAction} context={current} operation="verify-affiliation" label="Verify affiliation">
          <Kind/><label>Verified account email<input type="email" name="email" required maxLength={254}/></label>
          <label>Office verification reference<input name="reference" required maxLength={120}/></label>
          <label>Access expires after this many days<input name="days" type="number" min={1} max={365} defaultValue={90} required/></label>
          <label><input name="confirmed" type="checkbox" required/> I checked the approved institution records for this account.</label>
        </ActionForm>
        <ul className="items">{office.affiliations.map(person=><li key={`${person.account_id}:${person.kind}`}>
          <p>{person.name} · {labels[person.kind]}</p><p>Verification reference: {person.office_reference}</p>
          <ActionForm action={affiliateOfficeAction} context={current} operation="revoke-affiliation" label="Revoke affiliation" secondary>
            <input type="hidden" name="account" value={person.account_id}/><input type="hidden" name="kind" value={person.kind}/>
          </ActionForm>
        </li>)}</ul>
      </section>
      <section className="panel stack" aria-label="Manage affiliate communities">
        <h2>Open a community</h2>
        <ActionForm action={affiliateOfficeAction} context={current} operation="open-affiliate-community" label="Open verified community">
          <Kind/><label>Community name<input name="title" required maxLength={120}/></label>
          <label>Purpose<textarea name="purpose" required maxLength={1200}/></label>
          <label>Welcome notice for members<textarea name="notice" required maxLength={1200}/></label>
        </ActionForm>
        {office.groups.map(group=><article key={group.id} className="stack club-record">
          <h3>{group.title}</h3><p>{labels[group.kind]}</p>
          <ActionForm action={affiliateOfficeAction} context={current} operation="change-affiliate-notice" label="Update member notice" secondary>
            <input type="hidden" name="community" value={group.id}/><label>Member notice<textarea name="notice" required maxLength={1200} defaultValue={group.office_notice}/></label>
          </ActionForm>
          <ActionForm action={affiliateOfficeAction} context={current} operation="close-affiliate-community" label="Close community" secondary>
            <input type="hidden" name="community" value={group.id}/>
          </ActionForm>
        </article>)}
      </section>
    </div>}
  </Chrome>;
}
