"use client";

import { useState } from "react";
import type { Proposal, catalogOptions } from "../../lib/club-views";
import styles from "./proposal-category.module.css";

export function ProposalCategory({ options, draft }: {
  options: Awaited<ReturnType<typeof catalogOptions>>;
  draft?: Proposal;
}) {
  const [category, setCategory] = useState(draft?.category_id ?? options.categories[0]?.id ?? "");
  const [template, setTemplate] = useState(draft?.template_id ?? "");
  const faculty = category === "faculty" || template === "faculty-club";
  const chapter = template === "professional-chapter";
  return <>
    <label>Category<select name="category" value={category} onChange={e => { setCategory(e.target.value); setTemplate(""); }}>
      {options.categories.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select></label>
    <label>Template (optional)<select name="template" value={template} onChange={e => setTemplate(e.target.value)}>
      <option value="">None</option>
      {options.templates.filter(item => item.category_id === category).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select></label>
    {chapter && <label>Professional organization<input name="affiliation" required defaultValue={draft?.affiliation ?? ""} maxLength={160} />
      <span className={styles.hint}>The college reviews this affiliation before recognizing the chapter.</span></label>}
    {faculty ? <>
      <input type="hidden" name="audience" value="faculty" />
      <p className={styles.hint}>Membership is limited to faculty.</p>
    </> : <label>Audience<select name="audience" defaultValue={draft?.audience ?? "campus"}>
      <option value="campus">Students and faculty</option><option value="students">Students</option><option value="faculty">Faculty</option>
    </select></label>}
  </>;
}
