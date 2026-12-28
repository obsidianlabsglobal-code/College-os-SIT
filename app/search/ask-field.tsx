"use client";

import { useRef } from "react";
import { Voice } from "./voice";

/** The Search page's own box: a plain field that works without JavaScript, with the microphone where the browser has one. */
export function AskField({ defaultValue }: { defaultValue: string }) {
  const input = useRef<HTMLInputElement>(null);
  return <><label className="sr-only" htmlFor="ask-field">Ask or search in your own words</label>
    <input ref={input} id="ask-field" type="text" name="q" enterKeyHint="search" autoComplete="off" minLength={2} maxLength={200} defaultValue={defaultValue} placeholder="Try: apply leave Friday" required />
    <Voice button="Find" onHeard={words => { if (input.current) { input.current.value = words; input.current.focus(); } }} /></>;
}
