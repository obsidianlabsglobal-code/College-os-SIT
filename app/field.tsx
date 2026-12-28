"use client";

import { createContext, useContext, useId, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import styles from "./field.module.css";

const Problems = createContext<Record<string, string> | undefined>(undefined);
export const FormProblems = Problems.Provider;

type Shared = { label: ReactNode; name: string; /** A short help line, read out with the box. */ hint?: ReactNode };
type Control = ({ as?: "input" } & ComponentPropsWithoutRef<"input">) | ({ as: "textarea" } & ComponentPropsWithoutRef<"textarea">)
  | ({ as: "select" } & ComponentPropsWithoutRef<"select">);

/** One labelled box that shows its own problem beside it, linked for screen readers. The problem goes as soon as the box is changed. */
export function Field({ label, name, hint, as: Tag = "input", ...rest }: Shared & Control) {
  const id = useId(), problems = useContext(Problems), [seen, setSeen] = useState<object>();
  const problem = seen === problems ? undefined : problems?.[name];
  const described = [problem && `${id}-problem`, hint && `${id}-hint`].filter(Boolean).join(" ") || undefined;
  const Box = Tag as "input";
  return <div className={styles.field} onChange={() => setSeen(problems)}>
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
