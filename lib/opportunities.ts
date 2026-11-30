import { z } from "zod";
import { audit,WorkflowError } from "./assignments";
import { db,transaction } from "./db";
import type { Scope } from "./scope";

export const kinds = ["internship","scholarship","competition","job","placement","hackathon","fellowship","research","course"] as const;
export const courseProviders = ["nptel","swayam","other"] as const;
export const courseProviderLabel: Record<typeof courseProviders[number],string> = {
  nptel:"NPTEL",swayam:"SWAYAM",other:"Another provider",
};
const officialHosts = {
  nptel: ["nptel.ac.in","onlinecourses.nptel.ac.in","www.nptel.ac.in"],
  swayam: ["swayam.gov.in","www.swayam.gov.in","onlinecourses.swayam2.ac.in"],
};
const kindSchema = z.enum(kinds);
const name = z.string().trim().min(1).max(140);
const verifiedSource = z.url({protocol:/^https$/}).max(2048).refine(value=>{
  const url=new URL(value);
  return !url.username && !url.password;
});
/** CR-010 / CR-015: required materials, one per line (at most 10, each up to 160 characters, no repeats). */
const requiredMaterials = z.preprocess(value => typeof value === "string" ? value.split(/\r?\n/).map(line => line.trim()).filter(Boolean) : value ?? [],
  z.array(z.string().min(1).max(160)).max(10).refine(lines => new Set(lines.map(line => line.toLowerCase())).size === lines.length));
const optionalTeamSize = z.preprocess(value => value === "" || value == null ? undefined : value,z.coerce.number().int().min(1).max(50).optional());
const command = z.discriminatedUnion("operation",[
  z.object({operation:z.literal("publish"),id:z.uuid(),kind:kindSchema,title:name,sponsor:name,
    eligibility:z.string().trim().min(1).max(1500),teamMin:optionalTeamSize,teamMax:optionalTeamSize,
    funding:z.string().trim().max(400).optional(),source:verifiedSource,deadline:z.iso.date(),verified:z.literal("on"),provider:z.preprocess(value => value === "" ? undefined : value,z.enum(courseProviders).optional()),department:z.preprocess(v=>v===""?undefined:v,z.uuid().optional()),requirements:requiredMaterials}),
  z.object({operation:z.literal("withdraw"),id:z.uuid(),reason:z.string().trim().min(1).max(300)}),
]);

export async function changeOpportunity(scope:Scope,raw:unknown) {
  if (scope.role!=="admin") throw new WorkflowError("Opportunity administration is unavailable.");
  const input=command.parse(raw);
  await transaction(async client=>{
    const grant=await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE",[scope.institution,scope.account]);
    if (!grant.rowCount) throw new WorkflowError("Opportunity administration is unavailable.");
    if (input.operation==="publish") {
      const {teamMin,teamMax} = input;
      if ((teamMin !== undefined || teamMax !== undefined) &&
          (input.kind !== "hackathon" || teamMin === undefined || teamMax === undefined || teamMin > teamMax))
        throw new WorkflowError("Enter an official minimum and maximum team size for a hackathon.");
      if (input.funding && input.kind !== "fellowship") throw new WorkflowError("Funding terms are for fellowship listings.");
      const provider = input.kind==="course" ? input.provider : undefined;
      if (input.kind==="course" && !provider) throw new WorkflowError("Choose the course provider.");
      if (provider && provider!=="other") {
        const source = new URL(input.source);
        if (source.port || !officialHosts[provider].includes(source.hostname))
          throw new WorkflowError("Use a course link from the selected provider’s official site.");
      }
      const added=await client.query(`INSERT INTO opportunity_listing(institution_id,id,kind,title,sponsor,eligibility,source_url,deadline,verified_by,department_id,course_provider,team_min,team_max,funding_terms)
        SELECT id,$2,$3,$4,$5,$6,$7,$8,$9,$10::uuid,$11,$12,$13,$14 FROM institution
        WHERE id=$1 AND $8::date >= (now() AT TIME ZONE timezone)::date
          AND ($10::uuid IS NULL OR EXISTS (SELECT 1 FROM department d WHERE d.institution_id=$1 AND d.id=$10::uuid)) ON CONFLICT DO NOTHING`,
        [scope.institution,input.id,input.kind,input.title,input.sponsor,input.eligibility,input.source,input.deadline,scope.account,input.department??null,provider??null,teamMin??null,teamMax??null,input.funding||null]);
      if (!added.rowCount) throw new WorkflowError("Check that the deadline is current, the department exists and the listing has not already been published.");
      for (const [index,label] of input.requirements.entries())
        await client.query("INSERT INTO opportunity_required_material (institution_id,listing_id,position,label) VALUES ($1,$2,$3,$4)",
          [scope.institution,input.id,index+1,label]);
    } else {
      const result=await client.query(`UPDATE opportunity_listing SET withdrawn_at=clock_timestamp(),withdrawn_by=$3,withdrawal_reason=$4
        WHERE institution_id=$1 AND id=$2 AND withdrawn_at IS NULL`,[scope.institution,input.id,scope.account,input.reason]);
      if (!result.rowCount) throw new WorkflowError("This listing is unavailable or already withdrawn.");
    }
    await audit(client,scope,input.id,"opportunity."+input.operation);
  });
}

const filters = z.object({kind:kindSchema.optional(),provider:z.enum(courseProviders).optional(),query:z.string().trim().max(120).default(""),page:z.coerce.number().int().min(1).max(100000).default(1)});
export function directoryFilters(raw:Record<string,unknown>) {
  return filters.safeParse({...raw,kind:raw.kind || undefined,provider:raw.provider || undefined});
}
const currentMember = `EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL)`;
const openListing = `l.withdrawn_at IS NULL AND l.deadline >= (now() AT TIME ZONE i.timezone)::date`;

export async function openOpportunityCount(scope: Scope) {
  if (scope.role !== "student") throw new WorkflowError("The student directory is unavailable.");
  const {rows:[row]} = await db.query<{count:number}>(`
    SELECT count(*)::int AS count FROM opportunity_listing l JOIN institution i ON i.id=l.institution_id
    WHERE l.institution_id=$1 AND ${currentMember} AND ${openListing}`,[scope.institution,scope.account,scope.role]);
  return row.count;
}

/** A current student, and for a department listing a current course in that department. */
export const listingEligible = (listing: string, student: string) => `(EXISTS (SELECT 1 FROM membership em WHERE em.institution_id=${listing}.institution_id
    AND em.account_id=${student} AND em.role='student' AND em.ended_at IS NULL)
  AND (${listing}.department_id IS NULL OR EXISTS (SELECT 1 FROM roster er JOIN offering eo ON (eo.institution_id,eo.id)=(er.institution_id,er.offering_id)
    JOIN course ec ON (ec.institution_id,ec.id)=(eo.institution_id,eo.course_id)
    JOIN department ed ON (ed.institution_id,ed.id)=(ec.institution_id,ec.department_id) AND ed.active
    WHERE er.institution_id=${listing}.institution_id AND er.account_id=${student} AND er.role='student' AND er.ended_at IS NULL AND ec.department_id=${listing}.department_id)))`;
export async function opportunities(scope:Scope,input:z.infer<typeof filters>,eligibleOnly = false) {
  const {kind,provider,query,page}=filters.parse(input);
  if (scope.role!=="admin" && scope.role!=="student") throw new WorkflowError("The directory is unavailable.");
  const result=await db.query<{id:string;kind:typeof kinds[number];title:string;sponsor:string;eligibility:string;source_url:string;course_provider:typeof courseProviders[number]|null;
    team_min:number|null;team_max:number|null;funding_terms:string|null;deadline:string;verified_at:Date;withdrawal_reason:string|null;department:string|null;status:"Open"|"Expired"|"Withdrawn"}>(`
    SELECT l.id,l.kind,l.title,l.sponsor,l.eligibility,l.source_url,l.course_provider,l.team_min,l.team_max,l.funding_terms,to_char(l.deadline,'YYYY-MM-DD') AS deadline,l.verified_at,l.withdrawal_reason,
      (SELECT d.name FROM department d WHERE d.institution_id=l.institution_id AND d.id=l.department_id) AS department,
      CASE WHEN withdrawn_at IS NOT NULL THEN 'Withdrawn' WHEN deadline<(now() AT TIME ZONE i.timezone)::date THEN 'Expired' ELSE 'Open' END AS status
    FROM opportunity_listing l JOIN institution i ON i.id=l.institution_id
    WHERE l.institution_id=$1 AND ${currentMember}
      AND ($3='admin' OR (${openListing}))
      AND ((NOT $7::boolean AND (l.kind<>'course' OR $3='admin')) OR (${listingEligible("l", "$2")} AND (l.department_id IS NULL OR EXISTS (
        SELECT 1 FROM department d WHERE d.institution_id=l.institution_id AND d.id=l.department_id AND d.active))))
      AND ($4::text IS NULL OR kind=$4) AND ($8::text IS NULL OR course_provider=$8)
      AND strpos(lower(concat_ws(' ',title,sponsor,eligibility)),lower($5))>0
    ORDER BY l.deadline,l.id LIMIT 21 OFFSET $6`,[scope.institution,scope.account,scope.role,kind??null,query,(page-1)*20,eligibleOnly,provider??null]);
  return {rows:result.rows.slice(0,20),more:result.rows.length>20};
}

/** AGEX-006: open (not withdrawn, deadline not passed) listings for the principal or an admin, soonest deadline first. */
export async function institutionOpportunities(scope: Scope) {
  if (scope.role !== "principal" && scope.role !== "admin") return [];
  return (await db.query<{id:string;kind:typeof kinds[number];title:string;sponsor:string;eligibility:string;source_url:string;deadline:string;department:string|null}>(`
    SELECT l.id,l.kind,l.title,l.sponsor,l.eligibility,l.source_url,to_char(l.deadline,'YYYY-MM-DD') AS deadline,
      (SELECT d.name FROM department d WHERE d.institution_id=l.institution_id AND d.id=l.department_id) AS department
    FROM opportunity_listing l JOIN institution i ON i.id=l.institution_id
    WHERE l.institution_id=$1 AND ${currentMember} AND ${openListing}
    ORDER BY l.deadline,l.id LIMIT 100`,[scope.institution,scope.account,scope.role])).rows;
}
