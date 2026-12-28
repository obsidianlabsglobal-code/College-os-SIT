import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { planningAction } from "../actions/planning";
import { researchRecordAction } from "../actions/research-records";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { portfolioView, readProfile, type PortfolioListing } from "../../lib/student-life";
import { portfolioOrderAction } from "../actions/portfolio-order";
import { studentRecord } from "../../lib/student-records";
import { verifiedService } from "../../lib/volunteering";
import Link from "next/link";
import { PortfolioLinks } from "./portfolio-links";
import { EvidenceMosaic } from "../experience/learning-charts";

export const metadata = { title: "Profile" };

export default async function ProfilePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const student = params.student ?? (current.role === "student" ? current.account : "");
  const own = current.role === "student" && student === current.account;
  const profile = student ? await readProfile(current, student) : null;
  if (!own && !profile) notFound();
  const view: PortfolioListing[] = (await portfolioView(current, student)) ?? [];
  // AGST-015 with SL-013: the included records (club achievements too) first, in the saved order, then what could be added.
  const orderable = (e: PortfolioListing) => e.included && e.source !== "contribution" && e.source !== "skill";
  // Records never reordered have no saved place and follow the ordered ones.
  const saved = own ? view.filter(orderable).sort((a, b) => (a.place ?? Infinity) - (b.place ?? Infinity)) : [];
  const entries = own ? [...saved, ...view.filter(e => !saved.includes(e))] : view;
  const keys = saved.map(e => `${e.source}:${e.source_id}`);
  const moved = (index: number, by: number) => { const order = [...keys]; [order[index], order[index + by]] = [order[index + by], order[index]]; return order; };
  const record = own ? await studentRecord(current, current.account) : null;
  const service = await verifiedService(current, student);
  const query = workspaceQuery(current);
  const portfolioUrl = (role: "student" | "faculty") =>
    `/profile?${new URLSearchParams({institution:current.institution,role,student:current.account})}#portfolio-title`;
  return <Chrome user={user} current={current} section="/profile">
    <PageHeader title={own ? "My profile" : `${profile!.name}’s profile`} parent={{ href: `/?${query}`, label: "Today" }}
      context={own ? "Choose who can read this. Teachers include your current teachers and mentor; classmates are students in your current courses." : undefined} />
    <section className="panel stack" aria-labelledby="profile-title">
      <h2 id="profile-title">{own ? "Edit profile" : "About"}</h2>
      {own ? <ActionForm action={planningAction} context={current} operation="profile-save" label="Save profile">
        <label>About me<textarea name="bio" maxLength={1000} defaultValue={profile?.bio ?? ""} /></label>
        <label>Interests<input name="interests" maxLength={300} defaultValue={profile?.interests ?? ""} /></label>
        <label>Who can see this<select name="visibility" defaultValue={profile?.visibility ?? "private"}>
          <option value="private">Only me</option><option value="teachers">My teachers and mentor</option><option value="classmates">Teachers and classmates</option></select></label>
      </ActionForm> : <><p style={{ whiteSpace: "pre-wrap" }}>{profile!.bio || "No description."}</p>{profile!.interests && <p className="meta">Interests: {profile!.interests}</p>}</>}
    </section>
    {record && <section className="panel stack" aria-labelledby="record-title">
      <h2 id="record-title">My college record</h2>
      {record.name !== record.account_name && <p>Name on college records: <strong>{record.name}</strong> <span className="meta">(your sign-in name stays {record.account_name})</span></p>}
      <p>{record.email} · USN {record.usn ?? "not recorded"} · Semester {record.semester ?? "not recorded"} · Phone {record.phone ?? "not recorded"} · {record.sections.join(", ") || "no current section"}</p>
      <p className="meta">Only you and the college office see this. If something is wrong, <Link href={`/requests?${query}`}>ask the office to correct it</Link>.</p>
    </section>}
    <section className="panel stack" aria-labelledby="portfolio-title">
      <h2 id="portfolio-title">{own ? "Portfolio" : "Portfolio highlights"}</h2>
      <p className="meta">{own ? "Choose verified records to include. Only issued certificates, accepted project milestones, published results and club achievements your club verified can be added; skills appear once you link them to an included record on the careers page; research contributions a reviewer verified appear while you consent. Readers follow the visibility above." : "Verified records the student chose to share."}</p>
      {own && <div className="row">
      <span>Sharing: {profile?.visibility === "classmates" ? "Current teachers and classmates" : profile?.visibility === "teachers" ? "Current teachers and mentor" : "Only me"}</span>
      <a href="#profile-title">Change sharing</a>
    </div>}
    {own && profile && profile.visibility!=="private" && <PortfolioLinks teacher={portfolioUrl("faculty")}
      classmate={profile.visibility==="classmates" ? portfolioUrl("student") : undefined} />}
    <EvidenceMosaic title={own ? "Included records, by type" : "Shared records, by type"}
      items={entries.filter(e => e.included).map(e => ({ key: `${e.source}:${e.source_id}`, kind: e.source, title: e.title, detail: e.detail }))} />
    {entries.length ? <ul className="items">{entries.map(e => <li key={`${e.source}:${e.source_id}`}><div className="row spread">
        <span><strong>{e.title}</strong> · {e.detail}</span>
        {own && e.source === "contribution" && <ActionForm action={researchRecordAction} context={current} operation="contribution-withdraw" label="Withdraw consent" secondary
          confirmation="The contribution leaves your portfolio and the reviewer can no longer read it. This cannot be undone." confirmationTitle="Withdraw consent" confirmationLabel="Withdraw consent">
          <input type="hidden" name="contribution" value={e.source_id} /></ActionForm>}
        {own && e.source !== "contribution" && e.source !== "skill" && e.included && keys.length > 1 && (() => {
          const index = keys.indexOf(`${e.source}:${e.source_id}`);
          return <>{[[-1, "Move up"], [1, "Move down"]].filter(([by]) => keys[index + Number(by)]).map(([by, label]) =>
            <ActionForm key={label} action={portfolioOrderAction} context={current} label={String(label)} secondary>
              {moved(index, Number(by)).map(key => <input key={key} type="hidden" name="order" value={key} />)}</ActionForm>)}</>;
        })()}
        {own && e.source !== "contribution" && e.source !== "skill" && <ActionForm action={planningAction} context={current} operation={e.included ? "portfolio-remove" : "portfolio-add"} label={e.included ? "Remove" : "Include"} secondary>
          <input type="hidden" name="source" value={e.source} /><input type="hidden" name="id" value={e.source_id} /></ActionForm>}
      </div></li>)}</ul> : <p>{own ? "No verified records yet." : "Nothing shared yet."}</p>}
      {own && <p className="meta"><Link href={`/passport?${query}`}>Share verified records outside the college with an achievement passport</Link></p>}
    </section>
    {service && (own || service.entries.length > 0) && <section className="panel stack" aria-labelledby="service-title">
      <h2 id="service-title">Verified volunteering</h2>
      <p className="meta">{own ? "Hours a coordinator verified. Readers follow the visibility above." : "Service hours a coordinator verified."} Total: {service.hours} {service.hours === 1 ? "hour" : "hours"}.</p>
      {service.entries.length ? <ul className="items">{service.entries.map(e => <li key={e.source_id}><strong>{e.title}</strong> · {e.detail}</li>)}</ul>
        : <p className="empty-state">No verified hours yet. <Link href={`/volunteering?${query}`}>Find a service activity</Link></p>}
    </section>}
  </Chrome>;
}
