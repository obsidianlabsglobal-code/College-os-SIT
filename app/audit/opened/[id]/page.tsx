import Link from "next/link";
import { notFound } from "next/navigation";
import { Chrome, roleLabels } from "../../../chrome";
import { PageHeader } from "../../../page-header";
import { localeDateFormat } from "../../../../lib/locale-format";
import { officeWords, recordWatch, type Opened } from "../../../../lib/record-access";
import { account, scope, workspaceQuery } from "../../../../lib/scope";

export const metadata = { title: "Records opened" };

/** What an alert about many private records is about: who opened how many, and each one with its time. */
export default async function RecordsOpened({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const [{ id }, selection, user] = await Promise.all([params, searchParams, account()]);
  const current = await scope(selection.institution, selection.role), watch = await recordWatch(current, id);
  if (!watch) notFound();
  const query = workspaceQuery(current), when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" });
  const people = Map.groupBy(watch.opened, o => o.subject), kinds = [...Map.groupBy(watch.opened, o => o.what)].sort((a, b) => b[1].length - a[1].length);
  return <Chrome user={user} current={current} section="/audit">
    <PageHeader title="Records opened" parent={current.role === "admin" ? { href: `/audit?${query}&show=opened`, label: "Audit log" } : { href: `/?${query}`, label: "Today" }} />
    <section className="panel stack" aria-labelledby="watch-title">
      <h2 id="watch-title">{watch.reader} opened {watch.day_people} people&apos;s records</h2>
      <p>{watch.role === "guardian" ? "Parent or guardian" : roleLabels[watch.role]} · {watch.hour_people} of them within an hour · noticed {when.format(watch.noticed_at)}</p>
      <p className="meta">Their own mentees and students are not counted. This is more than usual for this role. It may be normal work, so ask them first.{current.role === "admin" && <> If it was not them, <Link href={`/admin?${query}&view=access#suspension-title`}>pause their access</Link>.</>}</p>
      <ul className="row" aria-label="What was opened">{kinds.map(([what, rows]) => <li key={what} className="tag">{officeWords[what as Opened]}: {rows.length}</li>)}</ul>
    </section>
    <section className="panel stack" aria-labelledby="people-title">
      <h2 id="people-title">Whose records</h2>
      <ul className="items">{[...people].map(([name, rows]) => <li key={name}><strong>{name}</strong><br />
        <span className="meta">{rows.map(r => `${officeWords[r.what]}, ${when.format(r.opened_at)}`).join(" · ")}</span></li>)}</ul>
      {current.role === "admin" && <p><Link href={`/audit?${query}&show=opened&name=${encodeURIComponent(watch.reader)}`}>Everything {watch.reader} opened</Link></p>}
    </section>
  </Chrome>;
}
