import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { clubAccess, lockClubActor } from "./clubverse";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

const unavailable=()=>new WorkflowError("This club finance action is unavailable.");
const text=(max:number)=>z.string().trim().min(1).max(max);
const amount=z.string().trim().regex(/^\d{1,8}(?:\.\d{1,2})?$/).transform(value=>{
  const [whole,fraction=""]=value.split(".");
  return Number(whole)*100+Number(fraction.padEnd(2,"0"));
}).pipe(z.number().int().min(1).max(1000000000));
const club=z.uuid();
const actions=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("finance-request"),club,kind:z.enum(["budget","sponsorship"]),title:text(120),purpose:text(2000),amount,
    sponsor:z.string().trim().max(160).optional(),message:z.string().trim().max(4000).optional()}),
  z.object({operation:z.literal("sponsor-sent"),club,id:z.uuid()}),
  z.object({operation:z.literal("finance-review"),club,id:z.uuid(),decision:z.enum(["approved","declined"]),reason:text(1200)}),
  z.object({operation:z.literal("finance-evidence"),club,id:z.uuid(),amount,reference:text(120),summary:text(1200)}),
]);
export function updateClubFinance(scope:Scope,raw:unknown) {
  const input=actions.parse(raw);
  return transaction(async client=>{
    await lockClubActor(client,scope);
    const access=await clubAccess(client,scope,input.club);
    if (access.state!=="active") throw unavailable();
    const key=[scope.institution,input.club];
    if (input.operation==="finance-request") {
      if (!access.officer) throw unavailable();
      const sponsorship=input.kind==="sponsorship";
      if (sponsorship && (!input.sponsor || !input.message))
        throw new WorkflowError("Name the sponsor and write the message the office will approve before anyone contacts them.");
      const {rows:[record]}=await client.query<{id:string}>(`INSERT INTO club_finance_request
        (institution_id,club_id,kind,title,justification,amount_paise,submitted_by,sponsor_name,sponsor_message) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [...key,input.kind,input.title,input.purpose,input.amount,scope.account,sponsorship?input.sponsor:null,sponsorship?input.message:null]);
      await audit(client,scope,record.id,"club.finance_submitted");
      return record.id;
    }
    if (input.operation==="sponsor-sent") {
      // Only a current officer records outreach, and only for the exact message the office approved.
      if (!access.officer) throw unavailable();
      const {rows:[proposal]}=await client.query<{decision:string|null;sent:boolean}>(`SELECT decision,sent_recorded_at IS NOT NULL AS sent
        FROM club_finance_request WHERE (institution_id,club_id,id)=($1,$2,$3) AND kind='sponsorship' FOR UPDATE`,[...key,input.id]);
      if (!proposal || proposal.sent) throw unavailable();
      if (proposal.decision!=="approved") throw new WorkflowError("Contact the sponsor only after the college office approves this message.");
      await client.query(`UPDATE club_finance_request SET sent_recorded_by=$4,sent_recorded_at=clock_timestamp()
        WHERE (institution_id,club_id,id)=($1,$2,$3)`,[...key,input.id,scope.account]);
      await audit(client,scope,input.id,"club.sponsor_outreach_recorded");
      return input.id;
    }
    if (scope.role!=="admin") throw unavailable();
    const target=[...key,input.id];
    if (input.operation==="finance-review") {
      const result=await client.query(`UPDATE club_finance_request SET decision=$4,reason=$5,reviewed_by=$6,reviewed_at=clock_timestamp()
        WHERE (institution_id,club_id,id)=($1,$2,$3) AND decision IS NULL AND submitted_by<>$6`,
        [...target,input.decision,input.reason,scope.account]);
      if (!result.rowCount) throw unavailable();
      await audit(client,scope,input.id,"club.finance_reviewed");
      return input.id;
    }
    const {rows:[budget]}=await client.query<{amount_paise:number}>(`SELECT amount_paise FROM club_finance_request WHERE
      (institution_id,club_id,id)=($1,$2,$3) AND kind='budget' AND decision='approved' FOR UPDATE`,target);
    if (!budget) throw new WorkflowError("Link the evidence to an approved budget.");
    const {rows:[total]}=await client.query<{spent:number}>(`SELECT COALESCE(sum(amount_paise),0)::int AS spent
      FROM club_expenditure_evidence WHERE (institution_id,budget_id)=($1,$2)`,[scope.institution,input.id]);
    if (total.spent+input.amount>budget.amount_paise) throw new WorkflowError("This would exceed the approved budget.");
    const {rows:[record]}=await client.query<{id:string}>(`INSERT INTO club_expenditure_evidence
      (institution_id,budget_id,amount_paise,office_reference,summary,recorded_by)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING id`,[scope.institution,input.id,input.amount,input.reference,input.summary,scope.account]);
    if (!record) throw new WorkflowError("That office reference is already linked to this budget.");
    await audit(client,scope,record.id,"club.expenditure_evidence_recorded");
    return record.id;
  });
}

export async function clubFinance(scope:Scope,clubId:string) {
  if (!["admin","faculty","student"].includes(scope.role)) return [];
  type Evidence={amount_paise:number;office_reference:string;summary:string;day:string};
  return (await db.query<{ id:string;kind:string;title:string;justification:string;amount_paise:number;decision:string|null;reason:string|null;
    sponsor_name:string|null;sponsor_message:string|null;sent_at:Date|null;evidence:Evidence[] }>(`
    SELECT f.id,f.kind,f.title,f.justification,f.amount_paise,f.decision,f.reason,f.sponsor_name,f.sponsor_message,f.sent_recorded_at AS sent_at,
    ARRAY(SELECT jsonb_build_object('amount_paise',e.amount_paise,'office_reference',e.office_reference,'summary',e.summary,
        'day',to_char(e.recorded_at AT TIME ZONE (SELECT timezone FROM institution WHERE id=f.institution_id),'YYYY-MM-DD'))
      FROM club_expenditure_evidence e WHERE (e.institution_id,e.budget_id)=(f.institution_id,f.id) ORDER BY e.recorded_at,e.id) AS evidence
    FROM club_finance_request f JOIN club c ON (c.institution_id,c.id)=(f.institution_id,f.club_id)
    JOIN club_proposal p ON (p.institution_id,p.id)=(c.institution_id,c.id)
    WHERE f.institution_id=$1 AND f.club_id=$4 AND c.state='active'
    AND EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL)
    AND ($3='admin' OR ((($3='student' AND p.audience<>'faculty') OR ($3='faculty' AND p.audience<>'students')) AND EXISTS (
      SELECT 1 FROM club_grant g JOIN club_member m USING (institution_id,club_id,account_id)
      WHERE (g.institution_id,g.club_id,g.account_id)=($1,$4,$2) AND g.kind IN ('lead','officer') AND m.state='active'
        AND g.ended_at IS NULL AND g.valid_from<=clock_timestamp() AND (g.valid_until IS NULL OR g.valid_until>clock_timestamp())
    ))) ORDER BY f.submitted_at DESC,f.id LIMIT 100`,[scope.institution,scope.account,scope.role,clubId])).rows;
}
