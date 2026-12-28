"use client";

import { createContext, useContext, useId, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import styles from "./field.module.css";

const Problems = createContext<Record<string, string> | undefined>(undefined);
export const FormProblems = Problems.Provider;

type Shared = { label: ReactNode; name: string; /** A short help line, read out with the box. */ hint?: ReactNode; /** Said beside the box when it is left empty. */ missing?: string };
type Control = ({ as?: "input" } & ComponentPropsWithoutRef<"input">) | ({ as: "textarea" } & ComponentPropsWithoutRef<"textarea">)
  | ({ as: "select" } & ComponentPropsWithoutRef<"select">);

/** One labelled box that shows its own problem beside it, linked for screen readers. The problem goes as soon as the box is changed. */
export function Field({ label, name, hint, missing = "Fill this in.", as: Tag = "input", ...rest }: Shared & Control) {
  const id = useId(), problems = useContext(Problems), [seen, setSeen] = useState<object>(), [here, setHere] = useState("");
  const problem = here || (seen === problems ? undefined : problems?.[name]);
  const described = [problem && `${id}-problem`, hint && `${id}-hint`].filter(Boolean).join(" ") || undefined;
  const Box = Tag as "input";
  return <div className={styles.field} onChange={() => { setSeen(problems); setHere(""); }}
    // The browser's own check, said beside the box instead of in a bubble that goes away.
    onInvalid={event => { const box = event.target as HTMLInputElement; event.preventDefault(); setHere(box.validity.valueMissing ? missing : box.validationMessage);
      if (Array.from(box.form?.elements ?? []).find(e => (e as HTMLInputElement).validity?.valid === false && e.tagName !== "FIELDSET") === box) box.focus(); }}>
    <label>{label}<Box {...rest as ComponentPropsWithoutRef<"input">} name={name} aria-invalid={problem ? true : undefined} aria-describedby={described} /></label>
    {hint && <span className="meta" id={`${id}-hint`}>{hint}</span>}
    {problem && <p className="error" id={`${id}-problem`}>{problem}</p>}
  </div>;
}

/** Puts the cursor in the first box with a problem, opening a closed group around it. */
export function focusFirstProblem(form: HTMLFormElement, fields: Record<string, string>) {
  const box = Array.from(form.elements).find(element => (element as HTMLInputElement).name in fields && (element as HTMLInputElement).type !== "hidden") as HTMLElement | undefined;
  for (let group = box?.closest("details"); group; group = group.parentElement?.closest("details")) group.open = true;
  box?.focus();
}
