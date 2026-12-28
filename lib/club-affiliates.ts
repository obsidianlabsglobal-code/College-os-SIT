import { z } from "zod";
import { audit,WorkflowError } from "./assignments";
import { db,transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

const unavailable=()=>new WorkflowError("This community action is unavailable.");
const kind=z.enum(["staff","alumni"]);
const text=(max:number)=>z.string().trim().min(1).max(max);
const officeActions=z.discriminatedUnion("operation",[
  z.object({operation:z.literal("verify-affiliation"),email:z.email().max(254),kind,reference:text(120),confirmed:z.literal("on"),days:z.coerce.number().int().min(1).max(365)}),
  z.object({operation:z.literal("revoke-affiliation"),account:text(128),kind}),
  z.object({operation:z.literal("open-affiliate-community"),kind,title:text(120),purpose:text(1200),notice:text(1200)}),
  z.object({operation:z.literal("change-affiliate-notice"),community:z.uuid(),notice:text(1200)}),
  z.object({operation:z.literal("close-affiliate-community"),community:z.uuid()}),
]);

export function officeAffiliateChange(scope:Scope,raw:unknown) {
  const input=officeActions.parse(raw);
  return transaction(async client=>{
    if (scope.role!=="admin" || !(await client.query(`SELECT 1 FROM membership WHERE institution_id=$1
      AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE`,[scope.institution,scope.account])).rowCount) throw unavailable();
    if (input.operation==="verify-affiliation") {
      const changed=await client.query<{account_id:string}>(`INSERT INTO club_community_affiliation
        (institution_id,account_id,kind,office_reference,verified_by,expires_at)
        SELECT $1,id,$2,$3,$4,clock_timestamp()+make_interval(days=>$5) FROM "user" WHERE lower(email)=lower($6) AND id<>$4 AND "emailVerified"
        ON CONFLICT (institution_id,account_id,kind) DO UPDATE SET office_reference=EXCLUDED.office_reference,
          verified_by=EXCLUDED.verified_by,verified_at=clock_timestamp(),expires_at=EXCLUDED.expires_at,
          revoked_at=NULL RETURNING account_id`,[scope.institution,input.kind,input.reference,scope.account,input.days,input.email]);
      if (!changed.rowCount) throw new WorkflowError("Choose an existing account after checking its institution records.");
      await audit(client,scope,scope.institution,"club.affiliation_verified",undefined,changed.rows[0].account_id);
    } else if (input.operation==="revoke-affiliation") {
      const changed=await client.query(`UPDATE club_community_affiliation SET revoked_at=clock_timestamp()
        WHERE (institution_id,account_id,kind)=($1,$2,$3) AND revoked_at IS NULL`,[scope.institution,input.account,input.kind]);
      if (!changed.rowCount) throw unavailable();
      await audit(client,scope,scope.institution,"club.affiliation_revoked",undefined,input.account);
    } else if (input.operation==="open-affiliate-community") {
      const {rows:[group]}=await client.query<{id:string}>(`INSERT INTO club_affiliate_community
        (institution_id,kind,title,purpose,office_notice,opened_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [scope.institution,input.kind,input.title,input.purpose,input.notice,scope.account]);
      await audit(client,scope,group.id,"club.affiliate_community_opened");
      return group.id;
    } else {
      const changed=input.operation==="change-affiliate-notice"
        ? await client.query("UPDATE club_affiliate_community SET office_notice=$3 WHERE (institution_id,id)=($1,$2) AND closed_at IS NULL",
          [scope.institution,input.community,input.notice])
        : await client.query("UPDATE club_affiliate_community SET closed_at=clock_timestamp() WHERE (institution_id,id)=($1,$2) AND closed_at IS NULL",
          [scope.institution,input.community]);
      if (!changed.rowCount) throw unavailable();
      await audit(client,scope,input.community,input.operation==="close-affiliate-community"?"club.affiliate_community_closed":"club.affiliate_notice_changed");
    }
  });
}

const membershipInput=z.object({institution:z.uuid(),community:z.uuid(),operation:z.enum(["affiliate-join","affiliate-leave"])});
/** Only receive an account id derived from the current session; the supplied institution and group are checked independently. */
export function updateAffiliateMembership(account:string,raw:unknown) {
  const input=membershipInput.parse(raw);
  return transaction(async client=>{
    const key=[input.institution,input.community,account];
    if (!(await client.query(`SELECT 1 FROM club_affiliate_community c JOIN club_community_affiliation a
      ON (a.institution_id,a.kind)=(c.institution_id,c.kind) WHERE (c.institution_id,c.id)=($1,$2) AND a.account_id=$3
      AND c.closed_at IS NULL AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp() FOR SHARE OF c,a`,key)).rowCount) throw unavailable();
    const changed=input.operation==="affiliate-join"
      ? await client.query(`INSERT INTO club_affiliate_member (institution_id,community_id,account_id) VALUES ($1,$2,$3)
        ON CONFLICT (institution_id,community_id,account_id) DO UPDATE SET ended_at=NULL,joined_at=clock_timestamp()
        WHERE club_affiliate_member.ended_at IS NOT NULL`,key)
      : await client.query(`UPDATE club_affiliate_member SET ended_at=clock_timestamp()
        WHERE (institution_id,community_id,account_id)=($1,$2,$3) AND ended_at IS NULL`,key);
    if (!changed.rowCount) throw unavailable();
    // Account and institution are checked above without granting any academic Role.
    await client.query(`INSERT INTO audit_event (institution_id,actor_id,entity_id,action)
      VALUES ($1,$3,$2,$4)`,[...key,input.operation==="affiliate-join"?"club.affiliate_joined":"club.affiliate_left"]);
  });
}

export async function myAffiliateCommunities(account:string) {
  return (await db.query<{institution_id:string;institution:string;id:string;kind:"staff"|"alumni";title:string;purpose:string;notice:string|null;member:boolean}>(`
    SELECT c.institution_id,i.name AS institution,c.id,c.kind,c.title,c.purpose,
      CASE WHEN m.joined_at IS NOT NULL THEN c.office_notice END AS notice,m.joined_at IS NOT NULL AS member
    FROM club_community_affiliation a JOIN institution i ON i.id=a.institution_id JOIN club_affiliate_community c
      ON (c.institution_id,c.kind)=(a.institution_id,a.kind)
    LEFT JOIN club_affiliate_member m ON (m.institution_id,m.community_id,m.account_id)=(c.institution_id,c.id,$1) AND m.ended_at IS NULL
    WHERE a.account_id=$1 AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp() AND c.closed_at IS NULL
    ORDER BY i.name,c.title LIMIT 50`,[account])).rows;
}

export async function affiliateOfficeView(scope:Scope) {
  if (scope.role!=="admin") return null;
  const key=[scope.institution,scope.account];
  const office=`EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL)`;
  const [affiliations,groups]=await Promise.all([
    db.query<{account_id:string;name:string;kind:"staff"|"alumni";office_reference:string;expires_at:Date}>(`
      SELECT a.account_id,${studentName("$1", "u.id", "u.name")} AS name,a.kind,a.office_reference,a.expires_at FROM club_community_affiliation a JOIN "user" u ON u.id=a.account_id
      WHERE a.institution_id=$1 AND a.revoked_at IS NULL AND a.expires_at>clock_timestamp() AND ${office}
      ORDER BY name LIMIT 100`,key),
    db.query<{id:string;kind:"staff"|"alumni";title:string;office_notice:string}>(`SELECT id,kind,title,office_notice FROM club_affiliate_community
      WHERE institution_id=$1 AND closed_at IS NULL AND ${office} ORDER BY title LIMIT 50`,key)
  ]);
  return {affiliations:affiliations.rows,groups:groups.rows};
}
