"use client";

import { useEffect, useState } from "react";
import { ActionForm } from "../../forms";
import { requestSignInCode } from "../../actions/session";

/** "Send a new code", held back for the minute the server also holds it back (lib/auth.ts secondsUntilNewCode). */
export function ResendCode({ email, next, wait }: { email: string; next: string; wait: number }) {
  const [left, setLeft] = useState(wait);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(timer);
  }, [left]);
  return <ActionForm action={requestSignInCode} label={left > 0 ? `Send again in ${left} s` : "Send a new code"} submissionDisabled={left > 0} secondary>
    <input type="hidden" name="email" value={email} /><input type="hidden" name="next" value={next} />
  </ActionForm>;
}
