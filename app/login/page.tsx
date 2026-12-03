import { InstallBanner } from "../experience/install-banner";
import { Brand } from "../experience/brand";
import { ActionForm } from "../forms";
import Link from "next/link";
import { signIn } from "../actions/session";

export default function LoginPage() {
  return <div className="shell">
    <header className="top"><span className="brand"><Brand /></span><span className="meta">Obsidian Labs</span></header>
    <main className="login" id="main">
      <InstallBanner installableOnly />
      <div className="hero"><h1>Sign in</h1><p className="meta">College OS · Academic workspace</p></div>
      {process.env.NEXUS_FICTIONAL_PILOT === "true" &&
        <p className="panel"><strong>Usability test only.</strong> Use the test account provided by the organizer. Do not enter real grades, attendance, student details, or files.</p>}
      <section className="panel stack">
        <p><strong>Teachers and students</strong> sign in with a 6-digit code sent to their email. No password needed.</p>
        <div><Link className="button" href="/login/code">Sign in with an email code</Link></div>
      </section>
      <section className="panel" aria-labelledby="password-sign-in">
        <h2 id="password-sign-in" className="meta">Password sign-in (office and test accounts only)</h2>
        <ActionForm action={signIn} label="Sign in">
          <label>Email<input type="email" name="email" autoComplete="username" required /></label>
          <label>Password<input type="password" name="password" autoComplete="current-password" required /></label>
        </ActionForm>
      </section>
      <p className="meta">New student? <Link href="/join/student">Ask to join your section</Link></p>
    </main>
  </div>;
}
