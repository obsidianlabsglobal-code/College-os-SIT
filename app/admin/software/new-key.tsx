"use client";

import { useActionState, useState } from "react";
import { orLost } from "../../../lib/lost-answer";
import { outsideKeyAction } from "../../actions/outside-keys";
import { useClientReady } from "../../experience/use-client-ready";

/** Makes a key and shows it once, or takes one back. */
export function KeyForm({ context, ends }: { context: { institution: string; role: string }; /** The key to take back; none for the form that makes one. */ ends?: { id: string; name: string } }) {
  const ready = useClientReady(), [copied, setCopied] = useState("");
  const [state, act, pending] = useActionState(orLost(outsideKeyAction, false), {});
  return <form action={act} className="stack" aria-busy={pending}>
    <input type="hidden" name="institution" value={context.institution} /><input type="hidden" name="role" value={context.role} />
    {ends && <input type="hidden" name="id" value={ends.id} />}
    {state.key && <div className="stack">
      <label>The new key (shown once)<input readOnly value={state.key} onFocus={event => event.currentTarget.select()} /></label>
      <button type="button" className="button" onClick={() => navigator.clipboard.writeText(state.key!).then(() => setCopied("Key copied."), () => setCopied("Select the key above and copy it."))}>Copy key</button>
      <p role="status" className="meta">{copied || "Give it only to the person who sets up that software. Lost it? Take it back and make another."}</p>
    </div>}
    <fieldset className="form-fields" disabled={!ready || pending}>
      {!ends && <><label>Which software is it for?<input name="name" required minLength={2} maxLength={80} placeholder="College website" /></label>
        <label className="touch"><input type="checkbox" name="draft" /> It may also leave a notice as a draft for me to post</label></>}
      <button name="operation" value={ends ? "take-back" : "make"} className={ends ? "button secondary" : "button"} aria-label={ends ? `Take back the key for ${ends.name}` : undefined}>{ends ? "Take back" : "Make a key"}</button>
    </fieldset>
    {!pending && state.error && <p className="error" role="alert">{state.error}</p>}
    {!pending && state.message && <p className="success" role="status">{state.message}</p>}
  </form>;
}
