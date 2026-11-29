"use client";

import { useState } from "react";

export function PortfolioLinks({ teacher, classmate }: { teacher: string; classmate?: string }) {
  const [message, setMessage] = useState("");
  async function copy(path: string) {
    try {
      await navigator.clipboard.writeText(new URL(path,window.location.origin).href);
      setMessage("Portfolio link copied.");
    } catch {
      setMessage("Could not copy. Use the address shown below.");
    }
  }

  const links = [{path:teacher,label:"Teacher or mentor"},...(classmate ? [{path:classmate,label:"Classmate"}] : [])];
  return <details>
    <summary>Copy an authorized portfolio link</summary>
    <p className="meta">The recipient must sign in. The link stops showing your portfolio if you turn sharing off or the recipient loses access.</p>
    {links.map(({label,path})=><div className="row" key={label}>
      <button className="button secondary" type="button" onClick={()=>void copy(path)}>Copy link for {label.toLowerCase()}</button>
      <label>{label} address<input readOnly value={path} onFocus={event=>event.target.select()} /></label>
    </div>)}
    {message && <p role="status">{message}</p>}
  </details>;
}
