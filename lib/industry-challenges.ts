import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import { audit, WorkflowError } from "./assignments";
import { eligible } from "./careers";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// CR-021: industry challenges. The office records partners (records, not accounts) and their problem briefs, publishes a
// brief when it is approved, and shortlists and decides proposals. Students see published briefs they are eligible for,
// start a proposal or opt in to a classmate's with its join code, and see only proposals they belong to.
const unavailable = () => new WorkflowError("This challenge action is unavailable.");
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalDepartment = z.preprocess(v => v === "" || v === null ? undefined : v, z.uuid().optional());

const officeCommand = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("partner-add"), name: text(140), note: z.string().trim().max(500).default("") }),
  z.object({ operation: z.literal("challenge-create"), partner: z.uuid(), title: text(160), brief: text(3000),
    department: optionalDepartment, deadline: z.iso.date(), teamLimit: z.coerce.number().int().min(1).max(6) }),
  z.object({ operation: z.literal("challenge-publish"), challenge: z.uuid() }),
  z.object({ operation: z.literal("challenge-close"), challenge: z.uuid() }),
  z.object({ operation: z.literal("proposal-decide"), proposal: z.uuid(), decision: z.enum(["shortlisted", "selected", "not_selected"]), note: text(500) }),
]);
const studentCommand = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("proposal-start"), challenge: z.uuid(), title: text(160) }),
  z.object({ operation: z.literal("proposal-join"), code: z.string().trim().toUpperCase().regex(/^[A-HJ-NP-Z2-9]{8}$/) }),
  z.object({ operation: z.literal("proposal-leave"), proposal: z.uuid() }),
  z.object({ operation: z.literal("proposal-save"), proposal: z.uuid(), title: text(160), summary: z.string().trim().max(3000), submit: z.boolean() }),
  z.object({ operation: z.literal("proposal-withdraw"), proposal: z.uuid() }),
]);

const codeAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const joinCode = () => Array.from(randomBytes(8), byte => codeAlphabet[byte % 32]).join("");
const open = `c.state='published' AND c.deadline >= (clock_timestamp() AT TIME ZONE i.timezone)::date`;
const decisions: Record<string, string[]> = { submitted: ["shortlisted", "not_selected"], shortlisted: ["selected", "not_selected"] };

async function holds(client: PoolClient, scope: Scope, role: string) {
  const held = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role]);
  if (scope.role !== role || !held.rowCount) throw unavailable();
}

const uniqueViolation = (error: unknown) => (error as { code?: string }).code === "23505";

/** The office's write commands. Returns the new record's id where one is created. */
export function changeChallenge(scope: Scope, raw: unknown) {
  if (scope.role !== "admin") throw unavailable();
  const input = officeCommand.parse(raw);
  return transaction(async client => {
    await holds(client, scope, "admin");
    const key = [scope.institution];
    if (input.operation === "partner-add") {
      try {
        const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO industry_partner (institution_id,name,office_note,created_by)
          VALUES ($1,$2,$3,$4) RETURNING id`, [...key, input.name, input.note, scope.account]);
        await audit(client, scope, row.id, "industry.partner_added");
        return row.id;
      } catch (error) {
        if (uniqueViolation(error)) throw new WorkflowError("A partner with this name is already recorded.");
        throw error;
      }
    }
    if (input.operation === "challenge-create") {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO industry_challenge
          (institution_id,partner_id,title,brief,department_id,team_limit,deadline,created_by)
        SELECT p.institution_id,p.id,$3,$4,$5::uuid,$6,$7,$8 FROM industry_partner p JOIN institution i ON i.id=p.institution_id
        WHERE p.institution_id=$1 AND p.id=$2 AND $7::date >= (clock_timestamp() AT TIME ZONE i.timezone)::date
          AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM department d WHERE d.institution_id=$1 AND d.id=$5::uuid))
        RETURNING id`, [...key, input.partner, input.title, input.brief, input.department ?? null, input.teamLimit, input.deadline, scope.account]);
      if (!row) throw new WorkflowError("Check the partner, the department and that the closing date has not passed.");
      await audit(client, scope, row.id, "industry.challenge_created");
      return row.id;
    }
    if (input.operation === "challenge-publish") {
      const published = await client.query(`UPDATE industry_challenge c SET state='published',published_by=$3,published_at=clock_timestamp()
        FROM institution i WHERE i.id=c.institution_id AND c.institution_id=$1 AND c.id=$2 AND c.state='draft'
          AND c.deadline >= (clock_timestamp() AT TIME ZONE i.timezone)::date`, [...key, input.challenge, scope.account]);
      if (!published.rowCount) throw new WorkflowError("Only a draft brief with a closing date that has not passed can be published.");
      await audit(client, scope, input.challenge, "industry.challenge_published");
      return input.challenge;
    }
    if (input.operation === "challenge-close") {
      const closed = await client.query(`UPDATE industry_challenge SET state='closed',closed_at=clock_timestamp()
        WHERE institution_id=$1 AND id=$2 AND state='published'`, [...key, input.challenge]);
      if (!closed.rowCount) throw new WorkflowError("Only a published brief can be closed.");
      await audit(client, scope, input.challenge, "industry.challenge_closed");
      return input.challenge;
    }
    const { rows: [proposal] } = await client.query<{ state: string }>(`SELECT state FROM challenge_proposal
      WHERE institution_id=$1 AND id=$2 FOR UPDATE`, [...key, input.proposal]);
    if (!proposal || !(decisions[proposal.state] ?? []).includes(input.decision)) throw new WorkflowError("This proposal is unavailable or already decided.");
    await client.query(`UPDATE challenge_proposal SET state=$3,decided_by=$4,decision_note=$5,updated_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2`, [...key, input.proposal, input.decision, scope.account, input.note]);
    await audit(client, scope, input.proposal, `industry.proposal_${input.decision}`);
    return input.proposal;
  });
}

/** A student's write commands. Returns the proposal id. */
export function changeProposal(scope: Scope, raw: unknown) {
  if (scope.role !== "student") throw unavailable();
  const input = studentCommand.parse(raw);
  return transaction(async client => {
    await holds(client, scope, "student");
    const { institution, account } = scope;
    if (input.operation === "proposal-start") {
      const { rows: [challenge] } = await client.query(`SELECT c.id FROM industry_challenge c JOIN institution i ON i.id=c.institution_id
        WHERE c.institution_id=$1 AND c.id=$2 AND ${open} AND ${eligible("c", "$3")} FOR SHARE OF c`, [institution, input.challenge, account]);
      if (!challenge) throw new WorkflowError("This brief is closed or not open to you.");
      try {
        const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO challenge_proposal (institution_id,challenge_id,lead_id,title,join_code)
          VALUES ($1,$2,$3,$4,$5) RETURNING id`, [institution, input.challenge, account, input.title, joinCode()]);
        await client.query(`INSERT INTO challenge_proposal_member (institution_id,challenge_id,proposal_id,student_id,is_lead)
          VALUES ($1,$2,$3,$4,true)`, [institution, input.challenge, row.id, account]);
        await audit(client, scope, row.id, "industry.proposal_started");
        return row.id;
      } catch (error) {
        if (uniqueViolation(error)) throw new WorkflowError("You already belong to a proposal for this brief.");
        throw error;
      }
    }
    if (input.operation === "proposal-join") {
      const { rows: [proposal] } = await client.query<{ id: string; challenge_id: string; room: boolean; already: boolean }>(`SELECT p.id,p.challenge_id,
          EXISTS (SELECT 1 FROM challenge_proposal_member x WHERE x.institution_id=p.institution_id AND x.challenge_id=p.challenge_id
            AND x.student_id=$3 AND x.left_at IS NULL) AS already,
          c.team_limit > (SELECT count(*) FROM challenge_proposal_member m WHERE m.institution_id=p.institution_id AND m.proposal_id=p.id AND m.left_at IS NULL) AS room
        FROM challenge_proposal p JOIN industry_challenge c ON (c.institution_id,c.id)=(p.institution_id,p.challenge_id) JOIN institution i ON i.id=c.institution_id
        WHERE p.institution_id=$1 AND p.join_code=$2 AND p.state='draft' AND ${open} AND ${eligible("c", "$3")}
        FOR UPDATE OF p`, [institution, input.code, account]);
      if (!proposal) throw new WorkflowError("No open proposal matches this code, or its brief is not open to you.");
      if (proposal.already) throw new WorkflowError("You already belong to a proposal for this brief.");
      if (!proposal.room) throw new WorkflowError("This team is full.");
      try {
        const added = await client.query(`INSERT INTO challenge_proposal_member (institution_id,challenge_id,proposal_id,student_id) VALUES ($1,$2,$3,$4)
          ON CONFLICT (institution_id,proposal_id,student_id) DO UPDATE SET joined_at=clock_timestamp(),left_at=NULL
          WHERE challenge_proposal_member.left_at IS NOT NULL`, [institution, proposal.challenge_id, proposal.id, account]);
        if (!added.rowCount) throw new WorkflowError("You already belong to a proposal for this brief.");
      } catch (error) {
        if (uniqueViolation(error)) throw new WorkflowError("You already belong to a proposal for this brief.");
        throw error;
      }
      await audit(client, scope, proposal.id, "industry.proposal_joined");
      return proposal.id;
    }
    const { rows: [proposal] } = await client.query<{ state: string; lead: boolean; open: boolean; eligible: boolean }>(`SELECT p.state,p.lead_id=$3 AS lead,
        (${open}) AS open,${eligible("c", "$3")} AS eligible
      FROM challenge_proposal p JOIN challenge_proposal_member m ON (m.institution_id,m.proposal_id)=(p.institution_id,p.id) AND m.student_id=$3 AND m.left_at IS NULL
      JOIN industry_challenge c ON (c.institution_id,c.id)=(p.institution_id,p.challenge_id) JOIN institution i ON i.id=c.institution_id
      WHERE p.institution_id=$1 AND p.id=$2 FOR UPDATE OF p`, [institution, input.proposal, account]);
    if (!proposal) throw unavailable();
    const key = [institution, input.proposal];
    if (input.operation === "proposal-leave") {
      if (proposal.lead) throw new WorkflowError("The lead cannot leave. Withdraw the proposal instead.");
      if (proposal.state !== "draft") throw new WorkflowError("You can leave only before the proposal is submitted.");
      await client.query(`UPDATE challenge_proposal_member SET left_at=clock_timestamp() WHERE institution_id=$1 AND proposal_id=$2 AND student_id=$3`, [...key, account]);
      await audit(client, scope, input.proposal, "industry.proposal_left");
      return input.proposal;
    }
    if (!proposal.lead) throw new WorkflowError("Only the lead can change or withdraw this proposal.");
    if (input.operation === "proposal-withdraw") {
      if (!["draft", "submitted", "shortlisted"].includes(proposal.state)) throw new WorkflowError("This proposal can no longer be withdrawn.");
      await client.query(`UPDATE challenge_proposal SET state='withdrawn',updated_at=clock_timestamp() WHERE institution_id=$1 AND id=$2`, key);
      // Withdrawing frees every member to join or start another proposal for the brief.
      await client.query(`UPDATE challenge_proposal_member SET left_at=clock_timestamp() WHERE institution_id=$1 AND proposal_id=$2 AND left_at IS NULL AND NOT is_lead`, key);
      await audit(client, scope, input.proposal, "industry.proposal_withdrawn");
      return input.proposal;
    }
    if (proposal.state !== "draft") throw new WorkflowError("Only a draft proposal can be edited.");
    if (input.submit) {
      if (!proposal.open) throw new WorkflowError("The brief has closed.");
      if (!proposal.eligible) throw new WorkflowError("This brief is no longer open to you.");
      if (!input.summary) throw new WorkflowError("Write your proposed solution before submitting.");
    }
    await client.query(`UPDATE challenge_proposal SET title=$3,summary=$4,state=$5,submitted_at=CASE WHEN $5='submitted' THEN clock_timestamp() END,
      updated_at=clock_timestamp() WHERE institution_id=$1 AND id=$2`, [...key, input.title, input.summary, input.submit ? "submitted" : "draft"]);
    await audit(client, scope, input.proposal, input.submit ? "industry.proposal_submitted" : "industry.proposal_drafted");
    return input.proposal;
  });
}

export type Partner = { id: string; name: string; office_note: string };
export async function partners(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return [];
  return (await db.query<Partner>(`SELECT p.id,p.name,CASE WHEN $3='admin' THEN p.office_note ELSE '' END AS office_note FROM industry_partner p
    WHERE p.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY lower(p.name),p.id LIMIT 200`, [scope.institution, scope.account, scope.role])).rows;
}

export type OpenChallenge = { id: string; title: string; brief: string; partner: string; deadline: string; team_limit: number; department: string | null; joined: boolean };
/** Published, open briefs the student is eligible for; partner notes are never included. */
export async function openChallenges(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<OpenChallenge>(`SELECT c.id,c.title,c.brief,p.name AS partner,to_char(c.deadline,'YYYY-MM-DD') AS deadline,c.team_limit,d.name AS department,
      EXISTS (SELECT 1 FROM challenge_proposal_member m WHERE m.institution_id=c.institution_id AND m.challenge_id=c.id AND m.student_id=$2 AND m.left_at IS NULL) AS joined
    FROM industry_challenge c JOIN industry_partner p ON (p.institution_id,p.id)=(c.institution_id,c.partner_id) JOIN institution i ON i.id=c.institution_id
    LEFT JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
    WHERE c.institution_id=$1 AND ${open} AND ${eligible("c", "$2")}
    ORDER BY c.deadline,c.id LIMIT 50`, [scope.institution, scope.account])).rows;
}

export type Proposal = { id: string; challenge: string; partner: string; title: string; summary: string; state: string; lead: boolean; lead_name: string;
  join_code: string | null; members: string[]; decision_note: string | null; team_limit: number; deadline: string };
const memberNames = `ARRAY(SELECT ${studentName("am.institution_id", "u.id", "u.name")} FROM challenge_proposal_member am JOIN "user" u ON u.id=am.student_id
  WHERE am.institution_id=p.institution_id AND am.proposal_id=p.id AND am.left_at IS NULL ORDER BY am.is_lead DESC,${studentName("am.institution_id", "u.id", "u.name")},u.id)`;

/** Proposals the student currently belongs to. The join code is shown only to the lead, and only while it is a draft. */
export async function myProposals(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<Proposal>(`SELECT p.id,c.title AS challenge,pa.name AS partner,p.title,p.summary,p.state,p.lead_id=$2 AS lead,${studentName("$1", "lu.id", "lu.name")} AS lead_name,
      CASE WHEN p.lead_id=$2 AND p.state='draft' THEN p.join_code END AS join_code,${memberNames} AS members,p.decision_note,c.team_limit,
      to_char(c.deadline,'YYYY-MM-DD') AS deadline
    FROM challenge_proposal p JOIN challenge_proposal_member m ON (m.institution_id,m.proposal_id)=(p.institution_id,p.id) AND m.student_id=$2 AND m.left_at IS NULL
    JOIN industry_challenge c ON (c.institution_id,c.id)=(p.institution_id,p.challenge_id) JOIN industry_partner pa ON (pa.institution_id,pa.id)=(c.institution_id,c.partner_id)
    JOIN "user" lu ON lu.id=p.lead_id
    WHERE p.institution_id=$1 AND EXISTS (SELECT 1 FROM membership mm WHERE mm.institution_id=$1 AND mm.account_id=$2 AND mm.role='student' AND mm.ended_at IS NULL)
    ORDER BY c.deadline,p.id`, [scope.institution, scope.account])).rows;
}

export type OfficeChallenge = { id: string; title: string; brief: string; partner: string; state: string; deadline: string; team_limit: number; department: string | null;
  proposals: number };
export async function officeChallenges(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<OfficeChallenge>(`SELECT c.id,c.title,c.brief,p.name AS partner,c.state,to_char(c.deadline,'YYYY-MM-DD') AS deadline,c.team_limit,d.name AS department,
      (SELECT count(*)::int FROM challenge_proposal x WHERE x.institution_id=c.institution_id AND x.challenge_id=c.id AND x.state NOT IN ('draft','withdrawn')) AS proposals
    FROM industry_challenge c JOIN industry_partner p ON (p.institution_id,p.id)=(c.institution_id,c.partner_id)
    LEFT JOIN department d ON (d.institution_id,d.id)=(c.institution_id,c.department_id)
    WHERE c.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
    ORDER BY CASE c.state WHEN 'draft' THEN 0 WHEN 'published' THEN 1 ELSE 2 END,c.deadline,c.id LIMIT 100`, [scope.institution, scope.account])).rows;
}

/** Submitted proposals for the office to shortlist and decide; drafts and join codes stay with the students. */
export async function submittedProposals(scope: Scope) {
  if (scope.role !== "admin") return [];
  return (await db.query<Omit<Proposal, "lead" | "join_code" | "team_limit">>(`SELECT p.id,c.title AS challenge,pa.name AS partner,p.title,p.summary,p.state,
      ${studentName("$1", "lu.id", "lu.name")} AS lead_name,${memberNames} AS members,p.decision_note,to_char(c.deadline,'YYYY-MM-DD') AS deadline
    FROM challenge_proposal p JOIN industry_challenge c ON (c.institution_id,c.id)=(p.institution_id,p.challenge_id)
    JOIN industry_partner pa ON (pa.institution_id,pa.id)=(c.institution_id,c.partner_id) JOIN "user" lu ON lu.id=p.lead_id
    WHERE p.institution_id=$1 AND p.state IN ('submitted','shortlisted','selected','not_selected')
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='admin' AND m.ended_at IS NULL)
    ORDER BY CASE p.state WHEN 'submitted' THEN 0 WHEN 'shortlisted' THEN 1 ELSE 2 END,c.deadline,p.submitted_at,p.id LIMIT 200`,
  [scope.institution, scope.account])).rows;
}

export const proposalStateLabel: Record<string, string> = { draft: "Draft", submitted: "Submitted", shortlisted: "Shortlisted", selected: "Selected",
  not_selected: "Not selected", withdrawn: "Withdrawn" };
export const challengeStateLabel: Record<string, string> = { draft: "Draft, not visible to students", published: "Published", closed: "Closed" };
