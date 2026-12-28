import Link from "next/link";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { auth } from "../../../lib/auth";
import { Brand } from "../../experience/brand";
import { ActionForm } from "../../forms";
import { requestJoinAction } from "../../actions/onboarding";
import { institutionName, joinOptions, myJoinRequests } from "../../../lib/student-admission";
import { defaultInstitution } from "../../../lib/staff-join";

const stateText: Record<string, string> = { pending: "Waiting for your class mentor or a teacher of your section", approved: "Approved", rejected: "Not approved" };

export const metadata = { title: "Join as a student" };

export default async function JoinStudent({ searchParams }: { searchParams: Promise<{ institution?: string; class?: string }> }) {
  const params = await searchParams;
  const session = await auth.api.getSession({ headers: await headers() });
  const query = new URLSearchParams(Object.entries({ institution: params.institution, class: params.class }).filter((e): e is [string, string] => !!e[1]));
  const back = `/join/student${query.size ? `?${query}` : ""}`;
  if (!session) redirect(`/login/code?next=${encodeURIComponent(back)}`);
  // A link without a college opens the only college on this deployment (short QR codes).
  const institution = params.institution || await defaultInstitution() || "";
  const [college, options, requests] = await Promise.all([institutionName(institution), joinOptions(institution), myJoinRequests(session.user)]);
  const open = requests.some(r => r.state === "pending");
  // A class's own QR code (?class=A) picks that class; the student can still change it.
  const wanted = params.class?.trim().toLowerCase().slice(0, 40);
  const picked = wanted ? options.find(o => { const name = o.label.split(" · ")[0].toLowerCase(); return name === wanted || name.endsWith(` ${wanted}`); }) : undefined;
  return <div className="shell">
    <header className="top"><span className="brand"><Brand /></span><span className="meta">Signed in as {session.user.email}</span></header>
    <main className="login" id="main">
      <div className="hero"><h1>Join as a student</h1><p className="meta">{college ? college : "Open the join link your college shared to choose your section."}</p></div>
      {requests.length > 0 && <section className="panel stack" aria-labelledby="my-requests">
        <h2 id="my-requests">Your requests</h2>
        <ul className="items">{requests.map(r => <li key={r.id}><strong>{r.institution} · {r.section}</strong> · {stateText[r.state]}{r.reason ? ` · ${r.reason}` : ""}</li>)}</ul>
        {requests.some(r => r.state === "approved") && <p><Link href="/" className="button">Open NEXUS</Link></p>}
      </section>}
      {college && !open && !requests.some(r => r.state === "approved") && (options.length ? <section className="panel stack" aria-labelledby="join-form">
        <h2 id="join-form">Your details</h2>
        <p className="meta">You will see nothing of the college until a teacher of your section approves you. Share only what is asked.</p>
        <ActionForm action={requestJoinAction} label="Send request">
          <input type="hidden" name="institution" value={institution} />
          <label>Full name<input name="name" required minLength={2} maxLength={120} defaultValue={session.user.name !== session.user.email ? session.user.name : ""} /></label>
          <label>USN<input name="usn" required maxLength={24} autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} /></label>
          <label>Semester<input type="number" name="semester" required min={1} max={10} /></label>
          <label>Class<select name="section" required defaultValue={picked?.section_id ?? ""}><option value="" disabled>Choose your class</option>
            {options.map(o => <option key={o.section_id} value={o.section_id}>{o.label}</option>)}</select></label>
          <label>Phone (optional)<input type="tel" name="phone" inputMode="tel" maxLength={24} autoComplete="tel" /></label>
        </ActionForm>
      </section> : <p className="panel">No sections are open for sign-up at this college yet.</p>)}
    </main>
  </div>;
}
