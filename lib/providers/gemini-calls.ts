import { db, transaction } from "../db";

// Bookkeeping around every Gemini request: the deployment-wide request caps, the metadata-only call log used for
// reconciliation, and the college's member names that the personal data guard removes. None of this sends anything.

/** A request that was refused inside NEXUS and never sent. Callers settle its reservation as failed at no cost. */
export class ModelNotSent extends Error {
  constructor(message: string, readonly kind: "rate_limit" | "personal_data") { super(message); this.name = "ModelNotSent"; }
}

export const rateRefusals = {
  minute: "The AI model's per-minute request limit has been reached, so this request was not sent. Try again in a minute.",
  day: "The AI model's daily request limit for this deployment has been reached, so this request was not sent. Try again tomorrow.",
} as const;

export type CallOutcome = { state: "succeeded" | "failed" | "indeterminate"; requestId: string | null; usage: { input: number; output: number } | null };
export interface CallLog {
  /** Claims one request slot under the caps, or says plainly why the request may not be sent now. */
  claim(meta: { model: string; redacted: boolean; removed: number }): Promise<{ id: string } | { refused: string }>;
  /** Records a request the personal data guard refused. Nothing was sent. */
  refusedPersonal(meta: { model: string; removed: number }): Promise<void>;
  /** Records how a sent request ended, with the provider's response id and token counts for reconciliation. */
  finish(id: string, outcome: CallOutcome): Promise<void>;
}

/**
 * Call log in PostgreSQL (db/800). The caps are counted across every server process and every college of this deployment,
 * because Google's quota belongs to the API key, not to a college. Checked and claimed under one lock, so two requests
 * racing for the last slot cannot both be sent. The day is a rolling 24 hours, which is never looser than Google's own day.
 */
export function dbCallLog(institution: string, limits: { rpm: number; rpd: number }, provider = "gemini"): CallLog {
  return {
    async claim({ model, redacted, removed }) {
      return transaction(async client => {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('ai-provider-call:'||$1,0))", [provider]);
        const { rows: [count] } = await client.query<{ minute: number; day: number }>(
          `SELECT count(*) FILTER (WHERE created_at > clock_timestamp()-interval '1 minute')::int AS minute,count(*)::int AS day
           FROM ai_provider_call WHERE provider=$1 AND outcome NOT IN ('refused_rate','refused_personal')
             AND created_at > clock_timestamp()-interval '24 hours'`, [provider]);
        const refused = count.minute >= limits.rpm ? rateRefusals.minute : count.day >= limits.rpd ? rateRefusals.day : null;
        const { rows: [row] } = await client.query<{ id: string }>(
          `INSERT INTO ai_provider_call (institution_id,provider,model,outcome,redacted,removed_count,finished_at)
           VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $4='sent' THEN NULL ELSE clock_timestamp() END) RETURNING id`,
          [institution, provider, model, refused ? "refused_rate" : "sent", redacted, Math.min(removed, 100000)]);
        return refused ? { refused } : { id: row.id };
      });
    },
    async refusedPersonal({ model, removed }) {
      await db.query(`INSERT INTO ai_provider_call (institution_id,provider,model,outcome,redacted,removed_count,finished_at)
        VALUES ($1,$2,$3,'refused_personal',true,$4,clock_timestamp())`, [institution, provider, model, Math.min(removed, 100000)]);
    },
    async finish(id, outcome) {
      await db.query(`UPDATE ai_provider_call SET outcome=$3,provider_request_id=$4,input_tokens=$5,output_tokens=$6,finished_at=clock_timestamp()
        WHERE (institution_id,id)=($1,$2) AND outcome='sent'`,
        [institution, id, outcome.state, outcome.requestId, outcome.usage?.input ?? null, outcome.usage?.output ?? null]);
    },
  };
}

const names = new Map<string, { at: number; list: Promise<string[]> }>();
/**
 * Every name this college holds for a person: members' account names (current and former) and approved name corrections.
 * Kept for five minutes per college, so a burst of requests reads it once.
 */
export function memberNames(institution: string): Promise<string[]> {
  const cached = names.get(institution);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.list;
  const list = db.query<{ name: string }>(
    `SELECT u.name FROM membership m JOIN "user" u ON u.id=m.account_id WHERE m.institution_id=$1
     UNION SELECT name FROM record_name WHERE institution_id=$1
     UNION SELECT name FROM signup_request WHERE institution_id=$1`, [institution]).then(result => result.rows.map(row => row.name));
  names.set(institution, { at: Date.now(), list });
  list.catch(() => names.delete(institution));
  return list;
}

/** How this college's Gemini requests went over the last 24 hours, for the office. Counts only; no text. */
export async function geminiCallSummary(institution: string) {
  const { rows: [row] } = await db.query<{ sent: number; refused_personal: number; refused_rate: number; redacted: number }>(
    `SELECT count(*) FILTER (WHERE outcome NOT IN ('refused_rate','refused_personal'))::int AS sent,
       count(*) FILTER (WHERE outcome='refused_personal')::int AS refused_personal,
       count(*) FILTER (WHERE outcome='refused_rate')::int AS refused_rate,
       count(*) FILTER (WHERE redacted AND removed_count>0 AND outcome NOT IN ('refused_rate','refused_personal'))::int AS redacted
     FROM ai_provider_call WHERE institution_id=$1 AND provider='gemini' AND created_at > clock_timestamp()-interval '24 hours'`, [institution]);
  return row;
}
