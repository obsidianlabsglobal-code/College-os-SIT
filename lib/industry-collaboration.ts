import { z } from "zod";
import type { PoolClient } from "pg";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// CR-027: industry collaboration without disclosing protected records. The office proposes a collaboration with a partner
// record and names which kinds of record may be shared; the principal approves or declines it. Students take part only
// after they consent and may withdraw at any time. Each disclosure the office records passes a check: the kind must be
// approved for this collaboration and never a protected kind, and every student it concerns must have current consent.
// The log is append-only. NEXUS sends nothing to the partner; the office hands over what the log records.
export const shareableKinds = ["participant_profile", "project_summary", "challenge_proposal"] as const;
export const protectedKinds = ["marks", "attendance", "personal_details", "fees", "health"] as const;
const anyKind = z.enum([...shareableKinds, ...protectedKinds]);
const unavailable = () => new WorkflowError("This collaboration action is unavailable.");
const text = (max: number) => z.string().trim().min(1).max(max);
const protectedRefusal = "Marks, attendance, fees, health and personal details are protected and cannot be shared with a partner.";
// A second, deterministic check on the office's own description of what it shared.
const protectedMention = /\b(?:marks?|grades?|c?gpa|sgpa|attendance|phone|mobile|home address|aadhaar|fees?|date of birth|medical|health)\b/i;

export const kindLabel: Record<string, string> = { participant_profile: "Participant name and department", project_summary: "Project summary written by the office",
  challenge_proposal: "A selected challenge proposal", marks: "Marks", attendance: "Attendance", personal_details: "Personal details", fees: "Fees", health: "Health" };
export const collaborationStateLabel: Record<string, string> = { proposed: "Waiting for the principal", approved: "Approved", declined: "Declined", closed: "Closed" };
export const participantStateLabel: Record<string, string> = { invited: "Invited, no answer yet", consented: "Taking part", declined: "Declined", withdrawn: "Withdrew consent" };

const command = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("collab-propose"), partner: z.uuid(), title: text(160), scope: text(2000),
    kinds: z.array(anyKind).min(1).max(8), endsOn: z.iso.date() }),
  z.object({ operation: z.literal("collab-decide"), collaboration: z.uuid(), decision: z.enum(["approved", "declined"]), note: text(500) }),
  z.object({ operation: z.literal("collab-close"), collaboration: z.uuid() }),
  z.object({ operation: z.literal("participant-invite"), collaboration: z.uuid(), email: z.email().max(254) }),
  z.object({ operation: z.literal("share"), collaboration: z.uuid(), kind: anyKind, student: z.string().min(1).max(100).optional(),
    proposal: z.uuid().optional(), summary: text(1000) }),
  z.object({ operation: z.literal("participant-respond"), collaboration: z.uuid(), consent: z.boolean() }),
  z.object({ operation: z.literal("participant-withdraw"), collaboration: z.uuid() }),
]);
const roles: Record<string, string> = { "collab-propose": "admin", "collab-decide": "principal", "collab-close": "admin", "participant-invite": "admin", share: "admin",
  "participant-respond": "student", "participant-withdraw": "student" };

async function holds(client: PoolClient, scope: Scope, role: string) {
  const held = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE",
    [scope.institution, scope.account, role]);
  if (scope.role !== role || !held.rowCount) throw unavailable();
}
const isProtected = (kind: string) => (protectedKinds as readonly string[]).includes(kind);
const activeStudent = (account: string) => `EXISTS (SELECT 1 FROM membership sm WHERE sm.institution_id=$1 AND sm.account_id=${account} AND sm.role='student' AND sm.ended_at IS NULL)`;

export function changeCollaboration(scope: Scope, raw: unknown) {
  const input = command.parse(raw);
  if (scope.role !== roles[input.operation]) throw unavailable();
  return transaction(async client => {
    await holds(client, scope, roles[input.operation]);
    const { institution, account } = scope;
    if (input.operation === "collab-propose") {
      if (input.kinds.some(isProtected)) throw new WorkflowError(protectedRefusal);
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO industry_collaboration (institution_id,partner_id,title,scope,shareable_kinds,ends_on,proposed_by)
        SELECT p.institution_id,p.id,$3,$4,$5::text[],$6,$7 FROM industry_partner p JOIN institution i ON i.id=p.institution_id
        WHERE p.institution_id=$1 AND p.id=$2 AND $6::date >= (clock_timestamp() AT TIME ZONE i.timezone)::date RETURNING id`,
      [institution, input.partner, input.title, input.scope, [...new Set(input.kinds)], input.endsOn, account]);
      if (!row) throw new WorkflowError("Check the partner and that the end date has not passed.");
      await audit(client, scope, row.id, "collaboration.proposed");
      return row.id;
    }
    const { rows: [collab] } = await client.query<{ state: string; partner_id: string; kinds: string[]; current: boolean }>(`SELECT c.state,c.partner_id,
        c.shareable_kinds AS kinds,c.ends_on >= (clock_timestamp() AT TIME ZONE i.timezone)::date AS current
      FROM industry_collaboration c JOIN institution i ON i.id=c.institution_id WHERE c.institution_id=$1 AND c.id=$2 FOR UPDATE OF c`,
    [institution, input.collaboration]);
    if (!collab) throw unavailable();
    const key = [institution, input.collaboration];
    if (input.operation === "collab-decide") {
      if (collab.state !== "proposed") throw new WorkflowError("This collaboration was already decided.");
      if (input.decision === "approved" && !collab.current) throw new WorkflowError("The end date has passed. Ask the office to propose it again.");
      await client.query(`UPDATE industry_collaboration SET state=$3,decided_by=$4,decision_note=$5,decided_at=clock_timestamp() WHERE institution_id=$1 AND id=$2`,
        [...key, input.decision, account, input.note]);
      await audit(client, scope, input.collaboration, `collaboration.${input.decision}`);
      return input.collaboration;
    }
    if (input.operation === "collab-close") {
      if (collab.state !== "approved") throw new WorkflowError("Only an approved collaboration can be closed.");
      await client.query("UPDATE industry_collaboration SET state='closed',closed_at=clock_timestamp() WHERE institution_id=$1 AND id=$2", key);
      await audit(client, scope, input.collaboration, "collaboration.closed");
      return input.collaboration;
    }
    const live = collab.state === "approved" && collab.current;
    if (input.operation === "participant-invite") {
      if (!live) throw new WorkflowError("Students can be invited only to an approved, current collaboration.");
      const { rows: [student] } = await client.query<{ id: string }>(`SELECT u.id FROM "user" u WHERE lower(u.email)=lower($2) AND ${activeStudent("u.id")}`,
        [institution, input.email]);
      if (!student) throw new WorkflowError("No current student has this email.");
      const invited = await client.query(`INSERT INTO collaboration_participant (institution_id,collaboration_id,student_id,invited_by) VALUES ($1,$2,$3,$4)
        ON CONFLICT (institution_id,collaboration_id,student_id) DO UPDATE SET state='invited',invited_by=EXCLUDED.invited_by,invited_at=clock_timestamp(),responded_at=NULL
        WHERE collaboration_participant.state IN ('declined','withdrawn')`, [...key, student.id, account]);
      if (!invited.rowCount) throw new WorkflowError("This student is already invited or taking part.");
      await audit(client, scope, input.collaboration, "collaboration.invited", undefined, student.id);
      return input.collaboration;
    }
    if (input.operation === "participant-respond" || input.operation === "participant-withdraw") {
      const from = input.operation === "participant-respond" ? "invited" : "consented";
      const to = input.operation === "participant-withdraw" ? "withdrawn" : input.consent ? "consented" : "declined";
      if (to === "consented" && !live) throw new WorkflowError("This collaboration is no longer open.");
      const changed = await client.query(`UPDATE collaboration_participant SET state=$4,responded_at=clock_timestamp()
        WHERE institution_id=$1 AND collaboration_id=$2 AND student_id=$3 AND state=$5`, [...key, account, to, from]);
      if (!changed.rowCount) throw new WorkflowError(from === "invited" ? "There is no invitation waiting for your answer." : "You are not taking part in this collaboration.");
      await audit(client, scope, input.collaboration, `collaboration.participant_${to}`);
      return input.collaboration;
    }

    // The disclosure check, in order: protected kind, approved kind, live collaboration, consent of everyone concerned.
    if (isProtected(input.kind)) throw new WorkflowError(protectedRefusal);
    if (!collab.kinds.includes(input.kind)) throw new WorkflowError("This collaboration was not approved to share that kind of record.");
    if (!live) throw new WorkflowError("Records can be shared only while the collaboration is approved and current.");
    if (protectedMention.test(input.summary)) throw new WorkflowError("Describe what you shared without marks, attendance, fees, health or personal contact details.");
    let student: string | null = null, proposal: string | null = null;
    if (input.kind === "participant_profile") {
      if (!input.student || input.proposal) throw new WorkflowError("Choose the participant this record is about.");
      const { rowCount } = await client.query(`SELECT 1 FROM collaboration_participant p WHERE p.institution_id=$1 AND p.collaboration_id=$2 AND p.student_id=$3
        AND p.state='consented' AND ${activeStudent("p.student_id")} FOR SHARE`, [...key, input.student]);
      if (!rowCount) throw new WorkflowError("This student has not consented to take part, or withdrew consent.");
      student = input.student;
    } else if (input.kind === "challenge_proposal") {
      if (!input.proposal || input.student) throw new WorkflowError("Choose the selected proposal to share.");
      const { rows: [row] } = await client.query<{ missing: number }>(`SELECT (SELECT count(*)::int FROM challenge_proposal_member m
          WHERE m.institution_id=p.institution_id AND m.proposal_id=p.id AND m.left_at IS NULL AND NOT EXISTS (SELECT 1 FROM collaboration_participant cp
            WHERE cp.institution_id=$1 AND cp.collaboration_id=$2 AND cp.student_id=m.student_id AND cp.state='consented' AND ${activeStudent("cp.student_id")})) AS missing
        FROM challenge_proposal p JOIN industry_challenge ch ON (ch.institution_id,ch.id)=(p.institution_id,p.challenge_id)
        WHERE p.institution_id=$1 AND p.id=$3 AND p.state='selected' AND ch.partner_id=$4 FOR SHARE OF p`, [...key, input.proposal, collab.partner_id]);
      if (!row) throw new WorkflowError("Only a selected proposal for this partner's brief can be shared.");
      if (row.missing) throw new WorkflowError("Every member of this proposal must consent to take part before it is shared.");
      proposal = input.proposal;
    } else if (input.student || input.proposal) throw new WorkflowError("A project summary cannot name a student or a proposal.");
    const { rows: [share] } = await client.query<{ id: string }>(`INSERT INTO industry_collaboration_share (institution_id,collaboration_id,kind,student_id,proposal_id,summary,shared_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`, [...key, input.kind, student, proposal, input.summary, account]);
    await audit(client, scope, share.id, `collaboration.shared_${input.kind}`, undefined, student ?? undefined);
    return share.id;
  });
}

export type Share = { id: string; kind: string; summary: string; about: string | null; shared_by: string; shared_at: string };
export type Collaboration = { id: string; partner: string; partner_id: string; title: string; scope: string; kinds: string[]; state: string; ends_on: string;
  decision_note: string | null; current: boolean; participants: { student_id: string; name: string; state: string }[]; shares: Share[];
  selected: { id: string; title: string }[] };

const shareRows = (filter: string) => `COALESCE((SELECT json_agg(json_build_object('id',s.id,'kind',s.kind,'summary',s.summary,
    'about',COALESCE(${studentName("c.institution_id", "su.id", "su.name")},sp.title),'shared_by',sb.name,'shared_at',to_char(s.shared_at AT TIME ZONE i.timezone,'YYYY-MM-DD FMHH12:MI AM')) ORDER BY s.shared_at DESC,s.id)
  FROM industry_collaboration_share s JOIN "user" sb ON sb.id=s.shared_by LEFT JOIN "user" su ON su.id=s.student_id
  LEFT JOIN challenge_proposal sp ON (sp.institution_id,sp.id)=(s.institution_id,s.proposal_id)
  WHERE s.institution_id=c.institution_id AND s.collaboration_id=c.id ${filter}),'[]'::json)`;

/** For the office and the principal: every collaboration with its participants, consent and the full disclosure log. */
export async function collaborations(scope: Scope) {
  if (scope.role !== "admin" && scope.role !== "principal") return [];
  return (await db.query<Collaboration>(`SELECT c.id,p.name AS partner,c.partner_id,c.title,c.scope,c.shareable_kinds AS kinds,c.state,to_char(c.ends_on,'YYYY-MM-DD') AS ends_on,
      c.decision_note,c.ends_on >= (clock_timestamp() AT TIME ZONE i.timezone)::date AS current,
      COALESCE((SELECT json_agg(json_build_object('student_id',cp.student_id,'name',${studentName("$1", "u.id", "u.name")},'state',cp.state) ORDER BY ${studentName("$1", "u.id", "u.name")},u.id)
        FROM collaboration_participant cp JOIN "user" u ON u.id=cp.student_id WHERE cp.institution_id=c.institution_id AND cp.collaboration_id=c.id),'[]'::json) AS participants,
      ${shareRows("")} AS shares,
      COALESCE((SELECT json_agg(json_build_object('id',x.id,'title',x.title) ORDER BY x.title,x.id) FROM challenge_proposal x
        JOIN industry_challenge xc ON (xc.institution_id,xc.id)=(x.institution_id,x.challenge_id)
        WHERE x.institution_id=c.institution_id AND xc.partner_id=c.partner_id AND x.state='selected'),'[]'::json) AS selected
    FROM industry_collaboration c JOIN industry_partner p ON (p.institution_id,p.id)=(c.institution_id,c.partner_id) JOIN institution i ON i.id=c.institution_id
    WHERE c.institution_id=$1 AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
    ORDER BY CASE c.state WHEN 'proposed' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,c.proposed_at DESC,c.id LIMIT 100`,
  [scope.institution, scope.account, scope.role])).rows;
}

export type MyCollaboration = { id: string; partner: string; title: string; scope: string; kinds: string[]; state: string; ends_on: string; my_state: string; shares: Share[] };
/** A student's own invitations and participation, and what was shared about them or a proposal they belong to. */
export async function myCollaborations(scope: Scope) {
  if (scope.role !== "student") return [];
  return (await db.query<MyCollaboration>(`SELECT c.id,p.name AS partner,c.title,c.scope,c.shareable_kinds AS kinds,c.state,to_char(c.ends_on,'YYYY-MM-DD') AS ends_on,
      cp.state AS my_state,
      ${shareRows(`AND (s.student_id=$2 OR EXISTS (SELECT 1 FROM challenge_proposal_member sm WHERE sm.institution_id=s.institution_id AND sm.proposal_id=s.proposal_id AND sm.student_id=$2))`)} AS shares
    FROM collaboration_participant cp JOIN industry_collaboration c ON (c.institution_id,c.id)=(cp.institution_id,cp.collaboration_id)
    JOIN industry_partner p ON (p.institution_id,p.id)=(c.institution_id,c.partner_id) JOIN institution i ON i.id=c.institution_id
    WHERE cp.institution_id=$1 AND cp.student_id=$2
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role='student' AND m.ended_at IS NULL)
    ORDER BY CASE cp.state WHEN 'invited' THEN 0 WHEN 'consented' THEN 1 ELSE 2 END,cp.invited_at DESC,c.id LIMIT 50`, [scope.institution, scope.account])).rows;
}
