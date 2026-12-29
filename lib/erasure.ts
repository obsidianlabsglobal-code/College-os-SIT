import type { PoolClient } from "pg";
import { z } from "zod";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { tellDeciders } from "./waiting";
import { onlyFor, stale, WorkflowError } from "./workflow-error";
import { lockDeletion } from "./your-data";

// Carrying out an agreed request to delete one's data. The rules, one for every table, and the deletion itself are in the database
// (db/999_zzzzzzzzzzzzzzzzzz_185_erasure.sql): the app's own login has no other way to delete these rows. Two people of the office, or one
// of them and the principal, each see what goes and what stays and type the person's name. Only the second one's press deletes, in one step
// or not at all. There is no timer.

export type Part = "contact" | "alerts" | "study" | "requests" | "care" | "clubs" | "bus" | "work" | "marks" | "money" | "trace" | "shared";
export type How = "delete" | "blank" | "keep";
/** What each part means for the office. `keep` says why it stays. */
export const partWords: Record<Part, { goes: string; stays?: string }> = {
  contact: { goes: "Name, email, phone number and sign-in" }, alerts: { goes: "Alerts, searches, settings and questions to AURA" }, study: { goes: "Study tools, profile, résumé and applications" },
  requests: { goes: "Their words in requests, letters, cases and bookings", stays: "That a request or case existed, and how it ended" }, care: { goes: "Mentoring notes and links to parents" },
  clubs: { goes: "What they wrote in classes, clubs, teams and projects" }, bus: { goes: "Their bus, stop and choices", stays: "How many people rode a bus" },
  work: { goes: "Work they handed in, its files and the feedback" },
  marks: { goes: "Remarks written beside marks and attendance", stays: "Marks, attendance, exams and results, with the USN. The college must be able to prove them" },
  money: { goes: "Remarks written beside fees", stays: "Fees, payments and loans, for the accounts" }, trace: { goes: "Nothing", stays: "The record of who did what and when. It holds no words" },
  shared: { goes: "Nothing", stays: "Clubs, events and teams that others still use, without this person's name" },
};
export type PreviewLine = { part: Part; how: How; n: number };
export type Erasure = { request: string; name: string; email: string; usn: string | null; agreed_at: Date; prepared_by: string | null; prepared_at: Date | null; /** This person did the first check. */ mine: boolean;
  /** The request is this person's own. */ own: boolean; /** The first check is older than two weeks. */ old: boolean; elsewhere: boolean; waits: string[]; preview: PreviewLine[] };

const office = (scope: Scope) => scope.role === "admin" || scope.role === "principal";
const holds = "EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role=$3 AND a.ended_at IS NULL)";

/** Every agreed request to delete everything that is not carried out, with what would happen now. The principal sees the ones already checked by the office. */
export async function erasures(scope: Scope): Promise<Erasure[] | null> {
  if (!office(scope)) return null;
  const key = [scope.institution, scope.account, scope.role];
  if (!(await db.query(`SELECT 1 WHERE ${holds}`, key)).rowCount) return null;
  const { rows } = await db.query<Omit<Erasure, "preview">>(`SELECT r.id AS request,x.name,x.email,(SELECT p.usn FROM person_detail p WHERE p.institution_id=$1 AND p.account_id=r.account_id) AS usn,r.closed_at AS agreed_at,
      u.name AS prepared_by,e.prepared_at,coalesce(e.prepared_by=$2,false) AS mine,r.account_id=$2 AS own,coalesce(e.prepared_at<clock_timestamp()-interval '14 days',false) AS old,
      public.erasure_elsewhere($1,r.account_id) AS elsewhere,public.erasure_waits($1,r.account_id) AS waits
    FROM deletion_request r CROSS JOIN LATERAL public.erasure_person($1,r.id) x LEFT JOIN erasure e ON (e.institution_id,e.request_id)=(r.institution_id,r.id) LEFT JOIN "user" u ON u.id=e.prepared_by
    WHERE r.institution_id=$1 AND r.state='agreed' AND r.what='everything' AND e.done_at IS NULL AND ($3='admin' OR e.prepared_at IS NOT NULL) AND ${holds}
    ORDER BY r.closed_at LIMIT 20`, key);
  return Promise.all(rows.map(async row => ({ ...row, preview: row.waits.length ? [] : await preview(scope, row.request) })));
}
const preview = async (scope: Scope, request: string) => (await db.query<{ part: Part; how: How; n: string }>("SELECT part,how,n FROM public.erasure_preview($1,$2,$3)",
  [scope.institution, request, scope.account])).rows.map(r => ({ ...r, n: Number(r.n) }));

/** What was carried out, newest first: who and when. No name is left to show. */
export async function erasuresDone(scope: Scope) {
  if (!office(scope)) return [];
  return (await db.query<{ request: string; done_at: Date; first: string; second: string }>(`SELECT e.request_id AS request,e.done_at,a.name AS first,b.name AS second FROM erasure e
    JOIN "user" a ON a.id=e.prepared_by JOIN "user" b ON b.id=e.approved_by WHERE e.institution_id=$1 AND e.done_at IS NOT NULL AND ${holds} ORDER BY e.done_at DESC LIMIT 20`, [scope.institution, scope.account, scope.role])).rows;
}

/** The office's press waits for a press of the person or of a colleague, and is told when they took the request back or it was carried out meanwhile. */
async function stillAgreed(client: PoolClient, scope: Scope, request: string) {
  await lockDeletion(client, request);
  const { rows: [now] } = await client.query<{ back: boolean; done: boolean }>(`SELECT r.state='withdrawn' AS back,EXISTS (SELECT 1 FROM erasure e WHERE (e.institution_id,e.request_id)=(r.institution_id,r.id) AND e.done_at IS NOT NULL) AS done
    FROM deletion_request r WHERE r.institution_id=$1 AND r.id=$4 AND ${holds}`, [scope.institution, scope.account, scope.role, request]);
  if (now?.back) throw new WorkflowError("This person took the request back. Nothing was deleted.");
  if (now?.done) throw new WorkflowError("This was already carried out.");
}

const input = z.object({ request: z.uuid(), name: z.string("Type the person's name.").trim().min(1, "Type the person's name.").max(200) });
/** The first person has looked at the list and typed the name. Deletes nothing. */
export async function prepareErasure(scope: Scope, raw: unknown) {
  const x = input.parse(raw);
  if (scope.role !== "admin") throw onlyFor("admin");
  await transaction(async client => {
    await stillAgreed(client, scope, x.request);
    await client.query("SELECT public.prepare_erasure($1,$2,$3,$4)", [scope.institution, x.request, scope.account, x.name]);
    await tellDeciders(client, scope.institution, scope.account, x.request, "privacy.erasure_prepared");
  });
}
/** The second person has looked at the list, typed the name and pressed Delete. All of it happens, or nothing. */
export async function carryOutErasure(scope: Scope, raw: unknown): Promise<Record<string, number>> {
  const x = input.parse(raw);
  if (!office(scope)) throw onlyFor("admin", "principal");
  return transaction(async client => {
    await stillAgreed(client, scope, x.request);
    // It looks through every table once, which may take longer than a page's five seconds in a big college.
    await client.query("SET LOCAL statement_timeout='60s'");
    return (await client.query<{ done: Record<string, number> }>("SELECT public.carry_out_erasure($1,$2,$3,$4) AS done", [scope.institution, x.request, scope.account, x.name])).rows[0].done;
  });
}
export async function stopErasure(scope: Scope, raw: unknown) {
  const request = z.uuid().parse(raw);
  if (!office(scope)) throw onlyFor("admin", "principal");
  if (!(await transaction(async client => { await lockDeletion(client, request); return client.query<{ stopped: boolean }>("SELECT public.stop_erasure($1,$2,$3) AS stopped", [scope.institution, request, scope.account]); })).rows[0].stopped) throw stale();
}
