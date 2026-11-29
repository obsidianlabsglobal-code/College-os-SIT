"use client";

import { useState } from "react";
import type { Scope } from "../../lib/scope";
import { careersAction } from "../actions/careers";
import { ActionForm } from "../forms";

export function ResumeEditor({ actor, starter, body, revision }: {
  actor: Pick<Scope,"institution"|"role">; starter:string; body:string; revision:number;
}) {
  const [text,setText] = useState(body);
  return <section className="panel stack" aria-labelledby="resume-title">
    <h2 id="resume-title">Résumé draft</h2>
    <p className="meta">The starter uses your interests and selected portfolio records. Only you can see the saved draft. Review it for details you want to share before downloading.</p>
    <ActionForm action={careersAction} context={actor} operation="resume-save" label="Save résumé draft">
      <input type="hidden" name="revision" value={revision} />
      <label>Résumé text<textarea name="body" rows={10} required maxLength={12000} value={text} onChange={e=>setText(e.target.value)} /></label>
    </ActionForm>
    <div className="row">
      <button className="button secondary" type="button" onClick={()=>setText(starter)} disabled={text===starter}>Use portfolio starter</button>
      <a className="button secondary" href={`data:text/plain;charset=utf-8,${encodeURIComponent(text.toWellFormed())}`} download="resume.txt">Download text</a>
    </div>
  </section>;
}
