"use client";

import { useClientReady } from "./experience/use-client-ready";

import { startTransition, useActionState, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Scope } from "../lib/scope";
import type { ActionState } from "./actions/workflow";

export function ActionForm({
  action, context, operation, children, label, secondary = false, confirmation, confirmationTitle = "Review access change", confirmationLabel = "Confirm change", submissionDisabled = false,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  context?: Pick<Scope, "institution" | "role">;
  operation?: string;
  children?: ReactNode;
  label: string;
  secondary?: boolean;
  confirmation?: string;
  confirmationTitle?: string;
  confirmationLabel?: string;
  submissionDisabled?: boolean;
}) {
  const ready = useClientReady();
  const [state, invoke, pending] = useActionState(action, {});
  const review = useRef<HTMLDialogElement>(null);
  const authorizedSubmit = useRef(false);
  const [values,setValues] = useState<string[]>([]);
  const reviewId = useId();
  const form = useRef<HTMLFormElement>(null);
  const settled = useRef(state);
  // The action is dispatched from onSubmit rather than <form action>, because React resets every field after a form
  // action finishes. A refused submission keeps what was typed; only a successful one clears the form, as before.
  useEffect(() => {
    if (state === settled.current) return;
    settled.current = state;
    if (!state.error) form.current?.reset();
  }, [state]);
  return (
    <form ref={form} className="form" aria-busy={pending} onSubmit={event => {
      event.preventDefault();
      if (!confirmation || authorizedSubmit.current) {
        authorizedSubmit.current = false;
        const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
        startTransition(() => invoke(data));
        return;
      }
      const selections = Array.from(event.currentTarget.querySelectorAll("select"))
        .filter(select => select.value).map(select => select.selectedOptions[0].text);
      setValues(selections);
      review.current?.showModal();
    }}>
      {context && <><input type="hidden" name="institution" value={context.institution} /><input type="hidden" name="role" value={context.role} /></>}
      {operation && <input type="hidden" name="operation" value={operation} />}
      <fieldset disabled={!ready || pending} className="form-fields">
        {children}
        <div><button disabled={submissionDisabled} className={secondary ? "button secondary" : "button"}>{pending ? "Saving…" : label}</button></div>
      </fieldset>
      {confirmation && <dialog className="review-dialog" ref={review} aria-labelledby={reviewId}>
        <h2 id={reviewId}>{confirmationTitle}</h2>
        <p>{confirmation}</p>
        {values.length > 0 && <p className="review-selection">{values.join(" · ")}</p>}
        <div className="row">
          <button className="button secondary" type="button" onClick={() => review.current?.close()}>Cancel</button>
          <button className="button" type="button" onClick={event => {
            const form = event.currentTarget.form;
            review.current?.close();
            if (!form || !form.reportValidity()) return;
            authorizedSubmit.current = true;
            form.requestSubmit();
          }}>{confirmationLabel}</button>
        </div>
      </dialog>}
      {!pending && state.error && <p className="error" role="alert">{state.error}</p>}
      {!pending && state.message && <p className="success" role="status">{state.message}</p>}
    </form>
  );
}
