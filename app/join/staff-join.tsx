import Link from "next/link";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { auth } from "../../lib/auth";
import { Brand } from "../experience/brand";
import { ActionForm } from "../forms";
import { requestStaffJoinAction } from "../actions/onboarding";
import { institutionName, joinOptions } from "../../lib/student-admission";
import { activeDepartments, defaultInstitution, heldRoles, myStaffRequests, staffRoleName, type StaffJoinRole } from "../../lib/staff-join";

const stateText: Record<string, string> = { pending: "Waiting for the college office to approve", approved: "Approved", rejected: "Not approved" };
const intro: Record<StaffJoinRole, string> = {
  faculty: "Teachers join here. Choose the classes you teach so their students and attendance appear for you, and the class you mentor so you can approve its students.",
  hod: "Heads of department join here. Choose your department.",
  principal: "The principal joins here.",
  admin: "College office and administration staff join here.",
};

export async function StaffJoin({ role, institution: asked }: { role: StaffJoinRole; institution?: string }) {
  const institution = asked || await defaultInstitution() || "";
  const back = `/join/${role}${asked ? `?institution=${encodeURIComponent(asked)}` : ""}`;
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect(`/login/code?next=${encodeURIComponent(back)}`);
  const [college, departments, classes, requests, held] = await Promise.all([institutionName(institution), activeDepartments(institution),
    role === "faculty" ? joinOptions(institution) : Promise.resolve([]), myStaffRequests(session.user, institution), heldRoles(session.user, institution)]);
  const mine = requests.filter(r => r.role === role);
  const waiting = mine.some(r => r.state === "pending");
  const has = held.includes(role);
  return <div className="shell">
    <header className="top"><span className="brand"><Brand /></span><span className="meta">Signed in as {session.user.email}</span></header>
    <main className="login" id="main">
      <div className="hero"><h1>Join as {staffRoleName[role]}</h1><p className="meta">{college ?? "Open the join link your college shared."}</p></div>
      {college && <p className="meta">{intro[role]} You see nothing of the college until the office approves you.</p>}
      {mine.length > 0 && <section className="panel stack" aria-labelledby="my-requests">
        <h2 id="my-requests">Your requests</h2>
        <ul className="items">{mine.map(r => <li key={r.id}><strong>{staffRoleName[r.role]}</strong> · {stateText[r.state]}{r.reason ? ` · ${r.reason}` : ""}</li>)}</ul>
      </section>}
      {has && <section className="panel stack"><p>You have the {staffRoleName[role]} role here.</p><p><Link href="/" className="button">Open NEXUS</Link></p></section>}
      {college && !waiting && (!has || role === "faculty") && <section className="panel stack" aria-labelledby="join-form">
        <h2 id="join-form">{has ? "Add classes you teach" : "Your details"}</h2>
        <ActionForm action={requestStaffJoinAction} label="Send request">
          <input type="hidden" name="institution" value={institution} />
          <input type="hidden" name="role" value={role} />
          <label>Full name<input name="name" required minLength={2} maxLength={120} autoComplete="name"
            defaultValue={session.user.name && session.user.name !== session.user.email ? session.user.name : ""} /></label>
          <label>Designation (optional)<input name="designation" maxLength={80} placeholder={role === "faculty" ? "Assistant Professor" : role === "admin" ? "Office superintendent" : ""} /></label>
          {(role === "faculty" || role === "hod") && <label>Department{role === "hod" ? "" : " (optional)"}<select name="department" required={role === "hod"} defaultValue={departments.length === 1 ? departments[0].id : ""}>
            <option value="">Choose your department</option>{departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></label>}
          {role === "faculty" && (classes.length ? <>
            <fieldset><legend>Classes you teach</legend>{classes.map(c => <label key={c.section_id}><input type="checkbox" name="sections" value={c.section_id} /> {c.label}</label>)}</fieldset>
            <label>Class you mentor (optional)<select name="mentor" defaultValue=""><option value="">None</option>
              {classes.map(c => <option key={c.section_id} value={c.section_id}>{c.label}</option>)}</select></label>
          </> : <p className="meta">No classes are open yet. The office can add your classes after approving you.</p>)}
          <label>Phone (optional)<input type="tel" name="phone" pattern="\+?[0-9 ]{7,16}" maxLength={16} autoComplete="tel" /></label>
        </ActionForm>
      </section>}
      <p className="meta">Wrong role? <Link href="/join/student">Students</Link> · <Link href="/join/faculty">Faculty</Link> · <Link href="/join/hod">HOD</Link> · <Link href="/join/principal">Principal</Link> · <Link href="/join/admin">Administration</Link></p>
    </main>
  </div>;
}
