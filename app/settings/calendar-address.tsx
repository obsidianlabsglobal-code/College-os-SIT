"use client";

import { useActionState, useState } from "react";
import { calendarFeedAction } from "../actions/calendar-feed";
import { useClientReady } from "../experience/use-client-ready";
import { orLost } from "../../lib/lost-answer";

/** Make, replace or stop the calendar address. A new address is shown here once, with how to add it on each kind of phone. */
export function CalendarAddress({ context, active }: { context: { institution: string; role: string }; active: boolean }) {
  const ready = useClientReady();
  const [state, act, pending] = useActionState(orLost(calendarFeedAction, false), {});
  const [copied, setCopied] = useState("");
  const address = active ? state.address : undefined;
  return <form action={act} className="stack" aria-busy={pending}>
    <input type="hidden" name="institution" value={context.institution} /><input type="hidden" name="role" value={context.role} />
    {address && <div className="stack">
      <label>Your calendar address (shown once)<input readOnly value={address} onFocus={event => event.currentTarget.select()} /></label>
      <div className="row">
        <button type="button" className="button" onClick={() => navigator.clipboard.writeText(address).then(() => setCopied("Address copied."), () => setCopied("Select the address above and copy it."))}>Copy address</button>
        <a className="button secondary" href={address.replace(/^https?:/, "webcal:")}>Add on iPhone</a>
      </div>
      <p role="status" className="meta">{copied}</p>
    </div>}
    <fieldset className="form-fields" disabled={!ready || pending}><div className="row">
      <button name="operation" value="make" className={active ? "button secondary" : "button"}>{active ? "Make a new address" : "Make my calendar address"}</button>
      {active && <button name="operation" value="stop" className="button secondary">Stop this address</button>}
    </div></fieldset>
    {!pending && state.error && <p className="error" role="alert">{state.error}</p>}
    {!pending && state.message && <p className="success" role="status">{state.message}</p>}
  </form>;
}
