import { alumniOffers } from "../../lib/alumni";
import { researchInviteInbox, researchTeams } from "../../lib/research-teams";
import type { Scope } from "../../lib/scope";
import { OptInNetwork, type NetworkLink } from "../experience/services-charts";

// Design Bible row 253 (opt-in network): only connections where both sides chose to be reachable. Research teams you joined or
// were invited to after you allowed invitations, and alumni the office paired you with (or you asked to be paired with) from
// alumni who agreed to be contacted. The same records are listed in full in the sections below.
export async function StudentNetwork({ actor }: { actor: Scope }) {
  const [teams, inbox, offers] = await Promise.all([researchTeams(actor, 1), researchInviteInbox(actor), alumniOffers(actor)]);
  const links: NetworkLink[] = [
    ...teams.filter(team => team.joined).map(team => ({ key: `team-${team.project_id}`, name: team.title, kind: "Research team", state: "joined" as const })),
    ...(inbox?.invitations ?? []).map(invite => ({ key: `invite-${invite.project}`, name: invite.title, kind: "Research team", state: "invited" as const })),
    ...offers.filter(offer => offer.my_state === "approved" || offer.my_state === "requested")
      .map(offer => ({ key: `alum-${offer.id}`, name: offer.alum, kind: "Alum", state: offer.my_state === "approved" ? "approved" as const : "requested" as const })),
  ];
  if (!links.length) return null;
  return <section className="panel stack" aria-labelledby="network-title">
    <h2 id="network-title">Your opt-in network</h2>
    <p className="meta">People and teams you are connected to only because both of you agreed: research leads can invite you only while you allow team invitations, and alumni appear only if they agreed to be contacted.</p>
    <OptInNetwork title="You and your opt-in connections" links={links} />
    <ul className="items">{links.map(link => <li key={link.key}><strong>{link.name}</strong> · {link.kind} · {
      { joined: "you joined", invited: "invited you", approved: "paired with you by the office", requested: "you asked the office to pair you", open: "open to join" }[link.state]}</li>)}</ul>
  </section>;
}
