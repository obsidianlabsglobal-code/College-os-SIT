import Link from "next/link";
import { InstallBanner } from "../../experience/install-banner";
import { Brand } from "../../experience/brand";
import { AuthArt } from "../../experience/auth-art";
import { ActionForm } from "../../forms";
import { requestSignInCode, signInWithCode } from "../../actions/session";
import { GoogleSignIn } from "../../experience/google-sign-in";

export default async function CodeSignIn({ searchParams }: { searchParams: Promise<{ email?: string; next?: string; code?: string; google?: string }> }) {
  const params = await searchParams;
  const email = params.email?.slice(0, 254);
  // From the email's sign-in link: the code is filled in and one tap on Sign in uses it.
  const code = params.code && /^\d{6}$/.test(params.code) ? params.code : undefined;
  const next = params.next && params.next.startsWith("/") && !params.next.startsWith("//") ? params.next.slice(0, 300) : "";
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
        {code ? <p>Tap <strong>Sign in</strong> to finish signing in as <strong>{email}</strong>.</p>
          : <p>If <strong>{email}</strong> can sign in, a code is on its way. Check your inbox and spam folder. Only the newest email works.</p>}
        <ActionForm action={signInWithCode} label="Sign in">
          <input type="hidden" name="email" value={email} /><input type="hidden" name="next" value={next} />
          <label>6-digit code<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required defaultValue={code} /></label>
        </ActionForm>
        <p className="meta"><Link href={`/login/code${next ? `?next=${encodeURIComponent(next)}` : ""}`}>Use a different email or send a new code</Link></p>
      </section>}
      <p className="meta"><Link href="/login">Sign in with a password instead</Link> · New here? <Link href="/join/student">Students join here</Link> · <Link href="/join/faculty">Faculty join here</Link></p>
    </main>
    </div>
  </div>;
}
