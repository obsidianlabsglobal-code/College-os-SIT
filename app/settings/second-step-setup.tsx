"use client";

import { startTransition, useActionState } from "react";
import { startSecondStep, confirmSecondStep, type SecondStepState } from "../actions/account-security";
import { ActionForm } from "../forms";

/** Switching the second step on: scan, keep the codes, then prove it works with one code. The key and the codes are shown only here, once. */
export function SecondStepSetup({ password }: { password: boolean }) {
  const [state, invoke, pending] = useActionState<SecondStepState, FormData>(startSecondStep, {});
  if (!state.setup) return <form className="form" aria-busy={pending} onSubmit={event => { event.preventDefault(); const data = new FormData(event.currentTarget); startTransition(() => invoke(data)); }}>
    <fieldset disabled={pending} className="form-fields">
      {password && <label>Password<input type="password" name="password" autoComplete="current-password" required maxLength={128} /></label>}
      <div><button className="button secondary">{pending ? "Starting…" : "Set up the second step"}</button></div>
    </fieldset>
    {state.error && <p role="alert" className="error">{state.error}</p>}
  </form>;
  const { picture, key, codes } = state.setup;
  return <ol className="items">
    <li className="stack"><strong>Scan this with an authenticator app</strong>
      <svg role="img" aria-label="Picture for your authenticator app" viewBox={`-4 -4 ${picture.size + 8} ${picture.size + 8}`} width={220} height={220} shapeRendering="crispEdges">
        <rect x={-4} y={-4} width={picture.size + 8} height={picture.size + 8} fill="#fff" /><path d={picture.path} fill="#000" /></svg>
      <p className="meta">On the same phone? Type this key into the app instead: <code>{key.replace(/(.{4})/g, "$1 ").trim()}</code></p></li>
    <li className="stack"><strong>Keep these ten codes away from your phone</strong>
      <p className="meta">Write them down or print this page. Each works once, if you ever lose your phone. They are not shown again.</p>
      <ul className="row">{codes.map(code => <li key={code}><code>{code}</code></li>)}</ul></li>
    <li className="stack"><strong>Enter the 6 numbers the app shows now</strong>
      <ActionForm action={confirmSecondStep} label="Switch on the second step">
        <label>6 numbers<input name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\s*[0-9]{3}\s?[0-9]{3}\s*" maxLength={8} required /></label>
      </ActionForm></li>
  </ol>;
}
