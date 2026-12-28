import { InstallBanner } from "../experience/install-banner";
import { Brand } from "../experience/brand";
import { AuthArt } from "../experience/auth-art";
import { ActionForm } from "../forms";
import Link from "next/link";
import { signIn } from "../actions/session";
import { GoogleSignIn } from "../experience/google-sign-in";
import { JoinLinks } from "./join-links";

export const metadata = { title: "Sign in" };

export default function LoginPage() {
  return <div className="shell nx-auth">
    <AuthArt />
    <div className="nx-auth-side">
    <header className="top"><span className="brand"><Brand /></span><span className="meta">Obsidian Labs</span></header>
    <main className="login" id="main">
      <InstallBanner installableOnly />
      <div className="hero"><h1>Sign in</h1><p className="meta">College OS · Sign in for students, teachers and staff</p></div>
      {process.env.NEXUS_FICTIONAL_PILOT === "true" &&
        <p className="panel"><strong>Usability test only.</strong> Use the test account provided by the organizer. Do not enter real grades, attendance, student details, or files.</p>}
      <GoogleSignIn />
      <section className="panel stack">
        <p><strong>Teachers and students</strong> sign in with a 6-digit code sent to their email. No password needed.</p>
        <div><Link className="button nx-main" href="/login/code">Sign in with an email code</Link></div>
      </section>
      <section className="panel">
        <p className="meta"><strong>Office accounts</strong> use a password.</p>
        <ActionForm action={signIn} label="Sign in">
          <label>Email<input type="email" name="email" autoComplete="username" required /></label>
          <label>Password<input type="password" name="password" autoComplete="current-password" required /></label>
        </ActionForm>
      </section>
      <JoinLinks />
    </main>
    </div>
  </div>;
}
