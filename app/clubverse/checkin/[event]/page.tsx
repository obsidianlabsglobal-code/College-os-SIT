import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome } from "../../../chrome";
import { PageHeader } from "../../../page-header";
import { ActionForm } from "../../../forms";
import { account, scope, workspaceQuery } from "../../../../lib/scope";
import { checkinView } from "../../../../lib/club-checkin";
import { localeDateFormat } from "../../../../lib/locale-format";
import { checkinAction } from "../actions";

export const metadata = { title: "Event check-in" };

// Opened from the QR code an officer shows at the event. One tap records the student's own arrival; an officer verifies it.
export default async function EventCheckin({ params, searchParams }: {
  params: Promise<{ event: string }>; searchParams: Promise<Record<string, string | undefined>>;
}) {
  const [{ event }, selection, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(selection.institution, selection.role);
  const code = typeof selection.code === "string" ? selection.code.slice(0, 64) : "";
  const view = await checkinView(current, event, code);
  if (!view) notFound();
  const query = workspaceQuery(current);
  const date = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: view.timezone });
  const time = localeDateFormat({ timeStyle: "short", timeZone: view.timezone });
  return <Chrome user={user} current={current} section="/clubverse">
    <PageHeader title="Event check-in" context={`${view.title} · ${view.club}`} parent={{ href: `/clubverse/${view.club_id}?${query}#event-${view.event_id}`, label: view.club }} />
    <section className="panel stack" aria-labelledby="checkin-title">
      <h2 id="checkin-title">{view.title}</h2>
      <p>{view.location} · {date.format(view.starts_at)} – {date.format(view.ends_at)}</p>
      {!view.code_ok ? <p className="error" role="alert">This check-in code does not match the event. Scan the code on the organiser&apos;s screen again.</p>
        : view.verified ? <p role="status">Participation verified. Nothing more to do.</p>
        : view.checked_in_at ? <p role="status">Checked in at {time.format(view.checked_in_at)}. An officer will verify your attendance.</p>
        : !view.registered ? <p className="empty-state">Only students registered for this event can check in.</p>
        : !view.window_open ? <p className="empty-state">{view.ends_at <= new Date() || !["registration_open", "registration_closed", "in_progress"].includes(view.state)
          ? "Check-in for this event is closed." : `Check-in opens at ${date.format(view.opens_at)}.`}</p>
        : <ActionForm action={checkinAction} context={current} label="Check in to this event">
          <input type="hidden" name="event" value={view.event_id} /><input type="hidden" name="code" value={code} />
          <p className="meta">This records that you arrived. A club officer still verifies your attendance before it counts.</p>
        </ActionForm>}
      <Link href={`/clubverse/${view.club_id}?${query}#event-${view.event_id}`}>Back to the club page</Link>
    </section>
  </Chrome>;
}
