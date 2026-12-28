import { roleLabels } from "../chrome";
import { adminCatalog, catalogHistory, catalogRetirements } from "../../lib/academics";
import { workspaceQuery, type Scope } from "../../lib/scope";
import { collegeDay, twelveHourText } from "../../lib/time-format";
import { ActionForm } from "../forms";
import { catalog } from "../actions/catalog";
import { institution } from "../actions/institution";
import { studentAdmission } from "../actions/student-admission";
import { studentAdmissions } from "../../lib/student-admission";
import { onboardingPreviewEnabled } from "../../lib/onboarding-preview";
import { delegatedRoles, institutionCatalog, transportStaffRoles } from "../../lib/institution";
import { planningAction } from "../actions/planning";
import { catalogRetirementAction } from "../actions/catalog-retirement";
import { calendarEntries, withdrawnHolidayClasses } from "../../lib/calendar";
import { delegateOptions, delegations, dutyLabel, labOptions } from "../../lib/delegation";
import { departmentSwitches } from "../../lib/active-departments";
import { institutionProfile } from "../../lib/institution-profile";
import { scheduledEnds, suspensions } from "../../lib/lifecycle";
import { DoneNotice } from "../done-notice";
import { consentStatus } from "../../lib/consent";
import { consentRequiredAction } from "../actions/onboarding";
import Link from "next/link";
import { matrixRoles, permissions } from "../../lib/permission-matrix";
import { PermissionMatrix } from "../experience/leadership-charts";
import { formatLocales, formats, localeLabels, viewerLocale } from "../../lib/locale-format";

type Option = { id: string; name: string };

const roleName = (role: string) => ({ hod: "Department head", transport: "Transport office", driver: "Bus driver", faculty: "Teacher", admin: "College office" } as Record<string, string>)[role] ?? role[0].toUpperCase() + role.slice(1);
function Choices({ label, field, options, required = true, chosen = "" }: { label: string; field: string; options: readonly Option[]; required?: boolean; chosen?: string }) {
  return <label>{label}<select name={field} required={required} defaultValue={chosen}><option value="" disabled={required}>{required ? `Select ${label.toLowerCase()}` : "None"}</option>
    {options.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>;
}

// College setup, one small view at a time (app/admin/page.tsx picks it from ?view=). Each view reads only what it shows. A section keeps the
// id it had when all of this was one page, so old links with #… still land on it.
export async function PeopleView({ current, q = "", everyone }: { current: Scope; q?: string; everyone: boolean }) {
  const [data, setup, lent, delegates, labs, suspended] = await Promise.all([adminCatalog(current, { limit: 0 }), institutionCatalog(current), delegations(current), delegateOptions(current), labOptions(current), suspensions(current)]);
  const suspendedNow = new Set(suspended.filter(s => !s.lifted_at).map(s => s.account_id));
  const named = setup.grants.filter(g => q ? g.account_name.toLowerCase().includes(q.toLowerCase()) : everyone || g.role !== "student");
  const now = named.filter(g => !g.ended_at), past = named.filter(g => g.ended_at), students = setup.grants.filter(g => !g.ended_at && g.role === "student").length;
  return <div className="grid">
    <section className="panel stack">
      <h2 id="admin-access" tabIndex={-1}>Give a role</h2>
      <ActionForm action={institution} context={current} operation="grant" confirmation="Give this person the role in this college. They can use it straight away." label="Assign role">
        <Choices label="Person" field="account" options={Array.from(new Map(setup.grants.map(grant => [grant.account_id,{ id: grant.account_id, name: grant.account_name }])).values())} />
        <Choices label="Role" field="grant-role" options={delegatedRoles.map(role => ({ id: role, name: roleName(role) }))} />
        <Choices label="Department (department head only)" field="department" options={data.departments} required={false} />
      </ActionForm>
      <details>
        <summary>Add transport office staff or a bus driver</summary>
        <p className="meta">The transport office signs in with an email code. A driver needs no email: the office sets up the bus phone and the driver unlocks it with a PIN.</p>
        <ActionForm action={institution} context={current} operation="add-staff" label="Add person" confirmation="Add this person to the college with the role shown.">
          <label>Full name<input name="name" required minLength={2} maxLength={120} autoComplete="off" /></label>
          <Choices label="Role" field="grant-role" options={transportStaffRoles.map(role => ({ id: role, name: roleName(role) }))} />
          <label>Email (required for the transport office, optional for a driver)<input name="email" type="email" maxLength={254} autoComplete="off" /></label>
          <label>Phone number (shown to riders as a call button while the driver’s trip runs)<input name="phone" type="tel" inputMode="tel" maxLength={24} autoComplete="off" /></label>
        </ActionForm>
      </details>
      {(() => { const live = setup.grants.filter(g => !g.ended_at && g.role !== "student");
        const roles = [...new Set(live.map(g => g.role))].sort(); const people = [...new Map(live.map(g => [g.account_id, g.account_name])).entries()].sort((a, b) => a[1].localeCompare(b[1]));
        return live.length > 0 && <div className="table-scroll"><table><caption>Staff roles at a glance</caption>
          <thead><tr><th scope="col">Person</th>{roles.map(r => <th key={r} scope="col">{roleName(r)}</th>)}</tr></thead>
          <tbody>{people.map(([id, name]) => <tr key={id}><th scope="row">{name}</th>{roles.map(r => { const g = live.filter(x => x.account_id === id && x.role === r);
            const deps = g.map(x => x.department).filter(Boolean).join(", ");
            return <td key={r}>{g.length ? <><span className="tag">Yes</span>{deps && <> <span className="meta">{deps}</span></>}</> : <span className="meta">No</span>}</td>; })}</tr>)}</tbody>
        </table></div>; })()}
      <form className="row" method="get" action="/admin#people-list">
        <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} /><input type="hidden" name="view" value="people" />
        <label>Find a person by name<input type="search" name="q" maxLength={120} defaultValue={q} /></label>
        <button className="button secondary">Find</button></form>
      <h3 id="people-list" tabIndex={-1}>{q ? `People matching “${q}”` : everyone ? "Everyone with a role" : "Staff"}</h3>
      {!q && !everyone && students > 0 && <p className="meta">{students} student {students === 1 ? "role is" : "roles are"} not listed. Search a name, or <Link href={`/admin?${workspaceQuery(current)}&view=people&people=students#people-list`}>list everyone</Link>.</p>}
      {now.length ? <ul className="items">{now.map(grant => <li key={grant.id}><strong>{grant.account_name}</strong> · {roleName(grant.role)}{grant.department && ` · ${grant.department}`}
        {suspendedNow.has(grant.account_id) && <> <span className="tag tag-attention">Paused</span></>}</li>)}</ul> : <p className="empty-state">Nobody has that name here.</p>}
      {past.length > 0 && <details><summary>Roles that have ended ({past.length})</summary><ul className="items">{past.map(grant => <li key={grant.id}><strong>{grant.account_name}</strong> · {roleName(grant.role)}{grant.department && ` · ${grant.department}`} <span className="tag">Ended</span></li>)}</ul></details>}
      {now.some(g => g.role !== "admin") && <details><summary>End one role</summary>
        <ActionForm action={institution} context={current} operation="end" confirmation="End this role now. The person keeps any other role they have, and past records stay." label="End role" secondary>
          <Choices label="Person and role" field="membership" options={now.filter(g => g.role !== "admin").map(g => ({ id: g.id, name: `${g.account_name} · ${roleName(g.role)}${g.department ? ` · ${g.department}` : ""}` }))} />
        </ActionForm></details>}
    </section>
    <section className="panel stack" aria-labelledby="delegation-title">
      <h2 id="delegation-title">Office duties lent to staff</h2>
      <p className="meta">Lend one office duty to a faculty member or department head until a date. They can do only that duty, in their own role, and you can take it back at any time.</p>
      <ActionForm action={planningAction} context={current} operation="delegation-grant" label="Lend duty">
        <label>Duty<select name="duty" defaultValue="exam_cell">{Object.entries(dutyLabel).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
        <Choices label="Staff member" field="delegate" options={delegates} />
        <Choices label="Lab (lab staff duty only)" field="lab" options={labs} required={false} />
        <label>For how many days<input name="days" type="number" min={1} max={365} defaultValue={30} required /></label>
        <label>Reason<input name="reason" required maxLength={500} /></label>
      </ActionForm>
      {lent.length > 0 && <ul className="items">{lent.map(d => <li key={d.id}><div className="row spread">
        <span>{dutyLabel[d.duty]}{d.lab ? ` · ${d.lab}` : ""} · {d.delegate} · until {collegeDay(d.expires_at)} · {d.active ? "active" : d.revoked_at ? "taken back" : "ended"}</span>
        {d.active && <ActionForm action={planningAction} context={current} operation="delegation-revoke" label="Take back" secondary><input type="hidden" name="delegation" value={d.id} /></ActionForm>}
      </div></li>)}</ul>}
    </section>
    <section className="panel stack" aria-labelledby="permission-matrix-title">
      <h2 id="permission-matrix-title">What each role can do</h2>
      <p className="meta">Read only. Change what a person can do by giving or ending a role above, or by lending one office duty.</p>
      <PermissionMatrix title="Every task, role by role" roles={matrixRoles.map(role => ({ key: role, label: roleLabels[role] }))} permissions={permissions} />
    </section>
  </div>;
}

export async function AccessView({ current, done }: { current: Scope; done?: string }) {
  const [setup, ends, suspended] = await Promise.all([institutionCatalog(current), scheduledEnds(current), suspensions(current)]);
  const suspendedNow = new Set(suspended.filter(s => !s.lifted_at).map(s => s.account_id));
  const day = (iso: string) => new Intl.DateTimeFormat(viewerLocale(), { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));
  return <div className="grid">
    <section className="panel stack" aria-labelledby="suspension-title">
      <h2 id="suspension-title" tabIndex={-1}>Pause access for a while</h2>
      <p className="meta">A paused person cannot open or change anything in this college, from any device, until you give access back or the end date comes. Their roles, classes and records are kept. You cannot pause yourself or the last person with full office access.</p>
      <DoneNotice done={done} messages={{ suspended: "Access paused. The person is signed out of this college now.", reinstated: "Access given back." }} />
      {suspended.length > 0 && <ul className="items">{suspended.map(s => <li key={`${s.account_id}-${String(s.suspended_at)}`} className="row spread">
        <span><strong>{s.name}</strong> · {s.lifted_at ? "Access given back" : s.until ? `Paused until ${day(s.until)}` : "Paused until you give it back"}<span className="meta"> · {s.reason} · by {s.by}</span></span>
        {!s.lifted_at && s.account_id !== current.account && <ActionForm action={planningAction} context={current} operation="reinstate" label="Give access back" secondary
          confirmationTitle="Give access back" confirmationLabel="Give access back" confirmation={`${s.name} gets their access to this college back now.`}>
          <input type="hidden" name="account" value={s.account_id} /></ActionForm>}
      </li>)}</ul>}
      <ActionForm action={planningAction} context={current} operation="suspend" label="Review pause"
        confirmationTitle="Pause this person’s access?" confirmationLabel="Pause access"
        confirmation="The selected person loses access to this college now, including on devices where they are already signed in. Nothing is deleted.">
        <Choices label="Person to pause" field="account" options={Array.from(new Map(setup.grants.filter(grant => !grant.ended_at && grant.account_id !== current.account && !suspendedNow.has(grant.account_id)).map(grant => [grant.account_id,{ id: grant.account_id, name: grant.account_name }])).values())} />
        <label>Reason<input name="reason" required maxLength={300} /></label>
        <label>Access returns on (leave empty to give it back yourself)<input name="until" type="date" /></label>
      </ActionForm>
    </section>
    <section className="panel stack" aria-labelledby="schedule-end-title">
      <h2 id="schedule-end-title">Scheduled end of access</h2>
      <p className="meta">Set the day a person&apos;s access ends, such as the end of a contract or a course. On that day the app ends their roles, classes and mentoring, and records it under your name.</p>
      {ends.length > 0 && <ul className="items">{ends.map(e => <li key={e.account_id} className="row spread">
        <span><strong>{e.name}</strong> · {e.done ? "Ended" : "Ends"} {e.ends_on} · {e.reason}{e.coming_classes > 0 && <span className="meta"> · {e.coming_classes === 1 ? "1 coming class is" : `${e.coming_classes} coming classes are`} in their name. <Link href={`/subjects?${workspaceQuery(current)}`}>Choose a new teacher</Link></span>}</span>
        {!e.done && <ActionForm action={planningAction} context={current} operation="access-cancel" label={`Cancel the end date for ${e.name}`} secondary>
          <input type="hidden" name="account" value={e.account_id} /></ActionForm>}
      </li>)}</ul>}
      <ActionForm action={planningAction} context={current} operation="access-schedule" label="Schedule end of access">
        <Choices label="Person" field="account" options={Array.from(new Map(setup.grants.filter(grant => !grant.ended_at && grant.role !== "admin").map(grant => [grant.account_id,{ id: grant.account_id, name: grant.account_name }])).values())} />
        <label>Last day of access ends at midnight on<input name="endsOn" type="date" required /></label>
        <label>Reason<input name="reason" required maxLength={300} /></label>
      </ActionForm>
    </section>
    <section className="panel stack" aria-labelledby="offboard-title">
      <h2 id="offboard-title">Someone has left the college</h2>
      <p className="meta">Ends every role, class, mentoring pair and class mentor duty the person has in this college, in one step. Their records and history are kept. Open cases, requests and coming classes in their name are counted, so you can give them to someone else. Office staff with full access cannot be ended here.</p>
      <ActionForm action={planningAction} context={current} operation="offboard" label="Review what will end"
        confirmationTitle="End all access?" confirmationLabel="End all access"
        confirmation="All roles, classes and mentoring pairs of this person in this college end now. This cannot be undone here, but you can give them a role again later.">
        <Choices label="Person who left" field="account" options={Array.from(new Map(setup.grants.filter(grant => !grant.ended_at && grant.role !== "admin").map(grant => [grant.account_id,{ id: grant.account_id, name: grant.account_name }])).values())} />
      </ActionForm>
    </section>
  </div>;
}

export async function ClassesView({ current, roster, q = "" }: { current: Scope; roster?: string; q?: string }) {
  const data = await adminCatalog(current, { roster, limit: 0 });
  const chosen = data.offerings.find(o => o.id === roster);
  // Offerings are named "subject · section · term"; the list is grouped by section and term, so one class is found at a time.
  const classes = [...data.offerings.reduce((map, o) => { const [, ...rest] = o.name.split(" · "), key = rest.slice(-2).join(" · ") || "Other"; return map.set(key, [...(map.get(key) ?? []), o]); }, new Map<string, Option[]>())].sort((a, b) => a[0].localeCompare(b[0]));
  const found = chosen ? data.roster.filter(p => p.person.toLowerCase().includes(q.toLowerCase())) : [];
  const on = found.filter(p => !p.ended_at), ended = found.filter(p => p.ended_at);
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return <div className="grid">
    <section className="panel stack">
      <h2 id="admin-rosters" tabIndex={-1}>Who is in each class</h2>
      {data.offerings.length ? <form className="stack" method="get" action="/admin#admin-rosters">
        <input type="hidden" name="institution" value={current.institution} /><input type="hidden" name="role" value={current.role} /><input type="hidden" name="view" value="classes" />
        <label>Class and subject<select name="roster" required defaultValue={chosen?.id ?? ""}><option value="" disabled>Choose a class and subject</option>
          {classes.map(([name, list]) => <optgroup key={name} label={name}>{list.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}</optgroup>)}</select></label>
        <label>Name (optional)<input type="search" name="q" maxLength={120} defaultValue={q} /></label>
        <div><button className="button secondary">Show people</button></div></form>
        : <p className="empty-state">No class has a subject yet. Add one under Subjects and terms.</p>}
      {chosen && <>
        <h3>{chosen.name}</h3>
        <p className="meta">{count(on.filter(p => p.role === "student").length, "student")}, {count(on.filter(p => p.role === "faculty").length, "teacher")}{q && ` with “${q}” in the name`}.</p>
        {on.length ? <ul className="items">{on.map(entry => <li key={`${entry.account_id}-${entry.role}`}><strong>{entry.person}</strong> · {roleName(entry.role)}</li>)}</ul>
          : <p className="empty-state">{q ? "Nobody in this class has that name." : "Nobody is in this class yet."}</p>}
        {ended.length > 0 && <details><summary>Taken out earlier ({ended.length})</summary><ul className="items">{ended.map(entry => <li key={`${entry.account_id}-${entry.role}`}><strong>{entry.person}</strong> · {roleName(entry.role)} <span className="tag">Ended</span></li>)}</ul></details>}
        {(["student", "faculty"] as const).map(role => { const people = on.filter(p => p.role === role); const word = roleName(role).toLowerCase();
          return people.length > 0 && <details key={role}><summary>Take a {word} out of this class</summary>
            <ActionForm action={catalog} context={current} operation="end-roster" confirmation={`End this ${word}’s access to ${chosen.name}. Attendance, marks and other past records are kept.`} label="End access" secondary>
              <input type="hidden" name="offering" value={chosen.id} /><input type="hidden" name="roster-role" value={role} />
              <Choices label={roleName(role)} field="account" options={people.map(p => ({ id: p.account_id, name: p.person }))} />
            </ActionForm></details>; })}
      </>}
    </section>
    <section className="panel stack" aria-labelledby="add-to-class">
      <h2 id="add-to-class">Add a person to a class</h2>
      <p className="meta">For one person at a time. New students usually join by the college’s join link, and their class teacher approves them.</p>
      <ActionForm action={catalog} context={current} operation="add-roster" label="Add to class">
        <Choices label="Class and subject" field="offering" options={data.offerings} chosen={chosen?.id} />
        <Choices label="Person" field="account" options={Array.from(new Map(data.people.map(person => [person.id,person])).values())} />
        <Choices label="Joins as" field="roster-role" options={[{ id: "student", name: "Student" }, { id: "faculty", name: "Teacher" }]} />
      </ActionForm>
    </section>
  </div>;
}

export async function SubjectsView({ current }: { current: Scope }) {
  const [data, setup, history, retirements] = await Promise.all([adminCatalog(current, { limit: 0 }), institutionCatalog(current), catalogHistory(current), catalogRetirements(current)]);
  return <div className="grid">
    <section className="panel stack">
      <h2 id="admin-catalog" tabIndex={-1}>Subjects and sections</h2>
      <p className="meta">The quickest way to give a class its subjects and teachers is <Link href={`/subjects?${workspaceQuery(current)}`}>Class subjects</Link>.</p>
      <ActionForm action={catalog} context={current} operation="course" label="Add course">
        <Choices label="Department" field="department" options={data.departments} />
        <label>Course name<input name="name" maxLength={120} required /></label>
      </ActionForm>
      <ActionForm action={catalog} context={current} operation="section" label="Add section">
        <label>Section name<input name="name" maxLength={120} required /></label>
      </ActionForm>
      <ActionForm action={catalog} context={current} operation="offering" label="Add subject to class">
        <Choices label="Course" field="course" options={data.courses} />
        <Choices label="Section" field="section" options={data.sections} />
        <Choices label="Term" field="term" options={data.terms} />
      </ActionForm>
    </section>
    <section className="panel stack">
      <h2 id="admin-structure" tabIndex={-1}>Departments and terms</h2>
      <ActionForm action={institution} context={current} operation="department" label="Add department">
        <label>Department name<input name="name" maxLength={120} required /></label>
      </ActionForm>
      <ActionForm action={institution} context={current} operation="scheme" label="Add academic scheme">
        <label>Scheme name<input name="name" maxLength={120} required /></label>
      </ActionForm>
      <ActionForm action={institution} context={current} operation="term" label="Add term">
        <Choices label="Academic scheme" field="scheme" options={setup.schemes} />
        <label>Term name<input name="name" maxLength={120} required /></label>
      </ActionForm>
    </section>
    <section className="panel stack" aria-labelledby="rename-title">
      <h2 id="rename-title">Correct a name</h2>
      <p className="meta">Corrections keep the previous name, the reason and who made the change.</p>
      <ActionForm action={planningAction} context={current} operation="rename" label="Save correction">
        <label>Record<select name="target" required defaultValue=""><option value="" disabled>Choose</option>
          {data.courses.map(c => <option key={c.id} value={`course|${c.id}`}>Course · {c.name}</option>)}
          {data.sections.map(c => <option key={c.id} value={`section|${c.id}`}>Section · {c.name}</option>)}</select></label>
        <label>Corrected name<input name="name" required maxLength={160} /></label>
        <label>Reason<input name="reason" required maxLength={500} /></label>
      </ActionForm>
      {history.length > 0 && <ul className="items">{history.map((h, n) => <li key={n} className="meta">{h.entity}: {h.old_name} → {h.new_name} · {h.reason} · {h.changed_by}</li>)}</ul>}
    </section>
    <section className="panel stack" aria-labelledby="retire-title">
      <h2 id="retire-title">Retire or restore a course or section</h2>
      <p className="meta">A retired course or section keeps its marks and history but cannot be given to a new class. Take its current people out first.</p>
      <ActionForm action={catalogRetirementAction} context={current} operation="retire" label="Retire">
        <label>Record<select name="target" required defaultValue=""><option value="" disabled>Choose</option>
          {data.courses.map(c => <option key={c.id} value={`course|${c.id}`}>Course · {c.name}</option>)}
          {data.sections.map(c => <option key={c.id} value={`section|${c.id}`}>Section · {c.name}</option>)}</select></label>
        <label>Reason<input name="reason" required maxLength={500} /></label>
      </ActionForm>
      {retirements.retired.length > 0 && <ActionForm action={catalogRetirementAction} context={current} operation="restore" label="Restore" secondary>
        <label>Retired record<select name="target" required defaultValue=""><option value="" disabled>Choose</option>
          {retirements.retired.map(c => <option key={c.id} value={`${c.entity}|${c.id}`}>{c.entity === "course" ? "Course" : "Section"} · {c.name}</option>)}</select></label>
        <label>Reason<input name="reason" required maxLength={500} /></label>
      </ActionForm>}
      {retirements.history.length > 0 && <ul className="items">{retirements.history.map(h => <li key={h.id} className="meta">
        {h.entity === "course" ? "Course" : "Section"} · {h.name} · {h.action === "retired" ? "Retired" : "Restored"} · {h.reason} · {h.changed_by}</li>)}</ul>}
    </section>
  </div>;
}

export async function JoiningView({ current }: { current: Scope }) {
  const preview = onboardingPreviewEnabled();
  const [switches, consent, admissions, data] = await Promise.all([departmentSwitches(current), consentStatus(current), preview ? studentAdmissions(current) : [], preview ? adminCatalog(current, { limit: 0 }) : { sections: [], terms: [] }]);
  return <div className="grid">
    <section className="panel stack" aria-labelledby="pilot-onboarding">
      <h2 id="pilot-onboarding">New students and staff</h2>
      <p className="meta">Add teachers from the college’s sheet; they then sign in with an email code. Students ask to join through the college’s join link and their section’s teachers approve them.</p>
      <p className="row"><Link className="button secondary" href={`/admin/roster-import?${workspaceQuery(current)}`}>Import teachers and students</Link>
        <Link className="button secondary" href={`/admin/pilot-health?${workspaceQuery(current)}`}>Setup progress</Link>
        <Link className="button secondary" href={`/admin/students?${workspaceQuery(current)}`}>Student records</Link>
        <span className="meta">Student join link: <code>/join/student?institution={current.institution}</code></span></p>
      <p className="row"><Link className="button" href={`/approvals/staff?${workspaceQuery(current)}`}>Staff approvals</Link>
        <Link className="button secondary" href={`/approvals/students?${workspaceQuery(current)}`}>Student approvals</Link></p>
    </section>
    <section className="panel stack" aria-labelledby="join-codes">
      <h2 id="join-codes">Join QR codes</h2>
      <p className="meta">One code per role. A person scans it, signs in with their own email or Google account and sends their details. Students are approved by their class teachers, the HOD or this office; faculty, HOD, principal and office staff are approved here under Staff approvals.</p>
      <ul className="join-qr-grid">{([["student", "Students (any class)"], ["student-A", "Class A students"], ["student-B", "Class B students"], ["student-C", "Class C students"], ["student-D", "Class D students"], ["faculty", "Faculty"], ["hod", "HOD"], ["principal", "Principal"], ["admin", "Administration"]] as const).map(([role, name]) =>
        <li key={role}><a href={`/join-qr/${role}.svg`} download={`NEXUS-join-${role}.svg`}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/join-qr/${role}.svg`} alt={`QR code to join as ${name}`} width={132} height={132} /></a>
          <strong>{name}</strong><code>/join/<wbr />{role.replace(/^student-(\w)$/, "student?class=$1")}</code></li>)}</ul>
    </section>
    <section className="panel stack" aria-labelledby="pilot-departments">
      <h2 id="pilot-departments">Departments switched on</h2>
      <p className="meta">Sign-up, class list imports and live buses are open only to members of departments that are switched on. Every change is recorded with your reason.</p>
      <ul className="items">{switches.map(d => <li key={d.id}><div className="row spread"><span><strong>{d.name}</strong> · {d.active ? "On" : "Off"}</span>
        <ActionForm action={planningAction} context={current} operation="department-switch" label={d.active ? "Switch off" : "Switch on"} secondary>
          <input type="hidden" name="department" value={d.id} /><input type="hidden" name="active" value={String(!d.active)} />
          <label>Reason<input name="reason" required maxLength={300} /></label></ActionForm></div></li>)}</ul>
    </section>
    {consent && <section className="panel stack" aria-labelledby="privacy-notice">
      <h2 id="privacy-notice">Privacy notice</h2>
      <p className="meta">{consent.required ? `Required: members must accept version ${consent.version} before using the app.` : "Not required yet. Switch it on once the college has approved the wording."}</p>
      <ActionForm action={consentRequiredAction} context={current} label={consent.required ? "Stop requiring" : "Require the notice"} secondary>
        <input type="hidden" name="required" value={String(!consent.required)} /></ActionForm>
      {consent.required && <><p><strong>{consent.missing.length}</strong> current {consent.missing.length === 1 ? "member has" : "members have"} not accepted yet.</p>
        {consent.missing.length > 0 && <details><summary>Show who</summary><ul className="items">{consent.missing.map(m => <li key={m.email}>{m.name} · {m.email} · {m.roles}</li>)}</ul></details>}</>}
    </section>}
    {preview && <section className="panel stack">
      <h2 id="student-admission" tabIndex={-1}>Student admissions preview</h2>
      <p>Record eligibility for fictional students only. This cannot create an account or give access to the college.</p>
      <ActionForm action={studentAdmission} context={current} operation="approve" label="Save fictional approval">
        <label>Fictional student email<input name="email" type="email" maxLength={254} placeholder="example@nexus.example.invalid" required /></label>
        <Choices label="Admission section" field="section" options={data.sections} />
        <Choices label="Admission term" field="term" options={data.terms} />
      </ActionForm>
      {!admissions.length && <p className="empty-state">No fictional approvals yet.</p>}
      <ul className="items">{admissions.map(entry => <li key={entry.id}>
        <strong>{entry.email}</strong><p className="meta">{entry.section} · {entry.term}</p>
        {entry.revoked_at ? <span className="tag">Revoked</span> :
          <ActionForm action={studentAdmission} context={current} operation="revoke" label="Revoke approval" secondary
            confirmation="Revoke this student's approval? If it let them in, they lose access to this college and leave every class now. Their account and past records stay.">
            <input type="hidden" name="admission" value={entry.id} />
          </ActionForm>}
      </li>)}</ul>
    </section>}
  </div>;
}

export async function CollegeView({ current }: { current: Scope }) {
  const [college, dates, unholidayed] = await Promise.all([institutionProfile(current), calendarEntries(current), withdrawnHolidayClasses(current)]);
  // A fixed moment and amount, so each format shows how it looks.
  const example = (locale: string) => { const f = formats(locale, college?.timezone ?? "Asia/Kolkata"); return `${f.dateTime(new Date("2026-11-30T10:15:00Z"))} · ${f.number(123456.5)}`; };
  return <div className="grid">
    {college && <section className="panel stack" aria-labelledby="college-title">
      <h2 id="college-title">Name, logo and date format</h2>
      <p className="meta">{college.name} · times shown in {college.timezone}. The interface is in English. Departments and terms are under Subjects and terms.</p>
      <ActionForm action={planningAction} context={current} operation="institution-profile" label="Save college details">
        <label>Short name for headings (optional)<input name="shortName" maxLength={24} defaultValue={college.short_name ?? ""} /></label>
        <label>Current academic year (like 2026-27)<input name="academicYear" pattern="20[0-9]{2}-[0-9]{2}" defaultValue={college.academic_year ?? ""} /></label>
      </ActionForm>
      <h3>Logo</h3>
      {college.logo ? <p className="row college-logo-current">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="college-logo-preview" src={`/college-logo?${workspaceQuery(current)}&v=${college.logo.uploaded_at.getTime()}`} alt="Current college logo"
          width={college.logo.width} height={college.logo.height} />
        <span className="meta">{college.logo.width} × {college.logo.height} px · {Math.max(1, Math.round(college.logo.bytes / 1024))} KB. Shown in the header to the college’s own members only.</span></p>
        : <p className="meta">No logo yet. The header shows the college name only.</p>}
      <ActionForm action={planningAction} context={current} operation="college-logo" label="Upload logo">
        <label>Logo file (PNG, JPEG or WebP, up to 256 KB)<input type="file" name="logo" required accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp" /></label>
      </ActionForm>
      <ActionForm action={planningAction} context={current} operation="college-logo-remove" label="Remove logo" secondary submissionDisabled={!college.logo}
        confirmation="Remove the college logo. The header shows the college name only." confirmationTitle="Remove the logo" confirmationLabel="Yes, remove it" />
      <h3>Date and number format</h3>
      <ActionForm action={planningAction} context={current} operation="college-locale" label="Save format">
        <label>College date and number format
          <select name="locale" defaultValue={college.locale} aria-describedby="college-locale-hint">
            {formatLocales.map(l => <option key={l} value={l}>{localeLabels[l]}: {example(l)}</option>)}
          </select></label>
        <p id="college-locale-hint" className="meta">Used for everyone who has not picked their own format in Settings. Words on screen stay in English.</p>
      </ActionForm>
      <h3>Campuses</h3>
      {college.campuses.length ? <ul className="items">{college.campuses.map(c => <li key={c.id} className="row spread">
        <span><strong>{c.name}</strong>{c.address && <span className="meta"> · {c.address}</span>}</span>
        <ActionForm action={planningAction} context={current} operation="campus-retire" label={`Remove ${c.name}`} secondary confirmation={`Remove ${c.name} from the campus list. Past records keep their room names.`}>
          <input type="hidden" name="campus" value={c.id} /></ActionForm>
      </li>)}</ul> : <p className="empty-state">No campuses listed yet.</p>}
      <details><summary>Add a campus</summary>
        <ActionForm action={planningAction} context={current} operation="campus-add" label="Add campus">
          <label>Campus name<input name="name" required maxLength={80} /></label>
          <label>Address (optional)<input name="address" maxLength={200} /></label>
        </ActionForm>
      </details>
    </section>}
    <section className="panel stack" aria-labelledby="calendar-title">
      <h2 id="calendar-title">College calendar</h2>
      <p className="meta">Term dates, holidays and college events appear in every student’s and teacher’s calendar. A holiday cancels that day’s classes that have no attendance yet.</p>
      <ActionForm action={planningAction} context={current} operation="calendar-add" label="Publish date">
        <label>Title<input name="title" required maxLength={160} /></label>
        <label>Type<select name="kind" defaultValue="holiday"><option value="term">Term dates</option><option value="holiday">Holiday</option><option value="event">Event</option><option value="deadline">Deadline</option></select></label>
        <label>From<input name="from" type="date" required /></label><label>To<input name="to" type="date" required /></label>
      </ActionForm>
      {dates.length > 0 && <ul className="items">{dates.map(d => <li key={d.id}><div className="row spread"><span>{d.title} · {d.starts_on}{d.ends_on !== d.starts_on && ` to ${d.ends_on}`}</span>
        <ActionForm action={planningAction} context={current} operation="calendar-withdraw" label="Withdraw" secondary><input type="hidden" name="entry" value={d.id} /></ActionForm></div></li>)}</ul>}
      {unholidayed.map(h => <div key={h.id} className="stack" role="note" aria-labelledby={`withdrawn-${h.id}`}>
        <h3 id={`withdrawn-${h.id}`}>{h.title} was withdrawn: {h.classes.length} {h.classes.length === 1 ? "class is" : "classes are"} still cancelled</h3>
        <p className="meta">These classes were cancelled for the holiday and are not restored automatically. If they should run, add them back on the timetable.</p>
        <ul className="items">{h.classes.map(c => <li key={c.id}>{twelveHourText(c.starts)} · {c.course} · {c.section}</li>)}</ul>
      </div>)}
    </section>
  </div>;
}
