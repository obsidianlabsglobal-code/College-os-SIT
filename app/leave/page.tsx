import { Framed, PageFrame } from "../skeleton";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Chrome } from "../chrome";
import { DoneNotice } from "../done-notice";
import { DayField } from "../day-field";
import { Field } from "../field";
import { ActionForm } from "../forms";
import { PageHeader } from "../page-header";
import { Part } from "../part";
import { leaveAction } from "../actions/leave";
import { account, scope, workspaceQuery, workspaces, type Scope } from "../../lib/scope";
import { departmentLeave, leavePolicy, leaveQueue, myLeave, type LeaveRow } from "../../lib/staff-leave";
import { formatters, LeaveCard, stateLabel, type Formatters } from "./leave-card";
import { leaveKind, prefill } from "../../lib/ask/prefill";
import { quickDays } from "../../lib/quick-days";
import { viewerLocale } from "../../lib/locale-format";
import { FilledNote } from "../search/filled-note";
import styles from "./leave.module.css";

const doneMessages = { requested: "Leave request sent to your department head. You see the answer below, and you can take the request back until then.", withdrawn: "Taken back. Your department head no longer needs to decide it.", approved: "Leave approved.", declined: "Leave declined. The teacher sees your note.",
  with_principal: "Approved by you and sent to the principal, because it is longer than the college's limit.", policy: "Leave settings saved." };

export const metadata = { title: "Leave" };

export default async function Leave({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const [user, current] = await Promise.all([account(), scope(params.institution, params.role)]);
  if (!["faculty", "hod", "principal", "admin"].includes(current.role)) notFound();
  const workspace = (await workspaces(user.id)).find(w => w.id === current.institution && w.role === current.role);
  if (!workspace) notFound();
  const f = formatters(workspace.timezone);
  const query = workspaceQuery(current);
  const policy = await leavePolicy(current);
  if (!policy) notFound();
  const context = current.role === "faculty" ? "Ask for leave and follow each request. Your department head decides; longer leave also goes to the principal."
    : current.role === "hod" ? "Decide your department's leave, see who is away this week, and arrange cover for their classes."
    : current.role === "principal" ? "Leave longer than the college's limit comes to you after the department head approves it."
    : "The kinds of leave staff can ask for, and when the principal must also approve.";
  return <Chrome user={user} current={current} section="/leave"><div className={styles.page}>
    <PageHeader title="Leave" parent={{ href: `/?${query}`, label: "Today" }} context={context} />
    <DoneNotice done={params.done} messages={doneMessages} />
    <Framed fallback={<PageFrame label="Loading leave" shape={current.role === "faculty" ? "form-list" : "list"} />}>
    {current.role === "faculty" && <Teacher current={current} f={f} timezone={workspace.timezone} kinds={policy.kinds} after={policy.principalAfter} asked={prefill(params, "leave")} />}
    {(current.role === "hod" || current.role === "principal") && <Queue current={current} f={f} />}
    {current.role === "hod" && <Part name="leave.department-week" what="who is away this week" load={() => Department({ current, f, week: z.iso.date().safeParse(params.week).data, timezone: workspace.timezone })} />}
    </Framed>
    {(current.role === "admin" || current.role === "principal") && <section className="panel stack" aria-labelledby="settings-title">
      <h2 id="settings-title">Leave settings</h2>
      <p className="meta">{policy.builtIn ? "These are suggested starting values, not confirmed by the college. Check them and save the college's own." : "Saved for the whole college."}</p>
      <ActionForm action={leaveAction} context={current} operation="policy" label="Save leave settings">
        <input type="hidden" name="revision" value={policy.revision} />
        <label>Kinds of leave, one per line<textarea name="kinds" rows={5} required defaultValue={policy.kinds.join("\n")} /></label>
        <label>Leave longer than this many days also needs the principal<input name="after" type="number" min={0.5} max={60} step={0.5} required defaultValue={policy.principalAfter} /></label>
      </ActionForm>
    </section>}
  </div></Chrome>;
}

async function Teacher({ current, f, timezone, kinds, after, asked }: { current: Scope; f: Formatters; timezone: string; kinds: string[]; after: number; asked: ReturnType<typeof prefill> }) {
  const mine = await myLeave(current);
  // The kind asked for last time, or the college's first kind, is chosen already; it is shown first so it is easy to change.
  const usual = mine.find(l => !l.recorded_by_hod && kinds.includes(l.kind))?.kind ?? kinds[0];
  return <>
    <section className="panel stack" aria-labelledby="ask-title">
      <h2 id="ask-title">Ask for leave</h2>
      <FilledNote show={asked.asked} button="Send request" />
      <ActionForm key={JSON.stringify(asked)} action={leaveAction} context={current} operation="request" label="Send request" once>
        <Field label="Kind of leave" name="kind" as="select" required defaultValue={leaveKind(asked.kind, kinds) ?? usual}>
          {kinds.map(k => <option key={k} value={k}>{k}</option>)}</Field>
        <DayField label="First day" name="from" required start={asked.from} days={quickDays(timezone, viewerLocale())} />
        <Field label="Last day" name="to" type="date" defaultValue={asked.to} hint="Leave empty for one day." />
        <Field label="Reason" name="reason" as="textarea" rows={2} missing="Enter a reason." required maxLength={500} />
        <label className="row"><input type="checkbox" name="half" defaultChecked={asked.half} /> Half day (first day only)</label>
        <p className="meta">Leave of more than {after} day{after === 1 ? "" : "s"} also needs the principal. Your classes in these dates are listed on the request so your department head can arrange cover.</p>
      </ActionForm>
    </section>
    <section className="panel stack" aria-labelledby="mine-title">
      <h2 id="mine-title">Your leave</h2>
      {mine.length ? <ul className={styles.cards}>{mine.map(l => <LeaveCard key={l.id} leave={l} f={f}>
        {l.state === "pending" && !l.recorded_by_hod && <ActionForm action={leaveAction} context={current} operation="take-back" label="Take back" secondary>
          <input type="hidden" name="leave" value={l.id} /></ActionForm>}</LeaveCard>)}</ul>
        : <p className="empty-state">You have not asked for leave yet.</p>}
    </section>
  </>;
}

async function Queue({ current, f }: { current: Scope; f: Formatters }) {
  const queue = await leaveQueue(current);
  return <section className="panel stack" aria-labelledby="queue-title">
    <h2 id="queue-title">Waiting for your decision ({queue.length})</h2>
    {queue.length ? <ul className={styles.cards}>{queue.map(l => <LeaveCard key={l.id} leave={l} f={f} teacher>
      <div className={styles.decide}>
        <ActionForm action={leaveAction} context={current} operation="decide" label={current.role === "hod" && l.needs_principal ? "Approve and send to the principal" : "Approve"}>
          <input type="hidden" name="leave" value={l.id} /><input type="hidden" name="decision" value="approve" />
          <label>Note for the teacher (optional)<input name="note" maxLength={500} /></label>
        </ActionForm>
        <details><summary>Decline</summary>
          <ActionForm action={leaveAction} context={current} operation="decide" label="Decline" secondary>
            <input type="hidden" name="leave" value={l.id} /><input type="hidden" name="decision" value="decline" />
            <Field label="Why (the teacher sees this)" name="note" missing="Say why you are declining." required maxLength={500} />
          </ActionForm>
        </details>
      </div>
    </LeaveCard>)}</ul> : <p className="empty-state">Nothing is waiting.</p>}
  </section>;
}

const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10);
async function Department({ current, f, week, timezone }: { current: Scope; f: Formatters; week?: string; timezone: string }) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone }).format(new Date());
  const start = week ?? today;
  const monday = addDays(start, -((new Date(start).getUTCDay() + 6) % 7));
  const data = await departmentLeave(current, monday);
  if (!data) return null;
  const query = workspaceQuery(current);
  const dates = Array.from({ length: 6 }, (_, n) => addDays(monday, n));
  const on = (l: LeaveRow, d: string) => l.starts_on <= d && d <= l.ends_on;
  const people = [...new Map(data.week.map(l => [l.teacher_id, l.teacher]))];
  const cover = data.week.filter(l => l.state === "approved" && l.classes.length);
  return <>
    <section className="panel stack" aria-labelledby="week-title">
      <h2 id="week-title">Who is away · week of {f.day(monday)}</h2>
      <nav className={styles.weekNav} aria-label="Leave week">
        <Link href={`/leave?${query}&week=${addDays(monday, -7)}#week-title`}>Previous week</Link>
        {monday !== addDays(today, -((new Date(today).getUTCDay() + 6) % 7)) && <Link href={`/leave?${query}#week-title`}>This week</Link>}
        <Link href={`/leave?${query}&week=${addDays(monday, 7)}#week-title`}>Next week</Link>
      </nav>
      {people.length ? <>
        <div className="only-phone"><ul className={styles.dayList}>{dates.map(d => {
          const away = data.week.filter(l => on(l, d));
          return <li key={d}><h3>{f.day(d)}</h3>{away.length ? away.map(l => <span key={l.id}>{l.teacher} · {l.kind}{l.half_day ? " (half day)" : ""}
            {l.state !== "approved" ? ` · ${stateLabel[l.state].toLowerCase()}` : ""}</span>) : <span className="meta">Everyone in</span>}</li>;
        })}</ul></div>
        <div className="table-scroll only-laptop"><table className={styles.week} aria-label={`Department leave, week of ${f.day(monday)}`}>
          <thead><tr><th scope="col">Teacher</th>{dates.map(d => <th scope="col" key={d}>{f.day(d)}</th>)}</tr></thead>
          <tbody>{people.map(([teacherId, name]) => <tr key={teacherId}><th scope="row">{name}</th>{dates.map(d => {
            const l = data.week.find(x => x.teacher_id === teacherId && on(x, d));
            return <td key={d}>{l ? <span className={styles.off} data-state={l.state}>{l.kind}{l.half_day ? " ½" : ""}{l.state !== "approved" ? " (waiting)" : ""}</span> : ""}</td>;
          })}</tr>)}</tbody>
        </table></div>
      </> : <p className="empty-state">No one in your department is on leave this week.</p>}
    </section>
    <section className="panel stack" aria-labelledby="cover-title">
      <h2 id="cover-title">Arrange cover</h2>
      {cover.length ? <ul className={styles.cards}>{cover.map(l => <LeaveCard key={l.id} leave={l} f={f} teacher>
        <Link className="button secondary" href={`/leave/cover?${query}&leave=${l.id}`}>Choose substitutes</Link>
      </LeaveCard>)}</ul> : <p className="meta">No approved leave this week has classes to cover.</p>}
      <details><summary>Record an absence</summary>
        {data.teachers.length ? <ActionForm action={leaveAction} context={current} operation="absence" label="Record and arrange cover">
          <label>Teacher<select name="teacher" required defaultValue=""><option value="" disabled>Choose</option>
            {data.teachers.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Day<input name="date" type="date" required defaultValue={today} /></label>
          <label><input type="checkbox" name="half" /> Half day</label>
          <label>Note (optional)<input name="reason" maxLength={500} /></label>
        </ActionForm> : <p className="empty-state">Your department has no teachers with subjects yet.</p>}
      </details>
    </section>
  </>;
}
