import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { audit, WorkflowError } from "./assignments";
import { clubAccess, eligible, lockClubActor } from "./clubverse";
import { db, transaction } from "./db";
import type { Scope } from "./scope";

// Design Bible p22 "QR sheet": a current club officer shows a code on the event page; a registered student who opens it
// records only that they arrived (club_registration.checked_in_at). Participation stays unverified until an officer
// verifies it with evidence through the existing verify step, so a check-in never counts as verified attendance.
// The code is an HMAC of the college and event under the server's secret: it cannot be guessed from the event address,
// it only works for students already registered for that event, inside the event's check-in window, and a second scan
// changes nothing (no replay).

const CHECKIN_BEFORE_MINUTES = 60;
const unavailable = () => new WorkflowError("This check-in is unavailable.");

function key() {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32) return null;
  return createHmac("sha256", secret).update("nexus-club-checkin-key-v1").digest();
}

/** The event's check-in code, or null when the server has no signing secret. */
export function checkinCode(institution: string, event: string) {
  const k = key();
  return k ? createHmac("sha256", k).update(`${institution}.${event}`).digest("base64url").slice(0, 24) : null;
}

function codeMatches(institution: string, event: string, code: string) {
  const expected = checkinCode(institution, event);
  if (!expected || code.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(code), Buffer.from(expected));
}

/** The address a phone camera opens. Absolute (the college's sign-in address) so it works from any scanner. */
export function checkinPath(institution: string, event: string) {
  const code = checkinCode(institution, event);
  if (!code) return null;
  return `/clubverse/checkin/${event}?${new URLSearchParams({ institution, role: "student", code })}`;
}
export function checkinLink(institution: string, event: string) {
  const path = checkinPath(institution, event);
  if (!path) return null;
  try { return new URL(path, process.env.BETTER_AUTH_URL).toString(); } catch { return null; }
}

/** States in which the officer may show the code and a registered student may check in. */
export const checkinStates = ["registration_open", "registration_closed", "in_progress"] as const;

export type CheckinView = {
  event_id: string; club_id: string; club: string; title: string; location: string; starts_at: Date; ends_at: Date; timezone: string;
  state: string; registered: boolean; checked_in_at: Date | null; verified: boolean; window_open: boolean; opens_at: Date; code_ok: boolean;
};

/** What a student sees after opening the code: the event (same visibility as the club page) and their own registration only. */
export async function checkinView(scope: Scope, event: string, code: string): Promise<CheckinView | null> {
  if (scope.role !== "student" || !z.uuid().safeParse(event).success) return null;
  const { rows: [row] } = await db.query<Omit<CheckinView, "code_ok">>(`
    SELECT e.id AS event_id,e.club_id,p.name AS club,e.title,e.location,e.starts_at,e.ends_at,i.timezone,e.state,
      (r.account_id IS NOT NULL) AS registered,r.checked_in_at,(r.verified_at IS NOT NULL) AS verified,
      e.starts_at - make_interval(mins=>$5) AS opens_at,
      (e.state=ANY($6::text[]) AND clock_timestamp() BETWEEN e.starts_at - make_interval(mins=>$5) AND e.ends_at) AS window_open
    FROM club_event e JOIN club c ON (c.institution_id,c.id)=(e.institution_id,e.club_id)
    JOIN club_proposal p ON (p.institution_id,p.id)=(c.institution_id,c.id) JOIN institution i ON i.id=e.institution_id
    LEFT JOIN club_registration r ON (r.institution_id,r.event_id,r.account_id)=(e.institution_id,e.id,$2)
    WHERE e.institution_id=$1 AND e.id=$4 AND c.state='active' AND p.audience<>'faculty' AND e.published_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM membership m WHERE m.institution_id=$1 AND m.account_id=$2 AND m.role=$3 AND m.ended_at IS NULL)
      AND (e.audience='eligible' OR EXISTS (SELECT 1 FROM club_member cm WHERE (cm.institution_id,cm.club_id,cm.account_id)=(e.institution_id,e.club_id,$2) AND cm.state='active'))`,
  [scope.institution, scope.account, scope.role, event, CHECKIN_BEFORE_MINUTES, checkinStates]);
  return row ? { ...row, code_ok: codeMatches(scope.institution, event, code) } : null;
}

const checkinInput = z.object({ event: z.uuid(), code: z.string().trim().min(1).max(64) });

/** A registered student records their own arrival. Never verifies; a repeat scan is refused without changing anything. */
export function checkIn(scope: Scope, raw: unknown) {
  const input = checkinInput.parse(raw);
  return transaction(async client => {
    if (scope.role !== "student") throw unavailable();
    await lockClubActor(client, scope);
    // Same lock order as other club writes: the club first, then the event.
    const { rows: [target] } = await client.query<{ club_id: string }>("SELECT club_id FROM club_event WHERE institution_id=$1 AND id=$2",
      [scope.institution, input.event]);
    if (!target || !codeMatches(scope.institution, input.event, input.code)) throw unavailable();
    const access = await clubAccess(client, scope, target.club_id);
    const { rows: [event] } = await client.query<{ audience: string; open: boolean; published: boolean }>(`
      SELECT audience,published_at IS NOT NULL AS published,
        (state=ANY($4::text[]) AND clock_timestamp() BETWEEN starts_at - make_interval(mins=>$3) AND ends_at) AS open
      FROM club_event WHERE institution_id=$1 AND id=$2 AND club_id=$5 FOR SHARE`,
    [scope.institution, input.event, CHECKIN_BEFORE_MINUTES, checkinStates, target.club_id]);
    if (!event?.published || access.state !== "active" || !eligible(access.audience, scope.role) || (event.audience === "club" && !access.member)) throw unavailable();
    const { rows: [registration] } = await client.query<{ checked_in_at: Date | null }>(
      "SELECT checked_in_at FROM club_registration WHERE (institution_id,event_id,account_id)=($1,$2,$3) FOR UPDATE",
      [scope.institution, input.event, scope.account]);
    if (!registration) throw new WorkflowError("Only students registered for this event can check in.");
    if (registration.checked_in_at) throw new WorkflowError("You have already checked in.");
    if (!event.open) throw new WorkflowError("Check-in is open from an hour before the event starts until it ends.");
    await client.query("UPDATE club_registration SET checked_in_at=clock_timestamp() WHERE (institution_id,event_id,account_id)=($1,$2,$3)",
      [scope.institution, input.event, scope.account]);
    await audit(client, scope, input.event, "club.event_checked_in", undefined, scope.account);
    return input.event;
  });
}
