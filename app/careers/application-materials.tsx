import type { myApplicationMaterials } from "../../lib/application-materials";
import type { Scope } from "../../lib/scope";
import { careersAction } from "../actions/careers";
import { ActionForm } from "../forms";

export function ApplicationMaterials({actor,listing,items,editable}: {
  actor:Scope; listing:string; items:Awaited<ReturnType<typeof myApplicationMaterials>>; editable:boolean;
}) {
  if (!editable && !items.length) return null;
  return <details>
    <summary>Materials checklist ({items.filter(item=>item.done).length} of {items.length} ready)</summary>
    <p className="meta">Items the office marked as required come from the listing and must be ready before you submit. Add your own reminders too. These stay private. No files are sent.</p>
    {items.length ? <ul className="items">{items.map(item=><li key={item.id} className="stack">
      <span>{item.label} · {item.done ? "Ready" : "To prepare"}{item.required ? " · Required by the listing" : ""}</span>
      {editable && <div className="row">
        <ActionForm action={careersAction} context={actor} operation="material-mark" label={item.done ? "Mark as to prepare" : "Mark ready"} secondary>
          <input type="hidden" name="listing" value={listing} /><input type="hidden" name="material" value={item.id} />
          <input type="hidden" name="done" value={item.done ? "false" : "true"} />
        </ActionForm>
        {!item.required && <ActionForm action={careersAction} context={actor} operation="material-remove" label={`Remove ${item.label}`} secondary>
          <input type="hidden" name="listing" value={listing} /><input type="hidden" name="material" value={item.id} />
        </ActionForm>}
      </div>}
    </li>)}</ul> : <p className="empty-state">Nothing on your checklist yet.</p>}
    {editable && <ActionForm action={careersAction} context={actor} operation="material-add" label="Add checklist item" secondary>
      <input type="hidden" name="listing" value={listing} />
      <label>Material to prepare<input name="materialLabel" required maxLength={160} /></label>
    </ActionForm>}
  </details>;
}
