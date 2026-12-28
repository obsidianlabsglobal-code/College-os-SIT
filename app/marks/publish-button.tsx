"use client";

import { useId, useRef, useState } from "react";
import { sheetSummary, type SheetSummary } from "../../lib/mark-cell";
import { marks } from "../../lib/marks-words";
import styles from "./marks.module.css";

/**
 * "Save and publish" beside "Save": one press shows what will go out, the second sends the same form with publish=yes. The rules are the
 * server's (lib/internal-marks.ts): marks a colleague changed meanwhile are never published unseen.
 */
export function PublishButton({ name, max, label, seen, rows, waiting }: { /** Null for a new test: read from its boxes. */ name: string | null; max: number | null; /** The class. */ label: string;
  /** What was saved when this page was opened. */ seen: string; rows: { id: string; name: string; value: string }[]; /** Some typed marks are not saved yet. */ waiting: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null), wish = useRef<HTMLInputElement>(null), title = useId();
  const [shown, setShown] = useState<(SheetSummary & { test: string; max: number }) | null>(null), [note, setNote] = useState("");
  const look = (form: HTMLFormElement | null) => {
    if (!form || !form.reportValidity()) return;
    const box = (field: string) => (form.elements.namedItem(field) as HTMLInputElement | null)?.value.trim() ?? "";
    const test = name ?? box("name"), outOf = max ?? Number(box("max_marks")), sum = sheetSummary(rows, outOf);
    const wrong = rows.find(r => sheetSummary([r], outOf).wrong);
    if (wrong) { setNote(`Check the mark for ${wrong.name}. Use 0 to ${outOf} (halves allowed), or AB for absent.`); (form.elements.namedItem(`m:${wrong.id}`) as HTMLInputElement | null)?.focus(); return; }
    if (!sum.marked && !sum.absent) { setNote("Type at least one mark first."); return; }
    setNote("");
    setShown({ ...sum, test, max: outOf });
    dialog.current?.showModal();
  };
  return <>
    <input type="hidden" name="publish" ref={wish} defaultValue="" /><input type="hidden" name="seen" value={seen} />
    <button type="button" className="button" onClick={event => look(event.currentTarget.form)}>{waiting || !name ? "Save and publish" : "Publish to students"}</button>
    {note && <p className="error" role="alert">{note}</p>}
    <dialog className="review-dialog" ref={dialog} aria-labelledby={title}>
      <h2 id={title}>Publish {shown?.test} marks?</h2>
      {shown && <>
        <p>Every student of {label} sees their own mark at once.</p>
        <dl className={styles.summary}>
          <div><dt>Marks</dt><dd>{shown.marked}<small>out of {shown.max}</small></dd></div>
          <div><dt>Absent</dt><dd>{shown.absent}</dd></div>
          <div data-attention={shown.empty ? "" : undefined}><dt>Still empty</dt><dd>{shown.empty}</dd></div>
          {shown.highest && shown.lowest && <><div><dt>Highest</dt><dd>{shown.highest.marks}<small>{shown.highest.name}</small></dd></div>
            <div><dt>Lowest</dt><dd>{shown.lowest.marks}<small>{shown.lowest.name}</small></dd></div></>}
        </dl>
        <p className="meta">{shown.empty ? `${shown.empty === 1 ? "1 student has" : `${shown.empty} students have`} no mark yet. You can add ${marks(shown.empty)} later. ` : ""}After this, changing a mark needs a reason.</p>
      </>}
      <div className="row">
        <button className="button secondary" type="button" onClick={() => dialog.current?.close()}>Cancel</button>
        <button className="button" type="button" onClick={event => {
          const form = event.currentTarget.form;
          dialog.current?.close();
          if (!form || !wish.current) return;
          wish.current.value = "yes";
          form.requestSubmit();
          wish.current.value = "";
        }}>Publish</button>
      </div>
    </dialog>
  </>;
}
