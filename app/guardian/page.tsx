import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "../../lib/auth";
import { firstName } from "../../lib/first-name";
import { guardianHome, relationshipLabel, type LinkState } from "../../lib/guardian";
import { viewerLocale } from "../../lib/locale-format";
import { Chrome } from "../chrome";
import { Icon } from "../experience/workspace-icon";
import homeStyles from "../home/home.module.css";
import { ActionForm } from "../forms";
import { guardianSelf } from "../actions/guardian";
import { VerificationStepper, verificationStep } from "../experience/services-charts";
import { shared, sharedOrder } from "./shared";

const stateText: Record<LinkState, string> = {
  waiting_for_guardian: "Waiting for you to accept", waiting_for_student: "Waiting for the student to confirm",
  waiting_for_check: "Waiting for the college office to check your identity", active: "The student has not shared anything with you right now",
  paused: "Paused. The college or the student has stopped sharing for now", ended: "Ended",
};

// What the person can do about each state: nothing, but they should know who acts next.
const nextStep: Partial<Record<LinkState, string>> = {
  waiting_for_student: "The student confirms on their own Guardians page.", waiting_for_check: "Take an identity document to the college office. They check it in person.",
  active: "When they share something, it appears here.",
};

export const metadata = { title: "Guardian home" };

// GU-001: a guardian's own home, drawn like every other home: an invitation to answer first, then each student with one tap to what they
// share. It needs only a signed-in account (email code); it never opens a college workspace. It names what is shared but reads none of it:
// each record is read, and audited, only when it is opened.
export default async function GuardianHome() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect(`/login/code?next=${encodeURIComponent("/guardian")}`);
  const user = session.user;
  const { invitations, links } = await guardianHome({ id: user.id, email: user.email });
  const day = (d: Date) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "Asia/Kolkata" }).format(d);
  const name = user.name.includes("@") ? "" : firstName(user.name);
  return <Chrome user={user} current={null}>
    <div className={homeStyles.home}>
      <header className={homeStyles.head}>
        <h1>{name ? <><span className="nx-serif">Good to see you,</span> {name}{name.endsWith(".") ? "" : "."}</> : "Welcome."}</h1>
        <p>Guardian · {user.email}</p>
      </header>
      {invitations.map(i => <section key={i.id} className={`panel stack ${homeStyles.invitation}`} aria-label={`Invitation from ${i.student}`}>
        <h2>Accept the invitation for {i.student}</h2>
        <p>{i.initiated_by === "student" ? `${i.student} invited you` : `${i.college} recorded you`} as {relationshipLabel[i.relationship].toLowerCase()}{i.initiated_by === "student" ? `, at ${i.college}` : ""}.</p>
        <ActionForm action={guardianSelf} operation="accept" label="Accept">
          <input type="hidden" name="link" value={i.id} />
          <label>Your full name<input name="name" required minLength={2} maxLength={120} autoComplete="name" /></label>
        </ActionForm>
        <VerificationStepper current={i.initiated_by === "student" ? 2 : 1} />
        <p className="meta">Next, the college office checks who you are in person. Then you see only what {i.student} chooses to share.</p>
      </section>)}
      {links.map((l, index) => {
        const types = l.state === "active" ? sharedOrder.filter(t => l.types.includes(t)) : [], open = types.length > 0;
        return <section key={l.id} className={homeStyles.top} aria-label={`Student ${l.student}`}>
          <div className={`${open && !index && !invitations.length ? "nx-slab" : "panel"} ${homeStyles.main}`}>
            <p className={homeStyles.eyebrow}>{l.college}</p>
            <h2>{l.student}</h2>
            <p className={homeStyles.detail}>{open ? `You see what ${l.student} shares${l.expires_at ? `, until ${day(l.expires_at)}` : ""}.` : `${stateText[l.state]}.`}</p>
            {!open && nextStep[l.state] && <p className={homeStyles.note}>{nextStep[l.state]}</p>}
            {!open && verificationStep(l.state) !== null && l.state !== "active" && <VerificationStepper current={verificationStep(l.state)!} />}
            {open && <p className={homeStyles.actions}><Link className="button" href={`/guardian/${l.id}?view=${types[0]}`}>Open {shared[types[0]].what.toLowerCase()}</Link></p>}
          </div>
          <div className={homeStyles.needs}>
            {types.length > 1 && <ul className={homeStyles.list} aria-label={`More that ${l.student} shares`}>{types.slice(1).map(t => <li key={t}><Link href={`/guardian/${l.id}?view=${t}`}>
              <span className={homeStyles.mark} data-area={shared[t].area}><Icon name={shared[t].icon} size={18} /></span>
              <span className={homeStyles.text}><strong>{shared[t].what}</strong><span className={homeStyles.why}>{shared[t].why}</span></span>
              <Icon name="chevron" size={18} />
            </Link></li>)}</ul>}
            <details className={homeStyles.fold}><summary>Stop seeing {l.student}</summary>
              <ActionForm action={guardianSelf} operation="leave" label="Leave" secondary confirmationTitle="Leave this link"
                confirmation="You will no longer see anything for this student. The student can invite you again.">
                <input type="hidden" name="link" value={l.id} />
              </ActionForm>
            </details>
          </div>
        </section>;
      })}
      {!invitations.length && !links.length && <section className={`panel ${homeStyles.main}`} aria-labelledby="home-main">
        <h2 id="home-main">Nothing here yet</h2>
        <p className={homeStyles.detail}>Ask your son or daughter to invite this email from their Guardians page.</p>
        <p className={homeStyles.note}>It works only when their college has switched guardian access on.</p>
      </section>}
    </div>
  </Chrome>;
}
