import {createHash} from "node:crypto";
import {db,transaction} from "./db";
import {holdsRole,recordTransition,requireSecondPerson} from "./workflow-rules";
import type {Scope} from "./scope";
import {feesPreviewAvailable} from "./fees-preview";
import {parseFeeImport,addFeeCorrection,reviewFeeBatch} from "./fee-batch-review";
import type {FeeLine} from "./fee-reconciliation";

type Person={id:string;email:string};
export function feeReviewDuty(scope:Scope,user:Person) {
  if(!feesPreviewAvailable(scope,user))return null;
  if(scope.role==="admin")return "submit";
  if(scope.role==="hod")return "approve";
  return null;
}
type Evidence = {template:string;originalTransportPaise:number;originalHostelPaise:number;correctedHostelPaise:number;receivedPaise:number;correctionReason:string;beforePaise:number;afterPaise:number};
type Entry={id:string;digest:string;evidence:Evidence;submitted_at:Date;approved_at:Date|null;is_submitter:boolean};
const sampleKey="fee-review-demo-v1";
const activeMembership=`EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL)`;
const sqlParams=(scope:Scope)=>[scope.institution,scope.account,scope.role];
export async function getFeeReview(scope:Scope,user:Person):Promise<Entry|null>{
  if(!feeReviewDuty(scope,user))return null;
  const {rows}=await db.query<Entry>(`SELECT r.id,r.evidence_sha256 AS digest,r.evidence,r.submitted_at,a.approved_at,
    r.submitted_by=$2 AS is_submitter FROM fee_review_rehearsal r
    LEFT JOIN fee_review_rehearsal_approval a ON (a.institution_id,a.review_id)=(r.institution_id,r.id)
    WHERE r.institution_id=$1 AND r.sample_key=$4 AND ${activeMembership}`,[...sqlParams(scope),sampleKey]);
  return rows[0]??null;
}

function sampleEvidence():Evidence {
  const original=parseFeeImport("student_key,source,reference,received_paise,transport_paise,hostel_paise\nDEMO-A,bank,REVIEW-01,400000,300000,0");
  const roster=new Map<string,readonly FeeLine[]>([["DEMO-A",[{id:"transport",label:"Transport",due:800000},{id:"hostel",label:"Hostel",due:600000}]]]);
  const correctionReason="Fictional source note assigns the remaining amount to hostel.";
  const trail=addFeeCorrection([],original.rows[0],correctionReason,[{line:"transport",amount:300000},{line:"hostel",amount:100000}]);
  const result=reviewFeeBatch(original.rows,roster,new Set(),trail).rows[0].result;
  if(result.status!=="review")throw new Error("Invalid sample configuration");
  return {template:sampleKey,originalTransportPaise:300000,originalHostelPaise:0,correctedHostelPaise:100000,
    receivedPaise:400000,correctionReason,beforePaise:result.balanceBefore,afterPaise:result.balanceAfter};
}

// AD-020: fee review follows the shared workflow rules (lib/workflow-rules.ts): each step runs in one transaction that
// holds the actor's current role under lock, the approver is never the submitter, and each step leaves one audit event.
export async function submitFeeReview(scope:Scope,user:Person){
  if(feeReviewDuty(scope,user)!=="submit")return false;
  const raw=JSON.stringify(sampleEvidence());
  const digest=createHash("sha256").update(raw).digest("hex");
  return transaction(async client=>{
    if(!await holdsRole(client,scope))return false;
    const {rows:[saved]}=await client.query<{id:string}>(`INSERT INTO fee_review_rehearsal (institution_id,submitted_by,sample_key,evidence,evidence_sha256)
      VALUES ($1,$2,$3,$4::jsonb,$5) ON CONFLICT (institution_id,sample_key) DO NOTHING RETURNING id`,
      [scope.institution,scope.account,sampleKey,raw,digest]);
    if(!saved)return false;
    await recordTransition(client,scope,saved.id,"fee_review.submitted",1);
    return true;
  });
}
export async function approveFeeReview(scope:Scope,user:Person,id:string,digest:string){
  if(feeReviewDuty(scope,user)!=="approve")return false;
  return transaction(async client=>{
    if(!await holdsRole(client,scope))return false;
    const {rows:[review]}=await client.query<{submitted_by:string}>(`SELECT submitted_by FROM fee_review_rehearsal
      WHERE institution_id=$1 AND sample_key=$2 AND id=$3 AND evidence_sha256=$4`,[scope.institution,sampleKey,id,digest]);
    if(!review)return false;  // the review row cannot be changed or removed (db/016), so it needs no lock
    try{requireSecondPerson(review.submitted_by,scope.account);}catch{return false;}
    const {rows:[saved]}=await client.query<{review_id:string}>(`INSERT INTO fee_review_rehearsal_approval (institution_id,review_id,evidence_sha256,submitted_by,approved_by)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (institution_id,review_id) DO NOTHING RETURNING review_id`,
      [scope.institution,id,digest,review.submitted_by,scope.account]);
    if(!saved)return false;
    await recordTransition(client,scope,id,"fee_review.approved",2,review.submitted_by);
    return true;
  });
}

/** The steps of the sample review, from audit metadata, for those who take part in it. */
export async function feeReviewSteps(scope:Scope,user:Person,id:string){
  if(!feeReviewDuty(scope,user))return [];
  return (await db.query<{action:"fee_review.submitted"|"fee_review.approved";actor:string;at:Date}>(`SELECT e.action,u.name AS actor,e.occurred_at AS at
    FROM audit_event e JOIN "user" u ON u.id=e.actor_id JOIN fee_review_rehearsal r ON (r.institution_id,r.id)=(e.institution_id,e.entity_id)
    WHERE e.institution_id=$1 AND e.entity_id=$2 AND e.action LIKE 'fee_review.%' AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$3 AND m.role=$4 AND m.ended_at IS NULL)
    ORDER BY e.occurred_at,e.id`,[scope.institution,id,scope.account,scope.role])).rows;
}
