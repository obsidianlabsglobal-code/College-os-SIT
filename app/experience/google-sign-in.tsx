import { ActionForm } from "../forms";
import { signInWithGoogle } from "../actions/session";
import { googleSignInEnabled } from "../../lib/auth";

/** "Continue with Google" when the deployment has a Google sign-in client; nothing otherwise. */
export function GoogleSignIn({ next }: { next?: string }) {
  if (!googleSignInEnabled()) return null;
  return <section className="panel stack" aria-labelledby="google-sign-in">
    <h2 id="google-sign-in" className="sr-only">Sign in with Google</h2>
    <p><strong>Fastest:</strong> use the Google account on your phone. No code, no email to wait for.</p>
    <ActionForm action={signInWithGoogle} label="Continue with Google">
      <input type="hidden" name="next" value={next ?? ""} />
    </ActionForm>
  </section>;
}
