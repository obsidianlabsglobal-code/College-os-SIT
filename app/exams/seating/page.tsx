import Link from "next/link";
import { notFound } from "next/navigation";
import { seatingAction } from "../../actions/exam-seating";
import { Chrome } from "../../chrome";
import { DoneNotice } from "../../done-notice";
import { ActionForm } from "../../forms";
import { PageHeader } from "../../page-header";
import { seatingHome, type OpenSitting, type PlanSummary } from "../../../lib/exam-seating";
import { localeDateFormat } from "../../../lib/locale-format";
import { account, scope, workspaceQuery, workspaces } from "../../../lib/scope";
import styles from "./seating.module.css";

const states: Record<PlanSummary["state"], string> = { draft: "Draft", published: "Published", withdrawn: "Withdrawn" };

export const metadata = { title: "Seating plans" };

export default async function SeatingPlans({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const [params, user] = await Promise.all([searchParams, account()]);
  const current = await scope(params.institution, params.role);
  const home = await seatingHome(current);
  if (!home) notFound();
  const timezone = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role)?.timezone ?? "UTC";
  const query = workspaceQuery(current);
  const when = localeDateFormat({ dateStyle: "medium", timeStyle: "short", timeZone: timezone }), time = localeDateFormat({ timeStyle: "short", timeZone: timezone });
  const slots = new Map<string, OpenSitting[]>();
  for (const s of home.open) slots.set(s.slot, [...slots.get(s.slot) ?? [], s]);
  const teacher = current.role === "faculty" && !home.cell;
  return <Chrome user={user} current={current} section="/exams"><div className={styles.page}>
    <PageHeader title={teacher ? "Rooms you look after" : "Seating plans"} parent={{ href: `/exams?${query}`, label: "Examinations" }}
      context={teacher ? "Exam rooms given to you, with who sits where. You see a room once its plan is published."
        : home.cell ? "Choose the exams held at one time, add rooms, and see who sits where. A second person checks and publishes each plan."
        : "Totals for published seating plans. Names stay with the exam cell and each room's invigilator."} />
    <DoneNotice done={params.done} messages={{ withdrawn: "Plan withdrawn. Its record is kept." }} />
    {(teacher || home.rooms.length > 0) && <section className="panel stack" aria-labelledby="rooms-title">
      <h2 id="rooms-title">Your rooms</h2>
      {home.rooms.length ? <ul className={styles.cards}>{home.rooms.map(r => <li key={r.plan + r.room_id} className={styles.card}>
        <h3>{r.room}</h3><p className="meta">{when.format(r.start)} – {time.format(r.finish)} · {r.location} · {r.students} student{r.students === 1 ? "" : "s"}</p>
        <Link href={`/exams/seating/${r.plan}/rooms/${r.room_id}?${query}`}>Open {r.room} list</Link></li>)}</ul>
        : <p className="empty-state">No exam room is waiting for you.</p>}
    </section>}
    {home.cell && <section className="panel stack" aria-labelledby="new-title">
      <h2 id="new-title">Start a seating plan</h2>
      {slots.size ? <ul className={styles.cards}>{[...slots.values()].map(list => <li key={list[0].slot} className={styles.card}>
        <h3>{when.format(list[0].start)} – {time.format(list[0].finish)}</h3>
        <ActionForm action={seatingAction} context={current} operation="draft" label="Start a plan for these">
          <fieldset><legend>Exams at this time</legend>{list.map(s => <label key={s.id} className={styles.check}>
            <input type="checkbox" name="sittings" value={s.id} defaultChecked /> <span>{s.name} <span className="meta">· {s.students} student{s.students === 1 ? "" : "s"}</span></span></label>)}</fieldset>
        </ActionForm></li>)}</ul>
        : <p className="empty-state">Every published, upcoming exam already has a plan, or none is published yet.</p>}
    </section>}
    {!teacher && <section className="panel stack" aria-labelledby="plans-title">
      <h2 id="plans-title">{home.cell ? "Plans" : "Published plans"}</h2>
      {home.plans.length ? <ul className={styles.cards} data-wide>{home.plans.map(p => <li key={p.id} className={styles.card}>
        <h3>{when.format(p.start)} – {time.format(p.finish)}</h3>
        <p className="row"><span className={p.state === "published" ? "tag" : "tag tag-attention"}>{p.state === "draft" && p.replacement ? "Changed copy, not published" : states[p.state]}</span>
          {p.needs_check && <span className="tag tag-danger">Needs a check</span>}</p>
        <p className="meta">{p.papers.join(", ") || "No exams"}</p>
        <p>{p.students} student{p.students === 1 ? "" : "s"} in {p.rooms} room{p.rooms === 1 ? "" : "s"}. {p.students > 0 && `Same paper side by side: ${p.beside} pair${p.beside === 1 ? "" : "s"}; front and back: ${p.behind}.`}</p>
        {home.cell && <Link href={`/exams/seating/${p.id}?${query}`}>Open this plan</Link>}</li>)}</ul>
        : <p className="empty-state">No seating plans yet.</p>}
    </section>}
  </div></Chrome>;
}
