import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// CR-022 startup ideas and CR-023 incubation. An idea is private by construction: only its owner and the co-founders who
// accepted can read it. The owner may share it with their assigned mentor and, separately, with the incubation cell
// (the office or the principal). Sharing is revocable while no incubation application is open. Reviewers decide with
// reasons through explicit transitions; nothing is admitted, met or shared automatically.

export const participantRoles = ["student", "faculty"] as const;
export const cellRoles = ["admin", "principal"] as const;
const maxFounders = 8;
const openStates = ["submitted", "under_review", "accepted"];

export const applicationLabel: Record<string, string> = {
  submitted: "Submitted", under_review: "Under review", accepted: "Accepted into incubation", declined: "Not accepted",
  returned: "Returned for changes", withdrawn: "Withdrawn",
};
export const milestoneLabel: Record<string, string> = { open: "Open", submitted: "Evidence sent", met: "Met" };

const unavailable = () => new WorkflowError("This idea action is unavailable.");
const member = (role: string) => `EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=${role} AND ended_at IS NULL)`;
const isCell = (scope: Scope) => (cellRoles as readonly string[]).includes(scope.role);
const isParticipant = (scope: Scope) => (participantRoles as readonly string[]).includes(scope.role);

export type Answer = boolean | null;
export type IdeaMember = { account_id: string; name: string; owner: boolean; accepted: boolean; contribution: string | null };
export type IdeaDeclaration = { resources_used: Answer; resources_note: string | null; funding_used: Answer; funding_note: string | null;
  project_linked: Answer; project_id: string | null };

/** Plain-language list of what the ownership declaration still lacks. Empty means the idea may go to the incubation cell. */
export function ideaChecks(idea: IdeaDeclaration, members: IdeaMember[]) {
  const missing: string[] = [];
  if (idea.resources_used === null) missing.push("Say whether college labs, equipment or other college resources were used.");
  else if (idea.resources_used && !idea.resources_note) missing.push("Describe which college resources were used.");
  if (idea.funding_used === null) missing.push("Say whether any college or grant funding was used.");
  else if (idea.funding_used && !idea.funding_note) missing.push("Describe the funding that was used.");
  if (idea.project_linked === null) missing.push("Say whether this idea comes from a faculty research project.");
  else if (idea.project_linked && !idea.project_id) missing.push("Choose the faculty research project it comes from.");
  for (const person of members) {
    if (!person.accepted) missing.push(`${person.name} has not accepted the co-founder invitation yet.`);
    else if (!person.contribution) missing.push(`${person.name} has not described their contribution.`);
  }
  return missing;
}

export type IncubationEvent = { state: string; actor: string; reason: string | null; occurred_at: Date };
export type Milestone = { id: string; title: string; due_on: string; overdue: boolean; state: string; revision: number;
  evidence: string | null; review_note: string | null };
export type Application = { id: string; state: string; revision: number; pitch: string; submitted_at: Date;
  decision_reason: string | null; events: IncubationEvent[]; milestones: Milestone[] };
export type Idea = IdeaDeclaration & {
  id: string; title: string; summary: string | null; owner_name: string; revision: number; share_mentor: boolean;
  share_incubation: boolean; project_title: string | null; updated_at: Date;
  access: "owner" | "founder" | "invited" | "mentor" | "cell";
  members: IdeaMember[]; checks: string[]; application: Application | null; past: Application[];
};

/** Every idea this workspace can read, with what it may see. Invitees see only the title and who invited them. */
export async function ventureIdeas(scope: Scope, ids: string[] | null = null): Promise<Idea[]> {
  if (!isParticipant(scope) && !isCell(scope)) return [];
  if (ids?.length === 0) return [];
  const { rows } = await db.query<Omit<Idea, "members" | "checks" | "application" | "past">>(`
    WITH me AS (SELECT m.idea_id,m.accepted_at IS NOT NULL AS accepted FROM startup_idea_member m
      WHERE m.institution_id=$1 AND m.account_id=$2 AND m.ended_at IS NULL AND m.declined_at IS NULL AND $3 IN ('student','faculty'))
    SELECT i.id,i.title,i.summary,${studentName("$1", "o.id", "o.name")} AS owner_name,i.revision,i.share_mentor,i.share_incubation,i.updated_at,
      i.resources_used,i.resources_note,i.funding_used,i.funding_note,i.project_linked,i.project_id,p.title AS project_title,
      CASE WHEN me.idea_id IS NOT NULL THEN CASE WHEN NOT me.accepted THEN 'invited' WHEN i.owner_id=$2 THEN 'owner' ELSE 'founder' END
        WHEN $3='faculty' THEN 'mentor' ELSE 'cell' END AS access
    FROM startup_idea i JOIN "user" o ON o.id=i.owner_id
    LEFT JOIN research_project p ON (p.institution_id,p.id)=(i.institution_id,i.project_id)
    LEFT JOIN me ON me.idea_id=i.id
    WHERE i.institution_id=$1 AND ${member("$3")} AND ($4::uuid[] IS NULL OR i.id=ANY($4::uuid[]))
      AND (me.idea_id IS NOT NULL
        OR ($3='faculty' AND i.share_mentor AND EXISTS (SELECT 1 FROM mentor_assignment ma WHERE ma.institution_id=$1
          AND ma.mentor_id=$2 AND ma.student_id=i.owner_id AND ma.ended_at IS NULL)
          AND EXISTS (SELECT 1 FROM membership om WHERE om.institution_id=$1 AND om.account_id=i.owner_id AND om.role='student' AND om.ended_at IS NULL))
        OR ($3 IN ('admin','principal') AND i.share_incubation))
    ORDER BY i.updated_at DESC,i.id LIMIT 50`, [scope.institution, scope.account, scope.role, ids]);
  if (!rows.length) return [];
  const visible = rows.map(row => row.id);
  const [members, applications, events, milestones] = await Promise.all([
    db.query<IdeaMember & { idea_id: string }>(`SELECT m.idea_id,m.account_id,${studentName("$1", "u.id", "u.name")} AS name,m.account_id=i.owner_id AS owner,
        m.accepted_at IS NOT NULL AS accepted,m.contribution
      FROM startup_idea_member m JOIN startup_idea i ON (i.institution_id,i.id)=(m.institution_id,m.idea_id) JOIN "user" u ON u.id=m.account_id
      WHERE m.institution_id=$1 AND m.idea_id=ANY($2::uuid[]) AND m.ended_at IS NULL AND m.declined_at IS NULL
      ORDER BY (m.account_id=i.owner_id) DESC,m.invited_at,name`, [scope.institution, visible]),
    db.query<Omit<Application, "events" | "milestones"> & { idea_id: string }>(`SELECT id,idea_id,state,revision,pitch,submitted_at,decision_reason
      FROM incubation_application WHERE institution_id=$1 AND idea_id=ANY($2::uuid[]) ORDER BY submitted_at DESC,id`, [scope.institution, visible]),
    db.query<IncubationEvent & { application_id: string }>(`SELECT e.application_id,e.state,${studentName("$1", "u.id", "u.name")} AS actor,e.reason,e.occurred_at
      FROM incubation_event e JOIN incubation_application a ON (a.institution_id,a.id)=(e.institution_id,e.application_id)
      JOIN "user" u ON u.id=e.actor_id WHERE e.institution_id=$1 AND a.idea_id=ANY($2::uuid[]) ORDER BY e.occurred_at,e.id`, [scope.institution, visible]),
    db.query<Milestone & { application_id: string }>(`SELECT s.application_id,s.id,s.title,to_char(s.due_on,'DD Mon YYYY') AS due_on,
        s.state<>'met' AND s.due_on < (clock_timestamp() AT TIME ZONE n.timezone)::date AS overdue,s.state,s.revision,s.evidence,s.review_note
      FROM incubation_milestone s JOIN incubation_application a ON (a.institution_id,a.id)=(s.institution_id,s.application_id)
      JOIN institution n ON n.id=s.institution_id
      WHERE s.institution_id=$1 AND a.idea_id=ANY($2::uuid[]) ORDER BY s.due_on,s.created_at,s.id`, [scope.institution, visible]),
  ]);
  return rows.map(row => {
    const people = members.rows.filter(m => m.idea_id === row.id).map(({ idea_id: _idea, ...m }) => { void _idea; return m; });
    const apps = row.access === "mentor" ? [] : applications.rows.filter(a => a.idea_id === row.id).map(({ idea_id: _idea, ...a }) => {
      void _idea;
      return { ...a, events: events.rows.filter(e => e.application_id === a.id).map(({ application_id: _app, ...e }) => { void _app; return e; }),
        milestones: milestones.rows.filter(s => s.application_id === a.id).map(({ application_id: _app, ...s }) => { void _app; return s; }) };
    });
    const current = apps.find(a => openStates.includes(a.state)) ?? null;
    if (row.access === "invited") return { ...row, summary: null, resources_used: null, resources_note: null, funding_used: null, funding_note: null,
      project_linked: null, project_id: null, project_title: null,
      members: people.filter(p => p.owner).map(p => ({ ...p, contribution: null })), checks: [], application: null, past: [] };
    return { ...row, members: people, checks: ideaChecks(row, people), application: current, past: apps.filter(a => a !== current) };
  });
}

/** Faculty research projects the account may link an idea to: projects it leads, or approved projects whose team it is on. */
export async function linkableProjects(scope: Scope, client: Pick<PoolClient, "query"> = db) {
  if (!isParticipant(scope)) return [];
  return (await client.query<{ id: string; title: string }>(`SELECT p.id,p.title FROM research_project p
    WHERE p.institution_id=$1 AND ${member("$3")} AND (($3='faculty' AND p.lead_id=$2)
      OR ($3='student' AND p.state='approved' AND EXISTS (SELECT 1 FROM research_team_member t
        WHERE (t.institution_id,t.project_id)=(p.institution_id,p.id) AND t.student_id=$2 AND t.ended_at IS NULL)))
    ORDER BY p.title,p.id LIMIT 100`, [scope.institution, scope.account, scope.role])).rows;
}

const id = z.uuid();
const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.preprocess(value => typeof value === "string" && value.trim() === "" ? null : value ?? null,
  z.string().trim().min(1).max(max).nullable());
const answer = z.preprocess(value => value === "yes" || value === true ? true : value === "no" || value === false ? false
  : value === "" || value === null || value === undefined ? null : value, z.boolean().nullable());
const flag = z.preprocess(value => value === "on" || value === "true" || value === true, z.boolean());
const revision = z.coerce.number().int().min(1).max(1_000_000);

const ideaInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("create"), title: text(160), summary: text(3000) }),
  z.object({ operation: z.literal("edit"), idea: id, revision, title: text(160), summary: text(3000),
    resources_used: answer, resources_note: optionalText(1000), funding_used: answer, funding_note: optionalText(1000),
    project_linked: answer, project: z.preprocess(value => value === "" ? null : value ?? null, id.nullable()) }),
  z.object({ operation: z.literal("invite"), idea: id, email: z.email().max(254) }),
  z.object({ operation: z.literal("respond"), idea: id, accept: flag }),
  z.object({ operation: z.literal("contribute"), idea: id, contribution: text(1000) }),
  z.object({ operation: z.literal("remove"), idea: id, account: z.string().min(1).max(100) }),
  z.object({ operation: z.literal("leave"), idea: id }),
  z.object({ operation: z.literal("share"), idea: id, mentor: flag, incubation: flag }),
]);
export type IdeaChange = z.input<typeof ideaInput>;

type Locked = IdeaDeclaration & { owner_id: string; revision: number; share_incubation: boolean; open_application: boolean };
async function lockIdea(client: PoolClient, scope: Scope, idea: string) {
  const { rows: [row] } = await client.query<Locked>(`SELECT i.owner_id,i.revision,i.share_incubation,i.resources_used,i.resources_note,
      i.funding_used,i.funding_note,i.project_linked,i.project_id,
      EXISTS (SELECT 1 FROM incubation_application a WHERE (a.institution_id,a.idea_id)=(i.institution_id,i.id)
        AND a.state IN ('submitted','under_review','accepted')) AS open_application
    FROM startup_idea i WHERE i.institution_id=$1 AND i.id=$2 FOR UPDATE OF i`, [scope.institution, idea]);
  return row;
}
async function seat(client: PoolClient, scope: Scope, idea: string) {
  const { rows: [row] } = await client.query<{ accepted: boolean }>(`SELECT accepted_at IS NOT NULL AS accepted FROM startup_idea_member
    WHERE institution_id=$1 AND idea_id=$2 AND account_id=$3 AND ended_at IS NULL AND declined_at IS NULL FOR UPDATE`,
  [scope.institution, idea, scope.account]);
  return row;
}
const frozen = () => new WorkflowError("Withdraw the incubation application before changing the founders or the declaration.");

export async function changeIdea(scope: Scope, raw: unknown) {
  const change = ideaInput.parse(raw);
  if (!isParticipant(scope)) throw unavailable();
  return transaction(async client => {
    const held = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account, scope.role]);
    if (!held.rowCount) throw unavailable();
    if (change.operation === "create") {
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO startup_idea (institution_id,owner_id,title,summary)
        VALUES ($1,$2,$3,$4) RETURNING id`, [scope.institution, scope.account, change.title, change.summary]);
      await client.query(`INSERT INTO startup_idea_member (institution_id,idea_id,account_id,invited_by,accepted_at)
        VALUES ($1,$2,$3,$3,clock_timestamp())`, [scope.institution, row.id, scope.account]);
      await audit(client, scope, row.id, "idea.created");
      return row.id;
    }
    const idea = await lockIdea(client, scope, change.idea);
    const mine = idea && await seat(client, scope, change.idea);
    if (!idea || !mine) throw unavailable();
    const owner = idea.owner_id === scope.account;
    const key = [scope.institution, change.idea];

    if (change.operation === "respond") {
      if (mine.accepted || owner) throw new WorkflowError("You already answered this invitation.");
      await client.query(`UPDATE startup_idea_member SET ${change.accept ? "accepted_at" : "declined_at"}=clock_timestamp()
        WHERE institution_id=$1 AND idea_id=$2 AND account_id=$3`, [...key, scope.account]);
      await audit(client, scope, change.idea, change.accept ? "idea.invitation_accepted" : "idea.invitation_declined");
      return change.idea;
    }
    if (!mine.accepted) throw unavailable();
    if (change.operation === "leave") {
      if (owner) throw new WorkflowError("The owner cannot leave their own idea.");
      await client.query(`UPDATE startup_idea_member SET ended_at=clock_timestamp() WHERE institution_id=$1 AND idea_id=$2 AND account_id=$3`,
        [...key, scope.account]);
      await audit(client, scope, change.idea, "idea.cofounder_left");
      return change.idea;
    }
    if (change.operation === "contribute") {
      if (idea.open_application) throw frozen();
      await client.query(`UPDATE startup_idea_member SET contribution=$4 WHERE institution_id=$1 AND idea_id=$2 AND account_id=$3`,
        [...key, scope.account, change.contribution]);
      await client.query("UPDATE startup_idea SET updated_at=clock_timestamp(),revision=revision+1 WHERE institution_id=$1 AND id=$2", key);
      await audit(client, scope, change.idea, "idea.contribution_recorded", idea.revision + 1);
      return change.idea;
    }
    if (!owner) throw unavailable();

    if (change.operation === "edit") {
      if (change.revision !== idea.revision) throw new WorkflowError("This idea changed since you opened it. Refresh and try again.");
      if (idea.open_application) throw frozen();
      if (change.project_linked && change.project && !(await linkableProjects(scope, client)).some(p => p.id === change.project))
        throw new WorkflowError("Choose a research project you lead or are a team member of.");
      await client.query(`UPDATE startup_idea SET title=$3,summary=$4,resources_used=$5,resources_note=$6,funding_used=$7,funding_note=$8,
          project_linked=$9,project_id=$10,revision=revision+1,updated_at=clock_timestamp() WHERE institution_id=$1 AND id=$2`,
      [...key, change.title, change.summary, change.resources_used, change.resources_used ? change.resources_note : null,
        change.funding_used, change.funding_used ? change.funding_note : null, change.project_linked,
        change.project_linked ? change.project : null]);
      await audit(client, scope, change.idea, "idea.updated", idea.revision + 1);
    } else if (change.operation === "invite") {
      if (idea.open_application) throw frozen();
      const { rows: [target] } = await client.query<{ id: string }>(`SELECT u.id FROM "user" u WHERE lower(u.email)=lower($2)
        AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=u.id AND m.role IN ('student','faculty') AND m.ended_at IS NULL)`,
      [scope.institution, change.email]);
      if (!target) throw new WorkflowError("No current student or teacher at your college uses that email.");
      if (target.id === scope.account) throw new WorkflowError("You are already the owner of this idea.");
      const { rows: [count] } = await client.query<{ n: number; already: boolean }>(`SELECT count(*)::int AS n,
          bool_or(account_id=$3) AS already FROM startup_idea_member
        WHERE institution_id=$1 AND idea_id=$2 AND ended_at IS NULL AND declined_at IS NULL`, [...key, target.id]);
      if (count.already) throw new WorkflowError("That person is already on this idea.");
      if (count.n >= maxFounders) throw new WorkflowError(`An idea can have at most ${maxFounders} founders.`);
      await client.query(`INSERT INTO startup_idea_member (institution_id,idea_id,account_id,invited_by) VALUES ($1,$2,$3,$4)
        ON CONFLICT (institution_id,idea_id,account_id) DO UPDATE SET invited_by=$4,invited_at=clock_timestamp(),accepted_at=NULL,
          declined_at=NULL,ended_at=NULL,contribution=NULL`, [...key, target.id, scope.account]);
      await audit(client, scope, change.idea, "idea.cofounder_invited", undefined, target.id);
    } else if (change.operation === "remove") {
      if (idea.open_application) throw frozen();
      if (change.account === scope.account) throw new WorkflowError("The owner cannot remove themselves.");
      const removed = await client.query(`UPDATE startup_idea_member SET ended_at=clock_timestamp()
        WHERE institution_id=$1 AND idea_id=$2 AND account_id=$3 AND ended_at IS NULL AND declined_at IS NULL`, [...key, change.account]);
      if (!removed.rowCount) throw unavailable();
      await audit(client, scope, change.idea, "idea.cofounder_removed", undefined, change.account);
    } else {
      if (!change.incubation && idea.share_incubation && idea.open_application)
        throw new WorkflowError("Withdraw the incubation application before you stop sharing with the incubation cell.");
      if (change.mentor) {
        const { rowCount } = await client.query(`SELECT 1 FROM mentor_assignment ma JOIN membership f ON f.institution_id=ma.institution_id
            AND f.account_id=ma.mentor_id AND f.role='faculty' AND f.ended_at IS NULL
          WHERE ma.institution_id=$1 AND ma.student_id=$2 AND ma.ended_at IS NULL AND $3='student'`, [scope.institution, scope.account, scope.role]);
        if (!rowCount) throw new WorkflowError("You do not have an assigned mentor to share with.");
      }
      await client.query(`UPDATE startup_idea SET share_mentor=$3,share_incubation=$4,updated_at=clock_timestamp() WHERE institution_id=$1 AND id=$2`,
        [...key, change.mentor, change.incubation]);
      await audit(client, scope, change.idea, "idea.sharing_changed");
    }
    return change.idea;
  });
}

const incubationInput = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("submit"), idea: id, pitch: text(2000) }),
  z.object({ operation: z.literal("withdraw"), application: id }),
  z.object({ operation: z.literal("review"), application: id, revision }),
  z.object({ operation: z.literal("decide"), application: id, revision, decision: z.enum(["accepted", "declined", "returned"]), reason: text(1000) }),
  z.object({ operation: z.literal("milestone"), application: id, title: text(160), due: z.iso.date() }),
  z.object({ operation: z.literal("evidence"), milestone: id, revision, evidence: text(1000) }),
  z.object({ operation: z.literal("assess"), milestone: id, revision, outcome: z.enum(["met", "open"]), note: text(500) }),
]);
export type IncubationChange = z.input<typeof incubationInput>;
const stale = () => new WorkflowError("This record changed since you opened it. Refresh and try again.");

export async function changeIncubation(scope: Scope, raw: unknown) {
  const change = incubationInput.parse(raw);
  const asCell = ["review", "decide", "milestone", "assess"].includes(change.operation);
  if (asCell ? !isCell(scope) : !isParticipant(scope)) throw unavailable();
  return transaction(async client => {
    const held = await client.query(`SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE`,
      [scope.institution, scope.account, scope.role]);
    if (!held.rowCount) throw unavailable();
    const event = (application: string, state: string, reason: string | null = null) => client.query(`INSERT INTO incubation_event
      (institution_id,application_id,state,actor_id,reason) VALUES ($1,$2,$3,$4,$5)`, [scope.institution, application, state, scope.account, reason]);

    if (change.operation === "submit") {
      const idea = await lockIdea(client, scope, change.idea);
      if (!idea || idea.owner_id !== scope.account || !(await seat(client, scope, change.idea))?.accepted) throw unavailable();
      if (idea.open_application) throw new WorkflowError("This idea already has an open incubation application.");
      if (!idea.share_incubation) throw new WorkflowError("Share the idea with the incubation cell before you apply.");
      const { rows: people } = await client.query<IdeaMember>(`SELECT m.account_id,u.name,m.account_id=$3 AS owner,m.accepted_at IS NOT NULL AS accepted,
          m.contribution FROM startup_idea_member m JOIN "user" u ON u.id=m.account_id
        WHERE m.institution_id=$1 AND m.idea_id=$2 AND m.ended_at IS NULL AND m.declined_at IS NULL`, [scope.institution, change.idea, idea.owner_id]);
      const missing = ideaChecks(idea, people);
      if (missing.length) throw new WorkflowError(`Complete the ownership declaration first: ${missing[0]}`);
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO incubation_application (institution_id,idea_id,submitted_by,pitch)
        VALUES ($1,$2,$3,$4) RETURNING id`, [scope.institution, change.idea, scope.account, change.pitch]);
      await event(row.id, "submitted");
      await audit(client, scope, row.id, "incubation.submitted", 1);
      return row.id;
    }

    if (change.operation === "evidence" || change.operation === "assess") {
      const { rows: [row] } = await client.query<{ application_id: string; idea_id: string; state: string; revision: number; app_state: string;
        founder: boolean; shared: boolean }>(`SELECT s.application_id,a.idea_id,s.state,s.revision,a.state AS app_state,i.share_incubation AS shared,
          EXISTS (SELECT 1 FROM startup_idea_member m WHERE (m.institution_id,m.idea_id)=(a.institution_id,a.idea_id) AND m.account_id=$3
            AND m.accepted_at IS NOT NULL AND m.ended_at IS NULL) AS founder
        FROM incubation_milestone s JOIN incubation_application a ON (a.institution_id,a.id)=(s.institution_id,s.application_id)
        JOIN startup_idea i ON (i.institution_id,i.id)=(a.institution_id,a.idea_id)
        WHERE s.institution_id=$1 AND s.id=$2 FOR UPDATE OF s`, [scope.institution, change.milestone, scope.account]);
      if (!row || row.app_state !== "accepted" || (change.operation === "evidence" ? !row.founder : !row.shared || row.founder)) throw unavailable();
      if (row.revision !== change.revision) throw stale();
      if (change.operation === "evidence") {
        if (row.state === "met") throw new WorkflowError("This milestone is already met.");
        await client.query(`UPDATE incubation_milestone SET state='submitted',evidence=$3,evidence_by=$4,evidence_at=clock_timestamp(),revision=revision+1
          WHERE institution_id=$1 AND id=$2`, [scope.institution, change.milestone, change.evidence, scope.account]);
      } else {
        if (row.state !== "submitted") throw new WorkflowError("Only milestones with evidence can be reviewed.");
        await client.query(`UPDATE incubation_milestone SET state=$3,review_note=$4,reviewed_by=$5,reviewed_at=clock_timestamp(),revision=revision+1
          WHERE institution_id=$1 AND id=$2`, [scope.institution, change.milestone, change.outcome, change.note, scope.account]);
      }
      await audit(client, scope, change.milestone, change.operation === "evidence" ? "incubation.milestone_evidence" : `incubation.milestone_${change.outcome}`,
        row.revision + 1);
      return change.milestone;
    }

    const { rows: [app] } = await client.query<{ state: string; revision: number; owner: boolean; founder: boolean; shared: boolean }>(`SELECT a.state,a.revision,
        i.owner_id=$3 AS owner,i.share_incubation AS shared,
        EXISTS (SELECT 1 FROM startup_idea_member m WHERE (m.institution_id,m.idea_id)=(a.institution_id,a.idea_id) AND m.account_id=$3
          AND m.ended_at IS NULL AND m.declined_at IS NULL) AS founder
      FROM incubation_application a JOIN startup_idea i ON (i.institution_id,i.id)=(a.institution_id,a.idea_id)
      WHERE a.institution_id=$1 AND a.id=$2 FOR UPDATE OF a`, [scope.institution, change.application, scope.account]);
    // A reviewer who is also a founder of the idea has a conflict of interest and cannot act on it.
    if (!app || (asCell ? !app.shared || app.founder : !app.owner)) throw unavailable();
    const key = [scope.institution, change.application];
    if (change.operation === "withdraw") {
      if (!openStates.includes(app.state)) throw new WorkflowError("This application is already closed.");
      await client.query("UPDATE incubation_application SET state='withdrawn',revision=revision+1 WHERE institution_id=$1 AND id=$2", key);
      await event(change.application, "withdrawn");
    } else if (change.operation === "review") {
      if (app.revision !== change.revision) throw stale();
      if (app.state !== "submitted") throw new WorkflowError("Only a newly submitted application can be taken up for review.");
      await client.query("UPDATE incubation_application SET state='under_review',revision=revision+1 WHERE institution_id=$1 AND id=$2", key);
      await event(change.application, "under_review");
    } else if (change.operation === "decide") {
      if (app.revision !== change.revision) throw stale();
      if (!["submitted", "under_review"].includes(app.state)) throw new WorkflowError("This application already has a decision.");
      await client.query(`UPDATE incubation_application SET state=$3,decision_reason=$4,decided_by=$5,decided_at=clock_timestamp(),revision=revision+1
        WHERE institution_id=$1 AND id=$2`, [...key, change.decision, change.reason, scope.account]);
      await event(change.application, change.decision, change.reason);
    } else {
      if (app.state !== "accepted") throw new WorkflowError("Milestones can be added only to an accepted venture.");
      const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO incubation_milestone (institution_id,application_id,title,due_on,created_by)
        VALUES ($1,$2,$3,$4,$5) RETURNING id`, [...key, change.title, change.due, scope.account]);
      await audit(client, scope, row.id, "incubation.milestone_added", 1);
      return row.id;
    }
    await audit(client, scope, change.application, `incubation.${change.operation === "decide" ? change.decision : change.operation}`, app.revision + 1);
    return change.application;
  });
}
