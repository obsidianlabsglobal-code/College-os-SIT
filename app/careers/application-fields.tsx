"use client";

import { useState } from "react";

export function ApplicationFields({
  final, teamRequired, statement, teamSize,
}: { final: boolean; teamRequired: boolean; statement: string; teamSize: number | null }) {
  const [draft, setDraft] = useState(statement);
  const [size, setSize] = useState(teamSize?.toString() ?? "");
  return <>
    {teamRequired && <label>{final ? "Confirm team size" : "Declared team size"}
      <input name="teamSize" type="number" required={final} min={1} max={50} value={size} onChange={event => setSize(event.target.value)} />
    </label>}
    <label>{final ? "Final statement" : "Statement"}
      <textarea name="statement" required={final} maxLength={3000} value={draft} onChange={event => setDraft(event.target.value)} />
    </label>
  </>;
}
