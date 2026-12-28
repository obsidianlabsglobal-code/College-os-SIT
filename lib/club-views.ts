import type { ClubActivity } from "./club-activity";
import { db } from "./db";
import { eligible } from "./clubverse";
import type { Scope } from "./scope";
import { studentName } from "./student-name";

export type Proposal = {
  id: string; founder_id: string; category_id: string; template_id: string | null; category: string; template: string | null; affiliation: string | null;
  name: string; purpose: string; rules: string; joining: string; audience: string; state: string; revision: number; review_note: string | null;
};
const projection = "p.*, cat.label AS category, (SELECT t.label FROM club_template t WHERE t.id=p.template_id) AS template";
const activeScope = `EXISTS (SELECT 1 FROM membership WHERE institution_id=$1 AND account_id=$2 AND role=$3 AND ended_at IS NULL)`;
const activeAudience = `(($3='student' AND p.audience<>'faculty') OR ($3='faculty' AND p.audience<>'students'))`;
// CL-025: current officer readers must use the same time window, including handoff into other modules.
const currentOfficerGrant = `g.kind IN ('lead','officer') AND g.ended_at IS NULL
  AND g.valid_from<=clock_timestamp() AND (g.valid_until IS NULL OR g.valid_until>clock_timestamp())`;

export async function catalogOptions() {
  const [categories,templates] = await Promise.all([
    db.query<{ id: string; label: string }>("SELECT * FROM club_category ORDER BY label"),
    db.query<{ id: string; label: string; category_id: string }>("SELECT * FROM club_template ORDER BY label"),
  ]);
  return { categories: categories.rows, templates: templates.rows };
}

export async function clubs(scope: Scope, search: string, category: string) {
  const inputs = [scope.institution,scope.account,scope.role];
  const [recognized, proposals] = await Promise.all([
    db.query<Proposal & { club_state: string }>(
      `SELECT ${projection},c.state AS club_state FROM club c JOIN club_proposal p USING (institution_id,id)
       JOIN club_category cat ON cat.id=p.category_id WHERE c.institution_id=$1 AND ${activeScope}
       AND ($3='admin' OR (c.state='active' AND ${activeAudience}))
       AND ($4='' OR strpos(lower(p.name || ' ' || p.purpose),lower($4))>0) AND ($5='' OR cat.id=$5)
       ORDER BY p.name,p.id LIMIT 50`,[...inputs,search,category],
    ),
    db.query<Proposal>(
      `SELECT ${projection} FROM club_proposal p JOIN club_category cat ON cat.id=p.category_id
       WHERE p.institution_id=$1 AND ${activeScope} AND p.state<>'approved'
       AND ((p.founder_id=$2 AND ${activeAudience}) OR ($3='admin' AND p.state IN ('submitted','under_review','rejected')))
       ORDER BY p.created_at DESC,p.id LIMIT 50`,inputs,
    ),
  ]);
  return { recognized: recognized.rows, proposals: proposals.rows };
}

export type ClubEvent = { id: string; title: string; author_id: string; location: string; requirements: string; audience: string;
  starts_at: Date; ends_at: Date; published_at: Date | null; state: string; capacity: number; revision: number; activity_kind: ClubActivity; registered: boolean; verified: boolean; total: number; attended: number;
  /** Registered people who checked in with the event's QR code (officers and the office; null otherwise). */ checked_in: number | null };
type Person = { account_id: string; name: string; state: string };
type Registration = { event_id: string; account_id: string; name: string; verified_at: Date | null; evidence: string | null; checked_in_at: Date | null };

export async function clubView(scope: Scope, id: string, selection?: { event: string; page: number }) {
  const key = [scope.institution,scope.account,scope.role,id];
  const { rows: [club] } = await db.query<Proposal & { club_state: string; member_state: string | null; kinds: string[]; timezone: string; lead_id: string | null }>(
    `SELECT ${projection},c.state AS club_state,i.timezone,m.state AS member_state,
       (SELECT leader.account_id FROM club_grant leader WHERE (leader.institution_id,leader.club_id)=(c.institution_id,c.id)
         AND leader.kind='lead' AND leader.ended_at IS NULL) AS lead_id,ARRAY(
       SELECT g.kind FROM club_grant g WHERE (g.institution_id,g.club_id,g.account_id)=(c.institution_id,c.id,$2) AND g.ended_at IS NULL AND g.valid_from<=clock_timestamp() AND (g.valid_until IS NULL OR g.valid_until>clock_timestamp())
     ) AS kinds FROM club c JOIN club_proposal p USING (institution_id,id)
     JOIN institution i ON i.id=c.institution_id JOIN club_category cat ON cat.id=p.category_id
     LEFT JOIN club_member m ON (m.institution_id,m.club_id,m.account_id)=(c.institution_id,c.id,$2)
     WHERE c.institution_id=$1 AND c.id=$4 AND ${activeScope} AND ($3='admin' OR (c.state='active' AND ${activeAudience}))`,key,
  );
  if (!club) return null;
  const member = club.club_state === "active" && eligible(club.audience,scope.role) && club.member_state === "active";
  const lead = member && club.kinds.includes("lead");
  const officer = lead || (member && club.kinds.includes("officer"));
  const admin = scope.role === "admin";
  const clubKey = [scope.institution,id];
  const [events,people,grants,candidates,handovers,advisors] = await Promise.all([
    db.query<ClubEvent>(`
      SELECT e.*, (mine.account_id IS NOT NULL) AS registered,(mine.verified_at IS NOT NULL) AS verified,
        result.total,result.attended,CASE WHEN $4 OR $5 THEN result.checked_in END AS checked_in FROM club_event e
      LEFT JOIN club_registration mine ON (mine.institution_id,mine.event_id,mine.account_id)=(e.institution_id,e.id,$3)
      LEFT JOIN LATERAL (
        SELECT count(*)::int AS total,count(verified_at)::int AS attended,count(checked_in_at)::int AS checked_in FROM club_registration r
        WHERE (r.institution_id,r.event_id)=(e.institution_id,e.id)
      ) result ON $4 OR e.state='completed'
      WHERE (e.institution_id,e.club_id)=($1,$2)
        AND ($4 OR ($5 AND e.state IN ('pending_approval','approved')) OR
          (e.published_at IS NOT NULL AND e.state IN ('published','registration_open','registration_closed','in_progress','completed','cancelled')
           AND (e.audience='eligible' OR $6)))
      ORDER BY e.starts_at,e.id LIMIT 50`,[...clubKey,scope.account,officer,admin,member]),
    officer ? db.query<Person>(
      `SELECT m.account_id,m.state,${studentName("$1", "u.id", "u.name")} AS name FROM club_member m JOIN "user" u ON u.id=m.account_id
       WHERE (m.institution_id,m.club_id)=($1,$2) ORDER BY name,m.account_id LIMIT 200`,clubKey,
    ) : null,
    lead ? db.query<{ id: string; kind: string; name: string; valid_from: Date; valid_until: Date|null }>(
      `SELECT g.id,g.kind,${studentName("$1", "u.id", "u.name")} AS name,g.valid_from,g.valid_until FROM club_grant g JOIN "user" u ON u.id=g.account_id
       WHERE (g.institution_id,g.club_id)=($1,$2) AND g.kind<>'lead' AND g.ended_at IS NULL ORDER BY name LIMIT 200`,clubKey,
    ) : null,
    officer && club.joining === "invitation" ? db.query<Person>(
      `SELECT DISTINCT u.id AS account_id,${studentName("$1", "u.id", "u.name")} AS name,'eligible' AS state FROM membership m JOIN "user" u ON u.id=m.account_id
       WHERE m.institution_id=$1 AND m.ended_at IS NULL AND
         ((m.role='student' AND $3<>'faculty') OR (m.role='faculty' AND $3<>'students'))
       AND NOT EXISTS (SELECT 1 FROM club_member cm WHERE (cm.institution_id,cm.club_id,cm.account_id)=($1,$2,u.id)
         AND cm.state IN ('requested','active','invited')) ORDER BY name LIMIT 100`,[...clubKey,club.audience],
    ) : null,
    admin || lead ? db.query<{ id: string; notes: string; name: string; approved_at: Date | null; cancelled_at: Date | null }>(
      `SELECT h.id,h.notes,${studentName("$1", "u.id", "u.name")} AS name,h.approved_at,h.cancelled_at FROM club_handover h JOIN "user" u ON u.id=h.incoming_id
       WHERE (h.institution_id,h.club_id)=($1,$2) ORDER BY COALESCE(h.approved_at,h.cancelled_at) DESC NULLS FIRST LIMIT 20`,clubKey,
    ) : null,
    (admin || member) ? db.query<{ name: string }>(
      `SELECT u.name FROM club_grant g JOIN "user" u ON u.id=g.account_id
       JOIN club_member cm ON (cm.institution_id,cm.club_id,cm.account_id)=(g.institution_id,g.club_id,g.account_id) AND cm.state='active'
       WHERE (g.institution_id,g.club_id)=($1,$2) AND g.kind='advisor' AND g.ended_at IS NULL
       AND EXISTS (SELECT 1 FROM membership m WHERE (m.institution_id,m.account_id)=(g.institution_id,g.account_id)
         AND m.role='faculty' AND m.ended_at IS NULL)
       ORDER BY u.name,g.id LIMIT 100`,clubKey,
    ) : null,
  ]);
  const participantEvent = officer
    ? (selection ? events.rows.find(event => event.id === selection.event) : events.rows.find(event => event.total > 0))?.id
    : undefined;
  const participantPage = selection?.page ?? 0;
  const registrations = participantEvent ? (await db.query<Registration>(
    `SELECT r.event_id,r.account_id,${studentName("$1", "u.id", "u.name")} AS name,r.verified_at,r.evidence,r.checked_in_at FROM club_registration r JOIN "user" u ON u.id=r.account_id
     WHERE (r.institution_id,r.event_id)=($1,$2) ORDER BY name,u.id LIMIT 51 OFFSET $3`,
    [scope.institution,participantEvent,participantPage*50],
  )).rows : [];
  return { club, member, lead, officer, events:events.rows, people:people?.rows ?? [], grants:grants?.rows ?? [],
    candidates:candidates?.rows ?? [], advisors:advisors?.rows ?? [], registrations:registrations.slice(0,50), participantEvent, participantPage,
    moreParticipants:registrations.length>50, handovers:handovers?.rows ?? [] };
}

// Clubs where the caller can currently prepare event drafts. Mirrors clubAccess: active club, active membership in
// an eligible audience, a current lead or officer grant and an active institution membership. Read-only, capped.
export async function officerClubs(scope: Scope) {
  return (await db.query<{ id: string; name: string; timezone: string }>(
    `SELECT c.id,p.name,i.timezone FROM club c JOIN club_proposal p USING (institution_id,id) JOIN institution i ON i.id=c.institution_id
     JOIN club_member m ON (m.institution_id,m.club_id,m.account_id)=(c.institution_id,c.id,$2) AND m.state='active'
     WHERE c.institution_id=$1 AND c.state='active' AND ${activeScope} AND ${activeAudience}
     AND EXISTS (SELECT 1 FROM club_grant g WHERE (g.institution_id,g.club_id,g.account_id)=(c.institution_id,c.id,$2)
       AND ${currentOfficerGrant})
     ORDER BY p.name,c.id LIMIT 20`,[scope.institution,scope.account,scope.role],
  )).rows;
}

// SL-003 (partial) and search: published club events the caller may see, soonest first (same visibility as the club page).
export async function upcomingEvents(scope: Scope, limit = 20) {
  return (await db.query<{ id: string; club_id: string; title: string; location: string; club: string; starts: string; starts_at: Date }>(`SELECT e.id,e.club_id,e.title,e.location,cp.name AS club,e.starts_at,
        to_char(e.starts_at AT TIME ZONE 'Asia/Kolkata','DD Mon YYYY, FMHH12:MI AM') AS starts FROM club_event e JOIN club c ON (c.institution_id,c.id)=(e.institution_id,e.club_id)
        JOIN club_proposal cp ON (cp.institution_id,cp.id)=(c.institution_id,c.id)
      WHERE e.institution_id=$1 AND c.state='active' AND e.published_at IS NOT NULL
        AND e.state IN ('published','registration_open','registration_closed','in_progress') AND e.ends_at > clock_timestamp()
        AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
        AND ($3='admin' OR (($3='student' AND cp.audience<>'faculty') OR ($3='faculty' AND cp.audience<>'students')))
        AND (e.audience='eligible' OR $3='admin' OR EXISTS (SELECT 1 FROM club_member cm WHERE (cm.institution_id,cm.club_id)=(e.institution_id,e.club_id)
          AND cm.account_id=$2 AND cm.state='active'))
      ORDER BY e.starts_at LIMIT $4`, [scope.institution, scope.account, scope.role, limit])).rows;
}

// One club from officerClubs: the same rule (active club, active eligible membership, current lead or officer grant,
// active institution membership) for a chosen club, without the list cap. Null when the caller is not an officer there.
export async function officerClub(scope: Scope, club: string) {
  return (await db.query<{ id: string; name: string; timezone: string }>(
    `SELECT c.id,p.name,i.timezone FROM club c JOIN club_proposal p USING (institution_id,id) JOIN institution i ON i.id=c.institution_id
     JOIN club_member m ON (m.institution_id,m.club_id,m.account_id)=(c.institution_id,c.id,$2) AND m.state='active'
     WHERE c.institution_id=$1 AND c.id=$4 AND c.state='active' AND ${activeScope} AND ${activeAudience}
     AND EXISTS (SELECT 1 FROM club_grant g WHERE (g.institution_id,g.club_id,g.account_id)=(c.institution_id,c.id,$2)
       AND ${currentOfficerGrant})`,[scope.institution,scope.account,scope.role,club],
  )).rows[0] ?? null;
}

// AGST-014: the caller's own membership state in clubs they can see (same visibility as clubs()). Read-only, capped.
export async function ownClubMemberships(scope: Scope) {
  return (await db.query<{ club_id: string; state: string }>(
    `SELECT m.club_id,m.state FROM club_member m JOIN club c ON (c.institution_id,c.id)=(m.institution_id,m.club_id)
     JOIN club_proposal p ON (p.institution_id,p.id)=(c.institution_id,c.id)
     WHERE m.institution_id=$1 AND m.account_id=$2 AND ${activeScope} AND ($3='admin' OR (c.state='active' AND ${activeAudience}))
     ORDER BY m.club_id LIMIT 100`,[scope.institution,scope.account,scope.role],
  )).rows;
}

// ---- INV-011: club collaboration counts for clubs whose current officers opted in ----
export type ClubPair = { first: string; second: string; shared_members: number; same_department: boolean; shared_events: number };
export type ClubCollaboration = { clubs: number; events: number; events_shared: number; pairs: ClubPair[] };
/** A club counts when one of the given accounts (in the given role) is its current lead or officer: active club, active club
 * membership in an eligible audience, an unended grant and a current institution membership (as officerClubs). Per pair of
 * such clubs: active members in both (count only), whether both are linked to the same department, and published or later
 * events of either club that registered an active member of the other club who is not a member of the host club. For an
 * active admin or principal. Club names only; never member names. */
export async function clubCollaboration(scope: Scope, officers: { account: string; role: string }[]): Promise<ClubCollaboration | null> {
  if (scope.role !== "admin" && scope.role !== "principal") return null;
  const { rows: [allowed] } = await db.query<{ ok: boolean }>(`SELECT ${activeScope} AS ok`, [scope.institution, scope.account, scope.role]);
  if (!allowed.ok) return null;
  const query = `WITH opted AS (SELECT DISTINCT c.id,p.name FROM unnest($4::text[],$5::text[]) x(account,role)
        JOIN club_grant g ON g.institution_id=$1 AND g.account_id=x.account AND ${currentOfficerGrant}
        JOIN club c ON (c.institution_id,c.id)=(g.institution_id,g.club_id) AND c.state='active'
        JOIN club_proposal p ON (p.institution_id,p.id)=(c.institution_id,c.id)
        JOIN club_member cm ON (cm.institution_id,cm.club_id,cm.account_id)=(c.institution_id,c.id,x.account) AND cm.state='active'
        WHERE ((x.role='student' AND p.audience<>'faculty') OR (x.role='faculty' AND p.audience<>'students'))
          AND EXISTS (SELECT 1 FROM membership om WHERE om.institution_id=$1 AND om.account_id=x.account AND om.role=x.role AND om.ended_at IS NULL)
          AND ${activeScope}),
      current AS (SELECT cm.club_id,cm.account_id FROM club_member cm WHERE cm.institution_id=$1 AND cm.state='active' AND cm.club_id IN (SELECT id FROM opted)
        AND EXISTS (SELECT 1 FROM membership am WHERE am.institution_id=$1 AND am.account_id=cm.account_id AND am.ended_at IS NULL)),
      events AS (SELECT e.id,e.club_id,
          ARRAY(SELECT DISTINCT oc.club_id FROM club_registration r JOIN current oc ON oc.account_id=r.account_id AND oc.club_id<>e.club_id
            WHERE r.institution_id=e.institution_id AND r.event_id=e.id
              AND NOT EXISTS (SELECT 1 FROM current hc WHERE hc.club_id=e.club_id AND hc.account_id=r.account_id)) AS guests
        FROM club_event e WHERE e.institution_id=$1 AND e.club_id IN (SELECT id FROM opted)
          AND e.state IN ('published','registration_open','registration_closed','in_progress','completed'))
    SELECT (SELECT count(*) FROM opted)::int AS clubs,(SELECT count(*) FROM events)::int AS events,
      (SELECT count(*) FROM events WHERE cardinality(guests)>0)::int AS events_shared,
      coalesce((SELECT json_agg(json_build_object('first',a.name,'second',b.name,
        'shared_members',(SELECT count(*) FROM current x JOIN current y ON y.account_id=x.account_id AND y.club_id=b.id WHERE x.club_id=a.id),
        'same_department',EXISTS (SELECT 1 FROM club_department da JOIN club_department db ON (db.institution_id,db.department_id)=(da.institution_id,da.department_id)
          WHERE da.institution_id=$1 AND da.club_id=a.id AND db.club_id=b.id),
        'shared_events',(SELECT count(*) FROM events e WHERE (e.club_id=a.id AND b.id=ANY(e.guests)) OR (e.club_id=b.id AND a.id=ANY(e.guests))))
        ORDER BY a.name,b.name) FROM opted a JOIN opted b ON a.id<b.id),'[]') AS pairs`;
  const { rows: [row] } = await db.query<ClubCollaboration>(query, [scope.institution, scope.account, scope.role,
    officers.map(item => item.account), officers.map(item => item.role)]);
  return row;
}
