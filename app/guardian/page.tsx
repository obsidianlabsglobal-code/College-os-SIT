import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "../../lib/auth";
import { guardianHome, recordLabel, relationshipLabel, type LinkState } from "../../lib/guardian";
import { viewerLocale } from "../../lib/locale-format";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { guardianSelf } from "../actions/guardian";
import { VerificationStepper, verificationStep } from "../experience/services-charts";

const stateText: Record<LinkState, string> = {
  waiting_for_guardian: "Waiting for you to accept", waiting_for_student: "Waiting for the student to confirm",
  waiting_for_check: "Waiting for the college office to check your identity", active: "Active",
  paused: "Paused. The college or the student has stopped sharing for now.", ended: "Ended",
};

// GU-001: a guardian's own page. It needs only a signed-in account (email code); it never opens a college workspace.
export default async function GuardianHome() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect(`/login/code?next=${encodeURIComponent("/guardian")}`);
  const user = session.user;
  const { invitations, links } = await guardianHome({ id: user.id, email: user.email });
  const day = (d: Date) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(d);
  return <Chrome user={user} current={null}>
    <section className="panel stack" aria-labelledby="guardian-home">
      <h1 id="guardian-home">Guardian</h1>
      <p className="meta">Signed in as {user.email}. You see only what a student chose to share, only while their college allows it.</p>
    </section>
    {invitations.map(i => <section key={i.id} className="panel stack" aria-label={`Invitation from ${i.student}`}>
      <h2>{i.student} · {i.college}</h2>
      <p>{i.initiated_by === "student" ? `${i.student} invited you` : "The college office recorded you"} as {relationshipLabel[i.relationship].toLowerCase()}.</p>
      <VerificationStepper current={i.initiated_by === "student" ? 2 : 1} />
      <p className="meta">After you accept, the college office checks who you are in person. Nothing is shared until the student chooses.</p>
      <ActionForm action={guardianSelf} operation="accept" label="Accept">
        <input type="hidden" name="link" value={i.id} />
        <label>Your full name<input name="name" required minLength={2} maxLength={120} autoComplete="name" /></label>
      </ActionForm>
    </section>)}
    {links.map(l => <section key={l.id} className="panel stack" aria-label={`Student ${l.student}`}>
      <h2>{l.student} · {l.college}</h2>
      <p className="meta">{relationshipLabel[l.relationship]} · {stateText[l.state]}</p>
      {verificationStep(l.state) !== null && <VerificationStepper current={verificationStep(l.state)!} done={l.state === "active"} />}
      {l.state === "active" && (l.types.length
        ? <><p>Shared with you: {l.types.map(t => recordLabel[t]).join(", ")}{l.expires_at ? `, until ${day(l.expires_at)}` : ""}.</p>
          <div><Link className="button" href={`/guardian/${l.id}`}>Open</Link></div></>
        : <p>The student has not shared anything with you right now.</p>)}
      <ActionForm action={guardianSelf} operation="leave" label="Leave" secondary confirmationTitle="Leave this link"
        confirmation="You will no longer see anything for this student. The student can invite you again.">
        <input type="hidden" name="link" value={l.id} />
      </ActionForm>
    </section>)}
    {!invitations.length && !links.length && <p className="panel">Nothing here yet. A student adds you by inviting this email, and only when their college has switched guardian access on.</p>}
  </Chrome>;
}
