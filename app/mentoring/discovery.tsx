import Link from "next/link";
import { mentorDiscovery } from "../../lib/mentor-discovery";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { mentorDiscoveryAction } from "../actions/mentor-discovery";
import { ActionForm } from "../forms";

export async function MentorDiscovery({current, selected}: {current:Scope;selected?:string}) {
  const page = selected === undefined ? 1 : Number(selected);
  const {listings,requests,more} = await mentorDiscovery(current,page);
  const href = (number:number) => `/mentoring?${workspaceQuery(current)}&mentorPage=${number}#mentor-discovery`;
  const ownListing = current.role === "faculty" ? listings[0] : undefined;
  return <section className="panel stack" aria-labelledby="mentor-discovery" id="mentor-discovery-panel">
    <h2 id="mentor-discovery">{current.role === "admin" ? "Mentor listings awaiting approval" : current.role === "faculty" ? "Mentor availability" : "Find a mentor"}</h2>
    {current.role === "faculty" && page === 1 && <>
      <p>Offer to speak with students about your areas of expertise. The office reviews the listing before students can see it.</p>
      {ownListing && <p>Listing status: {ownListing.state}</p>}
      <ActionForm action={mentorDiscoveryAction} context={current} operation="offer" label="Send listing for review">
        <label>Expertise<textarea name="expertise" required maxLength={240} defaultValue={ownListing?.expertise}/></label>
      </ActionForm>
      {ownListing && ownListing.state !== "withdrawn" && <ActionForm action={mentorDiscoveryAction} context={current} operation="withdraw" label="Withdraw listing" secondary/>}
    </>}
    {current.role !== "faculty" && (listings.length ? <ul className="items">{listings.map(listing=><li key={listing.id}>
      <h3>{listing.name}</h3><p className="prose-text">{listing.expertise}</p>
      {current.role === "admin" ? <ActionForm action={mentorDiscoveryAction} context={current} operation="approve" label="Approve mentor listing">
        <input type="hidden" name="faculty" value={listing.id}/><input type="hidden" name="revision" value={listing.revision}/>
      </ActionForm> : <details><summary>Request a conversation</summary>
        <ActionForm action={mentorDiscoveryAction} context={current} operation="request" label="Send contact request">
          <input type="hidden" name="faculty" value={listing.id}/>
          <label>What would you like to discuss?<textarea name="message" required maxLength={500}/></label>
        </ActionForm>
      </details>}
    </li>)}</ul> : <p>{page === 1 ? "No mentor listings to show yet." : "No listings on this page."}</p>)}
    {current.role !== "admin" && <>
      <h3>Contact requests</h3>
      {requests.length ? <ul className="items">{requests.map(request=><li key={request.id} id={`item-${request.id}`}>
        <strong>{request.name}</strong><p className="prose-text">{request.message}</p><p>Status: {request.state}</p>
        {current.role === "faculty" && request.state === "pending" && <ActionForm action={mentorDiscoveryAction} context={current} operation="decide" label="Record decision">
          <input type="hidden" name="request" value={request.id}/>
          <label>Decision<select name="decision" required defaultValue=""><option value="" disabled>Choose</option>
            <option value="accepted">Accept</option><option value="declined">Decline</option>
          </select></label>
        </ActionForm>}
      </li>)}</ul> : <p className="empty-state">No contact requests on this page.</p>}
    </>}
    {(page !== 1 || more) && <nav className="row" aria-label="Mentor discovery pages">
      {page !== 1 && <Link href={href(Number.isInteger(page) && page>1 && page<=10000 && (listings.length || requests.length) ? page-1 : 1)}>Previous or first page</Link>}
      {more && <Link href={href(page+1)}>Next page</Link>}
    </nav>}
  </section>;
}
