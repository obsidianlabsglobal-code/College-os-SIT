import { erasures, erasuresDone, partWords, type Erasure, type How, type PreviewLine } from "../../../lib/erasure";
import { localeDateFormat } from "../../../lib/locale-format";
import type { Scope } from "../../../lib/scope";
import { yourDataAction } from "../../actions/your-data";
import { Field } from "../../field";
import { ActionForm } from "../../forms";
import styles from "./erasures.module.css";

const count = (lines: PreviewLine[], part: string, how: How[]) => lines.filter(l => l.part === part && how.includes(l.how)).reduce((n, l) => n + l.n, 0);
const records = (n: number) => `${n} ${n === 1 ? "record" : "records"}`;

/** What goes and what stays, side by side, with how many records. */
function Preview({ lines }: { lines: PreviewLine[] }) {
  const parts = (Object.keys(partWords) as (keyof typeof partWords)[]), goes = parts.filter(p => count(lines, p, ["delete", "blank"])), stays = parts.filter(p => partWords[p].stays && count(lines, p, ["keep", "blank"]));
  return <div className={styles.sides}>
    <div data-side="goes"><h3>Goes</h3><ul>{goes.map(p => <li key={p}>{partWords[p].goes}<small>{records(count(lines, p, ["delete", "blank"]))}</small></li>)}</ul></div>
    <div><h3>Stays, without their name</h3><ul>{stays.map(p => <li key={p}>{partWords[p].stays}<small>{records(count(lines, p, ["keep", "blank"]))}</small></li>)}</ul></div>
  </div>;
}

function One({ current, item, when }: { current: Scope; item: Erasure; when: Intl.DateTimeFormat }) {
  const checked = !!item.prepared_at && !item.old, second = checked && !item.mine && !item.own;
  return <li className="stack">
    <div><strong>{item.name}</strong><br /><span className="meta">{item.email}{item.usn ? ` · USN ${item.usn}` : ""} · agreed on {when.format(item.agreed_at)}</span></div>
    {item.waits.length > 0 ? <><p>This cannot be done yet.</p><ul>{item.waits.map(w => <li key={w}>{w}</li>)}</ul></>
      : item.own ? <p>This is your own request. Two other people carry it out.</p>
      : <>
        <Preview lines={item.preview} />
        {item.elsewhere && <p className="meta">Another college uses the same sign-in, so the name and email stay on the sign-in account. Everything at this college goes.</p>}
        {checked && item.mine && <><p>You checked this on {when.format(item.prepared_at!)}. Now another office member or the principal opens it under My work and decides. Nothing is deleted yet.</p>
          <ActionForm action={yourDataAction} context={current} operation="erase-stop" label="Stop this" secondary><input type="hidden" name="request" value={item.request} /></ActionForm></>}
        {second && <p>{item.prepared_by} checked this on {when.format(item.prepared_at!)}. You are the second person.</p>}
        {!(checked && item.mine) && <details><summary>{second ? "Delete this person's data" : "I checked the list"}</summary>
          <ActionForm action={yourDataAction} context={current} operation={second ? "erase-now" : "erase-prepare"} label={second ? "Delete now" : "Ask a second person"}
            {...second ? { confirmation: "Everything under Goes is removed at once. Nobody can bring it back.", confirmationTitle: `Delete the data of ${item.name}?`, confirmationLabel: "Delete now" } : {}}>
            <input type="hidden" name="request" value={item.request} />
            <Field label={`Type ${item.name}`} name="name" autoComplete="off" required maxLength={200} missing="Type the name as it is shown." hint={second ? "This cannot be undone." : "Nothing is deleted yet. A second person decides."} />
          </ActionForm></details>}
      </>}
  </li>;
}

/** Agreed requests to delete everything: two people look, each types the name, and the second one deletes (lib/erasure.ts). */
export async function Erasures({ current }: { current: Scope }) {
  const [open, done] = await Promise.all([erasures(current), erasuresDone(current)]);
  if (!open) return null;
  const when = localeDateFormat({ dateStyle: "medium", timeZone: "Asia/Kolkata" });
  return <section className="panel stack" aria-labelledby="erase-title">
    <h2 id="erase-title">Agreed: delete the data</h2>
    {open.length ? <ul className="items">{open.map(item => <One key={item.request} current={current} item={item} when={when} />)}</ul> : <p className="empty-state">Nothing is waiting to be deleted.</p>}
    {done.length > 0 && <details><summary>{done.length} carried out</summary><ul className="items">{done.map(d => <li key={d.request}>{when.format(d.done_at)} · checked by {d.first}, deleted by {d.second}</li>)}</ul></details>}
  </section>;
}
