import Link from "next/link";
import { finishSignIn } from "../../actions/account-security";
import { AuthArt } from "../../experience/auth-art";
import { Brand } from "../../experience/brand";
import { ActionForm } from "../../forms";
import { safeNextPath } from "../../../lib/safe-next";

export const metadata = { title: "Second step" };

export default async function SecondStep({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNextPath((await searchParams).next) ?? "";
  return <div className="shell nx-auth">
    <AuthArt />
    <div className="nx-auth-side">
      <header className="top"><span className="brand"><Brand /></span><span className="meta">College OS</span></header>
      <main className="login" id="main">
        <div className="hero"><h1>One more step</h1><p className="meta">Open the authenticator app on your phone and enter the 6 numbers it shows for College OS.</p></div>
        <section className="panel stack">
          <ActionForm action={finishSignIn} label="Sign in">
            <input type="hidden" name="next" value={next} />
            <label>Code<input name="code" autoComplete="one-time-code" required maxLength={20} /></label>
            <label><input type="checkbox" name="trust" /> Do not ask on this device for 30 days. Only tick this on your own phone or computer.</label>
          </ActionForm>
          <p className="meta">Lost your phone? Enter one of the ten codes you kept. Lost those too? Ask another office member to switch the second step off for you.</p>
          <p className="meta"><Link href="/login">Start again</Link></p>
        </section>
      </main>
    </div>
  </div>;
}
