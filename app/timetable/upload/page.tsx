import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { account, scope, workspaceQuery, workspaces } from "../../../lib/scope";
import { formats, viewerLocale } from "../../../lib/locale-format";
import { accepted } from "../../../lib/timetable-file";
import { photoReaderOn } from "../../../lib/timetable-photo";
import { pendingTeachers, savers, uploadClasses, uploadContext, uploads, waitingDraft } from "../../../lib/timetable-upload";
import { Chrome } from "../../chrome";
import { PageHeader } from "../../page-header";
import { ActionForm } from "../../forms";
import { timetableUploadAction } from "./actions";
import { UploadFlow } from "./upload-flow";
import styles from "./upload.module.css";

// Saving can add many weekly classes in one go on a slow database connection.
export const maxDuration = 60;

export const metadata = { title: "Upload a timetable" };

export default async function TimetableUpload({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const [user, current] = await Promise.all([account(), scope(params.institution, params.role)]);
  if (!["faculty", "admin", "hod", "principal"].includes(current.role)) notFound();
  const workspace = (await workspaces(user.id)).find(option => option.id === current.institution && option.role === current.role);
  if (!workspace) notFound();
  const query = workspaceQuery(current);
  const saver = savers.includes(current.role);
  const opened = params.open ? await waitingDraft(current, params.open) : null;
  if (params.open && !opened) notFound();
  const [classes, recent, notJoined] = await Promise.all([uploadClasses(current), uploads(current), pendingTeachers(current)]);
  const chosen = opened?.section ?? z.uuid().safeParse(params.section).data;
  if (params.section && !chosen) notFound();
  const selected = classes.find(c => c.id === chosen) ?? (classes.length === 1 ? classes[0] : undefined);
  const classContext = selected ? await uploadContext(current, selected.id) : null;
  const when = formats(viewerLocale(), workspace.timezone);
  const grid = `/timetable/grid?${query}${selected ? `&section=${selected.id}` : ""}`;
  const context = { institution: current.institution, role: current.role };
  const waiting = recent.filter(u => u.state === "waiting");
  const done = (saver ? recent.filter(u => u.state !== "waiting") : recent).slice(0, 8);

  return <Chrome user={user} current={current} section="/timetable" title="Upload a timetable"><div className={styles.page}>
    <PageHeader title="Upload a timetable" parent={{ href: grid, label: "Weekly timetable" }}
      context={<>Upload the timetable file for one class. College OS reads it, you check it, and {saver ? "saving puts it on the class's weekly timetable." : "it goes to your HOD and the college office to save."}
        {saver && <> <Link href={grid}>Open the weekly timetable</Link></>}</>} />

    {saver && waiting.length > 0 && !opened && <section className="panel" aria-labelledby="waiting-title">
      <h2 id="waiting-title">Sent by teachers ({waiting.length})</h2>
      <ul className={styles.uploads}>{waiting.map(u => <li key={u.id} id={`item-${u.id}`}>
        <p><strong>{u.section}</strong> · {u.file_name}</p>
        <p className="meta">Sent by {u.uploader} · {when.dateTime(u.created_at)}</p>
        <div className={styles.uploadActions}>
          <Link className="button" href={`/timetable/upload?${query}&open=${u.id}`}>Check and save</Link>
          <ActionForm action={timetableUploadAction} context={current} operation="dismiss" label="Dismiss" secondary
            confirmation={`Dismiss ${u.uploader}'s upload for ${u.section}? Nothing on the timetable changes.`} confirmationTitle="Dismiss upload" confirmationLabel="Dismiss">
            <input type="hidden" name="upload" value={u.id} />
          </ActionForm>
        </div>
      </li>)}</ul>
    </section>}

    {saver && notJoined.list.length > 0 && !opened && <section className="panel" aria-labelledby="pending-title">
      <h2 id="pending-title">Teachers who haven&apos;t joined yet ({notJoined.list.length})</h2>
      <p className="meta">Their classes are on the timetable with their name, so students see the full week. When a teacher joins College OS, choose them here to put these classes on their own timetable.</p>
      <ul className={styles.uploads}>{notJoined.list.map(t => <li key={t.name}>
        <p><strong>{t.name}</strong> · {t.classes} class{t.classes === 1 ? "" : "es"} to come · {t.sections.join(", ")}</p>
        {notJoined.staff.length ? <ActionForm action={timetableUploadAction} context={current} operation="hand-over" label={`Hand over ${t.classes} class${t.classes === 1 ? "" : "es"}`}
          confirmation={`Put ${t.name}'s ${t.classes} class${t.classes === 1 ? "" : "es"} on the chosen teacher's timetable?`} confirmationTitle="Hand over classes" confirmationLabel="Hand over">
          <input type="hidden" name="name" value={t.name} />
          <label className={styles.handOver}>Teacher who joined
            <select name="teacher" defaultValue={t.match ?? ""} required>
              <option value="" disabled>Choose the teacher</option>
              {notJoined.staff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select></label>
        </ActionForm> : <p className="meta">No teacher has joined yet.</p>}
      </li>)}</ul>
    </section>}

    {!classes.length ? <section className="panel"><h2>No class to upload for</h2>
      <p className="empty-state">{current.role === "faculty" ? "You can upload a timetable for a class you teach. You aren't teaching any class's subject yet." : "No class has subjects yet. Add each class's subjects on Class subjects, then upload its timetable here."}</p></section>
    : <>
      {!opened && <nav className={styles.classesNav} aria-label="Choose the class">{classes.map(c => <Link key={c.id} href={`/timetable/upload?${query}&section=${c.id}`}
        aria-current={c.id === selected?.id ? "page" : undefined}>{c.name}</Link>)}</nav>}
      {!selected ? <section className="panel"><h2>Which class is this timetable for?</h2><p className="meta">Choose the class above first.</p></section>
        : classContext && <UploadFlow key={`${selected.id}${opened ? params.open : ""}`} context={context} section={selected} classContext={classContext} saver={saver} accept={accepted}
          photoReader={photoReaderOn()} template={`/timetable/upload/template?${query}&section=${selected.id}`} grid={grid}
          waiting={opened ? { id: params.open!, draft: opened.draft, uploader: opened.uploader } : undefined} />}
    </>}

    {done.length > 0 && !opened && <section className="panel" aria-labelledby="recent-title">
      <h2 id="recent-title">{current.role === "faculty" ? "Your uploads" : "Recent uploads"}</h2>
      <ul className={styles.uploads}>{done.map(u => <li key={u.id}>
        <p><strong>{u.section}</strong> · {u.file_name} <span className={styles.state}>{u.state === "saved" ? "Saved" : u.state === "undone" ? "Undone" : u.state === "dismissed" ? "Dismissed" : "Waiting"}</span></p>
        <p className="meta">{u.saved_at ? `Saved by ${u.saver} · ${when.dateTime(u.saved_at)} · ${u.classes} weekly class${u.classes === 1 ? "" : "es"}` : `Sent by ${u.uploader} · ${when.dateTime(u.created_at)}`}</p>
        {saver && u.undoable && <div className={styles.uploadActions}>
          <ActionForm action={timetableUploadAction} context={current} operation="undo" label="Undo this upload" secondary
            confirmation={`Undo the upload for ${u.section}? Its classes still to come are removed and the week before it comes back. Classes already held keep their attendance.`}
            confirmationTitle="Undo timetable upload" confirmationLabel="Undo upload">
            <input type="hidden" name="upload" value={u.id} />
          </ActionForm>
        </div>}
      </li>)}</ul>
    </section>}
  </div></Chrome>;
}
