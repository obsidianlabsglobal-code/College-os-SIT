import Link from "next/link";
import { notFound } from "next/navigation";
import { teacherList, teacherProfile, workKinds, type TeacherProfile, type WorkItem, type WorkKind } from "../../lib/faculty-profile";
import { viewerLocale } from "../../lib/locale-format";
import { account, scope, workspaceQuery, type Scope } from "../../lib/scope";
import { academicYearOf, teachingYear, yearLabel } from "../../lib/teaching-year";
import { teacherProfileAction } from "../actions/teacher-profile";
import { Chrome } from "../chrome";
import { DoneNotice } from "../done-notice";
import { Field } from "../field";
import { ActionForm } from "../forms";
import { PrintButton } from "../mentoring/print-button";
import { PageHeader } from "../page-header";
import { Framed, PageFrame } from "../skeleton";
import styles from "./teacher-profile.module.css";

export const metadata = { title: "Teacher profile" };

const done = { details: "Your details are saved.", add: "Added to your profile. You can add the next one below.", change: "The entry is changed.", remove: "The entry is taken off your list." };
const day = (iso: string) => new Intl.DateTimeFormat(viewerLocale(), { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
const months = () => Array.from({ length: 12 }, (_, n) => new Intl.DateTimeFormat(viewerLocale(), { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2024, n, 1))));
const when = (item: WorkItem) => item.month ? `${months()[item.month - 1]} ${item.year}` : String(item.year);

/** A teacher's own profile. The head of department and the principal get the list of their teachers here, and open one from it. */
export default async function TeacherProfilePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["faculty", "hod", "principal"].includes(current.role)) notFound();
  const query = workspaceQuery(current);
  if (current.role !== "faculty" && !params.teacher) return <Chrome user={user} current={current} section="/teacher-profile">
    <PageHeader title="Teacher profiles" context={current.role === "hod" ? "Teachers who teach in your department, or chose it as theirs." : "Every teacher of the college."} />
    <Framed fallback={<PageFrame label="Loading teachers" shape="table" />}><Teachers current={current} query={query} department={params.department} /></Framed>
  </Chrome>;
  const person = await teacherProfile(current, params.teacher || undefined);
  if (!person) notFound();
  const now = academicYearOf(person.today), asked = /^20\d\d$/.test(params.year ?? "") ? Number(params.year) : now, year = Math.min(asked, now);
  return <Chrome user={user} current={current} section="/teacher-profile">
    <div className={`${styles.page} stack`}>
      <PageHeader title={person.mine ? "My profile" : person.name} parent={person.mine ? undefined : { href: `/teacher-profile?${query}`, label: "Teacher profiles" }}
        context={person.mine ? "Only you, your head of department and the principal see this." : "Only the teacher, their head of department and the principal see this."}
        actions={<span className={styles.noPrint}><PrintButton label="Print this profile" /></span>} />
      <DoneNotice done={params.done} messages={done} />
      <Details person={person} current={current} />
      <section className="panel stack" aria-labelledby="year-title">
        <div className="row spread"><h2 id="year-title">Academic year {yearLabel(year)}</h2>
          <nav className={`${styles.noPrint} row`} aria-label="Academic year">{year > 2000 && <YearLink person={person} query={query} year={year - 1} />}{year < now && <YearLink person={person} query={query} year={year + 1} />}</nav></div>
        <p className="meta">{person.mine ? "College OS counts this from your classes and records, so you type none of it." : "Counted by College OS from classes and records. The teacher types none of it."}</p>
        <Framed fallback={<PageFrame label="Counting the year" shape="list" />}><Year current={current} teacher={person.teacher} year={year} /></Framed>
      </section>
      <Work person={person} current={current} query={query} open={person.mine ? params.item : undefined} adding={params.done === "add"} />
      <p className={`meta ${styles.printOnly}`}>Printed on {day(person.today)}. The year is counted from the college&rsquo;s records in College OS on that day.</p>
    </div>
  </Chrome>;
}

function YearLink({ person, query, year }: { person: TeacherProfile; query: string; year: number }) {
  return <Link className="button secondary" href={`/teacher-profile?${query}${person.mine ? "" : `&teacher=${encodeURIComponent(person.teacher)}`}&year=${year}`}>{yearLabel(year)}</Link>;
}

function Details({ person, current }: { person: TeacherProfile; current: Scope }) {
  const d = person.details, rows: [string, React.ReactNode][] = [["Designation", d.designation], ["Department", person.department ?? (person.departments.length ? `Teaches in ${person.departments.join(", ")}` : null)],
    ["Specialisation", d.specialisation], ["Highest qualification", d.highest_qualification], ["Further qualifications", d.further_qualifications], ["Joining date", d.joined_on && day(d.joined_on)],
    ["ORCID iD", d.orcid && <a href={`https://orcid.org/${d.orcid}`} rel="noreferrer">{d.orcid}</a>]];
  const missing = rows.filter(([, value]) => !value).map(([label]) => label);
  return <section className="panel stack" aria-labelledby="details-title">
    <h2 id="details-title">{person.mine ? person.name : "Details"}</h2>
    <dl className={styles.details}>{rows.filter(([, value]) => value).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {missing.length > 0 && <p className={`meta ${styles.noPrint}`}>{person.mine ? "Still to add: " : "Not filled in by the teacher: "}{missing.join(", ").toLowerCase().replace("orcid id", "ORCID iD")}.</p>}
    {person.mine && <details key={d.revision} className={`${styles.noPrint} folds`} open={d.revision === 0}><summary>{d.revision ? "Change your details" : "Add your details"}</summary>
      <ActionForm action={teacherProfileAction} context={current} operation="details" label="Save details">
        <input type="hidden" name="seen" value={d.revision} />
        <div className={styles.two}>
        <Field label="Designation" name="designation" maxLength={120} defaultValue={d.designation ?? (d.revision ? "" : person.joined_as ?? "")} hint="For example Assistant Professor." />
        <Field as="select" label="Department" name="department" defaultValue={d.department_id ?? ""} hint="The head of this department sees your profile too.">
          <option value="">Not chosen</option>{person.choices.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</Field>
        <Field label="Specialisation" name="specialisation" maxLength={300} defaultValue={d.specialisation ?? ""} />
        <Field label="Highest qualification" name="highest_qualification" maxLength={160} defaultValue={d.highest_qualification ?? ""} hint="For example M.Tech in Power Systems." />
        <div className={styles.wide}><Field as="textarea" label="Further qualifications (optional)" name="further_qualifications" maxLength={600} rows={2} defaultValue={d.further_qualifications ?? ""} /></div>
        <Field label="Joined the college on" name="joined_on" type="date" max={person.today} defaultValue={d.joined_on ?? ""} />
        <Field label="ORCID iD (optional)" name="orcid" maxLength={100} defaultValue={d.orcid ?? ""} hint="The 16 digits from orcid.org. The last one may be an X." />
        </div>
      </ActionForm></details>}
  </section>;
}

async function Year({ current, teacher, year }: { current: Scope; teacher: string; year: number }) {
  const record = await teachingYear(current, teacher, year);
  if (!record) return null;
  const known = record.facts.filter(f => f.value !== null), empty = record.facts.filter(f => f.value === null);
  return <>
    {known.length > 0 && <ul className={styles.facts}>{known.map(f => <li key={f.key}>
      <h3>{f.label}</h3><strong>{f.value}</strong><p className="meta">{f.basis}</p>
      <div className={`${styles.noPrint} ${styles.more}`}>{f.items.length > 0 && <details><summary>{f.items.length === 1 ? "Show what it is" : `Show all ${f.items.length}`}</summary>
        <ul className="items">{f.items.map((item, n) => <li key={n}>{item.title}{item.detail && <span className="meta"> {item.detail}</span>}</li>)}</ul></details>}
        {f.href && <Link href={f.href}>Open the records<span className="sr-only">: {f.label}</span></Link>}</div>
      {f.items.length > 0 && <p className={styles.printOnly}>{f.items.map(item => item.detail ? `${item.title} (${item.detail})` : item.title).join("; ")}</p>}
    </li>)}</ul>}
    {empty.length > 0 && <details className={`${styles.noPrint} folds`} open={!known.length}><summary>{known.length ? `Nothing recorded for ${empty.length} more` : "Nothing is recorded for this year yet"}</summary>
      <ul className="items">{empty.map(f => <li key={f.key}><strong>{f.label}</strong><p className="meta">{f.basis}{f.href && <> <Link href={f.href}>Open<span className="sr-only"> the records: {f.label}</span></Link></>}</p></li>)}</ul></details>}
  </>;
}

function WorkFields({ item, today }: { item?: WorkItem; today: string }) {
  return <div className={styles.two}>
    <Field as="select" label="What is it" name="kind" required defaultValue={item?.kind ?? ""} missing="Choose what it is.">
      <option value="" disabled>Choose</option>{Object.entries(workKinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Field>
    <Field label="Title" name="title" required maxLength={300} defaultValue={item?.title} missing="Write the title." />
    <Field label="Where (optional)" name="place" maxLength={200} defaultValue={item?.place ?? ""} hint="The journal, conference, publisher, company or website." />
    <div className="row">
      <Field label="Year" name="year" type="number" inputMode="numeric" required min={1950} max={Number(today.slice(0, 4))} defaultValue={item?.year ?? Number(today.slice(0, 4))} missing="Write the year." />
      <Field as="select" label="Month (optional)" name="month" defaultValue={item?.month ?? ""}><option value="">Not known</option>{months().map((name, n) => <option key={name} value={n + 1}>{name}</option>)}</Field>
    </div>
    <p className={`meta ${styles.wide}`}>The academic year starts on 1 June. Without a month, the entry counts in the academic year that starts in that year.</p>
    <div className={styles.wide}><Field label="DOI or link (optional)" name="link" maxLength={500} defaultValue={item?.link ?? ""} hint="For example 10.1000/xyz123, or a link that starts with https://. Files are not kept here." /></div>
  </div>;
}

function Work({ person, current, query, open, adding }: { person: TeacherProfile; current: Scope; query: string; open?: string; adding: boolean }) {
  const groups = (Object.keys(workKinds) as WorkKind[]).map(kind => [kind, person.work.filter(item => item.kind === kind)] as const).filter(([, items]) => items.length);
  const chosen = person.work.find(item => item.id === open);
  return <section className="panel stack" id="work" aria-labelledby="work-title">
    <h2 id="work-title">Papers, courses and other work</h2>
    {chosen && <div className={`${styles.noPrint} stack`} key={chosen.revision}>
      <h3>Change this entry</h3>
      <ActionForm action={teacherProfileAction} context={current} operation="change" label="Save the change"><input type="hidden" name="item" value={chosen.id} /><input type="hidden" name="seen" value={chosen.revision} />
        <WorkFields item={chosen} today={person.today} /></ActionForm>
      <ActionForm action={teacherProfileAction} context={current} operation="remove" label="Take it off my list" secondary confirmationTitle="Take this entry off your list?" confirmationLabel="Take it off"
        confirmation="It is deleted from your profile. You can add it again."><input type="hidden" name="item" value={chosen.id} /><input type="hidden" name="seen" value={chosen.revision} /></ActionForm>
      <p><Link href={`/teacher-profile?${query}#work`}>Close without a change</Link></p>
    </div>}
    {person.mine && !chosen && <details key={person.work.length} className={`${styles.noPrint} folds`} open={adding || !groups.length}><summary>Add to your list</summary>
      <ActionForm action={teacherProfileAction} context={current} operation="add" label="Add to my profile" once><WorkFields today={person.today} /></ActionForm></details>}
    {groups.map(([kind, items]) => <div key={kind} className="stack"><h3>{workKinds[kind]} <span className="meta">{items.length}</span></h3>
      <ul className="items">{items.map(item => <li key={item.id}>
        <strong>{item.title}</strong><p className="meta">{[item.place, when(item)].filter(Boolean).join(", ")}</p>
        {item.link && <p><a href={item.link} rel="noreferrer">{item.link.replace(/^https:\/\/(doi\.org\/)?/, (_, doi) => doi ? "DOI " : "")}</a></p>}
        {person.mine && <p className={styles.noPrint}><Link href={`/teacher-profile?${query}&item=${item.id}#work`}>Change<span className="sr-only"> {item.title}</span></Link></p>}
      </li>)}</ul></div>)}
    {!groups.length && <p className="empty-state">{person.mine ? "Your papers, books, patents, consultancy, online courses and new teaching methods show here once you add them." : "The teacher has added no papers, courses or other work yet."}</p>}
  </section>;
}

async function Teachers({ current, query, department }: { current: Scope; query: string; department?: string }) {
  const everyone = await teacherList(current), names = [...new Set(everyone.flatMap(t => t.departments))].sort();
  const chosen = names.includes(department ?? "") ? department : undefined, teachers = chosen ? everyone.filter(t => t.departments.includes(chosen)) : everyone;
  if (!everyone.length) return <p className="empty-state">{current.role === "hod" ? "No teachers yet. A teacher shows here once they teach a subject of your department, or choose it on their own profile." : "No teachers yet. They show here once the office approves them."}</p>;
  const open = (id: string) => `/teacher-profile?${query}&teacher=${encodeURIComponent(id)}`;
  const filled = (t: typeof everyone[number]) => t.filled.length ? t.filled.join(", ") : "Nothing yet";
  const entries = (n: number) => n ? `${n} ${n === 1 ? "entry" : "entries"}` : "None yet";
  return <>
    {names.length > 1 && <form method="get" className="row" aria-label="Choose a department">
      <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} />
      <label>Department<select name="department" defaultValue={chosen ?? ""}><option value="">All</option>{names.map(name => <option key={name}>{name}</option>)}</select></label><button className="button secondary">Show</button>
    </form>}
    <section className="panel stack" aria-labelledby="teachers-title">
      <h2 id="teachers-title">{teachers.length} {teachers.length === 1 ? "teacher" : "teachers"}</h2>
      <p className="meta">In order of name. Each teacher fills in their own profile.</p>
      <ul className="items only-phone">{teachers.map(t => <li key={t.teacher}><Link className={styles.open} href={open(t.teacher)}>{t.name}</Link>
        <p className="meta">{[t.designation, ...t.departments].filter(Boolean).join(", ") || "No department yet"}</p><p className="meta">Filled in: {filled(t).toLowerCase().replace("orcid id", "ORCID iD")}. Papers and other work: {entries(t.items).toLowerCase()}.</p></li>)}</ul>
      <div className="table-scroll only-laptop"><table className={styles.list}><thead><tr><th scope="col">Teacher</th><th scope="col">Department</th><th scope="col">Filled in</th><th scope="col">Papers and other work</th></tr></thead>
        <tbody>{teachers.map(t => <tr key={t.teacher}><th scope="row"><Link className={styles.open} href={open(t.teacher)}>{t.name}</Link>{t.designation && <span className={`meta ${styles.post}`}>{t.designation}</span>}</th>
          <td>{t.departments.join(", ") || "None yet"}</td><td>{filled(t)}</td><td>{entries(t.items)}</td></tr>)}</tbody></table></div>
    </section>
  </>;
}
