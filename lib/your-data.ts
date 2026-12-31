import type { PoolClient } from "pg";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { db, transaction } from "./db";
import { revokeGuardianGrant } from "./guardian";
import { experiments } from "./innovation/index";
import { setParticipation } from "./innovation/runtime";
import { changeMentorDiscovery } from "./mentor-discovery";
import { revokePassport } from "./passport";
import { removePushSubscriptions } from "./push";
import { setResearchInvitePreference } from "./research-teams";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

// "Your data" (Settings): what is kept and why, choices that can be taken back, and asking for deletion. The words are plain and
// true to the code; what the law requires a college to say needs the college's own review (docs/PRIVACY_RETENTION.md).
const unavailable = () => new WorkflowError("This action is unavailable.");

/** What is kept and why. `for` limits a line to the people it is about. */
export const keptRecords: { what: string; why: string; long: string; for?: Scope["role"][] }[] = [
  { what: "Your name, email, USN or staff role, semester and phone number", why: "So the college knows who you are and you can sign in.", long: "While you are at the college, and as long as the college keeps its records." },
  { what: "Classes, attendance, assignments, marks and results", why: "They are the college's record of your studies.", long: "Kept by the college. They are not deleted by a timer.", for: ["student"] },
  { what: "Classes you teach, attendance you marked and marks you gave", why: "So decisions about students can be traced to who made them.", long: "Kept by the college.", for: ["faculty", "hod"] },
  { what: "Your teacher profile: qualifications, papers and other work", why: "So your department and the principal need not ask again. Only they and you read it.", long: "Until you change or remove it.", for: ["faculty", "hod"] },
  { what: "Your yearly appraisal, if your college uses it here", why: "So you, your department head and the principal read the same page. The office cannot open it.", long: "Kept by the college.", for: ["faculty"] },
  { what: "Requests, leave, cases, fees and library loans", why: "So the office can answer you and settle them.", long: "Kept by the college." },
  { what: "Study tools you use here: goals, plans, cards, notes and questions", why: "Only to show them to you again.", long: "Until you remove them.", for: ["student"] },
  { what: "Your bus and stop", why: "To show your bus and tell the transport office how many people ride it.", long: "While you use a bus. Bus positions are deleted after 7 days." },
  { what: "What you answer in course feedback", why: "So a teacher learns how a course goes. It is kept without your name, so nobody can show it to you, correct it or delete it for you.", long: "Yours to change until the round closes, while you are in the class. Then only totals and lines without names stay.", for: ["student"] },
  { what: "What you searched for", why: "To offer it to you again.", long: "90 days, or the college's own period." },
  { what: "Devices you are signed in on, and wrong password tries on your email", why: "To keep your account safe.", long: "Sign-ins end after 30 days without use. Wrong tries are kept 30 days." },
  { what: "Who opened your records, with the time", why: "So you can see it, and misuse can be found. You see it below.", long: "1 year.", for: ["student"] },
  { what: "Which records you opened or changed, with the time", why: "So a mistake or misuse can be traced. It holds no text you wrote.", long: "Kept by the college." },
];

// ---- Choices that can be taken back --------------------------------------------------------------------------------------
export type Choice = { key: string; title: string; detail: string };

/** Every optional permission that is on for the person at this college: given by them, or on from the start. One button each takes it back. */
export async function openChoices(scope: Scope): Promise<Choice[]> {
  const student = scope.role === "student";
  const { rows: [row] } = await db.query<{ alerts: boolean; discoverable: boolean; visibility: string | null; invites: boolean; mentor: boolean; sport: string[];
    pilots: string[]; parents: { id: string; purpose: string; until: string }[]; passports: { id: string; purpose: string; until: string }[]; buses: { id: string; day: string }[] }>(`SELECT
      EXISTS (SELECT 1 FROM push_subscription WHERE institution_id=$1 AND account_id=$2) AS alerts,
      -- On until the student switches it off, exactly as study groups read it (lib/student-life.ts).
      coalesce((SELECT discoverable FROM account_preference WHERE institution_id=$1 AND account_id=$2),true) AS discoverable,
      (SELECT visibility FROM student_profile WHERE institution_id=$1 AND student_id=$2) AS visibility,
      EXISTS (SELECT 1 FROM research_team_opt_in WHERE institution_id=$1 AND student_id=$2) AS invites,
      EXISTS (SELECT 1 FROM mentor_listing WHERE institution_id=$1 AND faculty_id=$2 AND state<>'withdrawn') AS mentor,
      ARRAY(SELECT sport FROM sport_player_profile WHERE institution_id=$1 AND student_id=$2 AND visible ORDER BY sport) AS sport,
      ARRAY(SELECT experiment FROM innovation_participation WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND withdrawn_at IS NULL ORDER BY experiment) AS pilots,
      coalesce((SELECT json_agg(json_build_object('id',g.id,'purpose',g.purpose,'until',to_char(g.expires_at,'DD Mon YYYY')) ORDER BY g.expires_at) FROM guardian_grant g
        JOIN guardian_link l ON (l.institution_id,l.id)=(g.institution_id,g.link_id) WHERE g.institution_id=$1 AND l.student_id=$2 AND g.revoked_at IS NULL AND g.expires_at>clock_timestamp() AND l.ended_at IS NULL),'[]') AS parents,
      coalesce((SELECT json_agg(json_build_object('id',p.id,'purpose',p.purpose,'until',to_char(p.expires_at,'DD Mon YYYY')) ORDER BY p.expires_at) FROM skill_passport p
        WHERE p.institution_id=$1 AND p.student_id=$2 AND p.revoked_at IS NULL AND p.expires_at>clock_timestamp()),'[]') AS passports,
      coalesce((SELECT json_agg(json_build_object('id',c.trip_id,'day',to_char(c.granted_at,'DD Mon YYYY')) ORDER BY c.granted_at DESC) FROM transport_backup_consent c
        WHERE c.institution_id=$1 AND c.student_id=$2 AND c.revoked_at IS NULL),'[]') AS buses`, [scope.institution, scope.account, scope.role]);
  const choices: Choice[] = [];
  if (row.alerts) choices.push({ key: "alerts", title: "Phone alerts", detail: "Your phone gets alerts from College OS. Taking this back turns them off on every phone." });
  if (student && row.discoverable) choices.push({ key: "discoverable", title: "Classmates can find you", detail: "Classmates see your name in study groups." });
  if (student && row.visibility && row.visibility !== "private") choices.push({ key: "profile", title: "Your profile is shared", detail: row.visibility === "teachers" ? "Your teachers can read your profile." : "Your classmates and teachers can read your profile." });
  if (student && row.invites) choices.push({ key: "invites", title: "Research team invitations", detail: "Teachers can invite you to a research team." });
  if (scope.role === "faculty" && row.mentor) choices.push({ key: "mentor", title: "Listed as a mentor", detail: "Students can find you and ask you to guide them." });
  if (student && row.sport.length) choices.push({ key: "sport", title: "Your sports profile is shown", detail: `Others can see it: ${row.sport.join(", ")}.` });
  for (const pilot of row.pilots) choices.push({ key: `pilot:${pilot}`, title: `Trial: ${experiments.find(item => item.id === pilot)?.label ?? "a new idea"}`, detail: "Your records are counted in this trial, without your name." });
  for (const x of row.parents) choices.push({ key: `parent:${x.id}`, title: "A parent or guardian can see your records", detail: `${x.purpose}. Ends ${x.until}.` });
  for (const x of row.passports) choices.push({ key: `passport:${x.id}`, title: "A shared skill passport link", detail: `${x.purpose}. Ends ${x.until}.` });
  for (const x of row.buses) choices.push({ key: `bus:${x.id}`, title: "Your phone helps place the bus", detail: `Allowed on ${x.day}, for one trip.` });
  return choices;
}

/** Takes one permission back. Each goes through the same service that gave it, so its own rules and records apply. */
export async function takeBack(scope: Scope, raw: unknown) {
  const [kind, id = ""] = z.string().max(120).parse(raw).split(/:(.*)/s);
  const own = async (text: string, action: string) => transaction(async client => {
    const { rowCount } = await client.query(text, [scope.institution, scope.account]);
    if (!rowCount) throw new WorkflowError("You already took this back.");
    await audit(client, scope, scope.institution, action, undefined, scope.account);
  });
  if (kind === "alerts") return removePushSubscriptions(scope);
  if (kind === "discoverable" && scope.role === "student") return own(`INSERT INTO account_preference (institution_id,account_id,discoverable) VALUES ($1,$2,false)
    ON CONFLICT (institution_id,account_id) DO UPDATE SET discoverable=false,updated_at=clock_timestamp() WHERE account_preference.discoverable`, "privacy.discovery_off");
  if (kind === "profile") return own("UPDATE student_profile SET visibility='private',updated_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2 AND visibility<>'private'", "privacy.profile_private");
  if (kind === "sport") return own("UPDATE sport_player_profile SET visible=false,updated_at=clock_timestamp() WHERE institution_id=$1 AND student_id=$2 AND visible", "privacy.sport_hidden");
  if (kind === "invites") return setResearchInvitePreference(scope, false);
  if (kind === "mentor") return changeMentorDiscovery(scope, { operation: "withdraw" });
  if (kind === "pilot") return setParticipation(scope, experiments.find(item => item.id === id)?.key ?? "", false);
  if (kind === "parent") return revokeGuardianGrant(scope, id);
  if (kind === "passport") return revokePassport(scope, { passport: id });
  // Taken back whether or not the trip is still running, and what the phone sent for it goes at the same moment (as in lib/transport/rider-backup.ts).
  if (kind === "bus") return transaction(async client => {
    const key = [scope.institution, z.uuid().parse(id), scope.account];
    const { rowCount } = await client.query("UPDATE transport_backup_consent SET revoked_at=clock_timestamp() WHERE institution_id=$1 AND trip_id=$2 AND student_id=$3 AND revoked_at IS NULL", key);
    if (!rowCount) throw new WorkflowError("You already took this back.");
    await client.query("DELETE FROM transport_backup_fix WHERE institution_id=$1 AND trip_id=$2 AND student_id=$3", key);
    await audit(client, scope, id, "transport.backup_opted_out", undefined, scope.account);
  });
  throw unavailable();
}

// ---- Who to contact ------------------------------------------------------------------------------------------------------
export type PrivacyContact = { name: string; reach: string } | null;
export async function privacyContact(scope: Pick<Scope, "institution">): Promise<PrivacyContact> {
  const { rows: [row] } = await db.query<{ name: string | null; reach: string | null }>("SELECT privacy_contact AS name,privacy_reach AS reach FROM institution_profile WHERE institution_id=$1", [scope.institution]);
  return row?.name && row.reach ? { name: row.name, reach: row.reach } : null;
}

async function office(client: import("pg").PoolClient, scope: Scope) {
  if (scope.role !== "admin") throw unavailable();
  const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role='admin' AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account]);
  if (!rowCount) throw unavailable();
}

const contactInput = z.object({ name: z.string().trim().min(2, "Enter the person's name or office.").max(120), reach: z.string().trim().min(3, "Enter an email, phone number or room.").max(200) });
export async function setPrivacyContact(scope: Scope, raw: unknown) {
  if (scope.role !== "admin") throw unavailable();
  const x = contactInput.parse(raw);
  return transaction(async client => {
    await office(client, scope);
    await client.query(`INSERT INTO institution_profile (institution_id,privacy_contact,privacy_reach,updated_by) VALUES ($1,$2,$3,$4)
      ON CONFLICT (institution_id) DO UPDATE SET privacy_contact=EXCLUDED.privacy_contact,privacy_reach=EXCLUDED.privacy_reach,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp()`,
    [scope.institution, x.name, x.reach, scope.account]);
    await audit(client, scope, scope.institution, "privacy.contact_set");
  });
}

// ---- Asking for deletion -------------------------------------------------------------------------------------------------
export const deletionStates = { open: "Waiting for the college", withdrawn: "You took it back", agreed: "Agreed", partly: "Agreed in part", declined: "Declined" } as const;
export type DeletionRequest = { id: string; what: "everything" | "part"; details: string | null; state: keyof typeof deletionStates; asked_at: Date; answer: string | null; closed_at: Date | null; /** The person may still take it back: nobody has carried it out. */ open: boolean };

export async function myDeletionRequests(scope: Scope): Promise<DeletionRequest[]> {
  return (await db.query<DeletionRequest>(`SELECT r.id,r.what,r.details,r.state,r.asked_at,r.answer,r.closed_at,(r.state='open' OR r.state='agreed' AND r.what='everything'
      AND NOT EXISTS (SELECT 1 FROM erasure e WHERE e.institution_id=r.institution_id AND e.request_id=r.id AND e.done_at IS NOT NULL)) AS open
    FROM deletion_request r WHERE r.institution_id=$1 AND r.account_id=$2 ORDER BY r.asked_at DESC LIMIT 20`,
    [scope.institution, scope.account])).rows;
}

const askInput = z.object({ what: z.enum(["everything", "part"], "Choose what to delete."), details: z.string().trim().max(1000).optional() })
  .refine(x => x.what === "everything" || !!x.details, "Say which records you mean.");
/** A request the college decides. It deletes nothing itself, because some records must be kept by law or for others. */
export async function askDeletion(scope: Scope, raw: unknown) {
  const x = askInput.parse(raw);
  return transaction(async client => {
    const { rowCount } = await client.query("SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL FOR SHARE", [scope.institution, scope.account, scope.role]);
    if (!rowCount) throw unavailable();
    const { rows: [row] } = await client.query<{ id: string }>(`INSERT INTO deletion_request (institution_id,account_id,what,details) VALUES ($1,$2,$3,$4)
      ON CONFLICT (institution_id,account_id) WHERE state='open' DO NOTHING RETURNING id`, [scope.institution, scope.account, x.what, x.details || null]);
    if (!row) throw new WorkflowError("You already have a request waiting. Take it back first if you want to change it.");
    await audit(client, scope, row.id, "privacy.deletion_asked", undefined, scope.account);
    return row.id;
  });
}

/** Every step on one deletion request waits for the one before it: the person taking it back, the office's answer, the first and the second press. Taken
 * before any row, so no two of them can hold what the other needs, and whoever is second reads how it stands then. */
export const lockDeletion = (client: PoolClient, request: string) => client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`deletion:${request}`]);

export async function withdrawDeletion(scope: Scope, raw: unknown) {
  const id = z.uuid().parse(raw);
  return transaction(async client => {
    await lockDeletion(client, id);
    // Also after the college agreed, until a second person has carried it out (db/999_…_200).
    const { rows: [{ taken }] } = await client.query<{ taken: boolean }>("SELECT public.take_back_erasure($1,$2,$3) AS taken", [scope.institution, id, scope.account]);
    if (!taken) throw new WorkflowError("This request is already closed, so it cannot be taken back.");
    await audit(client, scope, id, "privacy.deletion_withdrawn", undefined, scope.account);
  });
}

export type OfficeDeletionRequest = Omit<DeletionRequest, "open"> & { name: string; email: string; roles: string };
export async function deletionRequests(scope: Scope): Promise<OfficeDeletionRequest[] | null> {
  if (scope.role !== "admin") return null;
  return (await db.query<OfficeDeletionRequest>(`SELECT r.id,r.what,r.details,r.state,r.asked_at,r.answer,r.closed_at,${studentName("$1", "u.id", "u.name")} AS name,u.email,
      coalesce((SELECT string_agg(DISTINCT m.role,', ') FROM membership m WHERE m.institution_id=$1 AND m.account_id=u.id AND m.ended_at IS NULL),'') AS roles
    FROM deletion_request r JOIN "user" u ON u.id=r.account_id
    WHERE r.institution_id=$1 AND EXISTS (SELECT 1 FROM membership a WHERE a.institution_id=$1 AND a.account_id=$2 AND a.role='admin' AND a.ended_at IS NULL)
    ORDER BY (r.state='open') DESC,CASE WHEN r.state='open' THEN r.asked_at END,r.closed_at DESC LIMIT 100`, [scope.institution, scope.account])).rows;
}

const answerInput = z.object({ request: z.uuid(), decision: z.enum(["agreed", "partly", "declined"], "Choose an answer."), answer: z.string().trim().min(1, "Write the answer the person will read.").max(1000) });
/** The office answers. It records the decision and deletes nothing; an agreed request is carried out by two people (lib/erasure.ts). */
export async function answerDeletion(scope: Scope, raw: unknown) {
  if (scope.role !== "admin") throw unavailable();
  const x = answerInput.parse(raw);
  return transaction(async client => {
    await lockDeletion(client, x.request);
    await office(client, scope);
    const { rows: [row] } = await client.query<{ account_id: string }>(`UPDATE deletion_request SET state=$3,answer=$4,answered_by=$5,closed_at=clock_timestamp()
      WHERE institution_id=$1 AND id=$2 AND state='open' AND account_id<>$5 RETURNING account_id`, [scope.institution, x.request, x.decision, x.answer, scope.account]);
    if (!row) throw new WorkflowError("This request is closed, or it is your own. Another office member answers yours.");
    await audit(client, scope, x.request, `privacy.deletion_${x.decision}`, undefined, row.account_id);
  });
}
