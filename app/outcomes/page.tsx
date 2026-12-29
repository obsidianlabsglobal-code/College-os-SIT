import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "../page-header";
import { Chrome } from "../chrome";
import { ActionForm } from "../forms";
import { outcomesAction } from "../actions/outcomes";
import { account, scope, workspaceQuery, workspaces } from "../../lib/scope";
import { classroomConceptEvidence, courseConcepts, myConceptEvidence, taggableQuestions } from "../../lib/concepts";
import { ClassroomConcepts, MyConcepts, StaffConcepts } from "./concepts";
import { CLASS_CONCEPT_MIN_LEARNERS } from "../../lib/concepts";
import { ConceptHeatmap, OutcomeMatrix } from "../experience/teaching-charts";
import { outcomeEvidenceMatrix } from "../../lib/teaching-visuals";
import { ATTAIN_PERCENT, correctiveActions, correctiveOwners, courseOutcomes, myOutcomeEvidence, offeringAttainment, outcomeChoices, programmeAttainment, programmeOutcomes } from "../../lib/outcomes";

const rule = `A student attains an outcome when their published marks on its tagged assessments reach ${ATTAIN_PERCENT}% of the available marks. Level 3 when at least 70% of assessed students attain it, 2 at 60%, 1 at 50%, otherwise 0. Programme outcome levels are mapping-weighted means. Unpublished marks never count.`;

export const metadata = { title: "Learning outcomes" };

export default async function Outcomes({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const query = workspaceQuery(current);
  if (current.role === "student") {
    const [mine, concepts, places] = await Promise.all([myOutcomeEvidence(current), myConceptEvidence(current), workspaces(user.id)]);
    const timezone = places.find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
    return <Chrome user={user} current={current} section="/outcomes">
      <PageHeader title="Learning outcomes" parent={{ href: `/?${query}`, label: "Today" }} context={rule} />
      <section className="panel stack" aria-labelledby="mine-title">
        <h2 id="mine-title">My outcome evidence</h2>
        <p className="meta">Only assessments your teachers tagged with an approved outcome count. It is evidence, not a grade.</p>
        {mine.length ? <ul className="items">{mine.map(e => <li key={`${e.course}:${e.code}`} className="row spread"><span><strong>{e.course} · {e.code}</strong> · {e.statement}</span>
          <span className={e.attained ? "tag" : "tag tag-attention"}>{e.percent}% · {e.attained ? "attained" : "not yet"}</span></li>)}</ul> : <p className="empty-state">No tagged evidence yet.</p>}
      </section>
      <MyConcepts rows={concepts} timezone={timezone} />
    </Chrome>;
  }
  const [outcomes, pos, choices, concepts, questions] = await Promise.all([courseOutcomes(current), programmeOutcomes(current), outcomeChoices(current),
    courseConcepts(current), taggableQuestions(current)]);
  const chosen = choices.offerings.find(o => o.id === params.offering) ?? choices.offerings[0];
  const [attainment, poLevels, corrective, owners] = chosen ? await Promise.all([offeringAttainment(current, chosen.id), programmeAttainment(current, chosen.id),
    correctiveActions(current, chosen.id), correctiveOwners(current, chosen.id)]) : [null, null, null, []];
  const classroom = chosen && current.role === "faculty" ? await classroomConceptEvidence(current,chosen.id) : [];
  // Bible p17 concept heatmap: the same privacy-guarded class evidence for every class the teacher has (first 12).
  const heatClasses = current.role === "faculty" ? await Promise.all(choices.offerings.slice(0, 12).map(async o => {
    const [course, ...rest] = o.label.split(" · ");
    return { offering: o.id, course, section: rest.join(" · "), rows: o.id === chosen?.id ? classroom : await classroomConceptEvidence(current, o.id) };
  })) : [];
  const evidenceCells = chosen && current.role !== "admin" ? await outcomeEvidenceMatrix(current, chosen.id) : null;
  const actionState = { open: "Open", done: "Done", dropped: "Dropped" };
  if (!["faculty", "hod", "admin", "principal"].includes(current.role)) notFound();
  const courses = [...new Map(choices.offerings.map(o => [o.course_id, o.label.split(" · ")[0]])).entries()];
  return <Chrome user={user} current={current} section="/outcomes">
    <PageHeader title="Outcomes and attainment" parent={{ href: `/?${query}`, label: "Today" }} context={rule} />

    {current.role === "admin" && <section className="panel stack" aria-labelledby="po-title">
      <h2 id="po-title">Programme outcomes</h2>
      {pos.length ? <ul className="items">{pos.map(p => <li key={p.id}><strong>{p.code}</strong> · {p.statement}</li>)}</ul> : <p>None defined yet.</p>}
      <ActionForm action={outcomesAction} context={current} operation="programme" label="Add programme outcome">
        <label>Code<input name="code" required pattern="PS?O[0-9]{1,2}" placeholder="PO1" /></label>
        <label>Statement<textarea name="statement" required maxLength={500} /></label></ActionForm>
    </section>}

    {current.role === "faculty" && courses.length > 0 && pos.length > 0 && <section className="panel stack" aria-labelledby="propose-title">
      <h2 id="propose-title">Propose a course outcome</h2>
      <ActionForm action={outcomesAction} context={current} operation="propose" label="Send for approval">
        <label>Course<select name="course" required>{courses.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label>Code<input name="code" required pattern="CO[0-9]{1,2}" placeholder="CO1" /></label>
        <label>Statement<textarea name="statement" required maxLength={500} /></label>
        <fieldset><legend>Programme outcome mapping (leave blank if not mapped)</legend>
          {pos.map(p => <label key={p.id}>{p.code} · {p.statement}<input type="hidden" name="po" value={p.id} />
            <select name={`level:${p.id}`} defaultValue=""><option value="">Not mapped</option><option value="1">1 · Low</option><option value="2">2 · Medium</option><option value="3">3 · High</option></select></label>)}
        </fieldset>
      </ActionForm>
    </section>}

    <section className="panel stack" aria-labelledby="co-title">
      <h2 id="co-title">Course outcomes</h2>
      {outcomes.length ? <ul className="items">{outcomes.map(k => <li key={k.id} id={`item-${k.id}`}><article aria-label={`${k.course} ${k.code}`} className="stack">
        <div className="row spread"><h3>{k.course} · {k.code}</h3><span className={k.state === "proposed" ? "tag tag-attention" : "tag"}>{{ proposed: "Awaiting decision", approved: "Approved", returned: "Returned" }[k.state]}</span></div>
        <p>{k.statement}</p>
        <p className="meta">Maps to {k.mapping.map(m => `${m.code} (${m.level})`).join(", ")} · proposed by {k.proposer}{k.reason ? ` · ${k.reason}` : ""}</p>
        {k.can_decide && k.state === "proposed" && <ActionForm action={outcomesAction} context={current} operation="decide" label="Record decision">
          <input type="hidden" name="outcome" value={k.id} />
          <label>Decision<select name="decision" defaultValue="approved"><option value="approved">Approve</option><option value="returned">Return</option></select></label>
          <label>Reason<input name="reason" required maxLength={500} /></label></ActionForm>}
      </article></li>)}</ul> : <p className="empty-state">No course outcomes yet.</p>}
    </section>

    {current.role === "faculty" && choices.assessments.length > 0 && <section className="panel stack" aria-labelledby="tag-title">
      <h2 id="tag-title">Tag assessments</h2>
      <ul className="items">{choices.assessments.map(a => <li key={a.id}><article aria-label={a.title} className="stack"><h3>{a.title}</h3>
        <div className="row">{outcomes.filter(k => k.state === "approved" && k.course_id === a.course_id).map(k => {
          const tagged = a.tags.includes(k.id);
          return <ActionForm key={k.id} action={outcomesAction} context={current} operation={tagged ? "untag" : "tag"} label={tagged ? `Untag ${k.code}` : `Tag ${k.code}`} secondary>
            <input type="hidden" name="assignment" value={a.id} /><input type="hidden" name="outcome" value={k.id} /></ActionForm>;
        })}</div>
      </article></li>)}</ul>
    </section>}

    {current.role !== "admin" && <StaffConcepts current={current} concepts={concepts} outcomes={outcomes} questions={questions} />}

    {current.role === "faculty" && <p><Link href={`/sports/department?${query}`}>Check sports absences for my classes</Link></p>}
    {current.role === "faculty" && chosen && <ClassroomConcepts rows={classroom} offering={chosen.label} />}
    {heatClasses.some(c => c.rows.some(r => r.answers !== null)) && <section className="panel stack" aria-labelledby="concept-heat-title">
      <h2 id="concept-heat-title">Concept heatmap across your classes</h2>
      <p className="meta">Practice answers missed for each concept, side by side for the classes you teach. Practice evidence only, never a grade.</p>
      <ConceptHeatmap classes={heatClasses} minimum={CLASS_CONCEPT_MIN_LEARNERS} />
    </section>}

    {current.role !== "admin" && chosen && <section className="panel stack" aria-labelledby="attain-title">
      <h2 id="attain-title">Attainment · {chosen.label}</h2>
      {choices.offerings.length > 1 && <nav aria-label="Offering" className="row">{choices.offerings.map(o =>
        <Link key={o.id} href={`/outcomes?${query}&offering=${o.id}`} aria-current={o.id === chosen.id ? "page" : undefined}>{o.label}</Link>)}</nav>}
      {attainment?.length ? <>
        <table className="standings"><caption className="sr-only">Course outcome attainment</caption>
          <thead><tr><th scope="col">Outcome</th><th scope="col">Assessed</th><th scope="col">Attained</th><th scope="col">%</th><th scope="col">Level</th></tr></thead>
          <tbody>{attainment.map(r => <tr key={r.outcome_id}><th scope="row">{r.code}</th><td>{r.assessed}</td><td>{r.attained}</td><td>{r.percent}</td><td>{r.level}</td></tr>)}</tbody></table>
        {attainment.some(r => r.level < 2) && <p className="meta">Needs support: {attainment.filter(r => r.level < 2).map(r => r.code).join(", ")}.</p>}
        {poLevels && poLevels.length > 0 && <p className="meta">Programme outcomes: {poLevels.map(p => `${p.code} ${p.level}`).join(" · ")}</p>}
      </> : <p className="empty-state">No published marks on tagged assessments yet.</p>}
      {evidenceCells && evidenceCells.length > 0 && <section className="stack" aria-labelledby="evidence-matrix-title">
        <h3 id="evidence-matrix-title">Evidence by assessment</h3>
        <OutcomeMatrix cells={evidenceCells} line={ATTAIN_PERCENT} />
      </section>}
      <section className="stack" aria-labelledby="corrective-title">
        <h3 id="corrective-title">Corrective actions</h3>
        <p className="meta">Raised by the department head on outcomes below level 2. The owner reports progress and closes each one on Improvement actions.</p>
        {corrective?.length ? <ul className="items">{corrective.map(a => <li key={a.id} className="stack">
          <div className="row spread"><strong>{a.code} · {a.title}</strong>
            <span className={a.overdue ? "tag tag-attention" : "tag"}>{a.overdue ? "Overdue" : actionState[a.state]}{a.state === "open" && ` · ${a.progress}%`}</span></div>
          <span className="meta">{a.owner} · due {a.due_on} · raised at level {a.level_raised} ({a.percent_raised}% attained) · now level {attainment?.find(r => r.outcome_id === a.outcome_id)?.level ?? "—"} · {a.measure}</span>
        </li>)}</ul> : <p className="empty-state">No corrective actions for this course yet.</p>}
        {current.role === "hod" && owners.length > 0 && attainment?.filter(r => r.level < 2).map(r => <details key={r.outcome_id}><summary>Raise a corrective action for {r.code}</summary>
          <ActionForm action={outcomesAction} context={current} operation="corrective" label={`Raise action for ${r.code}`}>
            <input type="hidden" name="offering" value={chosen.id} /><input type="hidden" name="outcome" value={r.outcome_id} />
            <label>Action<input name="title" required maxLength={160} /></label>
            <label>How success is measured<input name="measure" required maxLength={500} /></label>
            <label>Owner<select name="owner" required defaultValue="">{[<option key="" value="" disabled>Choose</option>, ...owners.map(o =>
              <option key={o.id} value={o.id}>{o.id === current.account ? `${o.name} (you)` : o.name}</option>)]}</select></label>
            <label>Due<input name="due" type="date" required /></label>
          </ActionForm></details>)}
      </section>
    </section>}
  </Chrome>;
}
