import { ApplicationMaterials } from "./application-materials";
import { myApplicationMaterials } from "../../lib/application-materials";
import { ResumeEditor } from "./resume-editor";
import { savedResumeDraft } from "../../lib/resume-draft";
import { ApplicationFields } from "./application-fields";
import { Credentials } from "./credentials";
import { SkillGoals } from "./skill-goals";
import { ResearchOpenings } from "./research-openings";
import { StudentResearchTeams } from "./research-teams";
import { StudentNetwork } from "./network";
import Link from "next/link";
import { OfficeChallenges, StudentChallenges } from "./industry-challenges";
import { OfficeAlumni, StudentAlumni } from "./alumni";
import { OfficeCollaborations, StudentCollaborations } from "./industry-collaboration";
import { PlacementEmployers } from "./employers";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { careersAction } from "../actions/careers";
import { account, scope, workspaceQuery } from "../../lib/scope";
import { applicationRequirements, myApplications, placementApplicants, placementOutcomes, resumeDraft } from "../../lib/careers";
import { GraduateOutcomes, RequirementList, ResumeReviews, SkillMapAdmin } from "./career-records";
import { Funnel, KanbanBoard } from "../experience/design-charts";

const stateLabel: Record<string, string> = { saved: "Saved", submitted: "Submitted", shortlisted: "Shortlisted", offered: "Offer recorded", rejected: "Not selected", withdrawn: "Withdrawn" };

export const metadata = { title: "Careers" };

export default async function Careers({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  if (!["student", "admin", "principal"].includes(current.role)) notFound();
  const [mine, applicants, outcomes, resume, savedResume, materials] = await Promise.all([myApplications(current), placementApplicants(current), placementOutcomes(current), resumeDraft(current), savedResumeDraft(current), myApplicationMaterials(current)]);
  const requirements = new Map(await Promise.all(mine.filter(a => a.state === "saved")
    .map(async a => [a.listing_id, await applicationRequirements(current, a.listing_id)] as const)));
  return <Chrome user={user} current={current} section="/careers">
    <PageHeader title="Careers" parent={{ href: `/?${workspaceQuery(current)}`, label: "Today" }}
      context={current.role === "student" ? "Track listings you saved from Opportunities. For outside listings, apply at the official source; placement drives are decided by the office."
        : "Placement-drive applicants and recorded outcomes. Only offers the office records are counted."} />
    <p><Link href={`/ventures?${workspaceQuery(current)}`}>{current.role === "student" ? "Startup ideas, incubation and invention disclosures" : "Incubation cell and invention disclosures"}</Link></p>

    {current.role === "student" && <SkillGoals actor={current} selected={params.pathway} />}
    {(current.role === "student" || current.role === "admin") && <Credentials actor={current} />}
    {current.role === "student" && <ResearchOpenings actor={current} selected={params.researchPage} query={params.researchQuery} /> }
    {current.role === "student" && <StudentNetwork actor={current} />}
    {current.role === "student" && <StudentResearchTeams actor={current} selected={params.teamPage}/>}
    {current.role === "student" && <StudentChallenges actor={current}/>}
    {current.role === "student" && <StudentAlumni actor={current}/>}
    {current.role === "student" && <StudentCollaborations actor={current}/>}
    {current.role === "student" && <section className="panel stack" aria-labelledby="apps-title">
      <h2 id="apps-title">My applications</h2>
      <KanbanBoard label="My applications by stage" columns={[
        { key: "saved", title: "Saved", family: "lavender", cards: mine.filter(a => a.state === "saved").map(a => ({ id: `app-${a.listing_id}`, title: a.title, meta: `Apply by ${a.deadline}` })) },
        { key: "submitted", title: "Applied", family: "sky", cards: mine.filter(a => a.state === "submitted" || a.state === "shortlisted").map(a => ({ id: `app-${a.listing_id}`, title: a.title, meta: stateLabel[a.state] })) },
        { key: "offered", title: "Offer", family: "mint", cards: mine.filter(a => a.state === "offered").map(a => ({ id: `app-${a.listing_id}`, title: a.title, meta: a.sponsor })) },
        { key: "closed", title: "Closed", family: "rose", cards: mine.filter(a => a.state === "rejected" || a.state === "withdrawn").map(a => ({ id: `app-${a.listing_id}`, title: a.title, meta: stateLabel[a.state] })) },
      ]} />
      {mine.length ? <ul className="items">{mine.map(a => <li key={a.listing_id} id={`app-${a.listing_id}`}><article aria-label={a.title} className="stack">
        <div className="row spread"><h3>{a.title}</h3><span className="tag">{stateLabel[a.state]}</span></div>
        <p className="meta">{a.kind} · {a.sponsor} · Apply by {a.deadline}{a.department ? ` · ${a.department} students` : ""}</p>
        {a.team_min!==null && <p className="meta">Team requirement: {a.team_min}–{a.team_max} people.
          {a.declared_team_size ? ` You declared ${a.declared_team_size}.` : " No team size declared yet."} Verify the rules with the organizer.</p>}
        {!a.eligible && <p className="meta">You do not meet this listing’s requirement: it needs a current {a.department} course. Ask the office if your enrolment is missing.</p>}
        {a.outcome_note && <p><strong>Office note:</strong> {a.outcome_note}</p>}
        {requirements.get(a.listing_id) && <RequirementList actor={current} checks={requirements.get(a.listing_id)!} />}
        {a.state === "saved" && <ActionForm action={careersAction} context={current} operation="draft" label="Save draft" secondary>
          <input type="hidden" name="listing" value={a.listing_id} />
          <ApplicationFields key={a.statement + (a.declared_team_size ?? "")} final={false} teamRequired={a.team_min!==null}
            statement={a.statement} teamSize={a.declared_team_size} /></ActionForm>}
        <ApplicationMaterials actor={current} listing={a.listing_id} items={materials.filter(item=>item.listing_id===a.listing_id)} editable={a.state==="saved"} />
        {a.state === "saved" && a.open && a.eligible && <details><summary>Mark as submitted</summary>
          <ActionForm action={careersAction} context={current} operation="submit" label="Submit application">
            <input type="hidden" name="listing" value={a.listing_id} />
            <ApplicationFields key={a.statement + (a.declared_team_size ?? "")} final teamRequired={a.team_min!==null}
              statement={a.statement} teamSize={a.declared_team_size} /></ActionForm></details>}
        {a.state !== "saved" && a.statement && <p className="meta" style={{ whiteSpace: "pre-wrap" }}>{a.statement}</p>}
        {["saved", "submitted", "shortlisted"].includes(a.state) && <ActionForm action={careersAction} context={current} operation="withdraw" label="Withdraw" secondary>
          <input type="hidden" name="listing" value={a.listing_id} /></ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">Nothing saved yet. Use “Track” on a listing in Opportunities.</p>}
    </section>}

    {resume !== null && <ResumeEditor actor={{institution:current.institution,role:current.role}}
      starter={resume} body={savedResume?.body??resume} revision={savedResume?.revision??0} />}
    {current.role === "student" && <ResumeReviews actor={current} revision={savedResume?.revision ?? 0} />}

    {current.role === "admin" && <section className="panel stack" aria-labelledby="placements-title">
      <h2 id="placements-title">Placement-drive applicants</h2>
      {applicants.length ? <ul className="items">{applicants.map(a => <li key={`${a.listing_id}:${a.student_id}`}><article aria-label={`${a.name} · ${a.title}`} className="stack">
        <div className="row spread"><h3>{a.name} · {a.title}</h3><span className="tag">{stateLabel[a.state]}</span></div>
        <p className="meta" style={{ whiteSpace: "pre-wrap" }}>{a.statement}</p>
        {a.outcome_note && <p className="meta">Note: {a.outcome_note}</p>}
        {(a.state === "submitted" || a.state === "shortlisted") && <ActionForm action={careersAction} context={current} operation="outcome" label="Record outcome">
          <input type="hidden" name="listing" value={a.listing_id} /><input type="hidden" name="student" value={a.student_id} />
          <label>Outcome<select name="outcome" defaultValue={a.state === "submitted" ? "shortlisted" : "offered"}>
            {(a.state === "submitted" ? ["shortlisted", "rejected"] : ["offered", "rejected"]).map(o => <option key={o} value={o}>{stateLabel[o]}</option>)}</select></label>
          <label>Note<input name="note" required maxLength={500} /></label></ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No placement applications yet.</p>}
    </section>}

    {(current.role === "admin" || current.role === "principal") && <section className="panel stack" aria-labelledby="outcomes-title">
      <h2 id="outcomes-title">Placement outcomes by department</h2>
      <p className="meta">Students with an office-recorded placement offer, out of students who applied to a placement drive. A student counts in each department where they take a current course.</p>
      {outcomes.length ? <table className="standings"><thead><tr><th scope="col">Department</th><th scope="col">Applied</th><th scope="col">Offers</th></tr></thead>
        <tbody>{outcomes.map(o => <tr key={o.department}><th scope="row">{o.department}</th><td>{o.applicants}</td><td>{o.students_offered}</td></tr>)}</tbody></table> : null}
      {outcomes.length > 0 && <Funnel title="From application to offer" stages={[{ label: "students applied", value: outcomes.reduce((n, o) => n + o.applicants, 0) },
        { label: "students with an offer", value: outcomes.reduce((n, o) => n + o.students_offered, 0) }]} />}
      {outcomes.length ? null : <p className="empty-state">No placement applications yet.</p>}
    </section>}
    {(current.role === "admin" || current.role === "principal") && <GraduateOutcomes actor={current}/>}
    {current.role === "admin" && <SkillMapAdmin actor={current}/>}
    {(current.role === "admin" || current.role === "principal") && <PlacementEmployers actor={current}/>}
    {current.role === "admin" && <OfficeChallenges actor={current}/>}
    {current.role === "admin" && <OfficeAlumni actor={current}/>}
    {(current.role === "admin" || current.role === "principal") && <OfficeCollaborations actor={current}/>}
  </Chrome>;
}
