import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import type { Scope } from "./scope";
import type { Upload } from "./files";
import { WorkflowError } from "./workflow-error";

// The same send arriving twice (a double press, a lost answer sent again) is stored once. The form makes one key per thing sent
// (app/forms.tsx, `once`); the first send with that key does the work, and the same send again gets the first record back. A new send, even
// with the same words, has a new key and is stored as a second one.

/** The key a form sent, or undefined: an old page, or a caller that is not a form. */
export const sendKey = (form: FormData) => z.uuid().safeParse(form.get("send-key")).data;

const fingerprint = (content: unknown) => createHash("sha256").update(JSON.stringify(content) ?? "").digest("hex");
/** Files are compared by what is in them. */
export const fileMarks = (files: readonly Upload[] | null | undefined) =>
  (files ?? []).map(file => [file.filename, createHash("sha256").update(file.bytes).digest("hex")]);

/** Does `work` once per key inside the caller's transaction and returns the id it stored. If `work` fails, the key is free again. */
export async function once(client: PoolClient, who: Pick<Scope, "institution" | "account">, operation: string, key: string | undefined,
  content: unknown, work: () => Promise<string>): Promise<string> {
  if (!key) return work();
  const mark = fingerprint(content), id = [who.institution, who.account, operation, key];
  // Two sends at the same moment: the second waits here until the first is finished, then finds its record.
  const { rowCount } = await client.query(`INSERT INTO form_send (institution_id,account_id,operation,send_key,fingerprint) VALUES ($1,$2,$3,$4,$5)
    ON CONFLICT DO NOTHING`, [...id, mark]);
  if (!rowCount) {
    const { rows: [first] } = await client.query<{ entity_id: string; fingerprint: string }>(`SELECT entity_id,fingerprint FROM form_send
      WHERE institution_id=$1 AND account_id=$2 AND operation=$3 AND send_key=$4`, id);
    if (first?.fingerprint !== mark) throw new WorkflowError("This was already sent, with different words. Refresh to see what was sent before you send it again.");
    return first.entity_id;
  }
  const entity = await work();
  await client.query("UPDATE form_send SET entity_id=$5 WHERE institution_id=$1 AND account_id=$2 AND operation=$3 AND send_key=$4", [...id, entity]);
  await client.query("DELETE FROM form_send WHERE institution_id=$1 AND account_id=$2 AND created_at<clock_timestamp()-interval '30 days'", id.slice(0, 2));
  return entity;
}
