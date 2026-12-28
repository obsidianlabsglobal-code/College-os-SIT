import Link from "next/link";
import { PageHeader } from "../page-header";
import { account, scope, workspaces, workspaceQuery } from "../../lib/scope";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { courseAction } from "../actions/courses";
import { viewerLocale } from "../../lib/locale-format";
import { documentAccept, documentHint } from "../../lib/files";
import { fileKind, fileSize, materialTargets, studyMaterials, type StudyMaterial } from "../../lib/study-materials";

export const metadata = { title: "Study materials" };

// Study materials (10 Dec): one place where any teacher, HOD, the principal or the office shares files with a class's subject,
// and where students find and download every file for their subjects.
export default async function StudyMaterials({ searchParams }: {
  searchParams: Promise<{ institution?: string; role?: string; section?: string; subject?: string }>;
}) {
  const [selection, user] = await Promise.all([searchParams, account()]);
  const current = await scope(selection.institution, selection.role);
  const section = selection.section?.slice(0, 80) || undefined;
  const [all, targets, options] = await Promise.all([studyMaterials(current), materialTargets(current), workspaces(user.id)]);
  const timezone = options.find(option => option.id === current.institution)?.timezone ?? "Asia/Kolkata";
  const query = workspaceQuery(current);
  const staff = targets.length > 0;
  const when = new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: timezone });
  const sections = [...new Set([...all.map(m => m.section), ...targets.map(t => t.section)])].sort();
  const shown = all.filter(m => (!section || m.section === section) && (!selection.subject || m.subject === selection.subject));
  const bySubject = new Map<string, StudyMaterial[]>();
  for (const m of shown) bySubject.set(`${m.subject} · ${m.section}`, [...(bySubject.get(`${m.subject} · ${m.section}`) ?? []), m]);
  const groups = [...bySubject.entries()].sort(([a], [b]) => a.localeCompare(b));
  const pickable = targets.filter(t => !section || t.section === section);

  return <Chrome user={user} current={current} section="/materials">
    <PageHeader title="Study materials" parent={{ href: `/?${query}`, label: "Today" }}
      context={staff ? "Share notes, slides, question papers and lab manuals with a class. Every student of that subject can download them, and they get a note in the app."
        : "Notes, slides, question papers and other files your teachers shared for your subjects. Tap a file to download it."} />

    {sections.length > 1 && <nav className="row" aria-label="Choose a class">
      <Link href={`/materials?${query}`} aria-current={!section ? "page" : undefined}>All classes</Link>
      {sections.map(name => <Link key={name} href={`/materials?${query}&section=${encodeURIComponent(name)}`} aria-current={name === section ? "page" : undefined}>{name}</Link>)}
    </nav>}

    <div className={staff ? "grid" : "stack"}>
      <section className="panel stack" aria-labelledby="materials-list-title">
        <h2 id="materials-list-title">{shown.length ? `${shown.length} ${shown.length === 1 ? "file" : "files"}${section ? ` for ${section}` : ""}` : "Files"}</h2>
        {!shown.length && <p className="empty-state">{staff
          ? "Nothing shared yet. Choose a class and subject on the right, add a title and pick the file."
          : "No study materials yet. When a teacher shares notes, slides or question papers for your subjects, they appear here and you get a note in the app."}</p>}
        {groups.map(([group, items]) => <section key={group} className="stack" aria-label={group}>
          <h3>{group} <span className="meta">· {items.length} {items.length === 1 ? "file" : "files"}</span></h3>
          <ul className="items">{items.map(item => <li key={item.id} id={`material-${item.id}`}>
            <div className="row spread">
              <a href={`/resources/${item.id}?${query}`} download>{item.title}</a>
              <span className="tag">{fileKind(item.mime, item.filename)} · {fileSize(item.size)}</span>
            </div>
            <p className="meta">Shared by {item.added_by} · {when.format(item.uploaded_at)}{item.version > 1 ? ` · version ${item.version}` : ""}{item.note ? ` · ${item.note}` : ""}</p>
            {item.manage && <details><summary>Replace the file or remove it</summary>
              <ActionForm action={courseAction} context={current} operation="resource-revise" label="Replace file">
                <input type="hidden" name="resource" value={item.id} />
                <label>What changed<input name="note" required maxLength={500} placeholder="For example: added unit 3" /></label>
                <label>New file ({documentHint})<input name="file" type="file" accept={documentAccept} required /></label>
              </ActionForm>
              <ActionForm action={courseAction} context={current} operation="resource-withdraw" label="Remove for students" secondary>
                <input type="hidden" name="resource" value={item.id} />
              </ActionForm>
            </details>}
          </li>)}</ul>
        </section>)}
      </section>

      {staff && <section className="panel stack" aria-labelledby="materials-share-title">
        <h2 id="materials-share-title">Share a file</h2>
        <ActionForm action={courseAction} context={current} operation="resource-add" label="Share with students">
          <label>Class and subject<select name="offering" required defaultValue="">
            <option value="" disabled>Choose</option>
            {pickable.map(t => <option key={t.id} value={t.id}>{t.section} · {t.subject} ({t.students} {t.students === 1 ? "student" : "students"})</option>)}
          </select></label>
          <label>Title<input name="title" required maxLength={160} placeholder="For example: Unit 1 notes" /></label>
          <label>Note for students (optional)<input name="note" maxLength={500} /></label>
          <label>File ({documentHint})<input name="file" type="file" accept={documentAccept} required /></label>
        </ActionForm>
        <p className="meta">{current.role === "faculty" ? "You can share with the subjects you teach." : current.role === "hod"
          ? "You can share with any subject in your department." : "You can share with any subject in the college."}</p>
      </section>}
    </div>
  </Chrome>;
}
