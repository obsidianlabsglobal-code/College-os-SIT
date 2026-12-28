"use client";

import { useClientReady } from "./experience/use-client-ready";

import Link from "next/link";
import { startTransition, useActionState, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { orLost } from "../lib/lost-answer";
import type { Scope } from "../lib/scope";
import type { ActionState } from "./actions/workflow";
import { FormProblems, focusFirstProblem } from "./field";
import { DraftStatus, draftKey, useChoiceChips, useChoiceFilters, useFormDraft } from "./experience/ui-kit";

// Bible p7 (row 382): long forms whose typed words are kept on this phone until they are sent. Opt in with the draft prop,
// or by operation here (the student service request and a teacher's research proposal).
const draftOperations = new Set(["create-request", "research-propose"]);

export function ActionForm({
  action, context, operation, children, label, secondary = false, confirmation, confirmationTitle = "Review access change", confirmationLabel = "Confirm change", submissionDisabled = false,
  draft, once = false, onSettled, beside,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  /** Pages pass the whole scope; the account (when present) keeps one person's draft away from another's on a shared phone. */
  context?: Pick<Scope, "institution" | "role"> & { account?: string };
  operation?: string;
  children?: ReactNode;
  label: string;
  secondary?: boolean;
  confirmation?: string;
  confirmationTitle?: string;
  confirmationLabel?: string;
  submissionDisabled?: boolean;
  /** Keep a draft of this form on this phone (also on for the operations listed above). */
  draft?: boolean;
  /** Stores something new: the same send arriving twice (a double press, a lost answer sent again) is stored once (lib/send-once.ts). */
  once?: boolean;
  /** Told each answer of the action, for a form whose boxes belong to a client component. */
  onSettled?: (state: ActionState) => void;
  /** A second choice in the row of the send button. */
  beside?: ReactNode;
}) {
  const ready = useClientReady();
  const [state, invoke, pending] = useActionState(orLost(action, once), {});
  const review = useRef<HTMLDialogElement>(null);
  const authorizedSubmit = useRef(false);
  const [values,setValues] = useState<string[]>([]);
  const reviewId = useId();
  const form = useRef<HTMLFormElement>(null);
  const settled = useRef(state);
  const sendKey = useRef<string | null>(null);
  const keep = (draft ?? draftOperations.has(operation ?? "")) && !confirmation;
  const { savedAt, clear: clearDraft } = useFormDraft(form, keep ? draftKey([context?.account, context?.institution, context?.role, operation]) : null);
  useChoiceFilters(form, ready);
  useChoiceChips(form, ready);
  // The action is dispatched from onSubmit rather than <form action>, because React resets every field after a form
  // action finishes. A refused submission keeps what was typed; only a successful one clears the form, as before.
  useEffect(() => {
    if (state === settled.current) return;
    settled.current = state;
    if (!state.error) { sendKey.current = null; form.current?.reset(); clearDraft(); }
    else if (state.fields && form.current) focusFirstProblem(form.current, state.fields);
    onSettled?.(state);
  }, [state, clearDraft, onSettled]);
  return (
    <form ref={form} className="form" aria-busy={pending} onSubmit={event => {
      event.preventDefault();
      if (!confirmation || authorizedSubmit.current) {
        authorizedSubmit.current = false;
        const data = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
        if (once) sendKey.current ??= crypto.randomUUID?.() ?? null;
        if (sendKey.current) data.set("send-key", sendKey.current);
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
        <FormProblems value={state.fields}>{children}</FormProblems>
        {keep && <DraftStatus savedAt={savedAt} onDiscard={() => { clearDraft(); form.current?.reset(); }} />}
        <div className={beside ? "row" : undefined}><button disabled={submissionDisabled} className={secondary ? "button secondary" : "button"}>{pending ? "Saving…" : label}</button>{beside}</div>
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
      {!pending && state.message && <p className="success" role="status">{state.message}{state.next && <> <Link href={state.next.href}>{state.next.label}</Link></>}</p>}
    </form>
  );
}
