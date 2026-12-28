import Link from "next/link";
import { InstallBanner } from "../../experience/install-banner";
import { Brand } from "../../experience/brand";
import { AuthArt } from "../../experience/auth-art";
import { ActionForm } from "../../forms";
import { requestSignInCode, signInWithCode } from "../../actions/session";
import { GoogleSignIn } from "../../experience/google-sign-in";
import { secondsUntilNewCode } from "../../../lib/auth";
import { JoinLinks } from "../join-links";
import { ResendCode } from "./resend-code";
import { CodeInput } from "../../experience/ui-kit";

/** "a…@college.edu": enough to recognise the inbox without showing the whole address on screen. */
const masked = (email: string) => { const at = email.lastIndexOf("@"); return at > 0 ? `${email[0]}…${email.slice(at)}` : `${email[0] ?? ""}…`; };

export const metadata = { title: "Sign in with an email code" };

export default async function CodeSignIn({ searchParams }: { searchParams: Promise<{ email?: string; next?: string; code?: string; google?: string }> }) {
  const params = await searchParams;
  const email = params.email?.slice(0, 254);
  // From the email's sign-in link: the code is filled in and one tap on Sign in uses it.
  const code = params.code && /^\d{6}$/.test(params.code) ? params.code : undefined;
  const next = params.next && params.next.startsWith("/") && !params.next.startsWith("//") ? params.next.slice(0, 300) : "";
  const resend = email ? await secondsUntilNewCode(email) : null;
  return <div className="shell nx-auth">
    <AuthArt />
    <div className="nx-auth-side">
    <header className="top"><span className="brand"><Brand /></span><span className="meta">College OS</span></header>
    <main className="login" id="main">
      <InstallBanner installableOnly />
      <div className="hero"><h1>Sign in with an email code</h1><p className="meta">No password needed. We email you a 6-digit code that works once for 10 minutes.</p></div>
      {params.google === "failed" && <p className="panel" role="alert">Google sign-in did not finish. Try again, or get a code by email below.</p>}
      {!email && <GoogleSignIn next={next} />}
      {!email ? <section className="panel">
        <ActionForm action={requestSignInCode} label="Email me a code">
          <input type="hidden" name="next" value={next} />
          <label>Email<input type="email" name="email" autoComplete="email" required maxLength={254} /></label>
        </ActionForm>
      </section> : <section className="panel stack">
        {code ? <p>Tap <strong>Sign in</strong> to finish signing in as <strong>{masked(email)}</strong>.</p>
          : <p role="status">Code sent to <strong>{masked(email)}</strong>. Check your inbox and Spam folder; only the newest email works.</p>}
        <ActionForm action={signInWithCode} label="Sign in">
          <input type="hidden" name="email" value={email} /><input type="hidden" name="next" value={next} />
          <label>6-digit code<CodeInput name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\s*[0-9]{3}[\s\-]?[0-9]{3}\s*" maxLength={12} required defaultValue={code} /></label>
        </ActionForm>
        <div className="stack resend-code"><p className="meta">No email after a minute, or the code has expired?</p>
          <ResendCode key={resend?.sentAt ?? "none"} email={email} next={next} wait={resend?.seconds ?? 0} /></div>
        <p className="meta"><Link href={`/login/code${next ? `?next=${encodeURIComponent(next)}` : ""}`}>Use a different email</Link></p>
      </section>}
      <p className="meta"><Link href="/login">Sign in with a password instead</Link></p>
      <JoinLinks />
    </main>
    </div>
  </div>;
}
